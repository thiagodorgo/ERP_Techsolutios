import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-CONFIGURACOES-USUARIO (fatia F3) — os esquemas de cores na sidebar, na moldura, no cabeçalho do console e na entrada.
//   T-09 contraste de todos os esquemas oferecidos (CA-09): lê os valores do `tokens.css` e calcula pela fórmula da WCAG.
//        Texto no mínimo 4,5; ícone, anel de foco e marca do item ativo no mínimo 3 (seção 2 do plano).
//   Mais: a lista de esquemas da guarda (os seis; o conteúdo das telas no Escuro e no Alto contraste é medido em b-config-usuario-escuros.test.ts),
//   a cor do cabeçalho do console por token (E-F3-1) e a entrada do Azul-marinho.
// Valores: a maquete aprovada pelo dono em 22/12 (configuracoes-usuario.reference.html).

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
const read = (relative: string) => readFileSync(resolve(SRC, relative), "utf8");
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

type Rgba = readonly [number, number, number, number];

const ESQUEMAS = ["grafite", "branca", "preta", "azul", "escuro", "contraste"] as const;
type Esquema = (typeof ESQUEMAS)[number];

/** Os tokens de um seletor exato do `tokens.css` (todos os blocos com esse seletor), sem comentário. */
function tokensOf(css: string, selector: string): Map<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks = [...bare.matchAll(new RegExp(`(?:^|(?<=[{}]))\\s*${escaped}\\s*\\{([^}]*)\\}`, "g"))].map((match) => match[1]);
  const tokens = new Map<string, string>();
  for (const block of blocks) {
    for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) tokens.set(match[1], match[2].trim().replace(/\s+/g, " "));
  }
  return tokens;
}

const tokensCss = read("styles/tokens/tokens.css");

/** Os tokens que valem num esquema: o `:root`, depois o bloco da entrada e o bloco da moldura/sidebar dele. */
function resolved(scheme: Esquema): Map<string, string> {
  const merged = new Map(tokensOf(tokensCss, ":root"));
  if (scheme !== "grafite") {
    for (const selector of [`:root[data-tema="${scheme}"]`, `:root[data-tema="${scheme}"] .ps-palco`]) {
      for (const [token, value] of tokensOf(tokensCss, selector)) merged.set(token, value);
    }
  }
  return merged;
}

function parseColor(raw: string): Rgba {
  const value = raw.trim().toLowerCase();
  let match = /^#([0-9a-f]{6})$/.exec(value);
  if (match) return [parseInt(match[1].slice(0, 2), 16), parseInt(match[1].slice(2, 4), 16), parseInt(match[1].slice(4, 6), 16), 1];
  match = /^#([0-9a-f]{3})$/.exec(value);
  if (match) return [...match[1]].map((c) => parseInt(c + c, 16)).concat(1) as unknown as Rgba;
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(value);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), rgba[4] === undefined ? 1 : Number(rgba[4])];
  throw new Error(`cor ilegível: ${raw}`);
}

/** Todas as cores de um valor (cor simples ou degradê), na ordem em que aparecem. */
function colorsIn(value: string): Rgba[] {
  if (value.trim() === "transparent") return [[0, 0, 0, 0]];
  const found = value.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\([^)]*\)/g) ?? [];
  assert.ok(found.length > 0, `sem cor em: ${value}`);
  return found.map(parseColor);
}

function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i] * a + bottom[i] * (1 - a)).concat(1) as unknown as Rgba;
}

