'use strict';
/* 专注飞行 ALeft Focus — 高德 JS API 2.0 矢量地图引擎（v20）
 * 背景：栅格卫星图染色到不了参考应用（Petal Maps）的矢量夜图效果——道路是画出来的线、
 * 地名是活字、旋转多少度字都正着。换 AMap.Map 矢量底图：mapStyle 官方深色样式、
 * setRotation 跟随航向、setPitch 俯仰，地名/POI 由 SDK 原生渲染永不倒置。
 * - config.js 未填 AMAP_KEY 时：不加载 SDK，四屏照常走现有栅格引擎（整屏单源不拼布）。
 * - 填入后：国内（高德覆盖区）整屏用矢量引擎；海外中心/国外出发整屏回退 Esri 栅格
 *   （JS API 2.0 不支持海外地图），跨界整屏切换，绝不逐瓦片混源拼布。
 * - SDK 加载失败/超时：整屏回退栅格，本次会话不再重试，不白屏不等图。
 * - 航线/飞机/机场黄牌保留 canvas 叠加层绘制（流动虚线、飞机浮动、黄牌密度控制是
 *   DOM Marker/Polyline 做不到的动画），坐标经 map.lngLatToContainer 对齐旋转+俯仰。
 * 纯逻辑（样式映射/旋转换算/配置判定）导出给 tests/regression.mjs 断言。 */
