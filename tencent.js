'use strict';
/* 专注飞行 ALeft Focus — 腾讯地图 JavaScript API GL 矢量引擎（v21，v25 真机实测槽位+防闪屏）
 * 背景：栅格卫星图染色到不了参考应用（Petal Maps）的矢量夜图效果；高德 JS API
 * 实名认证卡住，改试腾讯位置服务。TMap.Map 矢量底图：地名/POI 活字旋转正向、
 * setRotation 跟随航向（官方文档：顺时针为正，与高德一致）、setPitch 俯仰（0~80）。
 * - 引擎优先级（app.js 选定）：腾讯 key > 高德 key > 现有栅格；无 key 零变化。
 * - 国内覆盖区整屏矢量；海外中心/国外出发整屏回退 Esri 栅格，绝不混源拼布。
 * - SDK 加载失败/超时：整屏回退栅格，本次会话不再重试，不白屏不等图。
 * - 航线/飞机/机场黄牌保留 canvas 叠加层（动画是 DOM Marker 做不到的），
 *   坐标经 map.projectToContainer 对齐旋转+俯仰（官方 API）。
 * - 个性化样式：mapStyleId 只能用控制台与 key 绑定的 style[编号] 槽位
 *   （一个 key 最多绑 3 个）。用户绑定经典+微信深色，v25 真机录屏实测
 *   编号与控制台列表顺序相反：style1=微信深色、style2=经典。九样式映射到
 *   dark/light/green 三槽位+卫星底图（green 暂指经典），槽位可在 config.js 改。
 * - 防闪屏（v25）：矢量样式互切只 setMapStyleId，绝不重复 setBaseMap
 *   （旧版每次切换重载底图，地名短暂消失整屏闪）；卫星↔矢量/地形变化才
 *   setBaseMap。相机四量单次 easeTo(duration:0) 同步，不逐个 setter 中间渲染。
 * 纯逻辑（样式映射/旋转换算/配置判定）导出给 tests/regression.mjs 断言。 */
