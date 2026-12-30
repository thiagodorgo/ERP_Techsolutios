import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-CONFIGURACOES-USUARIO (F9) — o Escuro e o Alto contraste valem para o conteúdo das telas, não só para o menu.
//   1. todo token de cor do `:root` tem valor próprio nos dois esquemas, ou está na lista fechada dos que não trocam;
//   2. todo par texto + fundo escrito na mesma regra de estilo tem contraste de leitura nos dois esquemas;
//      (troca a lista congelada de 52 pares da F8: com todas as famílias trocando juntas, o que vale é medir o contraste)
//   3. as cores de situação só clareiam e ficam em 6,0 ou mais sobre o próprio fundo;
//   4. o papel não muda: o bloco vale só na tela, e a folha mostrada na tela volta às cores claras.

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const semComentario = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const TOKENS = semComentario(readFileSync(resolve(SRC, "styles/tokens/tokens.css"), "utf8"));
const ESCUROS = ["escuro", "contraste"] as const;

function bloco(seletor: string, css = TOKENS): Map<string, string> {
  const exato = seletor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tokens = new Map<string, string>();
  for (const [, corpo] of css.matchAll(new RegExp(`(?:^|(?<=[{}]))\\s*${exato}\\s*\\{([^}]*)\\}`, "g"))) {
    for (const [, nome, valor] of corpo.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) tokens.set(nome, valor.trim());
  }
  return tokens;
}

const RAIZ = bloco(":root");
const valores = (esquema: string) => new Map([...RAIZ, ...bloco(`:root[data-tema="${esquema}"]`), ...bloco(`:root[data-tema="${esquema}"] .ps-palco`)]);

