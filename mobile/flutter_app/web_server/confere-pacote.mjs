import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

const bundle = resolve(process.env.AUTHORITY_WEB_BUILD ?? "build/web");
const forbiddenLibrary = /(?:^|[/.:_-])(?:sqlite3(?:_flutter_libs)?|sqflite|drift|mobile_scanner|qr_code_scanner(?:_plus)?|qrscan|barcode_scan2?|zxing(?:_lib)?)(?=[/.:_-]|$)/i;
const fieldRoutes = ["/work-orders", "/received-work-orders", "/field-map", "/expenses", "/location-gate"];
const shellFiles = [
  "index.html",
  "manifest.json",
  "sw.js",
  "flutter_bootstrap.js",
  "main.dart.js",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "fonts/roboto/LICENSE.txt",
  "fonts/roboto/v32/KFOmCnqEu92Fr1Me4GZLCzYlKw.woff2",
  "canvaskit/canvaskit.js",
  "canvaskit/canvaskit.wasm",
  "assets/AssetManifest.bin.json",
  "assets/FontManifest.json",
  "assets/assets/brand/patiosul-logo.png",
  "assets/assets/brand/patiosul-logo-escuro.png",
];

async function checkCompilerInputs() {
  // app.dill.deps vem do compilador, após resolver imports condicionais e
  // registrar plugins web. A lista não depende dos nomes minificados do JS.
  const buildRoot = ".dart_tool/flutter_build";
  const entries = await readdir(buildRoot, { recursive: true });
  let inputsChecked = 0;
  for (const entry of entries.filter((name) => /[/\\]app\.dill\.deps$/.test(name))) {
    const input = await readFile(join(buildRoot, entry), "utf8");
    const libraries = input.trim().split(/\r?\n/).map(decodeURI);
    if (!libraries.some((path) => /(?:lib\/|package:erp_techsolutions_mobile\/)main_authority_web\.dart$/.test(path))) {
      continue;
    }
    const forbidden = libraries.filter((path) =>
      forbiddenLibrary.test(path) ||
      /(?:\/flutter_app\/lib\/|^package:erp_techsolutions_mobile\/)(?:app\/|main\.dart$)/.test(path));
    assert.deepEqual(forbidden, [], "bibliotecas proibidas na compilação da autoridade");
    inputsChecked += libraries.length;
  }
  assert.ok(inputsChecked > 0, "app.dill.deps da entrada main_authority_web.dart ausente");
  console.log(`T-11 entradas do compilador conferidas: ${inputsChecked}`);
}

test("T-11 — o pacote é próprio", async () => {
  const entries = await readdir(bundle, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) =>
    relative(bundle, join(entry.parentPath ?? entry.path, entry.name)).replaceAll("\\", "/"));
  const paths = new Set(files);
  const manifest = JSON.parse(await readFile(join(bundle, "assets/FontManifest.json"), "utf8"));
  const fonts = manifest.flatMap(({ fonts }) => fonts.map(({ asset }) => `assets/${asset}`));
  for (const path of [...shellFiles, ...fonts]) {
    assert.ok(paths.has(path), `arquivo necessário ausente: ${path}`);
  }
  assert.deepEqual(files.filter((path) =>
    /(?:\.(?:map|db|sqlite3?|dll|so|dylib)|\.info\.json)$/i.test(path) ||
    forbiddenLibrary.test(path)), [], "mapas, binários nativos ou bibliotecas proibidas no pacote");

  const index = await readFile(join(bundle, "index.html"), "utf8");
  assert.match(index, /<base href="\.\/"/);
  assert.doesNotMatch(index, /(?:src|href)\s*=\s*["'](?:https?:)?\/\//i);
  const loader = await readFile(join(bundle, "flutter_bootstrap.js"), "utf8");
  // O loader do SDK contém a URL gstatic como fallback mesmo no build local.
  assert.match(loader, /_flutter\.buildConfig\s*=\s*\{[^]*?"useLocalCanvasKit"\s*:\s*true/,
    "o build precisa de --no-web-resources-cdn para usar o CanvasKit local");
  assert.match(loader, /navigator\.serviceWorker\.register\(new URL\("sw\.js", base\)/);
  const appLoader = loader.slice(loader.lastIndexOf("_flutter.loader.load("));
  assert.ok(appLoader.startsWith("_flutter.loader.load("));
  assert.doesNotMatch(appLoader, /serviceWorkerSettings\s*:/, "o app não deve registrar o worker gerado pelo Flutter");

  let bytes = 0;
  let gzipBytes = 0;
  for (const path of files) {
    const content = await readFile(join(bundle, path));
    bytes += content.length;
    gzipBytes += gzipSync(content).length;
    if (/^main\.dart.*\.js$/.test(path)) {
      const script = content.toString("utf8");
      // O registrador gerado pelo Flutter lê geolocator_web antes da
      // eliminação de código morto. A saída não pode chamar a API do browser.
      assert.doesNotMatch(script, /\.geolocation\b|\b(?:getCurrentPosition|watchPosition)\b/,
        "API de localização do campo presente no JavaScript emitido");
      for (const route of fieldRoutes) {
        assert.ok(!script.includes(`"${route}"`) && !script.includes(`'${route}'`), `rota de campo no JS: ${route}`);
      }
    }
  }
  await checkCompilerInputs();
  console.log(`T-11 pacote: ${files.length} arquivos, ${bytes} bytes, ${gzipBytes} bytes com gzip por arquivo`);
});
