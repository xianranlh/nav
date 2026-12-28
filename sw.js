/* 闲然导航 Service Worker
 * 策略：
 *   - 静态资源（本域 HTML/CSS/JS/JSON）：network-first（先走网络，离线回缓存）
 *   - favicon 图标（跨域）：cache-first，命中即返回，失败回网络
 *   - 其它（API、壁纸图等）：network-first，失败回缓存
 */
const VERSION = "20261228-music-pro-2";
const CORE_CACHE = `sakura-nav-core-${VERSION}`;
const RUNTIME_CACHE = `sakura-nav-runtime-${VERSION}`;

const LOCAL_SITE_ICON_FILES = [
  "ai-chat.webp", "api-gateway.webp", "astral-bot.webp", "authentik.webp",
  "capsule.webp", "chat-tavern.webp", "chores.webp", "cinema.webp",
  "cli-proxy.webp", "clippings.webp", "comics-library.webp", "idle-farm.webp",
  "image-host.webp", "jm-boom.webp", "kaleidoscope.webp", "local-dashboard.webp",
  "minio.webp", "obsidian-sync.webp", "server-panel.webp", "writer.webp",
].map((file) => `./assets/icons/local-sites/${file}`);

const CORE_FILES = [
  "./styles/sync-status.css?v=20261103-sync",
  "./js/sakura-remote.js?v=20261112-sync",
  "./styles/navigation-home.css?v=20261228-music-pro-2",
  "./js/ui/navigation-home.ui.js?v=20261228-music-pro-2",
  "./",
  "./index.html",
  "./pet.html",
  "./styles/pet-studio.css?v=20261105-pom-pom",
  "./js/pet-companion.js?v=20261105-pom-pom",
  "./styles.css?v=20261228-music-pro-2",
  "./styles/theme-tokens.css?v=20260921-unified2",
  "./styles/knowledge.css?v=20260907",
  "./styles/unified.css?v=20260922-search",
  "./styles/music-lyrics.css?v=20261228-music-pro-2",
  "./styles/music-player.css?v=20261228-music-pro-2",
  "./styles/priority-matrix.css?v=20261023-quadrants",
  "./js/priority-matrix.js?v=20261023-quadrants",
  "./js/ui/priority-matrix.ui.js?v=20261023-nav-first",
  "./styles/search-fields.css?v=20261009-search",
  "./js/search-fields.js?v=20261009-search",
  "./styles/pet-widget.css?v=20261105-pom-pom",
  "./styles/pet.css?v=20261105-pom-pom",
  "./themes/sakura.css",
  "./themes/q-anime.css",
  "./themes/dark-minimal.css",
  "./themes/paper.css",
  "./themes/xuanbird.css?v=20260916",
  "./themes/liquid-glass.css?v=20261228-music-pro-2",
  "./styles/astral-ui.css?v=20260922-search",
  "./js/astral-icons.js?v=20260922-navbtn",
  "./js/homepage-theme.js?v=20260916-glass",
  `./js/dialog.js?v=${VERSION}`,
  `./styles/dialogs.css?v=${VERSION}`,
  `./styles/ai-chat.css?v=${VERSION}`,
  `./js/homepage-layout.js?v=${VERSION}`,
  "./js/sakura.js?v=20260916",
  "./js/bookmarks.js",
  "./js/auth.js",
  `./js/install.js?v=${VERSION}`,
  "./js/ai.js?v=20260914",
  "./js/ai-image-api.js?v=20260914",
  "./js/ai-tasks.js?v=20260914",
  "./js/ui/ai-generation.ui.js?v=20260917",
  "./js/ui/ai-chat.ui.js?v=20261105-pom-pom",
  "./js/ui/ai-archive.ui.js?v=20260917",
  "./js/ui/ai-settings.ui.js?v=20260914",
  "./styles/ai-workspace.css?v=20260921-unified2",
  "./styles/ai-conversation.css?v=20260921-unified2",
  "./js/ui/ai-conversation.ui.js?v=20261009-search",

  "./js/calendar.js?v=20261023-quadrants",
  "./js/holidays.js?v=20260922-countdown",
  "./js/todo.js?v=20261023-quadrants",
  `./js/sync.js?v=${VERSION}`,
  "./js/weather.js",
  "./js/suggest.js",
  "./js/idb.js",
  `./js/music.js?v=${VERSION}`,
  `./js/music-lx.js?v=${VERSION}`,
  "./js/storage-inspector.js",
  "./js/pet-sprites.js?v=20261105-pom-pom",
  "./js/pet-engine.js?v=20261105-pom-pom",
  "./js/pet-config.js?v=20261105-pom-pom",
  "./js/pet-events.js?v=20261105-pom-pom",
  "./js/pet-widget.js?v=20261105-pom-pom",
  "./js/pet.js?v=20261105-pom-pom",
  `./js/knowledge.js?v=${VERSION}`,
  `./js/ui/knowledge.ui.js?v=${VERSION}`,
  "./js/ui/ai.ui.js?v=20260917",
  `./js/ui/todo.ui.js?v=${VERSION}`,
  "./js/ui/calendar.ui.js?v=20261023-quadrants",
  `./js/ui/weather.ui.js?v=${VERSION}`,
  `./js/ui/sync.ui.js?v=${VERSION}`,
  `./js/ui/misc.ui.js?v=${VERSION}`,
  `./js/app.js?v=${VERSION}`,
  "./manifest.json",
  "./assets/icons/app-icon.svg",
  "./assets/icons/astral-app-icon.png",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/icons/apple-touch-icon.png",
  "./assets/pet/pom-pom-v2.png",
  "./assets/pet/pom-pom-portrait.png",
  "./assets/pet/xiaoying-portrait.png",
  ...LOCAL_SITE_ICON_FILES,
];
const CORE_PATHS = CORE_FILES.map((file) => new URL(file, location.href).pathname);

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CORE_CACHE).then((c) => c.addAll(CORE_FILES)).catch(() => {}));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => ![CORE_CACHE, RUNTIME_CACHE].includes(k))
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (e) => {
  if (e.data === "SKIP_WAITING") self.skipWaiting();
});