type Rgb = readonly [number, number, number];
function rgb(valor: string | undefined): Rgb | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(valor ?? "")?.[1];
  return hex ? [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb : null;
}
const luz = (cor: Rgb) => {
  const [r, g, b] = cor.map((canal) => (canal / 255 <= 0.03928 ? canal / 255 / 12.92 : ((canal / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contraste = (a: Rgb, b: Rgb) => (Math.max(luz(a), luz(b)) + 0.05) / (Math.min(luz(a), luz(b)) + 0.05);

/** Os que não trocam, e por quê. Token novo de cor entra nos dois esquemas ou aqui, com motivo. */
const NAO_TROCAM: readonly (readonly [RegExp, string])[] = [
  [/^--impresso-/, "papel"],
  [/^--color-neutral-0$/, "papel"],
  [/^--ps-previa-/, "a prévia de cada esquema mostra o próprio esquema"],
  [/^--color-chart-/, "séries de gráfico: legíveis sobre o painel escuro"],
  [/^--surface-glass-navy-rgb$/, "vidro escuro sobre o mapa"],
  [/^--text-inverse$/, "letra clara sobre fundo escuro nos seis esquemas"],
  [/^--ps-(filete|amarelo|amarelo-hover|sobre-amarelo|painel-texto)$/, "marca"],
  [/^--ps-sb-(texto-forte|contador|sobre-contador|realce|realce-hover|btn-hover|campo-fundo|borda-botao|borda-botao-icone|borda-botao-sombra)$/, "o Grafite já é escuro na sidebar"],
  [/^--tela-entrada-/, "painel escuro da entrada antiga"],
  [/^--tela-sobre-cor-(fio|fundo|borda)$/, "véu claro sobre fundo escuro"],
  [/^--tela-sombra-3$/, "sombra preta"],
];
const eCor = (valor: string) => /#[0-9a-f]{3}|rgba?\(/i.test(valor) || /^\d+ \d+ \d+$/.test(valor);

test("F9: todo token de cor troca nos dois esquemas escuros ou está na lista dos que não trocam", () => {
  const cores = [...RAIZ].filter(([, valor]) => eCor(valor)).map(([nome]) => nome);
  assert.ok(cores.length > 250, `controle de vacuidade: ${cores.length} tokens de cor`);
  const escuro = new Set([...bloco(':root[data-tema="escuro"]').keys(), ...bloco(':root[data-tema="escuro"] .ps-palco').keys()]);
  const contrasteAlto = new Set([...bloco(':root[data-tema="contraste"]').keys(), ...bloco(':root[data-tema="contraste"] .ps-palco').keys()]);
  // O Escuro herda da Grafite a ação amarela e as letras claras da sidebar, que já servem a um fundo escuro.
  const herdados = /^--ps-(brasa|acao|acao-hover|sobre-acao|sb-(texto|rotulo|ativo-fundo|ativo-texto|foco|marca|avatar-fundo|avatar-texto|fio|btn-borda|btn-icone|campo-texto|campo-hover|kbd-borda|kbd-texto|traco|rolagem))$/;
  const fixo = (nome: string) => NAO_TROCAM.some(([regra]) => regra.test(nome));
  assert.deepEqual(cores.filter((nome) => !fixo(nome) && !escuro.has(nome) && !herdados.test(nome)), [], "sem valor no Escuro");
  assert.deepEqual(cores.filter((nome) => !fixo(nome) && !contrasteAlto.has(nome)), [], "sem valor no Alto contraste");
  for (const nome of [...escuro, ...contrasteAlto]) assert.ok(RAIZ.has(nome), `${nome} troca, mas não existe no :root`);
});

/** Todo par `color` + `background` escrito na mesma regra (folhas) ou no mesmo objeto de estilo (telas). */
function pares(): Map<string, string> {
  const achados = new Map<string, string>();
  const anota = (texto: string | undefined, fundo: string | undefined, onde: string) => {
    if (texto && fundo && !achados.has(`${texto} ${fundo}`)) achados.set(`${texto} ${fundo}`, onde);
  };
  for (const folha of ["app.css", "global.css", "marca.css"]) {
    for (const [, seletor, corpo] of semComentario(readFileSync(resolve(SRC, "styles", folha), "utf8")).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      anota(/(?:^|[;\s])color\s*:\s*var\((--[a-z0-9-]+)\)/.exec(corpo)?.[1], /(?:^|[;\s])background(?:-color)?\s*:\s*var\((--[a-z0-9-]+)\)/.exec(corpo)?.[1], `${folha} ${seletor.trim()}`);
    }
  }
  for (const arquivo of readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((nome) => /\.tsx?$/.test(nome))) {
    for (const [objeto] of readFileSync(resolve(SRC, arquivo), "utf8").matchAll(/\{[^{}]*\}/g)) {
      anota(/[{,\s](?:color|fg):\s*"var\((--[a-z0-9-]+)\)"/.exec(objeto)?.[1], /[{,\s](?:background|backgroundColor|bg):\s*"var\((--[a-z0-9-]+)\)"/.exec(objeto)?.[1], arquivo);
    }
  }
  return achados;
}

test("F9: texto e fundo da mesma peça se leem nos dois esquemas escuros", () => {
  const todos = pares();
  assert.ok(todos.size > 100, `controle de vacuidade: ${todos.size} pares`);
  for (const esquema of ESCUROS) {
    const tokens = valores(esquema);
    const ruins: string[] = [];
    for (const [par, onde] of todos) {
      const [texto, fundo] = par.split(" ");
      if (/^--impresso-|^--color-neutral-0$/.test(fundo)) continue; // papel
      if (texto === fundo) continue; // passo ainda não feito: o ícone fica escondido de propósito
      if (onde.endsWith(".users-matrix__cell--nenhum")) continue; // traço de "nenhum acesso", apagado de propósito também no claro
      const a = rgb(tokens.get(texto));
      const b = rgb(tokens.get(fundo));
      if (a && b && contraste(a, b) < 4.5) ruins.push(`${texto} sobre ${fundo} = ${contraste(a, b).toFixed(2)} (${onde})`);
    }
    assert.deepEqual(ruins, [], esquema);
  }
});

test("F9: todo texto se lê sobre toda superfície, e a situação fica em 6,0 ou mais sobre o próprio fundo", () => {
  const superficies = ["--surface-page", "--surface-shell", "--surface-panel", "--surface-panel-muted", "--surface-raised", "--tela-neutro-fundo", "--ps-superficie", "--ps-superficie-2", "--ps-conteudo-fundo"];
  const textos = ["--text-primary", "--text-strong", "--text-secondary", "--text-muted", "--tela-texto", "--tela-texto-2", "--tela-texto-3", "--tela-texto-4", "--tela-rotulo", "--ps-texto", "--ps-texto-mudo", "--ps-link", "--tela-acao"];
  const situacoes = [["info", "info-fundo"], ["ok", "ok-fundo"], ["aviso", "aviso-fundo"], ["perigo", "perigo-fundo"], ["roxo", "roxo-fundo"], ["violeta", "violeta-fundo"], ["ceu", "ceu-fundo"], ["ciano", "ciano-fundo"], ["sucesso", "sucesso-fundo"], ["laranja", "laranja-fundo"]];
  for (const esquema of ESCUROS) {
    const tokens = valores(esquema);
    const mede = (a: string, b: string) => contraste(rgb(tokens.get(a)) as Rgb, rgb(tokens.get(b)) as Rgb);
    for (const fundo of superficies) for (const texto of textos) assert.ok(mede(texto, fundo) >= 4.5, `${esquema}: ${texto} sobre ${fundo} ${mede(texto, fundo).toFixed(2)}`);
    for (const [cor, fundo] of situacoes) {
      assert.ok(mede(`--tela-${cor}`, `--tela-${fundo}`) >= 6, `${esquema}: ${cor} ${mede(`--tela-${cor}`, `--tela-${fundo}`).toFixed(2)}`);
      assert.ok(luz(rgb(tokens.get(`--tela-${cor}`)) as Rgb) > luz(rgb(RAIZ.get(`--tela-${cor}`)) as Rgb), `${esquema}: ${cor} só clareia`);
    }
    for (const nome of ["success", "warning", "danger", "info", "pending", "scheduled"]) assert.ok(mede(`--color-status-${nome}`, "--surface-panel") >= 6, `${esquema}: ${nome}`);
  }
});

test("F9: os valores aprovados do menu, do conteúdo e do destaque", () => {
  const escuro = valores("escuro");
  const alto = valores("contraste");
  assert.equal(escuro.get("--ps-sb-solido"), "#181A1A");
  assert.equal(escuro.get("--ps-conteudo-fundo"), "#1F2222");
  assert.equal(escuro.get("--ps-sb-ativo-fundo"), "#FDC300");
  for (const nome of ["--ps-sb-solido", "--ps-conteudo-fundo", "--surface-panel"]) assert.equal(alto.get(nome), "#000000", nome);
  for (const nome of ["--text-primary", "--ps-sb-texto", "--border-subtle", "--tela-fio", "--ps-fio"]) assert.equal(alto.get(nome), "#FFFFFF", nome);
});

test("F9: o papel não muda — os esquemas valem só na tela, e a folha mostrada na tela volta às cores claras", () => {
  const inicio = TOKENS.indexOf("@media screen {");
  assert.ok(inicio > 0);
  assert.doesNotMatch(TOKENS.slice(0, inicio), /data-tema="(escuro|contraste)"/, "nenhum valor escuro fora de @media screen");
  const folha = /:is\((\[data-exit-print-sheet\][^)]*)\)\s*\{([^}]*)\}/.exec(TOKENS.slice(inicio));
  assert.ok(folha, "a regra da folha existe");
  for (const alvo of ["[data-exit-print-sheet]", "[data-repair-term-sheet]", "[data-auction-term-sheet]", ".recibo-folha"]) assert.ok(folha[1].includes(alvo), alvo);
  const claros = [...folha[2].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)];
  assert.ok(claros.length >= 8);
  for (const [, nome, valor] of claros) assert.equal(valor.trim(), RAIZ.get(nome), `${nome} volta ao valor claro`);
  // o que as folhas de papel leem precisa estar entre os que voltam
  const nomes = new Set(claros.map(([, nome]) => nome));
  for (const arquivo of ["auction/components/AuctionTermPreviewDialog.tsx", "presentations/components/RepairTermPrint.tsx", "processes/components/documents/AutorizacaoTransporteDocument.tsx", "processes/components/documents/ExitDocumentPrint.tsx"]) {
    for (const [, nome] of readFileSync(resolve(SRC, "modules/patios", arquivo), "utf8").matchAll(/var\((--(?:text|color|surface|border)-[a-z0-9-]+)\)/g)) {
      if (/^--text-(xs|sm|md|lg|xl|title)$|^--color-neutral-0$/.test(nome)) continue;
      assert.ok(nomes.has(nome), `${arquivo} lê ${nome}, que ficaria escuro no papel`);
    }
  }
});
