// B-PADRAO-TRAVA-a — censo da LINHA ÚNICA de cards (guarda G1–G6 + censo de linhas).
// Fonte canônica: plano-B-PADRAO-TRAVA-a.md (§3.1–§3.5 + ERRATAS). Zero dependência além de
// `typescript` (só para ler JSX pela árvore do compilador, nunca por regex de forma).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { listarFontes } from "./padrao-telas-census.mjs";

const ARQUIVO_CSS = "frontend/src/styles/app.css";
const ARQUIVO_KPI_ROW = "frontend/src/components/patterns/kpiRow.ts";
const PISO_PONTOS = 60;
const PORTADORES_INICIAL = "KpiStatCard";
const PISO_PORTADORES = ["IndicatorCard", "KpiBlock"];

// ---------------- §3.1 / §3.4 constantes ----------------
export const TETO_PX = 280;
// As quatro faixas do §3.1, por largura de janela: Infinity = nenhum @media ativo (monitor largo).
export const FAIXAS = [Infinity, 1180, 900, 560];
const autoFill = (min) => ({ autoFill: min });
// TABELA[N][i] = colunas efetivas do modificador N na faixa FAIXAS[i] (uma fonte só, usada no roteiro).
export const TABELA = {
  "2": [2, 2, 2, 2],
  "3": [3, 3, 3, 2],
  "4": [4, 4, 2, 2],
  "5": [5, 3, 3, 2],
  "6": [6, 3, 3, 2],
  auto: [autoFill(170), autoFill(170), autoFill(170), 2],
};
export const MODIFICADORES = ["2", "3", "4", "5", "6", "auto"];
export const CANONICOS = new Set(MODIFICADORES);
// Exceção única, intocada (motivo: texto fixado por finance-aparencia-c.smoke.test.tsx:268).
export const EXCECOES_CSS = [".financeiro-c > .pat-kpi-row--4"];
// E-2 G3: style de linha de cards só com estas chaves (objeto literal na etiqueta).
export const ESTILO_PERMITIDO = ["margin", "marginTop", "marginBottom"];
// E-2 G5(i): propriedades de grade que regra de seletor vizinho não pode declarar.
export const PROPRIEDADES_DE_GRADE = [
  "display", "grid", "grid-template", "grid-template-columns", "grid-auto-columns",
  "grid-auto-flow", "grid-column", "flex", "flex-basis", "flex-grow", "flex-shrink",
  "width", "min-width", "max-width", "inline-size", "min-inline-size", "max-inline-size",
];

// ---------------- utilidades de texto CSS/JSX ----------------
const semComentario = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "");
// Versão com as strings apagadas (mesmo comprimento) só para achar chaves sem quebrar em `{}` de string.
const semStrings = (t) => t.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, (s) => " ".repeat(s.length));

function fecharBloco(texto, abre) {
  let nivel = 1;
  for (let i = abre + 1; i < texto.length; i++) {
    if (texto[i] === "{") nivel++;
    else if (texto[i] === "}") { nivel--; if (nivel === 0) return i; }
  }
  return texto.length;
}

function splitSelectores(seletor) {
  const partes = [];
  let inicio = 0, prof = 0;
  for (let i = 0; i < seletor.length; i++) {
    const c = seletor[i];
    if (c === "(" || c === "[") prof++;
    else if (c === ")" || c === "]") prof--;
    else if (c === "," && prof === 0) { partes.push(seletor.slice(inicio, i).trim()); inicio = i + 1; }
  }
  partes.push(seletor.slice(inicio).trim());
  return partes.filter(Boolean);
}

