const scope = new URL(self.registration.scope);
// O montador troca a versão em cada publicação que muda o pacote.
const cachePrefix = `fp9-autoridade-${encodeURIComponent(scope.pathname)}:`;
const cacheName = `${cachePrefix}v1`;
const shellAssets = new Set([
  "index.html",
  "manifest.json",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "flutter_bootstrap.js",
  "main.dart.js",
  "canvaskit/canvaskit.js",
  "canvaskit/canvaskit.wasm",
  "assets/AssetManifest.bin.json",
  "assets/FontManifest.json",
  "assets/fonts/MaterialIcons-Regular.otf",
  "assets/assets/brand/patiosul-icone.png",
  "fonts/roboto/v32/KFOmCnqEu92Fr1Me4GZLCzYlKw.woff2",
].map((path) => new URL(path, scope).href));
const indexUrl = new URL("index.html", scope).href;

function isShellAsset(url) {
  return shellAssets.has(url.href);
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll([...shellAssets])));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith(cachePrefix) && name !== cacheName)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function navigate(request) {
  try {
    return await fetch(request);
  } catch {
    const cache = await caches.open(cacheName);
    return (await cache.match(indexUrl)) ?? Response.error();
  }
}

async function serveShellAsset(request) {
  const cache = await caches.open(cacheName);
  let response;
  try {
    response = await fetch(request);
  } catch {
    return (await cache.match(request)) ?? Response.error();
  }

  if (response.ok && !response.redirected) {
    await cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  if (/\/(portal|api)\//.test(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(navigate(request));
    return;
  }

  if (!isShellAsset(url)) return;
  event.respondWith(serveShellAsset(request));
});
