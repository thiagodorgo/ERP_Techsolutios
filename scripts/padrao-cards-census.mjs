// B-PADRAO-TRAVA — censo automático das linhas de cards KPI ("cards que se movem", plano-B-PADRAO-TRAVA-a).
// Regras (a lista congelada SÓ diminui: chave nova reprova, chave congelada que sumiu reprova):
//   R1 `montado`      — o modificador da linha é montado por template `pat-kpi-row--${…}`; o único ponto
//                       variável é `kpiRowClass(n)` da biblioteca (ou o modificador literal `pat-kpi-row--N`).
//   R2 `grade-inline` — uma linha `pat-kpi-row` declara a própria grade no `style` (gridTemplateColumns, grid,
//                       display, width, flex…). A grade é decidida SÓ pelo bloco canônico de `frontend/src/styles/app.css`.
// Uso: node scripts/padrao-cards-census.mjs --listar | --write [--root <raiz>]
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = "frontend/src";
const FIXTURE = "tests/fixtures/padrao-cards-fora.json";
// Piso anti-vacuidade: a varredura precisa enxergar pelo menos esta quantidade de linhas de cards no total.
export const PISO_LINHAS = 30;

// Mesmo conjunto usado pela guarda do bloco b para "grade": propriedade que move/redimensiona o card fora do app.css.
// Guardado normalizado (minúsculas, sem hífen) para casar a chave do objeto JSX (`gridTemplateColumns`) e a do CSS
// (`grid-template-columns`) com o mesmo teste.
export const PROPRIEDADES_DE_GRADE = [
  "display", "grid", "gridtemplate", "gridtemplatecolumns", "gridtemplaterows", "gridtemplateareas",
  "gridarea", "gridcolumn", "gridrow", "gridautocolumns", "gridautorows", "gridautoflow",
  "flex", "flexbasis", "flexgrow", "flexshrink",
  "width", "minwidth", "maxwidth", "inlinesize", "mininlinesize", "maxinlinesize",
];

