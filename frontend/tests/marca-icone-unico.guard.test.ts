import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { readPng, type PngImage } from "./helpers/png";

// Uma marca só no sistema inteiro (pedido do dono, 2027-01-01): a caminhonete amarela com o guincho cinza.
//   T-IU1 o logo da web é byte a byte o do app, nas duas versões, e as duas só diferem na cor das letras;
//   T-IU2 todo ícone derivado (aba, portais, Android, iOS, app na web) é o MESMO desenho, comparado ponto a ponto;
//   T-IU3 o fundo dos ícones é o grafite da marca, sem transparência, e o desenho cabe na máscara redonda;
//   T-IU4 as telas usam o logo completo (o menu lateral, só a caminhonete), a aba e o celular usam só a caminhonete, e os
//         desenhos antigos não voltam.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const at = (relative: string) => resolve(ROOT, relative);
const text = (relative: string) => readFileSync(at(relative), "utf8");
const sha = (relative: string) => createHash("sha256").update(readFileSync(at(relative))).digest("hex");

const CAMINHONETE = "frontend/src/brand/patiosul-caminhonete.png";
const LOGOS = ["patiosul-logo.png", "patiosul-logo-escuro.png"] as const;
const RES = "mobile/flutter_app/android/app/src/main/res";
const IOS = "mobile/flutter_app/ios/Runner/Assets.xcassets/AppIcon.appiconset";
const DENSIDADES = [["mdpi", 1], ["hdpi", 1.5], ["xhdpi", 2], ["xxhdpi", 3], ["xxxhdpi", 4]] as const;
const AMARELO = [254, 194, 0] as const;
const LETRA_ESCURA = [39, 36, 36] as const;
const GRAFITE = [0x23, 0x26, 0x26] as const; // o tom da marca em que o cinza do guincho lê melhor (3,18)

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
  ...DENSIDADES.map(([name]) => [`${RES}/mipmap-${name}/ic_launcher_foreground.png`, 33 / 108 + 0.01] as const),
];

