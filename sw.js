/* 专注飞行 ALeft Focus — Service Worker
 *
 * 策略：
 * - 应用外壳 cache-first，离线可打开；导航请求失败时回退 index.html。
 * - 瓦片（高德 *.autonavi.com + Esri server.arcgisonline.com）runtime cache-first，独立 cache，
 *   条目上限约 8000（瓦片平均约 25KB，近似 200MB），超限批量淘汰最旧条目。
 *   cache.keys() 按写入顺序返回，故以 FIFO 近似 LRU（命中不刷新顺序）。
 * - 跨域瓦片为 opaque response（status 0），同样缓存。
 */

const VERSION = 'v23';
const SHELL_CACHE = `focus-flight-shell-${VERSION}`;
const TILE_CACHE = 'focus-flight-tiles-v2'; // v13换代：清掉旧缓存里混入的Esri占位灰图，之后跨版本保留
const KNOWN_CACHES = [SHELL_CACHE, TILE_CACHE];

const SHELL_FILES = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'config.js',
  'amap.js',
  'tencent.js',
  'account.js',
  'airports.js',
  'manifest.webmanifest',
  'icon.svg',
];

const TILE_MAX_ENTRIES = 8000; // 近似 200MB 上限
const TILE_TRIM_BATCH = 500; // 超限时在超出量之外多删一批，避免频繁清理
const TILE_CHECK_EVERY = 100; // 每写入 N 张瓦片检查一次条目数，避免每次 keys()
let tilePutsSinceCheck = 0;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // 逐个写入、容忍单个文件缺失，避免 addAll 因一个 404 整体失败
      await Promise.allSettled(SHELL_FILES.map((url) => cache.add(new Request(url, { cache: 'reload' })))); // v23: 绕过 HTTP 缓存,防新壳装进旧 config.js(无 Key)致引擎整会话不生效
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => !KNOWN_CACHES.includes(name))
          .map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

async function trimTileCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= TILE_MAX_ENTRIES) return;
  const deleteCount = keys.length - TILE_MAX_ENTRIES + TILE_TRIM_BATCH;
  // keys 按写入顺序排列，队首即最旧
  await Promise.all(keys.slice(0, deleteCount).map((req) => cache.delete(req)));
}

async function handleTile(request) {
  const cache = await caches.open(TILE_CACHE);
  // 缓存键归一化：同一瓦片经 webrd01-04/wprd01-04 任一域名只存一份，命中率拉满
  const u = new URL(request.url);
  u.hostname = u.hostname.replace(/^(webrd|wprd)0[1-4]/, '$101');
  const key = u.toString();
  const cached = await cache.match(key);
  if (cached) return cached;

  const response = await fetch(request);
  // opaque response（跨域 no-cors）status 为 0、ok 为 false，也要缓存；
  // 但小响应多半是坏图（高德海外空白124字节、Esri占位灰图2521字节），不入缓存防毒化
  if (response.ok || response.type === 'opaque') {
    const copy = response.clone();
    (async () => {
      try {
        const blob = await copy.blob();
        if (blob.size < 4000) return; // 空白124B/Esri占位2521B不入缓存防毒化
        await cache.put(key, new Response(blob, { headers: copy.headers }));
        tilePutsSinceCheck += 1;
        if (tilePutsSinceCheck >= TILE_CHECK_EVERY) {
          tilePutsSinceCheck = 0;
          trimTileCache(cache).catch(() => {});
        }
      } catch (e) { /* 缓存失败不影响瓦片本身 */ }
    })();
  }
  return response;
}

async function handleShell(request, event) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  // 激进更新：导航与外壳资源绕过 HTTP 缓存拿最新版
  const network = fetch(request, { cache: 'no-cache' })
    .then(async (response) => {
      if (response.ok && new URL(request.url).origin === self.location.origin) {
        await cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => null);
  if (request.mode === 'navigate') {
    // 导航 network-first：有网必拿新版 HTML（配合页面 controllerchange 自动刷新）
    const fresh = await network;
    if (fresh) return fresh;
    if (cached) return cached;
    const fallback = await cache.match('index.html');
    if (fallback) return fallback;
    throw new Error('offline and not cached');
  }
  // v23: JS/HTML 一律 network-first(有网必新版),杜绝 SWR 首开用旧 config/app;
  // 其余外壳(css/图标)仍 SWR 保速度
  if (/\.(js|html)$/.test(new URL(request.url).pathname)) {
    const fresh = await network;
    if (fresh) return fresh;
    if (cached) return cached;
    throw new Error('offline and not cached');
  }
  if (cached) {
    if (event) event.waitUntil(network);
    return cached;
  }
  const response = await network;
  if (response) return response;
  if (request.mode === 'navigate') {
    const fallback = await cache.match('index.html');
    if (fallback) return fallback;
  }
  throw new Error('offline and not cached');
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.hostname.includes('autonavi.com') || url.hostname === 'server.arcgisonline.com') {
    event.respondWith(handleTile(request));
  } else if (url.origin === self.location.origin) {
    event.respondWith(handleShell(request, event));
  }
  // 其他跨域请求不拦截，走浏览器默认网络
});
