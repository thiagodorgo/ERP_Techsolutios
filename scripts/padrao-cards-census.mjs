// B-PADRAO-TRAVA — censo das linhas de cards KPI (plano-B-PADRAO-TRAVA-a §3.4, erratas E-1 e E-2).
// A lista congelada de `tests/fixtures/padrao-cards-fora.json` SÓ diminui: chave nova reprova, chave que sumiu reprova.
// Lê o JSX pela árvore da API do TypeScript (comentário nunca acusa). Checagens:
//   fora-da-linha / em-variavel — o card (KpiStatCard ou componente que o devolve) não está numa linha de cards;
//   forma          — texto `pat-kpi-row` fora de um className literal com exatamente um modificador (ou kpiRowClass);
//   estilo         — linha de cards com style fora de ESTILO_PERMITIDO, style em variável ou atributo espalhado;
//   classe-sem-regra — classe `pat-kpi…` usada sem seletor em app.css;
//   css-vizinho / css-colunas — regra de app.css que mexe na grade fora do bloco, ou colunas efetivas (>= 924 px) erradas.
// Limites declarados: os portadores são reconhecidos por NOME de componente; card passado por prop ou criado sem JSX
// não é rastreado; CSS que alcança o card sem citar a família só a medição real pega (scripts/padrao-cards-medir.mjs).
// Uso: node scripts/padrao-cards-census.mjs --listar | --write [--root <raiz>]
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = "frontend/src";
const CSS = "frontend/src/styles/app.css";
const BIBLIOTECA = "frontend/src/components/patterns/kpiRow.ts";
const FIXTURE = "tests/fixtures/padrao-cards-fora.json";
// Pisos anti-vacuidade.
export const PISO_LINHAS = 30;
export const PISO_PONTOS = 60;

export const ESTILO_PERMITIDO = ["margin", "marginTop", "marginBottom"];
export const PROPRIEDADES_DE_GRADE = [
  "display", "grid", "grid-template", "grid-template-columns", "grid-auto-columns", "grid-auto-flow", "grid-column",
  "flex", "flex-basis", "flex-grow", "flex-shrink", "width", "min-width", "max-width",
  "inline-size", "min-inline-size", "max-inline-size",
];
export const EXCECOES_CSS = [".financeiro-c > .pat-kpi-row--4"]; // aparência aprovada, texto fixado por smoke (§3.2)
const MODIFICADORES = ["2", "3", "4", "5", "6", "7", "auto"];
// Colunas efetivas de 924 px para cima (web): N -> [largura, colunas].
const TABELA = {
  2: (w) => 2,
  3: (w) => 3,
  4: (w) => 4,
  5: (w) => (w > 1180 ? 5 : 3),
  6: (w) => (w > 1180 ? 6 : 3),
  7: (w) => (w > 1240 ? 7 : 4),
};
const LARGURAS = [924, 1180, 1181, 1240, 1241, 1440];

const FAMILIA = /(?<![\w-])pat-kpi-row(?![\w])(?!-[a-z0-9])/i;

export function mensagemDeConserto(chave) {
  if (chave.includes("#css-")) return "a grade da linha de cards é decidida só pelo bloco canônico de app.css";
  if (chave.includes("#forma:")) return 'use className="pat-kpi-row pat-kpi-row--N" (literal) ou kpiRowClass(n)';
  if (chave.includes("#estilo:")) return "no style da linha de cards só margin, marginTop e marginBottom";
  if (chave.includes("#classe-sem-regra:")) return "a classe não tem regra em app.css";
  return 'ponha o card dentro de uma linha pat-kpi-row';
}

export function listarFontes(raiz, relativo = SRC) {
  const saida = [];
  for (const nome of readdirSync(path.join(raiz, relativo))) {
    const rel = `${relativo}/${nome}`;
    if (statSync(path.join(raiz, rel)).isDirectory()) saida.push(...listarFontes(raiz, rel));
    else if (/\.(tsx|ts)$/.test(nome)) saida.push(rel);
  }
  return saida.sort();
}

