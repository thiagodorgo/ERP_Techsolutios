const scope = new URL(self.registration.scope);
// O montador troca a versão em cada publicação que muda o pacote.
const cachePrefix = `fp9-autoridade-${encodeURIComponent(scope.pathname)}:`;
const cacheName = `${cachePrefix}v3`;
const flutterAssets = new URL("assets/", scope);
const fontManifestPath = "assets/FontManifest.json";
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
  fontManifestPath,
  "assets/assets/brand/patiosul-logo.png",
  "assets/assets/brand/patiosul-logo-escuro.png",
  "fonts/roboto/v32/KFOmCnqEu92Fr1Me4GZLCzYlKw.woff2",
].map((path) => new URL(path, scope).href));
const indexUrl = new URL("index.html", scope).href;

function isShellAsset(url) {
  return shellAssets.has(url.href);
}

function isFlutterFont(url) {
  if (!url.href.startsWith(flutterAssets.href) || url.search || url.hash) return false;
  if (!/\.(?:ttf|ttc|otf|woff2?)$/i.test(url.pathname) || /%(?:25|2f|5c)/i.test(url.pathname)) {
    return false;
  }
  try {
    return !/\/(?:portal|api)\//i.test(decodeURIComponent(url.pathname));
  } catch {
    return false;
  }
}

async function installShell() {
  const cache = await caches.open(cacheName);
  await cache.addAll([...shellAssets]);

  const manifest = await cache.match(new URL(fontManifestPath, scope).href);
  const fontUrls = new Set();
  for (const { fonts } of await manifest.json()) {
    for (const { asset } of fonts) {
      const url = new URL(asset, flutterAssets);
      if (isFlutterFont(url)) fontUrls.add(url.href);
    }
  }

  await cache.addAll([...fontUrls].map((url) => new Request(url, { redirect: "error" })));
}

self.addEventListener("install", (event) => {
  event.waitUntil(installShell());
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

async function serveFlutterFont(request) {
  // Só a instalação, a partir do manifesto, pode incluir fontes do Flutter no cache.
  const cache = await caches.open(cacheName);
  return (await cache.match(request)) ?? fetch(request);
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

  if (isFlutterFont(url)) {
    event.respondWith(serveFlutterFont(request));
    return;
  }

  if (!isShellAsset(url)) return;
  event.respondWith(serveShellAsset(request));
});
