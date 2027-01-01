import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { readPng, type PngImage } from "./helpers/png";

// Um selo só no sistema inteiro (pedido do dono, 2027-01-01): o guincho amarelo do app de campo.
//   T-IU1 o arquivo da web é byte a byte o do app;
//   T-IU2 todo ícone derivado (aba, portais, Android, iOS, app na web) é o MESMO desenho, comparado ponto a ponto;
//   T-IU3 o fundo dos ícones é o grafite da marca, sem transparência, e o desenho cabe na máscara redonda;
//   T-IU4 web e portais apontam para o selo, e os desenhos antigos não voltam.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const at = (relative: string) => resolve(ROOT, relative);
const text = (relative: string) => readFileSync(at(relative), "utf8");
const sha = (relative: string) => createHash("sha256").update(readFileSync(at(relative))).digest("hex");

const SELO = "frontend/src/brand/patiosul-icone.png";
const RES = "mobile/flutter_app/android/app/src/main/res";
const IOS = "mobile/flutter_app/ios/Runner/Assets.xcassets/AppIcon.appiconset";
const DENSIDADES = [["mdpi", 1], ["hdpi", 1.5], ["xhdpi", 2], ["xxhdpi", 3], ["xxxhdpi", 4]] as const;
const AMARELO = [255, 193, 0] as const;
const GRAFITE = [0x3a, 0x3e, 0x3e] as const;

const iosFiles = [...new Set((JSON.parse(text(`${IOS}/Contents.json`)) as { images: Array<{ filename: string }> }).images.map((image) => `${IOS}/${image.filename}`))];
/** [arquivo, maior distância do desenho ao centro, em fração do lado] — 0,5 toca a borda da máscara redonda. */
const COM_FUNDO: ReadonlyArray<readonly [string, number]> = [
  ["frontend/src/brand/patiosul-favicon.png", 0.5],
  ["frontend/src/brand/patiosul-apple-touch.png", 0.5],
  ...["portals/owner-portal/public", "portals/authority-portal/public", "mobile/flutter_app/web/icons"].flatMap((dir) => [
    [`${dir}/icon-192.png`, 0.41] as const, // zona segura do ícone "maskable": raio de 40%
    [`${dir}/icon-512.png`, 0.41] as const,
  ]),
  ...DENSIDADES.map(([name]) => [`${RES}/mipmap-${name}/ic_launcher.png`, 0.5] as const),
  ...iosFiles.map((file) => [file, 0.52] as const),
];
const TRANSPARENTES: ReadonlyArray<readonly [string, number]> = [
  ["frontend/src/brand/patiosul-icone-768.png", 1],
  ...DENSIDADES.map(([name]) => [`${RES}/mipmap-${name}/ic_launcher_foreground.png`, 33 / 108 + 0.01] as const),
];

/** Quanto de selo há no ponto (0 a 1): pelo alfa, ou pela distância do grafite ao amarelo. */
function ink(image: PngImage, x: number, y: number): number {
  const [r, , , a] = image.at(x, y);
  return image.hasAlpha ? a / 255 : Math.max(0, Math.min(1, (r - GRAFITE[0]) / (AMARELO[0] - GRAFITE[0])));
}

interface Shape { readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly image: PngImage; readonly reach: number }

function shape(file: string): Shape {
  const image = readPng(at(file));
  let [x0, y0, x1, y1, reach] = [image.width, image.height, -1, -1, 0];
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (ink(image, x, y) < 0.3) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      reach = Math.max(reach, Math.hypot((x + 0.5) / image.width - 0.5, (y + 0.5) / image.height - 0.5));
    }
  }
  assert.ok(x1 > x0 && y1 > y0, `${file}: sem desenho`);
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, image, reach };
}

/** Cobertura média do selo em cada célula de uma grade sobre a caixa do desenho: não depende do tamanho nem da margem. */
function grid({ image, x, y, w, h }: Shape, cells: number): number[] {
  const out: number[] = [];
  const S = 6;
  for (let cy = 0; cy < cells; cy += 1) {
    for (let cx = 0; cx < cells; cx += 1) {
      let sum = 0;
      for (let sy = 0; sy < S; sy += 1) for (let sx = 0; sx < S; sx += 1) {
        sum += ink(image, Math.floor(x + ((cx + (sx + 0.5) / S) / cells) * w), Math.floor(y + ((cy + (sy + 0.5) / S) / cells) * h));
      }
      out.push(sum / (S * S));
    }
  }
  return out;
}

test("T-IU1 o selo da web é byte a byte o do app", () => {
  assert.equal(sha(SELO), sha("mobile/flutter_app/assets/brand/patiosul-icone.png"));
  const { width, height } = readPng(at(SELO));
  assert.deepEqual([width, height], [192, 192]);
});