const criarFonte = (arquivo, texto) => ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function percorrer(no, visitar) {
  visitar(no);
  ts.forEachChild(no, (filho) => percorrer(filho, visitar));
}

const curto = (texto) => texto.replace(/\s+/g, " ").trim().slice(0, 90);
const abertura = (no) => (ts.isJsxElement(no) ? no.openingElement : no);
const ehElemento = (no) => ts.isJsxElement(no) || ts.isJsxSelfClosingElement(no);
const tagDe = (no) => abertura(no).tagName.getText();
const ehMinuscula = (tag) => /^[a-z]/.test(tag);
const atributo = (no, nome) => abertura(no).attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === nome);

// Valor do className: texto do atributo, sem aspas/chaves.
function classeDe(no) {
  const init = atributo(no, "className")?.initializer;
  if (!init) return "";
  if (ts.isStringLiteral(init)) return init.text;
  const expr = init.expression;
  if (!expr) return "";
  return ts.isStringLiteralLike(expr) ? expr.text : expr.getText();
}

function citaFamilia(no) {
  const classe = classeDe(no);
  return FAMILIA.test(classe) || /pat-kpi-row--/.test(classe) || /\bkpiRowClass\s*\(/.test(classe);
}

function filhosUteis(no) {
  return no.children.filter((f) => (ts.isJsxText(f) ? f.text.trim() !== "" : !(ts.isJsxExpression(f) && !f.expression)));
}

// Invólucro: etiqueta minúscula com exatamente 1 filho JSX e que não é linha de cards.
const ehInvolucro = (no) => ts.isJsxElement(no) && ehMinuscula(tagDe(no)) && !citaFamilia(no) && filhosUteis(no).length === 1;

function raizes(expr) {
  if (!expr) return [];
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr)) return raizes(expr.expression);
  if (ts.isConditionalExpression(expr)) return [...raizes(expr.whenTrue), ...raizes(expr.whenFalse)];
  if (ts.isBinaryExpression(expr)) return raizes(expr.right);
  if (ts.isJsxExpression(expr)) return raizes(expr.expression);
  if (ts.isJsxFragment(expr)) {
    const filhos = filhosUteis(expr);
    return filhos.length === 1 ? raizes(filhos[0]) : [];
  }
  if (ehElemento(expr)) return ehInvolucro(expr) ? raizes(filhosUteis(expr)[0]) : [expr];
  return [];
}

// Componente nomeado (inicial maiúscula) que um nó declara: { nome, corpo } ou null.
function componente(no) {
  if (ts.isFunctionDeclaration(no) && no.name && /^[A-Z]/.test(no.name.text)) return { nome: no.name.text, fn: no };
  if (ts.isVariableDeclaration(no) && ts.isIdentifier(no.name) && /^[A-Z]/.test(no.name.text) && no.initializer
    && (ts.isArrowFunction(no.initializer) || ts.isFunctionExpression(no.initializer))) {
    return { nome: no.name.text, fn: no.initializer };
  }
  return null;
}

function retornos(fn) {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const saida = [];
  const visitar = (no) => {
    if (ts.isFunctionLike(no)) return;
    if (ts.isReturnStatement(no) && no.expression) saida.push(no.expression);
    ts.forEachChild(no, visitar);
  };
  ts.forEachChild(fn.body, visitar);
  return saida;
}

function apelidos(fonte, portadores) {
  const locais = new Set(portadores);
  percorrer(fonte, (no) => {
    if (ts.isImportSpecifier(no) && no.propertyName && portadores.has(no.propertyName.text)) locais.add(no.name.text);
  });
  return locais;
}