(function (global) {

  /* ---------- 纯逻辑（可测） ---------- */
  // 九种图层样式 -> 腾讯样式槽位（dark=微信深色 style1 / light=经典 style2 / green=暂用经典 style2）；卫星底图只允许 satellite 样式
  const TENCENT_STYLES = {
    nightflight: { slot: 'dark', satellite: false },  // 夜航 -> 微信深色
    day:         { slot: 'light', satellite: false }, // 日间 -> 经典
    night:       { slot: 'dark', satellite: false },  // 夜间 -> 微信深色
    satellite:   { slot: null, satellite: true },     // 卫星底图+路网
    retro:       { slot: 'light', satellite: false }, // 复古 -> 浅色槽位
    ocean:       { slot: 'green', satellite: false }, // 海蓝 -> 暂用经典（未绑独立槽位）
    forest:      { slot: 'green', satellite: false }, // 森绿 -> 暂用经典（未绑独立槽位）
    sunset:      { slot: 'dark', satellite: false },  // 日落 -> 深色槽位
    violet:      { slot: 'dark', satellite: false },  // 紫罗 -> 深色槽位
  };
  const DEFAULT_SLOTS = { dark: 'style1', light: 'style2', green: 'style2' }; // v25 真机实测:微信深色=style1 经典=style2
  function styleFor(styleKey) {
    return TENCENT_STYLES[styleKey] || TENCENT_STYLES.nightflight;
  }
  function slotId(styleKey, conf) {
    const st = styleFor(styleKey);
    if (!st.slot) return null;
    const slots = (conf && conf.TENCENT_STYLE_SLOTS) || {};
    return slots[st.slot] || DEFAULT_SLOTS[st.slot];
  }
  // canvas 旋转(弧度, 屏幕顺时针为正) -> TMap setRotation(顺时针角度 [0,360))
  // 官方 MapOptions：rotation 顺时针方向为正。飞行跟随 rotation=-bearing：
  // 航向东北45°时地图逆时针转45°（315），航线朝上。
  function rotationDeg(rad) {
    const d = (rad * 180 / Math.PI) % 360;
    return (d + 360) % 360;
  }
  function cfg() { return global.FF_CONFIG || {}; }
  function configured(c) {
    const conf = c || cfg();
    return !!(conf.TENCENT_KEY && String(conf.TENCENT_KEY).trim().length >= 16);
  }
  // 引擎判定：有 key 且 SDK 已就绪且整屏家族=国内覆盖区才用矢量；其余整屏栅格
  function shouldUse(family, isReady, isConfigured) {
    return !!(isConfigured && isReady && family === 'gaode');
  }

  /* ---------- SDK 加载（懒加载+超时回退，不阻塞首屏） ---------- */
  let loadState = 'idle'; // idle | loading | ready | failed
  let loadError = ''; // 失败原因码: no-key|script-error|timeout|no-sdk|init-error
  let loadAttempts = 0;
  let loadPromise = null;
  const readyCallbacks = [];
  function ready() { return loadState === 'ready' && !!global.TMap; }
  function onReady(cb) {
    if (ready()) { try { cb(); } catch (e) {} }
    else readyCallbacks.push(cb);
  }
  function load() {
    if (loadPromise) return loadPromise;
    if (!configured() || typeof document === 'undefined') {
      loadState = 'failed'; loadError = 'no-key';
      loadPromise = Promise.resolve(false);
      return loadPromise;
    }
    loadState = 'loading';
    // v23 根治真机回退：SDK 2.2MB 在 5G+VPN 下 9 秒常不够 -> 20 秒+失败重试一次；
    // 且脚本 onload 不等于 TMap 就绪（加载器异步注入模块），轮询等 TMap 出现，
    // 旧版 onload 时 TMap 未定义就整会话判失败回退栅格（卫星质感无地名）。
    const attempt = () => new Promise((resolve) => {
      loadAttempts += 1;
      const conf = cfg();
      const script = document.createElement('script');
      script.charset = 'utf-8';
      script.src = 'https://map.qq.com/api/gljs?v=1.exp&key='
        + encodeURIComponent(String(conf.TENCENT_KEY).trim());
      script.async = true;
      let done = false;
      const finish = (ok, err) => {
        if (done) return;
        done = true;
        clearInterval(poll); clearTimeout(timer);
        if (!ok) loadError = err || 'timeout';
        resolve(!!ok);
      };
      const poll = setInterval(() => { if (global.TMap) finish(true); }, 200);
      const timer = setTimeout(() => finish(!!global.TMap, global.TMap ? '' : 'timeout'), 20000);
      script.onload = () => { if (global.TMap) finish(true); /* 否则靠 poll 等模块注入 */ };
      script.onerror = () => finish(false, 'script-error');
      document.head.appendChild(script);
    });
    loadPromise = (async () => {
      let ok = await attempt();
      if (!ok && !global.TMap) ok = await attempt(); // 失败重试一次（网络抖动/VPN）
      loadState = ok && global.TMap ? 'ready' : 'failed';
      if (loadState === 'failed' && !loadError) loadError = 'no-sdk';
      if (loadState === 'ready') {
        loadError = '';
        readyCallbacks.splice(0).forEach((cb) => { try { cb(); } catch (e) {} });
      }
      return loadState === 'ready';
    })();
    return loadPromise;
  }
  function status() {
    return { engine: 'tencent', state: loadState, error: loadError, attempts: loadAttempts, configured: configured() };
  }

  /* ---------- 单屏控制器：host div(矢量底图) + canvas 叠加层 ---------- */
  // hooks: {gestures:boolean, onGestureStart(), onGestureEnd(map), onTap(x,y)}
  function createController(canvas, hooks) {
    hooks = hooks || {};
    const host = document.createElement('div');
    host.className = 'amap-host tmap-host'; // 复用 .amap-host 定位/虚化 CSS
    host.style.display = 'none';
    canvas.parentNode.insertBefore(host, canvas);

    const ctl = {
      host, map: null, active: false, gesturing: false,
      _styleKey: null, _terrain: null, _syncKey: '', _sizeKey: '', _baseKey: null, _slotId: null, _offsetKey: '',
      _cam: null, // 上次已下发的相机四量（按字段节流，只下发真变化的量）

      setActive(on) {
        if (this.active === on) return;
        this.active = on;
        host.style.display = on ? '' : 'none';
        // 矢量模式 canvas 只做叠加层：手势交给 SDK 原生（拖动/捏合/双击）
        canvas.style.pointerEvents = on ? 'none' : '';
        this._syncKey = '';
      },

      _ensureMap(center, zoom) {
        if (this.map) return true;
        if (!ready()) return false;
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h) return false; // 隐藏屏尺寸为 0 时建图底图不渲染，等进屏再建
        const TMap = global.TMap;
        try {
        this.map = new TMap.Map(host, {
          center: new TMap.LatLng(center ? center.lat : 31.2, center ? center.lng : 121.34),
          zoom: zoom || 10,
          minZoom: 3,
          maxZoom: 20,
          rotation: 0,
          pitch: 0,
          viewMode: '3D', // 2D 模式 pitch/rotation 恒为 0，必须 3D
          mapStyleId: slotId('night', cfg()),
          baseMap: { type: 'vector', features: ['base', 'building2d', 'point', 'label'] },
          draggable: !!hooks.gestures,
          scrollable: !!hooks.gestures,
          doubleClickZoom: !!hooks.gestures,
          showControl: false,
        });
        } catch (e) { loadError = 'init-error:' + String(e && e.message || e).slice(0, 80); return false; }
        // v26 根治视角乱飘：程序化 setRotation/setPitch/easeTo 同样触发
        // rotatestart/pitchstart/panstart，旧版把它们当用户手势 -> pauseFollow
        // -> 每帧回读 getCenter 再叠加 offset，中心逐帧漂移整屏乱飘。
        // 用户手势只认真实触摸/拖拽起点；旋转/俯仰事件只作收尾信号。
        const gestureStart = () => {
          if (this.gesturing) return;
          this.gesturing = true;
          if (hooks.onGestureStart) hooks.onGestureStart();
        };
        const gestureEnd = () => {
          if (!this.gesturing) return;
          this.gesturing = false;
          this._syncKey = ''; // 手势后强制回正旋转/俯仰/锚点
          this._cam = null; // 相机已被用户改动，下帧四量全量重下发
          if (hooks.onGestureEnd) hooks.onGestureEnd(this.map);
        };
        this.map.on('touchstart', gestureStart); // 真实手指落屏（捏合/旋转/俯仰都从这里开始）
        this.map.on('dragstart', gestureStart); // 鼠标拖拽（桌面调试）
        this.map.on('dragend', gestureEnd);
        this.map.on('rotateend', gestureEnd);
        this.map.on('pitchend', gestureEnd);
        this.map.on('idle', gestureEnd); // 捏合无 zoomend，靠 idle 收尾；仅 gesturing 时生效
        if (hooks.onTap) {
          this.map.on('click', (e) => {
            // MapEvent 只给 latLng，换算回容器像素与栅格点选共用同一通道
            if (e && e.latLng) {
              const p = this.map.projectToContainer(e.latLng);
              const xy = pointXY(p);
              if (xy) hooks.onTap(xy.x, xy.y);
            }
          });
        }
        this._styleKey = null;
        this._baseKey = 'vector|building2d'; // 建图已是矢量底图，首帧不重复 setBaseMap 防闪
        this._slotId = slotId('night', cfg());
        this._offsetKey = '';
        this._syncKey = '';
        return true;
      },

      _applyStyle(styleKey, terrain) {
        if (this._styleKey === styleKey && this._terrain === terrain) return;
        const st = styleFor(styleKey);
        // 底图类型只由样式决定：卫星底图只允许 satellite，夜航等一律矢量+深色槽位
        const baseKey = st.satellite ? 'satellite' : ('vector|' + (terrain ? 'building3d' : 'building2d'));
        try {
          if (baseKey !== this._baseKey) {
            // 只有卫星↔矢量/地形要素真变化才重设底图；矢量样式互切只换 styleId，
            // 旧版每次切换都 setBaseMap 重载底图=地名消失+整屏闪（v25 真机录屏）
            if (st.satellite) {
              this.map.setBaseMap({ type: 'satellite', features: ['base', 'road'] });
            } else {
              this.map.setBaseMap({
                type: 'vector',
                features: terrain
                  ? ['base', 'building3d', 'point', 'label']
                  : ['base', 'building2d', 'point', 'label'],
              });
            }
            this._baseKey = baseKey;
            this._slotId = null; // 底图重设后样式槽位需重申（卫星切回矢量时尤其）
          }
          if (!st.satellite) {
            const id = slotId(styleKey, cfg());
            if (id && id !== this._slotId) { this.map.setMapStyleId(id); this._slotId = id; }
          }
          this._styleKey = styleKey;
          this._terrain = terrain;
        } catch (e) { /* 失败不记账，下一帧重试，绝不把卫星底图误记成夜航已生效 */ }
      },

      // state: {center:{lat,lng}, zoom, rotation(弧度), pitch, anchorY, styleKey, terrain}
      sync(state) {
        if (!this.active) return false;
        if (!this._ensureMap(state.center, state.zoom)) return false;
        const w = canvas.clientWidth, h = canvas.clientHeight;
        const sizeKey = w + 'x' + h;
        if (sizeKey !== this._sizeKey) {
          this._sizeKey = sizeKey;
          this._syncKey = '';
        }
        this._applyStyle(state.styleKey, !!state.terrain);
        if (this.gesturing) return true; // 用户手势驱动中，不抢相机
        const key = [
          state.center.lat.toFixed(6), state.center.lng.toFixed(6),
          state.zoom.toFixed(3), rotationDeg(state.rotation || 0).toFixed(2),
          (state.pitch || 0).toFixed(1), state.anchorY || 0.5, sizeKey,
        ].join('|');
        if (key === this._syncKey) return true; // 静止不重复刷相机
        this._syncKey = key;
        try {
          const TMap = global.TMap;
          const cam = {
            center: new TMap.LatLng(state.center.lat, state.center.lng),
            zoom: state.zoom,
            rotation: rotationDeg(state.rotation || 0),
            pitch: Math.max(0, Math.min(80, state.pitch || 0)),
          };
          // v26 根治视角乱飘：easeTo 官方定义是「平滑过渡」动画，duration:0
          // 每帧调用等于每帧重启一段过渡，相机永远停在半路插值、整屏乱飘
          // （v25 真机录屏 SHA->PVG 底图东西乱窜大片空白）。改即时 setter
          // 按字段节流：rotation/pitch/zoom 只在真变化时下发，center 跟随
          // 小步下发；静止帧零下发，相机参数恒定不漂移。
          const prev = this._cam;
          const angDiff = prev ? Math.abs(((cam.rotation - prev.rotation + 540) % 360) - 180) : 999;
          if (!prev || angDiff > 0.01) this.map.setRotation(cam.rotation);
          if (!prev || Math.abs(cam.pitch - prev.pitch) > 0.01) this.map.setPitch(cam.pitch);
          if (!prev || Math.abs(cam.zoom - prev.zoom) > 0.001) this.map.setZoom(cam.zoom);
          if (!prev || Math.abs(state.center.lat - prev.lat) > 1e-7
              || Math.abs(state.center.lng - prev.lng) > 1e-7) this.map.setCenter(cam.center);
          this._cam = { rotation: cam.rotation, pitch: cam.pitch, zoom: cam.zoom,
            lat: state.center.lat, lng: state.center.lng };
          // 锚点偏移：offset 为地图中心与容器的偏移（右/下为正，官方 MapOptions），
          // 飞行跟随 anchorY=0.62 时中心点下移 0.12*h 落在飞机锚点处
          const anchorY = state.anchorY || 0.5;
          const offsetKey = anchorY + '|' + h;
          if (offsetKey !== this._offsetKey) {
            this._offsetKey = offsetKey;
            this.map.setOffset({ x: 0, y: (anchorY - 0.5) * h });
          }
        } catch (e) { return false; }
        return true;
      },

      // 叠加层坐标对齐：旋转+俯仰下仍与底图严丝合缝
      toScreen(lat, lng) {
        if (!this.active || !this.map) return null;
        try {
          const p = this.map.projectToContainer(new global.TMap.LatLng(lat, lng));
          return pointXY(p);
        } catch (e) { return null; }
      },

      getCenter() {
        if (!this.map) return null;
        try {
          const c = this.map.getCenter();
          if (!c) return null;
          const lat = typeof c.getLat === 'function' ? c.getLat() : c.lat;
          const lng = typeof c.getLng === 'function' ? c.getLng() : c.lng;
          return { lat, lng };
        } catch (e) { return null; }
      },
      getZoom() {
        if (!this.map) return null;
        try { return this.map.getZoom(); } catch (e) { return null; }
      },
    };
    return ctl;
  }
  function pointXY(p) {
    if (!p) return null;
    const x = typeof p.getX === 'function' ? p.getX() : p.x;
    const y = typeof p.getY === 'function' ? p.getY() : p.y;
    return (typeof x === 'number' && typeof y === 'number') ? { x, y } : null;
  }

  global.FFTencent = {
    TENCENT_STYLES, DEFAULT_SLOTS, styleFor, slotId, rotationDeg, configured, shouldUse,
    load, ready, onReady, createController, status,
    _loadState: () => loadState,
  };
  // Node 回归只导出纯逻辑
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.FFTencent;
  }
})(typeof window !== 'undefined' ? window : globalThis);