const SELETOR_MAXW = /^@media\s*(?:screen\s+|only\s+screen\s+|screen\s+and\s+)?\(max-width:\s*(\d+)px\)\s*\{/i;

// ---------------- leitor de CSS (2 níveis: regra e @media) ----------------
export function lerRegrasCss(texto) {
  const limpo = semComentario(texto);
  const sani = semStrings(limpo);
  const regras = [];

  const varrer = (inicio, fim, emMedia, midiaMax) => {
    let i = inicio;
    while (i < fim) {
      while (i < fim && /\s/.test(sani[i])) i++;
      if (i >= fim) break;
      const resto = sani.slice(i, fim);
      const mMedia = resto.match(SELETOR_MAXW);
      if (mMedia) {
        const abre = i + mMedia[0].length - 1;
        const fecha = fecharBloco(sani, abre);
        varrer(abre + 1, fecha, true, parseInt(mMedia[1], 10));
        i = fecha + 1;
        continue;
      }
      if (resto.startsWith("@media")) {
        const abre = sani.indexOf("{", i);
        if (abre < 0 || abre >= fim) break;
        const fecha = fecharBloco(sani, abre);
        varrer(abre + 1, fecha, true, null); // mídia fora da forma max-width
        i = fecha + 1;
        continue;
      }
      if (sani[i] === "@") {
        const abre = sani.indexOf("{", i);
        if (abre < 0 || abre >= fim) break;
        const fecha = fecharBloco(sani, abre);
        varrer(abre + 1, fecha, emMedia, midiaMax); // @supports/@keyframes: herda o contexto
        i = fecha + 1;
        continue;
      }
      const abre = sani.indexOf("{", i);
      if (abre < 0 || abre >= fim) break;
      const fecha = fecharBloco(sani, abre);
      const seletor = limpo.slice(i, abre).trim();
      const corpo = limpo.slice(abre + 1, fecha);
      const declaracoes = [];
      for (const d of corpo.matchAll(/([a-zA-Z-][\w-]*)\s*:\s*([^;]+);/g)) declaracoes.push([d[1], d[2].trim()]);
      regras.push({ seletor, emMedia, midiaMax, declaracoes });
      i = fecha + 1;
    }
  };

  varrer(0, sani.length, false, null);
  return regras;
}

function declaracao(regra, prop) {
  let valor = null;
  for (const [p, v] of regra.declaracoes) if (p === prop) valor = v;
  return valor;
}

function gridDo(regra) {
  const v = declaracao(regra, "grid-template-columns");
  if (!v) return null;
  // O bloco canônico fixa `repeat(N, minmax(0, 1fr))` para --2..--6 (P-09 exige exatamente esse texto)
  // e `repeat(auto-fill, minmax(170px, 1fr))` para --auto. O mínimo do minmax pode ser "0" (sem unidade)
  // ou "170px": o grupo do mínimo aceita px opcional para casar os dois.
  const m = v.match(/repeat\(\s*(auto-fill|auto-fit|\d+)\s*,\s*minmax\(\s*(\d+)(?:px)?\s*,/);
  if (!m) return null;
  if (m[1] === "auto-fill" || m[1] === "auto-fit") return { autoFill: parseInt(m[2], 10) };
  return { cols: parseInt(m[1], 10) };
}

const EH_FAMILIA = /\.pat-kpi-row\b/;
function ehSeletorFamilia(sel) { return EH_FAMILIA.test(sel); }

function ehCanonico(sel) {
  if (sel === ".pat-kpi-row") return true;
  return /^\.pat-kpi-row--([2-6]|auto)$/.test(sel);
}

// Normaliza o que `colunasEfetivas` devolve (objeto {cols:N} ou {autoFill:N}) e o que a TABELA
// guarda (número puro de colunas para "2".."6"; 2 para "auto"@560) para uma forma comparável.
// Sem isto, `iguais({cols:2}, 2)` caía no `return false` e um bloco canônico acusaria `colunas`
// em toda faixa — falso positivo fail-closed. A TABELA guarda números porque o §3.5/T-09 usa
// `min(cards, TABELA[N][faixa])`, que exige número.
function normalizaColunas(x) {
  if (x && typeof x === "object") {
    if (typeof x.cols === "number") return { tipo: "cols", n: x.cols };
    if (typeof x.autoFill === "number") return { tipo: "autoFill", n: x.autoFill };
    return null;
  }
  if (typeof x === "number") return { tipo: "cols", n: x };
  return null;
}

function iguais(a, b) {
  const A = normalizaColunas(a);
  const B = normalizaColunas(b);
  if (!A || !B) return false;
  return A.tipo === B.tipo && A.n === B.n;
}

// Colunas efetivas do modificador `n` ("2".."6" | "auto") na largura `largura` (uma das FAIXAS).
// Última regra casada na ordem da fonte vence (cascata); largura Infinity = só a regra base.
export function colunasEfetivas(regras, n, largura) {
  const alvo = `.pat-kpi-row--${n}`;
  let efetivo = null;
  for (const r of regras) {
    if (!splitSelectores(r.seletor).includes(alvo)) continue;
    const g = gridDo(r);
    if (!g) continue;
    if (r.emMedia) {
      if (r.midiaMax !== null && r.midiaMax >= largura) efetivo = g;
    } else {
      efetivo = g;
    }
  }
  return efetivo;
}

// G5 (E-2): universo = toda regra cujo seletor CONTÉM a família. Confere (i) vizinho sem grade/var,
// (ii) par --pat-kpi-cols × repeat(), (iii) colunas efetivas == TABELA, (iv) base com --pat-kpi-max:280px
// + max-width da conta, (v) modificador usado com regra canônica, (vi) @media só na forma (max-width).
export function avaliarCss(texto, modificadoresUsados) {
  const regras = lerRegrasCss(texto);
  const achados = [];
  const usados = new Set(modificadoresUsados || []);
  const add = (chave, info) => achados.push({ tipo: "G5", arquivo: ARQUIVO_CSS, linha: 0, chave, info });

  let temBase = false;
  const excecoes = new Set(EXCECOES_CSS);

  for (const r of regras) {
    const sels = splitSelectores(r.seletor);
    const familia = sels.filter(ehSeletorFamilia);
    if (familia.length === 0) continue;

    for (const sel of sels) {
      if (!ehSeletorFamilia(sel)) continue;
      const canonico = ehCanonico(sel);
      const excecao = excecoes.has(sel);
      const vizinho = !canonico && !excecao;

      // (vi) mídia da família só na forma @media (max-width: Npx)
      if (r.emMedia && r.midiaMax === null) {
        add(`midia-fora-da-forma: ${sel}`, "regra da família dentro de @media que não é (max-width)");
      }

      // (i) vizinho não declara grade nem variável --pat-kpi-*
      if (vizinho) {
        for (const [p] of r.declaracoes) {
          if (PROPRIEDADES_DE_GRADE.includes(p)) {
            add(`vizinho-grade: ${sel} declara ${p}`, `seletor "${sel}" não é canônico nem exceção e declara propriedade de grade`);
          } else if (p.startsWith("--pat-kpi-")) {
            add(`vizinho-variavel: ${sel} declara ${p}`, `seletor "${sel}" declara variável da família fora do bloco canônico`);
          }
        }
      }

      // (ii) par --pat-kpi-cols × repeat() para canônicos --2..--6
      if (canonico) {
        const m = sel.match(/^\.pat-kpi-row--([2-6])$/);
        if (m) {
          const cols = declaracao(r, "--pat-kpi-cols");
          const g = gridDo(r);
          if (cols !== null && g && g.cols !== undefined && parseInt(cols, 10) !== g.cols) {
            add(`par-cols: ${sel} (${cols} != ${g.cols})`, "número de --pat-kpi-cols difere do repeat()");
          }
        }
        if (sel === ".pat-kpi-row") {
          temBase = true;
          const max = declaracao(r, "--pat-kpi-max");
          const mw = declaracao(r, "max-width");
          if (max !== "280px") add("base-sem-teto", `--pat-kpi-max esperado 280px, achado ${max}`);
          if (!mw || !mw.includes("calc(")) add("base-sem-conta", "max-width da base .pat-kpi-row não usa a conta do teto");
        }
      }
    }
  }

  if (!temBase) add("sem-regra-base", "não há regra canônica .pat-kpi-row no app.css");

  // (iii) colunas efetivas por faixa batem com a TABELA
  for (const n of MODIFICADORES) {
    for (let i = 0; i < FAIXAS.length; i++) {
      const efetivo = colunasEfetivas(regras, n, FAIXAS[i]);
      const esperado = TABELA[n][i];
      if (!iguais(efetivo, esperado)) {
        add(`colunas: --${n}@${FAIXAS[i]} vale ${JSON.stringify(efetivo)}, TABELA ${JSON.stringify(esperado)}`, "colunas efetivas divergem da TABELA do §3.1");
      }
    }
  }

  // (v) modificador usado no .tsx precisa de regra canônica
  for (const suffix of usados) {
    if (!CANONICOS.has(suffix)) {
      add(`modificador-nao-canonico: --${suffix}`, "modificador usado em .tsx fora da suíte canônica (2–6|auto)");
      continue;
    }
    const temRegra = regras.some((r) => splitSelectores(r.seletor).includes(`.pat-kpi-row--${suffix}`));
    if (!temRegra) add(`modificador-sem-regra: --${suffix}`, "modificador usado em .tsx sem regra canônica");
  }

  achados.sort((a, b) => (a.chave < b.chave ? -1 : 1));
  return achados;
}

// ---------------- leitura de árvore JSX ----------------
function criarFonte(arquivo, texto) {
  return ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function visitar(node, cb) {
  cb(node);
  ts.forEachChild(node, (c) => visitar(c, cb));
}

function linhaDo(fonte, node) {
  return fonte.getLineAndCharacterOfPosition(node.getStart()).line + 1;
}

const S = ts.SyntaxKind;
const ehCapitalizado = (s) => /^[A-Z]/.test(s);

function attrInitializer(attr) {
  const i = attr.initializer;
  return i && i.kind === S.JsxExpression ? i.expression : i;
}

function eKpiRowClass(expr) {
  return expr && expr.kind === S.CallExpression && expr.expression.kind === S.Identifier && expr.expression.text === "kpiRowClass";
}

// token `pat-kpi-row` exato (delimitado por espaço), não a subpalavra dentro de `pat-kpi-row--5`
function temBase(texto) {
  return texto.split(/\s+/).includes("pat-kpi-row");
}

// forma L: literal com a base e EXATAMENTE um modificador canônico (outras classes podem acompanhar)
function ehLinhaL(texto) {
  const tokens = texto.split(/\s+/).filter(Boolean);
  if (!tokens.includes("pat-kpi-row")) return false;
  const mods = tokens.filter((t) => /^pat-kpi-row--(?:[2-6]|auto)$/.test(t));
  return mods.length === 1;
}

// forma MOLD (resolução declarada, §A6): template `pat-kpi-row ${cond ? "--X" : "--Y"}`,
// cabeça `pat-kpi-row `, um ${} que é ConditionalExpression com dois StringLocale canônicos, cauda vazia.
function ehMold(tpl) {
  if (tpl.kind !== S.TemplateExpression) return false;
  if (tpl.head.text !== "pat-kpi-row ") return false;
  if (tpl.templateSpans.length !== 1) return false;
  const span = tpl.templateSpans[0];
  if (span.literal.text !== "") return false;
  const e = span.expression;
  if (e.kind !== S.ConditionalExpression) return false;
  const ehMod = (x) => x && x.kind === S.StringLiteral && /^pat-kpi-row--[2-6]$/.test(x.text);
  return ehMod(e.whenTrue) && ehMod(e.whenFalse);
}

// forma F: kpiRowClass(...) direto, OU template cujo texto fixo não tem a base e cujo único ${} é kpiRowClass(...)
function ehTemplateF(tpl) {
  if (tpl.kind !== S.TemplateExpression) return false;
  if (temBase(tpl.head.text)) return false;
  let chamadas = 0;
  for (const s of tpl.templateSpans) {
    if (eKpiRowClass(s.expression)) chamadas++;
    else if (/\bpat-kpi-row\b/.test(s.expression.getText())) return false;
  }
  return chamadas === 1;
}

// Classifica a expressão init de um className de linha de cards: "L" | "MOLD" | "F" | null
function classificarLinha(init) {
  if (!init) return null;
  if (eKpiRowClass(init)) return "F";
  if (init.kind === S.StringLiteral || init.kind === S.NoSubstitutionTemplateLiteral) {
    return ehLinhaL(init.text) ? "L" : null;
  }
  if (init.kind === S.TemplateExpression) {
    if (ehMold(init)) return "MOLD";
    if (ehTemplateF(init)) return "F";
    return null;
  }
  return null;
}

function achoClassNameAttr(node) {
  let p = node;
  while (p.parent && p.parent.kind === S.JsxExpression) p = p.parent;
  if (p.parent && p.parent.kind === S.JsxAttribute && p.parent.name && p.parent.name.text === "className") return p.parent;
  return null;
}

function ehTextoLDeClassName(node) {
  if (node.kind !== S.StringLiteral && node.kind !== S.NoSubstitutionTemplateLiteral) return false;
  const attr = achoClassNameAttr(node);
  if (!attr) return false;
  const init = attrInitializer(attr);
  return init === node && classificarLinha(init) === "L";
}

function ehHeadDeMold(node) {
  if (node.kind !== S.TemplateHead) return false;
  const tpl = node.parent;
  if (!tpl || tpl.kind !== S.TemplateExpression || tpl.head !== node) return false;
  const attr = achoClassNameAttr(tpl);
  if (!attr) return false;
  return classificarLinha(attrInitializer(attr)) === "MOLD";
}

function checarStyle(init) {
  if (!init) return null;
  if (init.kind !== S.ObjectLiteralExpression) return "nao-objeto-literal";
  for (const prop of init.properties) {
    if (prop.kind === S.SpreadAssignment) return "espalhamento";
    if (prop.kind === S.PropertyAssignment) {
      const nome = prop.name && (prop.name.text || (prop.name.kind === S.StringLiteral ? prop.name.text : null));
      if (!nome || !ESTILO_PERMITIDO.includes(nome)) return `chave-${nome || "?"}`;
    }
  }
  return null;
}

// ---------------- G1–G4 por arquivo ----------------
// G1: todo nó de texto do compilador contendo a base `pat-kpi-row` é className em forma L, ou cabeça de MOLD.
// G2: modificador montado (texto que termina em `pat-kpi-row--`).
export function avaliarFonte(caminho, texto) {
  const fonte = criarFonte(caminho, texto);
  const achados = [];
  const add = (tipo, node, info) => {
    achados.push({ tipo, arquivo: caminho, linha: linhaDo(fonte, node), chave: `${caminho}#L${linhaDo(fonte, node)}`, info });
  };

  // (A) varredura de nós de texto do compilador
  visitar(fonte, (node) => {
    let t = null;
    if (node.kind === S.StringLiteral || node.kind === S.NoSubstitutionTemplateLiteral) t = node.text;
    else if (node.kind === S.TemplateHead || node.kind === S.TemplateMiddle || node.kind === S.TemplateTail) t = node.text;
    if (t === null) return;

    if (/\bpat-kpi-row--$/.test(t)) {
      add("G2", node, "modificador montado (variável por ${} ou por +)");
      return;
    }
    if (!temBase(t)) return;
    if (ehTextoLDeClassName(node) || ehHeadDeMold(node)) return;
    add("G1", node, `palavra pat-kpi-row fora de forma L/MOLD válida (${JSON.stringify(t.trim())})`);
  });

  // (B) elementos JSX: colunas inline (G3)
  visitar(fonte, (node) => {
    if (node.kind !== S.JsxOpeningElement && node.kind !== S.JsxSelfClosingElement) return;
    const attrs = node.attributes.properties;
    const attrsClassName = attrs.filter((a) => a.kind === S.JsxAttribute && a.name && a.name.text === "className");
    for (const attr of attrsClassName) {
      const init = attrInitializer(attr);
      const classe = classificarLinha(init);
      if (classe !== "L" && classe !== "MOLD" && classe !== "F") continue;
      if (attrs.some((a) => a.kind === S.JsxSpreadAttribute)) {
        add("G3", node, "linha de cards com atributo espalhado {...}");
      }
      const estilo = attrs.find((a) => a.kind === S.JsxAttribute && a.name && a.name.text === "style");
      if (estilo) {
        const res = checarStyle(attrInitializer(estilo));
        if (res) add("G3", node, `style de linha de cards inválido: ${res}`);
      }
    }
  });

  return achados; // G1–G3
}

// G4: toda palavra de classe `pat-kpi…` usada no .tsx precisa de seletor `.pat-kpi…` correspondente no app.css.
export function avaliarG4(arquivo, texto, cssTexto) {
  const achados = [];
  const tokens = new Set();
  const semC = semComentario(texto);
  for (const m of semC.matchAll(/\bpat-kpi[a-zA-Z0-9_-]*/g)) tokens.add(m[0]);
  for (const tok of tokens) {
    const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp("\\." + esc + "(?![-a-zA-Z0-9])");
    if (!re.test(cssTexto)) {
      achados.push({ tipo: "G4", arquivo, linha: 0, chave: `${arquivo}#classe ${tok}`, info: `${tok} usado em className sem seletor .${tok}` });
    }
  }
  return achados;
}

// ---------------- G6 (listas congeladas) ----------------
function filhosJsxUntriviais(node) {
  if (!node.children) return [];
  return node.children.filter((c) => !(c.kind === S.JsxText && c.getText().trim() === ""));
}

function tagDoJsx(node) {
  if (node.kind === S.JsxSelfClosingElement) return node.tagName;
  if (node.openingElement) return node.openingElement.tagName;
  return null;
}
function attrsDoJsx(node) {
  const a = node.kind === S.JsxSelfClosingElement ? node.attributes : (node.openingElement ? node.openingElement.attributes : null);
  return a && a.properties ? a.properties : [];
}

function nomeJsx(node) {
  const tag = tagDoJsx(node);
  if (!tag || tag.kind !== S.Identifier) return null;
  const nome = tag.text;
  if (ehCapitalizado(nome)) return nome;
  // minúscula: só é invólucro quando tem exatamente 1 filho JSX e o className não tem a família
  if (node.kind !== S.JsxElement) return null;
  const filhos = filhosJsxUntriviais(node);
  if (filhos.length !== 1) return null;
  const unico = filhos[0];
  if (unico.kind !== S.JsxElement && unico.kind !== S.JsxSelfClosingElement) return null;
  const attrs = attrsDoJsx(node);
  const cl = attrs.find((a) => a.kind === S.JsxAttribute && a.name && a.name.text === "className");
  if (cl && clsTemFamilia(cl.getText())) return null; // não é invólucro: é a própria linha
  return nomeJsx(unico);
}

function clsTemFamilia(texto) {
  return /\bpat-kpi-row\b/.test(texto);
}

function desembrulhar(expr) {
  if (!expr) return null;
  const k = expr.kind;
  if (k === S.ParenthesizedExpression || k === S.AsExpression || k === S.TypeAssertionExpression || k === S.NonNullExpression) return desembrulhar(expr.expression);
  if (k === S.JsxExpression) return desembrulhar(expr.expression);
  if (k === S.ConditionalExpression) return desembrulhar(expr.whenTrue) || desembrulhar(expr.whenFalse);
  if (k === S.BinaryExpression) return desembrulhar(expr.right) || desembrulhar(expr.left);
  if (k === S.JsxElement || k === S.JsxSelfClosingElement) return nomeJsx(expr);
  if (k === S.JsxFragment) {
    const filhos = filhosJsxUntriviais(expr);
    if (filhos.length === 1 && (filhos[0].kind === S.JsxElement || filhos[0].kind === S.JsxSelfClosingElement)) return nomeJsx(filhos[0]);
    return null;
  }
  return null;
}

function expressaoDeRetorno(decl) {
  if (decl.body && decl.body.kind === S.Block) {
    for (const st of decl.body.statements) {
      if (st.kind === S.ReturnStatement && st.expression) return st.expression;
    }
    return null;
  }
  return decl.body || null;
}

function coletarComponentes(fontes) {
  const comps = [];
  for (const f of fontes) {
    if (!/\.tsx?$/.test(f.arquivo)) continue;
    const fonte = criarFonte(f.arquivo, f.texto);
    visitar(fonte, (node) => {
      if (node.kind === S.FunctionDeclaration && node.name && ehCapitalizado(node.name.text)) {
        const ret = expressaoDeRetorno(node);
        if (ret) comps.push({ nome: node.name.text, ret });
      } else if (node.kind === S.VariableDeclaration && node.name.kind === S.Identifier && ehCapitalizado(node.name.text)) {
        const ini = node.initializer;
        if (ini && (ini.kind === S.ArrowFunction || ini.kind === S.FunctionExpression)) {
          const ret = expressaoDeRetorno(ini);
          if (ret) comps.push({ nome: node.name.text, ret });
        }
      }
    });
  }
  return comps;
}

// Ponto fixo: componente cujo JSX de retorno desembrulha para um nome já portador vira portador.
export function calcularPortadores(fontes) {
  const portadores = new Set([PORTADORES_INICIAL]);
  const comps = coletarComponentes(fontes);
  let mudou = true;
  while (mudou) {
    mudou = false;
    for (const c of comps) {
      if (portadores.has(c.nome)) continue;
      const ret = desembrulhar(c.ret);
      if (ret && portadores.has(ret)) { portadores.add(c.nome); mudou = true; }
    }
  }
  return [...portadores].sort();
}

function attrsDoEl(el) {
  return attrsDoJsx(el);
}

function classNameDeJsx(el) {
  const cl = attrsDoEl(el).find((a) => a.kind === S.JsxAttribute && a.name && a.name.text === "className");
  return cl ? attrInitializer(cl) : null;
}

function ehInvolucro(el) {
  if (el.kind !== S.JsxElement) return false;
  const tag = tagDoJsx(el);
  if (!tag || tag.kind !== S.Identifier || ehCapitalizado(tag.text)) return false;
  const filhos = filhosJsxUntriviais(el);
  if (filhos.length !== 1) return false;
  const unico = filhos[0];
  if (unico.kind !== S.JsxElement && unico.kind !== S.JsxSelfClosingElement) return false;
  const cl = classNameDeJsx(el);
  if (cl && clsTemFamilia(cl.getText())) return false;
  return true;
}

// Sobe do ponto até a primeira etiqueta minúscula não-invólucro (o pai) ou até uma fronteira nomeada.
function subirPonto(node, portadores) {
  let cur = node.parent;
  while (cur) {
    const k = cur.kind;
    if (k === S.JsxElement || k === S.JsxSelfClosingElement) {
      const tag = tagDoJsx(cur);
      if (tag && tag.kind === S.Identifier) {
        const nome = tag.text;
        if (ehCapitalizado(nome)) {
          return portadores.has(nome) ? { ok: true } : { achado: "limite-componente", nome };
        }
        if (ehInvolucro(cur)) { cur = cur.parent; continue; }
        const cl = classNameDeJsx(cur);
        const cls = cl && (cl.kind === S.StringLiteral || cl.kind === S.NoSubstitutionTemplateLiteral) ? cl.text : null;
        const valida = cl ? ["L", "MOLD", "F"].includes(classificarLinha(cl)) : false;
        return valida ? { ok: true } : { achado: "fora-da-linha", pai: cls || "(sem classe)" };
      }
      cur = cur.parent;
      continue;
    }
    if (k === S.VariableDeclaration) {
      const nome = cur.name && cur.name.kind === S.Identifier ? cur.name.text : null;
      if (nome && ehCapitalizado(nome)) return portadores.has(nome) ? { ok: true } : { achado: "limite-componente", nome };
      return { achado: "em-variavel", nome: nome || "(destruturada)" };
    }
    if (k === S.FunctionDeclaration || k === S.FunctionExpression || k === S.ArrowFunction) {
      const nome = cur.name ? cur.name.text : null;
      const pai = cur.parent;
      const ehDeclVar = pai && pai.kind === S.VariableDeclaration;
      if (nome) return portadores.has(nome) ? { ok: true } : { achado: "limite-componente", nome };
      if (ehDeclVar) { cur = pai; continue; } // sobe até a VariableDeclaration (fronteira nomeada)
      cur = pai; // callbacks anônimos de map/IIFE são atravessados
      continue;
    }
    cur = cur.parent;
  }
  return { achado: "sem-pai" };
}

export function avaliarCards(fontes) {
  const portadores = new Set(calcularPortadores(fontes));
  const achados = [];
  let pontos = 0;
  for (const f of fontes) {
    if (!/\.tsx?$/.test(f.arquivo)) continue;
    const fonte = criarFonte(f.arquivo, f.texto);
    visitar(fonte, (node) => {
      if (node.kind !== S.JsxElement && node.kind !== S.JsxSelfClosingElement) return;
      const tag = tagDoJsx(node);
      if (!tag || tag.kind !== S.Identifier) return;
      const nome = tag.text;
      if (!portadores.has(nome)) return;
      pontos++;
      const res = subirPonto(node, portadores);
      if (res.ok) return;
      if (res.achado === "fora-da-linha") {
        achados.push({ tipo: "G6", arquivo: f.arquivo, linha: linhaDo(fonte, node), chave: `${f.arquivo}#${nome}@${res.pai}`, info: "card fora de linha de cards" });
      } else if (res.achado === "em-variavel") {
        achados.push({ tipo: "G6", arquivo: f.arquivo, linha: linhaDo(fonte, node), chave: `${f.arquivo}#${res.nome}`, info: "card guardado em variável comum" });
      }
    });
  }
  achados.sort((a, b) => (a.chave < b.chave ? -1 : 1));
  return { pontos, portadores: [...portadores], achados };
}

// ---------------- varredura geral ----------------
function lerArquivo(raiz, rel) { return readFileSync(path.join(raiz, rel), "utf8"); }

export function varrer(raiz) {
  const arquivosRel = listarFontes(raiz);
  const fontes = arquivosRel
    .filter((a) => /\.(tsx?|css)$/.test(a))
    .map((a) => ({ arquivo: a.replace(/\\/g, "/"), texto: lerArquivo(raiz, a) }));

  const cssTexto = lerArquivo(raiz, ARQUIVO_CSS);
  const modificadoresUsados = new Set();
  for (const f of fontes) {
    if (!/\.tsx?$/.test(f.arquivo)) continue;
    if (f.arquivo === ARQUIVO_KPI_ROW) continue;
    for (const m of semComentario(f.texto).matchAll(/pat-kpi-row--[a-zA-Z0-9_-]+/g)) {
      modificadoresUsados.add(m[0].slice("pat-kpi-row--".length));
    }
  }

  const achados = [];
  const fontesTs = fontes.filter((f) => /\.tsx?$/.test(f.arquivo) && f.arquivo !== ARQUIVO_KPI_ROW);
  for (const f of fontesTs) {
    achados.push(...avaliarFonte(f.arquivo, f.texto));
    if (/\.tsx$/.test(f.arquivo)) achados.push(...avaliarG4(f.arquivo, f.texto, cssTexto));
  }
  achados.push(...avaliarCss(cssTexto, [...modificadoresUsados]));

  const cards = avaliarCards(fontesTs);
  achados.push(...cards.achados);
  return { pontos: cards.pontos, portadores: cards.portadores, achados };
}

// ---------------- lista congelada ----------------
export function compararCongelado(atual, congelado) {
  const chavesAtuais = new Set((atual.achados || []).filter((a) => a.tipo === "G6").map((a) => a.chave));
  const chavesCong = new Set(congelado && congelado.chaves ? congelado.chaves : []);
  const novos = [...chavesAtuais].filter((k) => !chavesCong.has(k)).sort();
  const mortos = [...chavesCong].filter((k) => !chavesAtuais.has(k)).sort();
  return { novos, mortos };
}

// ---------------- censo de linhas (E-4, T-10) ----------------
export function censoLinhas(fontes) {
  const linhas = [];
  for (const f of fontes) {
    if (!/\.tsx$/.test(f.arquivo)) continue;
    if (f.arquivo === ARQUIVO_KPI_ROW) continue;
    const fonte = criarFonte(f.arquivo, f.texto);
    visitar(fonte, (node) => {
      if (node.kind !== S.JsxOpeningElement && node.kind !== S.JsxSelfClosingElement) return;
      const attrs = node.attributes.properties.filter((a) => a.kind === S.JsxAttribute && a.name && a.name.text === "className");
      for (const attr of attrs) {
        const init = attrInitializer(attr);
        const c = classificarLinha(init);
        if (c !== "L" && c !== "MOLD" && c !== "F") continue;
        const el = node.kind === S.JsxSelfClosingElement ? node : node.parent;
        linhas.push({ arquivo: f.arquivo, linha: linhaDo(fonte, el), forma: c, fonte: el.getText(fonte) });
      }
    });
  }
  linhas.sort((a, b) => (a.arquivo === b.arquivo ? a.linha - b.linha : a.arquivo < b.arquivo ? -1 : 1));
  return { arquivos: new Set(linhas.map((l) => l.arquivo)).size, total: linhas.length, linhas };
}

// ---------------- CLI ----------------
function raizPadrao() {
  const dir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  return path.resolve(dir, "..");
}

function main() {
  const argv = process.argv.slice(2);
  const iRoot = argv.indexOf("--root");
  const raiz = iRoot >= 0 && argv[iRoot + 1] ? argv[iRoot + 1] : raizPadrao();

  const arquivosRel = listarFontes(raiz);
  const fontes = arquivosRel
    .filter((a) => /\.tsx?$/.test(a))
    .map((a) => ({ arquivo: a.replace(/\\/g, "/"), texto: lerArquivo(raiz, a) }));

  if (argv.includes("--linhas")) {
    const c = censoLinhas(fontes);
    console.log(`# censo de linhas: ${c.arquivos} arquivo(s), ${c.total} linha(s)`);
    for (const l of c.linhas) console.log(`${l.arquivo}#L${l.linha}  [${l.forma}]`);
    return;
  }

  const res = varrer(raiz);
  const agrupado = {};
  for (const a of res.achados) (agrupado[a.tipo] = agrupado[a.tipo] || []).push(a);

  if (argv.includes("--listar")) {
    console.log(`# pontos=${res.pontos} portadores=${res.portadores.length}`);
    for (const t of ["G1", "G2", "G3", "G4", "G5", "G6"]) {
      const lista = agrupado[t] || [];
      console.log(`\n## ${t} — ${lista.length} achado(s)`);
      for (const a of lista) console.log(`  ${a.chave} :: ${a.info}`);
    }
    return;
  }

  if (argv.includes("--write")) {
    const chaves = (agrupado.G6 || []).map((a) => a.chave).sort();
    const json = { geradoDe: "scripts/padrao-cards-census.mjs", pontos: res.pontos, chaves };
    const caminho = path.join(raiz, "tests", "fixtures", "padrao-cards-fora.json");
    mkdirSync(path.dirname(caminho), { recursive: true });
    writeFileSync(caminho, JSON.stringify(json, null, 2) + "\n");
    console.log(`# escrito ${caminho} com ${chaves.length} chave(s)`);
    return;
  }

  console.log(`# uso: node scripts/padrao-cards-census.mjs --listar | --write | --linhas  [--root <dir>]`);
  console.log(`# pontos=${res.pontos} portadores=${res.portadores.length} achados=${res.achados.length}`);
}

if (process.argv[1] && path.basename(process.argv[1]) === "padrao-cards-census.mjs") {
  main();
}