function isCoreRequest(url) {
  return url.origin === location.origin &&
         (CORE_PATHS.some((path) => url.pathname === path || url.pathname.endsWith(path)) ||
          url.pathname === "/" || url.pathname === "/index.html");
}

function isIconRequest(req) {
  // 通常我们用 <img src=...> 加载，dest=image
  return req.destination === "image";
}

function isMediaRequest(req, url) {
  // 媒体（audio/video）通常带 Range；不应进入缓存策略，否则可能因 cache.put 失败/误缓存 206 导致播放异常
  if (req.destination === "audio" || req.destination === "video") return true;
  const p = (url && url.pathname ? url.pathname : "").toLowerCase();
  return /\.(mp3|m4a|aac|ogg|opus|wav|flac|mp4|webm|mov|ogv)(?:$|\?)/i.test(p);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // 扩展程序、blob、data 等 scheme 不能进 Cache API，交给浏览器默认行为
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  // 带鉴权头的请求（AI API / 同步）直接走网络
  if (req.headers.get("authorization")) return;
  // API responses may be private even when authenticated by cookie or query token.
  if (url.origin === location.origin && url.pathname.startsWith("/api/")) return;
  if (url.searchParams.has("token")) return;
  // Playback cancellation and short-lived music tickets must reach the network directly.
  if (url.origin === location.origin && url.pathname.startsWith("/api/music/")) return;
  if (req.headers.has("range")) return;
  // 媒体资源：不要缓存（避免 Range/大文件触发 cache.put 异常 → 被误判成 504）
  if (isMediaRequest(req, url)) return;
  // 动态 API：天气 / IP 定位 / 同步 / Gist，直接走网络
  const dynamicHosts = ["api.open-meteo.com", "ipapi.co", "ip-api.com", "api.github.com", "duckduckgo.com", "suggestion.baidu.com"];
  if (dynamicHosts.includes(url.hostname)) return;

  // 核心资源（HTML/CSS/JS）：network-first
  // 旧缓存策略会让客户端继续读旧资源直到再次刷新；
  // 改成先走网络，离线才回落到缓存，保证修复能尽快到达用户。
  if (isCoreRequest(url)) {
    event.respondWith(networkFirst(req, CORE_CACHE));
    return;
  }

  // 图标：cache-first
  if (isIconRequest(req)) {
    event.respondWith(cacheFirst(req, RUNTIME_CACHE));
    return;
  }

  // 其它：network-first
  event.respondWith(networkFirst(req, RUNTIME_CACHE));
});

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    const res = await fetch(req);
    if (res && res.ok) {
      try { await cache.put(req, res.clone()); } catch (_) {}
    }
    return res;
  } catch (_) {
    return new Response("", { status: 504 });
  }
}

async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res && res.ok) {
      try { await cache.put(req, res.clone()); } catch (_) {}
    }
    return res;
  } catch (_) {
    const cached = await cache.match(req);
    if (cached) return cached;
    return new Response("", { status: 504 });
  }
}