export function mensagemDeConserto(regra) {
  if (regra === "montado") {
    return "o modificador da linha é fixo: use pat-kpi-row pat-kpi-row--N (literal) ou kpiRowClass(n) da biblioteca";
  }
  return "a grade vem só do app.css: tire gridTemplateColumns/grid/width do style e use o modificador canônico pat-kpi-row--N";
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

function criarFonte(arquivo, texto) {
  return ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function percorrer(no, visitar) {
  visitar(no);
  ts.forEachChild(no, (filho) => percorrer(filho, visitar));
}

function linhaDo(fonte, pos) {
  return fonte.getLineAndCharacterOfPosition(pos).line + 1;
}

// R1 — modificador montado fora da forma literal e da função da biblioteca. Lê template literais do
// compilador (nunca comentário), então um comentário que cita `pat-kpi-row--${…}` NÃO acusa.
export function achadosMontado(texto) {
  const fonte = criarFonte("T.tsx", texto);
  const linhas = new Set();
  const MONTADO = /pat-kpi-row--\s?\$\{/;
  percorrer(fonte, (no) => {
    if (ts.isTemplateExpression(no) && MONTADO.test(no.getText(fonte))) {
      linhas.add(linhaDo(fonte, no.getStart(fonte)));
    }
  });
  return [...linhas].sort((a, b) => a - b).map((linha) => ({ linha }));
}

// Conjunto de nomes de constantes de módulo cujo inicializador é um objeto literal que declara grade.
function constsDeGrade(arvore) {
  const nomes = new Set();
  for (const no of arvore.statements) {
    if (!ts.isVariableStatement(no) || !(no.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const decl of no.declarationList.declarations) {
      const valor = decl.initializer;
      if (!ts.isIdentifier(decl.name) || !valor || !ts.isObjectLiteralExpression(valor)) continue;
      if (objetoTemGrade(valor, nomes)) nomes.add(decl.name.text);
    }
  }
  return nomes;
}

function objetoTemGrade(objeto, consts) {
  for (const prop of objeto.properties) {
    const nome = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name))
      ? prop.name.text
      : (prop.name && ts.isComputedPropertyName(prop.name) && ts.isStringLiteralLike(prop.name.expression)
        ? prop.name.expression.text : "");
    if (nome && PROPRIEDADES_DE_GRADE.includes(nome.toLowerCase().replace(/-/g, ""))) return true;
    if (ts.isSpreadAssignment(prop)) {
      const expr = prop.expression;
      if (ts.isIdentifier(expr) && consts.has(expr.text)) return true;
    }
  }
  return false;
}

function temFamiliaNoClassName(elemento) {
  for (const attr of elemento.attributes.properties) {
    if (!ts.isJsxAttribute(attr) || attr.name.getText() !== "className") continue;
    const init = attr.initializer;
    if (!init) continue;
    const texto = init.getText();
    if (texto.includes("pat-kpi-row") || /kpiRowClass\s*\(/.test(texto)) return true;
  }
  return false;
}

// R2 — linha de cards com grade própria no `style`.
export function achadosGradeInline(arquivo, texto) {
  const fonte = criarFonte(arquivo, texto);
  const consts = constsDeGrade(fonte);
  const achados = [];
  percorrer(fonte, (no) => {
    if (!ts.isJsxOpeningElement(no) && !ts.isJsxSelfClosingElement(no)) return;
    if (!temFamiliaNoClassName(no)) return;
    for (const attr of no.attributes.properties) {
      if (!ts.isJsxAttribute(attr) || attr.name.getText() !== "style") continue;
      const init = attr.initializer;
      if (!init || !ts.isJsxExpression(init)) continue;
      let alvo = init.expression;
      while (alvo && (ts.isParenthesizedExpression(alvo) || ts.isAsExpression(alvo))) alvo = alvo.expression;
      if (!alvo) continue;
      if (ts.isObjectLiteralExpression(alvo)) {
        if (objetoTemGrade(alvo, consts)) {
          achados.push({ linha: linhaDo(fonte, no.getStart()), contexto: init.getText().slice(0, 120) });
        }
      } else if (ts.isIdentifier(alvo) && consts.has(alvo.text)) {
        achados.push({ linha: linhaDo(fonte, no.getStart()), contexto: `style={${alvo.text}}` });
      }
    }
  });
  return achados;
}

// Varre toda a árvore e devolve `{ chaves, linhasComCards }`. `chaves` = "<arquivo>:<linha> <regra>" em ordem.
export function varrerCards(raiz, fontes = listarFontes(raiz)) {
  const chaves = [];
  let linhasComCards = 0;
  for (const arquivo of fontes) {
    const texto = readFileSync(path.join(raiz, arquivo), "utf8");
    const normalizado = arquivo.split(path.sep).join("/");
    linhasComCards += (texto.match(/pat-kpi-row[\w-]*/g) ?? []).length;
    for (const { linha } of achadosMontado(texto)) chaves.push(`${normalizado}:${linha} montado`);
    for (const { linha } of achadosGradeInline(arquivo, texto)) chaves.push(`${normalizado}:${linha} grade-inline`);
  }
  return { chaves: [...new Set(chaves)].sort(), linhasComCards };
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
  const fontes = listarFontes(raiz);
  const atual = varrerCards(raiz, fontes);
  if (argv.includes("--listar")) {
    for (const chave of atual.chaves) {
      const [local, regra] = chave.split(" ");
      console.log(`${chave} — ${mensagemDeConserto(regra)}`);
    }
    console.log(`[padrao-cards-census] linhasComCards=${atual.linhasComCards} chaves=${atual.chaves.length}`);
    return;
  }
  if (argv.includes("--write")) {
    const saida = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : path.join(raiz, FIXTURE);
    mkdirSync(path.dirname(saida), { recursive: true });
    writeFileSync(saida, `${JSON.stringify({
      geradoPor: "scripts/padrao-cards-census.mjs",
      pisoLinhas: PISO_LINHAS,
      chaves: atual.chaves,
    }, null, 2)}\n`);
    console.log(`[padrao-cards-census] gravou ${saida}: linhasComCards=${atual.linhasComCards} chaves=${atual.chaves.length}`);
    return;
  }
  console.log(`[padrao-cards-census] ${JSON.stringify({ linhasComCards: atual.linhasComCards, chaves: atual.chaves.length })}`);
}

if (process.argv[1] && path.basename(process.argv[1]) === "padrao-cards-census.mjs") main();