// Componentes que devolvem um card, até estabilizar (ponto fixo por nome).
export function portadoresDe(fontes) {
  const portadores = new Set(["KpiStatCard"]);
  const componentes = [];
  for (const fonte of fontes) {
    percorrer(fonte, (no) => {
      const c = componente(no);
      if (c) componentes.push({ ...c, fonte });
    });
  }
  for (let mudou = true; mudou;) {
    mudou = false;
    for (const { nome, fn, fonte } of componentes) {
      if (portadores.has(nome)) continue;
      const locais = apelidos(fonte, portadores);
      if (retornos(fn).some((r) => raizes(r).some((e) => locais.has(tagDe(e))))) {
        portadores.add(nome);
        mudou = true;
      }
    }
  }
  return portadores;
}

// Ancestralidade de um ponto de card: null quando está numa linha; senão o sufixo da chave.
function foraDaLinha(ponto, portadores) {
  const tag = tagDe(ponto);
  let filho = ponto;
  for (let no = ponto.parent; no && !ts.isSourceFile(no); filho = no, no = no.parent) {
    if (ts.isJsxElement(no) && filho !== no.openingElement && ehMinuscula(tagDe(no))) {
      if (citaFamilia(no)) return null;
      if (!ehInvolucro(no)) return `fora-da-linha:${tag}@${curto(classeDe(no)) || "(sem classe)"}`;
    }
    const c = componente(no);
    if (c) return portadores.has(c.nome) ? null : `fora-da-linha:${tag}@(componente ${c.nome})`;
    if (ts.isFunctionDeclaration(no) && no.name) return `em-variavel:${no.name.text}`;
    if (ts.isVariableDeclaration(no)) return `em-variavel:${no.name.getText()}`;
  }
  return `fora-da-linha:${tag}@(solto)`;
}

function formaLiteral(classe) {
  const palavras = classe.split(/\s+/).filter(Boolean);
  const mods = palavras.filter((p) => p.startsWith("pat-kpi-row--"));
  return palavras.includes("pat-kpi-row") && mods.length === 1 && MODIFICADORES.includes(mods[0].slice("pat-kpi-row--".length));
}

const ehTexto = (no) => ts.isStringLiteralLike(no) || ts.isTemplateHead(no) || ts.isTemplateMiddle(no) || ts.isTemplateTail(no) || ts.isJsxText(no);

// O nó de texto é o valor inteiro de um className (`className="…"` ou `className={"…"}`)?
function ehValorDeClassName(no) {
  const pai = ts.isJsxExpression(no.parent) ? no.parent.parent : no.parent;
  return ts.isJsxAttribute(pai) && pai.name.getText() === "className";
}

function problemaDeEstilo(no) {
  if (abertura(no).attributes.properties.some((a) => ts.isJsxSpreadAttribute(a))) return "atributo espalhado";
  const init = atributo(no, "style")?.initializer;
  if (!init) return null;
  const expr = ts.isJsxExpression(init) ? init.expression : null;
  if (!expr || !ts.isObjectLiteralExpression(expr)) return curto(init.getText());
  const ruim = expr.properties.filter((p) => !(p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
    && ESTILO_PERMITIDO.includes(p.name.text)));
  return ruim.length ? curto(ruim.map((p) => p.name?.getText() ?? p.getText()).join(", ")) : null;
}