(function (global) {

  /* ---------- 纯逻辑（可测） ---------- */
  // 九种图层样式 -> 高德官方样式模板（lbs.amap.com 官方参数表）+ 卫星图层
  const AMAP_STYLES = {
    nightflight: { mapStyle: 'amap://styles/darkblue', satellite: false }, // 极夜蓝：夜航
    day:         { mapStyle: 'amap://styles/normal',   satellite: false }, // 标准
    night:       { mapStyle: 'amap://styles/dark',     satellite: false }, // 幻影黑：夜间
    satellite:   { mapStyle: 'amap://styles/normal',   satellite: true },  // 卫星+路网图层
    retro:       { mapStyle: 'amap://styles/whitesmoke', satellite: false }, // 远山黛：复古
    ocean:       { mapStyle: 'amap://styles/blue',     satellite: false }, // 靛青蓝：海蓝
    forest:      { mapStyle: 'amap://styles/fresh',    satellite: false }, // 草色青：森绿
    sunset:      { mapStyle: 'amap://styles/wine',     satellite: false }, // 酱籽：日落
    violet:      { mapStyle: 'amap://styles/macaron',  satellite: false }, // 马卡龙：紫罗
  };
  function styleFor(styleKey) {
    return AMAP_STYLES[styleKey] || AMAP_STYLES.nightflight;
  }
  // canvas 旋转(弧度, 屏幕顺时针为正) -> AMap setRotation(顺时针角度 [0,360))
  // 飞行跟随 rotation=-bearing(弧度)：航向东北45°时地图逆时针转45°，航线朝上
  function rotationDeg(rad) {
    const d = (rad * 180 / Math.PI) % 360;
    return (d + 360) % 360;
  }
  function cfg() { return global.FF_CONFIG || {}; }
  function configured(c) {
    const conf = c || cfg();
    return !!(conf.AMAP_KEY && String(conf.AMAP_KEY).trim().length >= 16);
  }
  // 引擎判定：有 key 且 SDK 已就绪且整屏家族=高德覆盖区才用矢量；其余整屏栅格
  function shouldUse(family, isReady, isConfigured) {
    return !!(isConfigured && isReady && family === 'gaode');
  }

  /* ---------- SDK 加载（懒加载+超时回退，不阻塞首屏） ---------- */
  let loadState = 'idle'; // idle | loading | ready | failed
  let loadError = ''; // 失败原因码: no-key|script-error|timeout|no-sdk|init-error
  let loadAttempts = 0;
  let loadPromise = null;
  const readyCallbacks = [];
  function ready() { return loadState === 'ready' && !!global.AMap; }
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
    // v23 与腾讯引擎同治：20 秒超时+失败重试一次+轮询等 AMap 就绪（onload≠就绪）
    const attempt = () => new Promise((resolve) => {
      loadAttempts += 1;
      const conf = cfg();
      if (conf.AMAP_SECURITY_CODE) {
        global._AMapSecurityConfig = { securityJsCode: String(conf.AMAP_SECURITY_CODE).trim() };
      }
      const script = document.createElement('script');
      script.src = 'https://webapi.amap.com/maps?v=2.0&key=' + encodeURIComponent(String(conf.AMAP_KEY).trim());
      script.async = true;
      let done = false;
      const finish = (ok, err) => {
        if (done) return;
        done = true;
        clearInterval(poll); clearTimeout(timer);
        if (!ok) loadError = err || 'timeout';
        resolve(!!ok);
      };
      const poll = setInterval(() => { if (global.AMap) finish(true); }, 200);
      const timer = setTimeout(() => finish(!!global.AMap, global.AMap ? '' : 'timeout'), 20000);
      script.onload = () => { if (global.AMap) finish(true); };
      script.onerror = () => finish(false, 'script-error');
      document.head.appendChild(script);
    });
    loadPromise = (async () => {
      let ok = await attempt();
      if (!ok && !global.AMap) ok = await attempt();
      loadState = ok && global.AMap ? 'ready' : 'failed';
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
    return { engine: 'amap', state: loadState, error: loadError, attempts: loadAttempts, configured: configured() };
  }

  /* ---------- 单屏控制器：host div(矢量底图) + canvas 叠加层 ---------- */
  // hooks: {gestures:boolean, onGestureStart(), onGestureEnd(map), onTap(x,y)}
  function createController(canvas, hooks) {
    hooks = hooks || {};
    const host = document.createElement('div');
    host.className = 'amap-host';
    host.style.display = 'none';
    canvas.parentNode.insertBefore(host, canvas);

    const ctl = {
      host, map: null, active: false, gesturing: false,
      _styleKey: null, _terrain: null, _syncKey: '', _sizeKey: '',
      _defaultLayer: null, _satLayers: null,

      setActive(on) {
        if (this.active === on) return;
        this.active = on;
        host.style.display = on ? '' : 'none';
        // 矢量模式 canvas 只做叠加层：手势交给 SDK 原生（拖动/捏合/双击）
        canvas.style.pointerEvents = on ? 'none' : '';
        this._syncKey = '';
        if (on && this.map) { try { this.map.resize(); } catch (e) {} }
      },

      _ensureMap(center, zoom) {
        if (this.map) return true;
        if (!ready()) return false;
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h) return false; // 隐藏屏尺寸为 0 时建图底图不渲染，等进屏再建
        const AMap = global.AMap;
        this._defaultLayer = AMap.createDefaultLayer ? AMap.createDefaultLayer() : new AMap.TileLayer();
        this.map = new AMap.Map(host, {
          viewMode: '3D',
          zooms: [2, 20],
          zoom: zoom || 10,
          center: center ? [center.lng, center.lat] : [121.34, 31.2],
          mapStyle: 'amap://styles/dark',
          features: ['bg', 'point', 'road'],
          layers: [this._defaultLayer],
          dragEnable: !!hooks.gestures,
          zoomEnable: !!hooks.gestures,
          doubleClickZoom: !!hooks.gestures,
          scrollWheel: !!hooks.gestures,
          // rotateEnable/pitchEnable 关掉会连 setRotation/setPitch 一起禁用（官方文档），
          // 必须开着才能程序化跟随航向/俯仰；用户手势转偏后由 sync/手势结束强制回正
          rotateEnable: true,
          pitchEnable: true,
          keyboardEnable: false,
          jogEnable: false,
          animateEnable: false, // 相机由飞行循环逐帧驱动，不叠 SDK 动画
          resizeEnable: true,
        });
        const gestureStart = () => {
          this.gesturing = true;
          if (hooks.onGestureStart) hooks.onGestureStart();
        };
        const gestureEnd = () => {
          this.gesturing = false;
          this._syncKey = ''; // 手势后强制回正旋转/俯仰/锚点
          if (hooks.onGestureEnd) hooks.onGestureEnd(this.map);
        };
        this.map.on('dragstart', gestureStart);
        this.map.on('dragend', gestureEnd);
        this.map.on('zoomstart', gestureStart);
        this.map.on('zoomend', gestureEnd);
        this.map.on('rotateend', gestureEnd);
        this.map.on('pitchend', gestureEnd);
        if (hooks.onTap) {
          this.map.on('click', (e) => {
            if (e && e.pixel) hooks.onTap(e.pixel.x, e.pixel.y);
          });
        }
        this._styleKey = null;
        this._syncKey = '';
        return true;
      },

      _applyStyle(styleKey, terrain) {
        if (this._styleKey === styleKey && this._terrain === terrain) return;
        this._styleKey = styleKey;
        this._terrain = terrain;
        const AMap = global.AMap;
        const st = styleFor(styleKey);
        try {
          if (st.satellite) {
            if (!this._satLayers) {
              this._satLayers = [new AMap.TileLayer.Satellite(), new AMap.TileLayer.RoadNet()];
            }
            this.map.setLayers(this._satLayers);
          } else {
            this.map.setLayers([this._defaultLayer]);
            this.map.setMapStyle(st.mapStyle);
          }
          // 地形开关：叠加 3D 建筑物要素（栅格模式为对比度增强，矢量模式对应建筑层）
          this.map.setFeatures(terrain ? ['bg', 'point', 'road', 'building'] : ['bg', 'point', 'road']);
        } catch (e) { /* 样式切换失败不影响底图 */ }
      },

      // state: {center:{lat,lng}, zoom, rotation(弧度), pitch, anchorY, styleKey, terrain}
      sync(state) {
        if (!this.active) return false;
        if (!this._ensureMap(state.center, state.zoom)) return false;
        const w = canvas.clientWidth, h = canvas.clientHeight;
        const sizeKey = w + 'x' + h;
        if (sizeKey !== this._sizeKey) {
          this._sizeKey = sizeKey;
          try { this.map.resize(); } catch (e) {}
          this._syncKey = '';
        }
        this._applyStyle(state.styleKey, !!state.terrain);
        if (this.gesturing) return true; // 用户手势驱动中，不抢相机
        const key = [
          state.center.lat.toFixed(6), state.center.lng.toFixed(6),
          state.zoom.toFixed(3), rotationDeg(state.rotation || 0).toFixed(2),
          (state.pitch || 0).toFixed(1), state.anchorY || 0.5, sizeKey,
        ].join('|');
        if (key === this._syncKey) return true; // 静止不重复刷相机（选机场脉冲降频同理）
        this._syncKey = key;
        try {
          this.map.setRotation(rotationDeg(state.rotation || 0), true);
          this.map.setPitch(state.pitch || 0, true);
          this.map.setZoomAndCenter(state.zoom, [state.center.lng, state.center.lat], true);
          const anchorY = state.anchorY || 0.5;
          if (Math.abs(anchorY - 0.5) > 0.001 && w && h) {
            // 锚点偏移：中心点要落在屏幕 anchorY 处（如飞行跟随 0.62），
            // 先把目标点放容器中心，再把上方 dy 处的地面点设为新中心，目标点下移 dy
            const dy = (anchorY - 0.5) * h;
            const shifted = this.map.containerToLngLat(new global.AMap.Pixel(w / 2, h / 2 - dy));
            if (shifted) this.map.setCenter(shifted, true);
          }
        } catch (e) { return false; }
        return true;
      },

      // 叠加层坐标对齐：旋转+俯仰下仍与底图严丝合缝
      toScreen(lat, lng) {
        if (!this.active || !this.map) return null;
        try {
          const p = this.map.lngLatToContainer([lng, lat]);
          return p ? { x: p.x, y: p.y } : null;
        } catch (e) { return null; }
      },

      getCenter() {
        if (!this.map) return null;
        try {
          const c = this.map.getCenter();
          return c ? { lat: c.lat, lng: c.lng } : null;
        } catch (e) { return null; }
      },
      getZoom() {
        if (!this.map) return null;
        try { return this.map.getZoom(); } catch (e) { return null; }
      },
    };
    return ctl;
  }

  global.FFAmap = {
    AMAP_STYLES, styleFor, rotationDeg, configured, shouldUse,
    load, ready, onReady, createController, status,
    _loadState: () => loadState,
  };
  // Node 回归只导出纯逻辑
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.FFAmap;
  }
})(typeof window !== 'undefined' ? window : globalThis);