test("T-IU2 todo ícone derivado é o mesmo desenho do selo", () => {
  const selo = shape(SELO);
  for (const [file] of [...COM_FUNDO, ...TRANSPARENTES]) {
    const derived = shape(file);
    const small = derived.w < 40;
    const cells = small ? 8 : 16;
    const expected = grid(selo, cells);
    const diff = grid(derived, cells).reduce((sum, value, i) => sum + Math.abs(value - expected[i]), 0) / expected.length;
    assert.ok(diff < (small ? 0.12 : 0.07), `${file}: diferença média de ${diff.toFixed(3)} para o selo`);
    assert.ok(Math.abs(derived.w / derived.h - selo.w / selo.h) < (small ? 0.12 : 0.04), `${file}: o desenho não foi esticado`);
  }
});

test("T-IU3 fundo grafite sem transparência, e o desenho inteiro dentro da máscara redonda", () => {
  for (const [file, limit] of COM_FUNDO) {
    const { image, reach } = shape(file);
    assert.equal(image.hasAlpha, false, `${file}: sem transparência`);
    for (const [x, y] of [[0, 0], [image.width - 1, 0], [0, image.height - 1], [image.width - 1, image.height - 1]]) {
      assert.deepEqual(image.at(x, y).slice(0, 3), [...GRAFITE], `${file}: fundo grafite no canto`);
    }
    assert.ok(reach <= limit, `${file}: o desenho chega a ${reach.toFixed(3)} do centro (limite ${limit})`);
  }
  for (const [file, limit] of TRANSPARENTES) assert.ok(shape(file).reach <= limit, `${file}: dentro da zona segura`);
  for (const [name, scale] of DENSIDADES) {
    assert.equal(readPng(at(`${RES}/mipmap-${name}/ic_launcher.png`)).width, 48 * scale);
    assert.equal(readPng(at(`${RES}/mipmap-${name}/ic_launcher_foreground.png`)).width, 108 * scale);
  }
  const ios = JSON.parse(text(`${IOS}/Contents.json`)) as { images: Array<{ filename: string; size: string; scale: string }> };
  for (const image of ios.images) {
    assert.equal(readPng(at(`${IOS}/${image.filename}`)).width, Math.round(parseFloat(image.size) * parseInt(image.scale, 10)), image.filename);
  }
  assert.match(text(`${RES}/mipmap-anydpi-v26/ic_launcher.xml`), /@color\/ic_launcher_background[\s\S]*@mipmap\/ic_launcher_foreground/);
  assert.match(text(`${RES}/values/colors.xml`), /name="ic_launcher_background">#3A3E3E</);
});

test("T-IU4 a web e os portais apontam para o selo, e os desenhos antigos não voltam", () => {
  assert.deepEqual(
    readdirSync(at("frontend/src/brand")).filter((name) => /\.(png|svg|jpe?g|webp)$/.test(name)).sort(),
    ["patiosul-apple-touch.png", "patiosul-favicon.png", "patiosul-icone-768.png", "patiosul-icone.png"],
  );
  const index = text("frontend/index.html");
  assert.match(index, /<link rel="icon"[^>]*href="\/src\/brand\/patiosul-favicon\.png"/);
  assert.match(index, /<link rel="apple-touch-icon"[^>]*href="\/src\/brand\/patiosul-apple-touch\.png"/);
  for (const page of ["ContextSelectionPage", "LoginPage", "account-link/AccountLinkViewA", "change-password/ChangePasswordViewA"]) {
    assert.match(text(`frontend/src/pages/${page}.tsx`), /<img[^>]*src=\{PATIOSUL_ICONE\}/, `${page} mostra o selo`);
  }
  assert.match(text("frontend/src/components/shell/Sidebar.tsx"), /<img src=\{PATIOSUL_ICONE\}/);
  for (const portal of ["owner-portal", "authority-portal"]) {
    const dir = `portals/${portal}`;
    assert.equal(existsSync(at(`${dir}/public/icon.svg`)), false, `${portal}: o desenho antigo saiu`);
    for (const file of ["index.html", "public/manifest.webmanifest", "public/sw.js"]) {
      assert.doesNotMatch(text(`${dir}/${file}`), /icon\.svg/, `${portal}/${file}`);
      assert.match(text(`${dir}/${file}`), /\/icon-192\.png/, `${portal}/${file}`);
    }
    assert.match(text(`${dir}/src/styles.css`), /frontend\/src\/brand\/patiosul-icone\.png\?inline/, `${portal}: o cabeçalho usa o selo`);
    for (const size of [192, 512]) assert.equal(sha(`${dir}/public/icon-${size}.png`), sha(`mobile/flutter_app/web/icons/icon-${size}.png`));
  }
});