// Achados de um `.tsx`/`.ts` já lido. Devolve [{ linha, sufixo }].
export function achadosDaFonte(fonte, portadores, { classesCss = null } = {}) {
  const achados = [];
  let pontos = 0;
  const anotar = (no, sufixo) => achados.push({ linha: fonte.getLineAndCharacterOfPosition(no.getStart(fonte)).line + 1, sufixo });
  const locais = apelidos(fonte, portadores);
  const biblioteca = fonte.fileName.endsWith(BIBLIOTECA);
  percorrer(fonte, (no) => {
    if (ehElemento(no)) {
      if (locais.has(tagDe(no))) {
        pontos += 1;
        const sufixo = foraDaLinha(no, portadores);
        if (sufixo) anotar(no, sufixo);
      }
      if (citaFamilia(no)) {
        const estilo = problemaDeEstilo(no);
        if (estilo) anotar(no, `estilo:${estilo}`);
      }
    }
    if (!ehTexto(no) || ts.isImportDeclaration(no.parent)) return;
    if (!biblioteca && (FAMILIA.test(no.text) || /pat-kpi-row--/.test(no.text))) {
      if (!(ehValorDeClassName(no) && formaLiteral(no.text))) anotar(no, `forma:${curto(no.text)}`);
    }
    if (classesCss) {
      for (const palavra of no.text.split(/\s+/)) {
        if (/^pat-kpi[\w-]*[A-Za-z0-9]$/.test(palavra) && !classesCss.has(palavra)) anotar(no, `classe-sem-regra:${palavra}`);
      }
    }
  });
  return { achados, pontos };
}

// Leitor de CSS: lista de { seletores, decls, midias } em ordem de arquivo.
export function regrasCss(css) {
  const texto = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const regras = [];
  const ler = (inicio, midias) => {
    let i = inicio;
    let prelude = "";
    while (i < texto.length) {
      const c = texto[i];
      if (c === "}") return i + 1;
      if (c === ";") { prelude = ""; i += 1; continue; }
      if (c !== "{") { prelude += c; i += 1; continue; }
      const cabeca = prelude.trim();
      prelude = "";
      if (/^@(media|supports|container|layer)\b/.test(cabeca)) { i = ler(i + 1, [...midias, cabeca]); continue; }
      let nivel = 1;
      let j = i + 1;
      for (; j < texto.length && nivel; j += 1) nivel += texto[j] === "{" ? 1 : texto[j] === "}" ? -1 : 0;
      if (!cabeca.startsWith("@")) {
        const decls = texto.slice(i + 1, j - 1).split(";").map((d) => d.split(":")).filter((d) => d.length > 1)
          .map(([p, ...v]) => [p.trim(), v.join(":").trim()]);
        regras.push({ seletores: cabeca.split(",").map((s) => s.replace(/\s+/g, " ").trim()), decls, midias });
      }
      i = j;
    }
    return i;
  };
  ler(0, []);
  return regras;
}

function midiaVale(midia, w) {
  let m = midia.match(/^@media \(\s*(min|max)-width:\s*(\d+)px\s*\)$/);
  if (m) return m[1] === "min" ? w >= Number(m[2]) : w <= Number(m[2]);
  m = midia.match(/^@media \(\s*width\s*<\s*(\d+)px\s*\)$/);
  if (m) return w < Number(m[1]);
  return false;
}