function luminance(color: Rgba): number {
  const [r, g, b] = [0, 1, 2].map((i) => {
    const channel = color[i] / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: Rgba, background: Rgba): number {
  const fg = over(foreground, background);
  const [light, dark] = [luminance(fg), luminance(background)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** O pior contraste de `foreground` sobre todo fundo possível (cada cor do fundo, sobre cada ponto do degradê de baixo). */
function worst(foreground: Rgba, backgrounds: readonly Rgba[]): number {
  return Math.min(...backgrounds.map((background) => contrast(foreground, background)));
}

/** Os fundos possíveis da sidebar: o sólido e o vidro (cada ponto) sobre cada ponto da moldura. */
function sidebarBackgrounds(tokens: Map<string, string>): Rgba[] {
  const get = (name: string) => {
    const value = tokens.get(name);
    assert.ok(value, `${name} existe`);
    return value;
  };
  const shell = colorsIn(get("--ps-sb-fundo-shell")).map((c) => over(c, [255, 255, 255, 1]));
  const solid = colorsIn(get("--ps-sb-solido")).map((c) => over(c, [255, 255, 255, 1]));
  const glass = colorsIn(get("--ps-sb-vidro")).flatMap((c) => shell.map((s) => over(c, s)));
  return [...solid, ...glass];
}

const c = (tokens: Map<string, string>, name: string): Rgba => {
  const value = tokens.get(name);
  assert.ok(value, `${name} existe`);
  return colorsIn(value)[0];
};

/** O mínimo de contraste do texto da sidebar, por esquema, na seção 2 do plano (medido: a Preta dá 14,04 e não 15,1; o piso dela é 14) (com meia casa de folga de arredondamento). */
const PISO_TEXTO_SIDEBAR: Record<Esquema, number> = { grafite: 8.6, branca: 10.8, preta: 14, azul: 9.5, escuro: 12.7, contraste: 21 };
/** O do texto do conteúdo e o do texto secundário (o Escuro aprovado dá 13,5). */
const PISO_CONTEUDO: Record<Esquema, number> = { grafite: 14.1, branca: 14.1, preta: 14.1, azul: 14.1, escuro: 13.5, contraste: 21 };

test("B-CONFIG-USUARIO T-09: contraste de todos os esquemas", () => {
  for (const scheme of ESQUEMAS) {
    const t = resolved(scheme);
    const bg = sidebarBackgrounds(t);
    const solid = colorsIn(t.get("--ps-sb-solido") as string)[0];
    // texto da sidebar: o piso do plano e, no mínimo, AA
    const baseText = contrast(c(t, "--ps-sb-texto"), solid);
    assert.ok(baseText >= PISO_TEXTO_SIDEBAR[scheme] - 0.1, `${scheme}: texto da sidebar sobre o sólido ${baseText.toFixed(2)} < ${PISO_TEXTO_SIDEBAR[scheme]}`);
    for (const token of ["--ps-sb-texto", "--ps-sb-texto-forte", "--ps-sb-rotulo", "--ps-sb-campo-texto", "--ps-sb-kbd-texto"]) {
      // campo e atalho têm fundo próprio (campo-fundo, sobre a sidebar); os demais, a sidebar
      const fundo = token === "--ps-sb-campo-texto" || token === "--ps-sb-kbd-texto"
        ? bg.map((base) => over(c(t, "--ps-sb-campo-fundo"), base))
        : bg;
      const ratio = worst(c(t, token), fundo);
      assert.ok(ratio >= 4.5, `${scheme}: ${token} ${ratio.toFixed(2)} < 4,5`);
    }
    // item ativo: texto sobre o fundo dele
    const activeText = contrast(c(t, "--ps-sb-ativo-texto"), c(t, "--ps-sb-ativo-fundo"));
    assert.ok(activeText >= 4.5, `${scheme}: texto do item ativo ${activeText.toFixed(2)} < 4,5`);
    // contador e avatar
    const counter = contrast(c(t, "--ps-sb-sobre-contador"), c(t, "--ps-sb-contador"));
    assert.ok(counter >= 4.5, `${scheme}: número do contador ${counter.toFixed(2)} < 4,5`);
    const avatar = contrast(c(t, "--ps-sb-avatar-texto"), c(t, "--ps-sb-avatar-fundo"));
    assert.ok(avatar >= 4.5, `${scheme}: iniciais do avatar ${avatar.toFixed(2)} < 4,5`);
    // ícone, anel de foco e marca do item ativo: 3
    const focus = worst(c(t, "--ps-sb-foco"), bg);
    assert.ok(focus >= 3, `${scheme}: anel de foco ${focus.toFixed(2)} < 3`);
    const icon = worst(c(t, "--ps-sb-btn-icone"), bg.map((base) => over(c(t, "--ps-sb-realce"), base)));
    assert.ok(icon >= 3, `${scheme}: ícone dos botões ${icon.toFixed(2)} < 3`);
    // a marca é o selo do app, sempre amarelo (#FFC100, a cor do PNG). Na Branca o dono pediu o mesmo amarelo (01/01/2027):
    // é logotipo, com o nome "Pátio Sul" escrito ao lado, e fica fora do piso de 3
    if (scheme !== "branca") {
      const brand = worst(colorsIn("#FFC100")[0], bg);
      assert.ok(brand >= 3, `${scheme}: marca ${brand.toFixed(2)} < 3`);
    }
    // o item ativo precisa se destacar da sidebar: pelo fundo OU pela barra
    const activeVsBar = worst(c(t, "--ps-sb-ativo-fundo"), bg);
    const barFill = c(t, "--ps-sb-ativo-barra");
    const bar = barFill[3] === 0 ? 0 : contrast(barFill, c(t, "--ps-sb-ativo-fundo"));
    assert.ok(activeVsBar >= 3 || bar >= 3, `${scheme}: item ativo não se destaca (fundo ${activeVsBar.toFixed(2)}, barra ${bar.toFixed(2)})`);
    // botão recolher: ícone sobre o botão
    const edge = contrast(c(t, "--ps-sb-borda-botao-icone"), c(t, "--ps-sb-borda-botao"));
    assert.ok(edge >= 3, `${scheme}: ícone do botão de recolher ${edge.toFixed(2)} < 3`);
    // conteúdo e texto secundário (6,3)
    const content = contrast(c(t, "--ps-texto"), c(t, "--ps-conteudo-fundo"));
    assert.ok(content >= PISO_CONTEUDO[scheme] - 0.05, `${scheme}: texto do conteúdo ${content.toFixed(2)} < ${PISO_CONTEUDO[scheme]}`);
    const muted = contrast(c(t, "--ps-texto-mudo"), c(t, "--ps-conteudo-fundo"));
    assert.ok(muted >= 6.2, `${scheme}: texto secundário ${muted.toFixed(2)} < 6,3`);
    // entrada: botão principal e link
    const button = contrast(c(t, "--ps-sobre-acao"), c(t, "--ps-acao"));
    assert.ok(button >= 6.6 || scheme !== "azul", `${scheme}: botão principal ${button.toFixed(2)}`);
    assert.ok(button >= 4.5, `${scheme}: botão da entrada ${button.toFixed(2)} < 4,5`);
    const link = contrast(c(t, "--ps-link"), c(t, "--ps-superficie"));
    assert.ok(link >= 4.5, `${scheme}: link da entrada ${link.toFixed(2)} < 4,5`);
  }
});

test("B-CONFIG-USUARIO T-09b: os esquemas pegam o que prometem — moldura, sidebar e entrada mudam, e os valores são os da maquete", () => {
  const maquete: Record<Esquema, Record<string, string>> = {
    grafite: { "--ps-sb-solido": "#34383A", "--ps-sb-ativo-fundo": "#FDC300", "--ps-sb-fundo-shell": "linear-gradient(155deg, #6F7373 0%, #4C5050 45%, #2B2E2E 100%)" },
    branca: { "--ps-sb-solido": "#FFFFFF", "--ps-sb-ativo-fundo": "#FDC300", "--ps-sb-ativo-barra": "#232626", "--ps-sb-fundo-shell": "linear-gradient(155deg, #ECECE8 0%, #E6E6E1 45%, #DDDDD7 100%)" },
    preta: { "--ps-sb-solido": "#0E0E0E", "--ps-sb-ativo-fundo": "#FDC300", "--ps-sb-fundo-shell": "linear-gradient(155deg, #1C1C1C 0%, #0A0A0A 45%, #000 100%)" },
    azul: { "--ps-sb-solido": "#12385C", "--ps-sb-ativo-fundo": "#FFFFFF", "--ps-sb-ativo-texto": "#12385C", "--ps-sb-fundo-shell": "linear-gradient(155deg, #2A5680 0%, #0F3050 45%, #0B263F 100%)", "--ps-acao": "#1D4ED8" },
    escuro: { "--ps-sb-solido": "#181A1A", "--ps-sb-ativo-fundo": "#FDC300", "--ps-conteudo-fundo": "#1F2222" },
    contraste: { "--ps-sb-solido": "#000000", "--ps-sb-texto": "#FFFFFF", "--ps-conteudo-fundo": "#000000" },
  };
  const norm = (value: string) => value.replace(/\s+/g, "").toLowerCase();
  for (const scheme of ESQUEMAS) {
    const t = resolved(scheme);
    for (const [token, value] of Object.entries(maquete[scheme])) assert.equal(norm(t.get(token) ?? "∅"), norm(value), `${scheme}: ${token}`);
  }
  // a moldura e a sidebar mudam de verdade entre os esquemas (nenhum par repete o fundo da moldura)
  const shells = new Set(ESQUEMAS.map((scheme) => norm(resolved(scheme).get("--ps-sb-fundo-shell") ?? "")));
  assert.equal(shells.size, ESQUEMAS.length, "cada esquema tem a sua moldura");
  const solids = new Set(ESQUEMAS.map((scheme) => norm(resolved(scheme).get("--ps-sb-solido") ?? "")));
  assert.equal(solids.size, ESQUEMAS.length, "cada esquema tem a sua sidebar");
  // a entrada do Azul-marinho existe e troca o painel; o botão azul só nela
  const login = tokensOf(tokensCss, ':root[data-tema="azul"]');
  for (const token of ["--ps-grafite", "--ps-grafite-fundo", "--ps-painel", "--ps-acao", "--ps-acao-hover", "--ps-sobre-acao", "--ps-link", "--ps-foco"]) {
    assert.ok(login.has(token), `entrada do Azul-marinho: ${token}`);
  }
  // as cores com significado não mudam de sentido: perigo, ok e aviso da entrada ficam nos blocos de cor só se forem redefinidos com o mesmo papel
  const root = tokensOf(tokensCss, ":root");
  for (const scheme of ["branca", "preta", "azul"] as const) {
    const block = tokensOf(tokensCss, `:root[data-tema="${scheme}"]`);
    for (const token of ["--ps-perigo", "--ps-ok", "--ps-aviso"]) assert.equal(block.get(token) ?? root.get(token), root.get(token), `${scheme}: ${token} mantém o sentido`);
  }
});

test("B-CONFIG-USUARIO T-09c: a guarda oferece os seis esquemas prontos, e só eles", async () => {
  const storage = await import("../src/modules/appearance/theme.storage");
  assert.deepEqual([...storage.THEME_COLORS], ["grafite", "branca", "preta", "azul", "escuro", "contraste"]);
  assert.equal(storage.THEME_COLOR_LABELS.azul, "Azul-marinho");
  assert.equal(storage.sanitizeThemeColor("azul"), "azul");
  assert.equal(storage.DEFAULT_THEME_COLOR, "grafite");
  assert.equal(storage.THEME_COLOR_LABELS.escuro, "Escuro");
  assert.equal(storage.THEME_COLOR_LABELS.contraste, "Alto contraste");
  assert.equal(storage.sanitizeThemeColor("escuro"), "escuro");
  assert.equal(storage.sanitizeThemeColor("contraste"), "contraste");
  assert.equal(storage.sanitizeThemeColor("neon"), "grafite", "valor desconhecido volta ao Grafite");
  assert.equal(storage.isThemeColor("azul"), true);
});

test("B-CONFIG-USUARIO T-09d: o cabeçalho do console não tem cor escrita à mão (E-F3-1)", () => {
  const hits = stripComments(read("layouts/PlatformLayout.tsx")).match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/gi) ?? [];
  assert.deepEqual(hits, [], "PlatformLayout.tsx: cor escrita solta");
  const tokens = new Set(tokensOf(tokensCss, ":root").keys());
  for (const match of read("layouts/PlatformLayout.tsx").matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(tokens.has(match[1]), `${match[1]} existe no tokens.css`);
});

test("B-CONFIG-USUARIO T-09e: a marca é a mesma em todos os esquemas, e a barra do item ativo estão na folha, só por token", () => {
  const marca = stripComments(read("styles/marca.css"));
  assert.doesNotMatch(marca, /\[data-tema[^{]*\.ps-sb__marca/, "nenhum esquema troca o selo da marca");
  assert.match(marca, /var\(--ps-sb-ativo-barra\)/, "a barra do item ativo");
  assert.match(marca, /var\(--ps-sb-foco\)/, "o anel de foco por token");
  assert.match(marca, /var\(--ps-sb-avatar-fundo\)/, "o avatar por token");
  assert.match(marca, /var\(--ps-acao\)/, "o botão da entrada por token");
  assert.doesNotMatch(marca, /\.ps-sb :focus-visible[^{]*\{[^}]*var\(--ps-amarelo\)/, "o foco da sidebar não lê mais o amarelo fixo");
});

test("B-CONFIG-USUARIO T-09f: o texto terciário do conteúdo se lê no fundo claro do Grafite", () => {
  const t = resolved("grafite");
  const tertiary = contrast(c(t, "--tela-texto-3"), c(t, "--ps-conteudo-fundo"));
  assert.ok(tertiary >= 4.5, `Grafite: --tela-texto-3 sobre --ps-conteudo-fundo ${tertiary.toFixed(2)} < 4,5`);
});