/** Quanto de desenho há no ponto (0 a 1): pelo alfa, ou pela distância ao grafite (o cinza mais escuro do guincho vale 1). */
function ink(image: PngImage, x: number, y: number): number {
  const [r, g, b, a] = image.at(x, y);
  return image.hasAlpha ? a / 255 : Math.min(1, Math.max(Math.abs(r - GRAFITE[0]), Math.abs(g - GRAFITE[1]), Math.abs(b - GRAFITE[2])) / 76);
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

/** Cobertura média do desenho em cada célula de uma grade sobre a caixa do desenho: não depende do tamanho nem da margem. */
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

test("T-IU1 o logo da web é byte a byte o do app, nas duas versões, e as duas só diferem na cor das letras", () => {
  const LETRAS = 334; // a linha em que o nome começa; acima dela, só a caminhonete
  const [claro, escuro] = LOGOS.map((name) => {
    assert.equal(sha(`frontend/src/brand/${name}`), sha(`mobile/flutter_app/assets/brand/${name}`), name);
    const image = readPng(at(`frontend/src/brand/${name}`));
    assert.deepEqual([image.width, image.height], [1200, 426], `${name}: sem a linha do site`);
    for (const [x, y] of [[0, 0], [1199, 0], [0, 425], [1199, 425]]) assert.equal(image.at(x, y)[3], 0, `${name}: canto transparente`);
    return image;
  });
  const perto = (cor: readonly number[], alvo: readonly number[]) => alvo.every((canal, i) => Math.abs(cor[i] - canal) <= 30);
  let letras = 0;
  for (let y = 0; y < 426; y += 2) {
    for (let x = 0; x < 1200; x += 2) {
      const [a, b] = [claro.at(x, y), escuro.at(x, y)];
      if (y < LETRAS) {
        if (a[3] === 255) assert.deepEqual(a, b, `a caminhonete é a mesma (${x}, ${y})`);
      } else if (a[3] === 255 && b[3] === 255) {
        letras += 1;
        assert.ok(perto(a, AMARELO) && perto(b, LETRA_ESCURA), `letra (${x}, ${y}): ${a} e ${b}`);
      }
    }
  }
  assert.ok(letras > 5000, `o nome está no logo (${letras})`);
});

test("T-IU2 todo ícone derivado é o mesmo desenho da caminhonete", () => {
  const matriz = shape(CAMINHONETE);
  const distancia = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
  for (const [file] of [...COM_FUNDO, ...TRANSPARENTES]) {
    const derived = shape(file);
    // quanto menor o ícone, mais o antisserrilhado pesa na comparação; o desenho espelhado dá sempre mais que o limite
    const [cells, limit] = derived.h < 16 ? [8, 0.2] : derived.h < 30 ? [8, 0.11] : [16, 0.07];
    const expected = grid(matriz, cells);
    const actual = grid(derived, cells);
    const diff = distancia(actual, expected);
    const espelhado = distancia(actual.map((_, k) => actual[k - (k % cells) + (cells - 1 - (k % cells))]), expected);
    assert.ok(diff < limit, `${file}: diferença média de ${diff.toFixed(3)} para a caminhonete`);
    assert.ok(espelhado > limit, `${file}: o limite distingue outro desenho (${espelhado.toFixed(3)})`);
    assert.ok(Math.abs(derived.h - (derived.w * matriz.h) / matriz.w) <= 2, `${file}: o desenho não foi esticado`);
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
  assert.match(text(`${RES}/values/colors.xml`), /name="ic_launcher_background">#232626</);
});

test("T-IU4 as telas usam o logo completo, a aba e o celular usam só a caminhonete, e os desenhos antigos não voltam", () => {
  assert.deepEqual(
    readdirSync(at("frontend/src/brand")).filter((name) => /\.(png|svg|jpe?g|webp)$/.test(name)).sort(),
    ["patiosul-apple-touch.png", "patiosul-caminhonete.png", "patiosul-favicon.png", "patiosul-logo-escuro.png", "patiosul-logo.png"],
  );
  assert.deepEqual(readdirSync(at("mobile/flutter_app/assets/brand")).sort(), ["patiosul-logo-escuro.png", "patiosul-logo.png"]);
  const index = text("frontend/index.html");
  assert.match(index, /<link rel="icon"[^>]*href="\/src\/brand\/patiosul-favicon\.png"/);
  assert.match(index, /<link rel="apple-touch-icon"[^>]*href="\/src\/brand\/patiosul-apple-touch\.png"/);
  for (const page of ["ContextSelectionPage", "LoginPage", "account-link/AccountLinkViewA", "change-password/ChangePasswordViewA"]) {
    assert.match(text(`frontend/src/pages/${page}.tsx`), /<PatioSulLogo sobre="(painel|pagina)" \/>/, `${page} mostra o logo`);
  }
  // D-DONO-0101-SIDEBAR-NOME-DO-PATIO: na barra, a caminhonete da fonte única com o nome ao lado, sem o logo completo.
  const sidebar = text("frontend/src/components/shell/Sidebar.tsx");
  assert.match(sidebar, /src=\{PATIOSUL_CAMINHONETE\}/);
  assert.doesNotMatch(sidebar, /PatioSulLogo/);
  for (const portal of ["owner-portal", "authority-portal"]) {
    const dir = `portals/${portal}`;
    assert.equal(existsSync(at(`${dir}/public/icon.svg`)), false, `${portal}: o desenho antigo saiu`);
    for (const file of ["index.html", "public/manifest.webmanifest", "public/sw.js"]) {
      assert.doesNotMatch(text(`${dir}/${file}`), /icon\.svg/, `${portal}/${file}`);
      assert.match(text(`${dir}/${file}`), /\/icon-192\.png/, `${portal}/${file}`);
    }
    // O portal da autoridade segue a barra do site: a caminhonete aprovada com o nome ao lado.
    const marca = portal === "authority-portal" ? /frontend\/src\/brand\/patiosul-caminhonete\.png"/ : /frontend\/src\/brand\/patiosul-logo\.png"/;
    assert.match(text(`${dir}/src/styles.css`), marca, `${portal}: o cabeçalho usa a marca aprovada`);
    for (const size of [192, 512]) assert.equal(sha(`${dir}/public/icon-${size}.png`), sha(`mobile/flutter_app/web/icons/icon-${size}.png`));
  }
});