export function achadosCss(css) {
  const chaves = [];
  const regras = regrasCss(css);
  const canonico = /^\.pat-kpi-row(--(2|3|4|5|6|7|auto))?$/;
  for (const regra of regras) {
    for (const seletor of regra.seletores) {
      if (!/\.pat-kpi-row(?![\w]|-[a-z0-9])|\.pat-kpi-row--/.test(seletor)) continue;
      if (canonico.test(seletor) || EXCECOES_CSS.includes(seletor)) continue;
      const mexe = regra.decls.map(([p]) => p).filter((p) => PROPRIEDADES_DE_GRADE.includes(p) || p.startsWith("--pat-kpi-"));
      if (mexe.length) chaves.push(`css-vizinho:${seletor} {${mexe.join(",")}}${regra.midias.length ? ` ${regra.midias.join(" ")}` : ""}`);
    }
  }
  // Cascata das regras canônicas (mesma especificidade: vence a última do arquivo).
  for (const [n, esperado] of Object.entries(TABELA)) {
    const erradas = [];
    for (const w of LARGURAS) {
      let colunas = null;
      for (const regra of regras) {
        if (!regra.seletores.includes(`.pat-kpi-row--${n}`) || !regra.midias.every((m) => midiaVale(m, w))) continue;
        const valor = regra.decls.find(([p]) => p === "grid-template-columns")?.[1];
        if (valor !== undefined) colunas = Number(valor.match(/^repeat\((\d+),/)?.[1] ?? NaN);
      }
      if (colunas !== esperado(w)) erradas.push(`${w}px=${colunas}≠${esperado(w)}`);
    }
    if (erradas.length) chaves.push(`css-colunas:--${n} ${erradas.join(" ")}`);
  }
  return chaves;
}

// Varre a árvore e devolve `{ chaves, linhasComCards, pontos, portadores }`.
// Chave = "<arquivo>#<sufixo>" (sem número de linha); repetição no mesmo arquivo ganha " (2)", " (3)"…
export function varrerCards(raiz, fontes = listarFontes(raiz)) {
  const css = existsSync(path.join(raiz, CSS)) ? readFileSync(path.join(raiz, CSS), "utf8") : null;
  const classesCss = css === null ? new Set() : new Set([...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\.(pat-kpi[\w-]*)/g)].map((m) => m[1]));
  const arvores = fontes.map((f) => criarFonte(f.split(path.sep).join("/"), readFileSync(path.join(raiz, f), "utf8")));
  const portadores = portadoresDe(arvores);
  const chaves = [];
  const vistas = new Map();
  const somar = (chave) => {
    const n = (vistas.get(chave) ?? 0) + 1;
    vistas.set(chave, n);
    chaves.push(n === 1 ? chave : `${chave} (${n})`);
  };
  let linhasComCards = 0;
  let pontos = 0;
  for (const arvore of arvores) {
    linhasComCards += (arvore.text.match(/pat-kpi-row[\w-]*/g) ?? []).length;
    // Sem app.css (amostra de teste) as classes de card conhecidas são só as canônicas.
    const conhecidas = css === null ? new Set(["pat-kpi", "pat-kpi-row", ...MODIFICADORES.map((m) => `pat-kpi-row--${m}`)]) : classesCss;
    const resultado = achadosDaFonte(arvore, portadores, { classesCss: conhecidas });
    pontos += resultado.pontos;
    for (const { sufixo } of resultado.achados) somar(`${arvore.fileName}#${sufixo}`);
  }
  if (css !== null) for (const sufixo of achadosCss(css)) somar(`${CSS}#${sufixo}`);
  return { chaves: chaves.sort(), linhasComCards, pontos, portadores: [...portadores].sort() };
}

export function compararCards(congelado, atual) {
  const velhas = new Set(congelado.chaves ?? []);
  const novas = new Set(atual.chaves ?? []);
  return {
    novos: [...novas].filter((chave) => !velhas.has(chave)),
    mortos: [...velhas].filter((chave) => !novas.has(chave)),
  };
}

function raizPadrao() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

function main() {
  const argv = process.argv.slice(2);
  const raiz = argv.includes("--root") ? argv[argv.indexOf("--root") + 1] : raizPadrao();
  const atual = varrerCards(raiz);
  const resumo = `linhasComCards=${atual.linhasComCards} pontos=${atual.pontos} portadores=${atual.portadores.length} chaves=${atual.chaves.length}`;
  if (argv.includes("--listar")) {
    for (const chave of atual.chaves) console.log(`${chave} — ${mensagemDeConserto(chave)}`);
  }
  if (argv.includes("--write")) {
    const saida = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : path.join(raiz, FIXTURE);
    mkdirSync(path.dirname(saida), { recursive: true });
    writeFileSync(saida, `${JSON.stringify({ geradoPor: "scripts/padrao-cards-census.mjs", chaves: atual.chaves }, null, 2)}\n`);
    console.log(`[padrao-cards-census] gravou ${saida}`);
  }
  console.log(`[padrao-cards-census] ${resumo}`);
}

if (process.argv[1] && path.basename(process.argv[1]) === "padrao-cards-census.mjs") main();
