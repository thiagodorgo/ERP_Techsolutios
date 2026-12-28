// B-PADRAO-00 — censo do padrão de telas (gerador da lista congelada + funções da catraca).
// Zero dependência (node:fs, node:path). Fonte canônica: Apêndice A (versão 2) do plano-B-PADRAO-00.
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const SRC = "frontend/src";
const ARQUIVOS_TOKEN = new Set(["frontend/src/styles/tokens/tokens.css", "frontend/src/styles/marca.css"]);
export const HEX_RE = /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;

export function normalizarHex(valor) {
  const minusculo = valor.toLowerCase();
  if (minusculo.length === 4) {
    const [, r, g, b] = minusculo;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return minusculo;
}

export function valoresHex(texto) {
  const valores = {};
  for (const bruto of texto.match(HEX_RE) ?? []) {
    const valor = normalizarHex(bruto);
    valores[valor] = (valores[valor] ?? 0) + 1;
  }
  return valores;
}

export function listarFontes(raiz, relativo = SRC) {
  const saida = [];
  for (const nome of readdirSync(path.join(raiz, relativo))) {
    const rel = `${relativo}/${nome}`;
    if (statSync(path.join(raiz, rel)).isDirectory()) saida.push(...listarFontes(raiz, rel));
    else if (/\.(tsx?|css)$/.test(nome)) saida.push(rel);
  }
  return saida.sort();
}

export function resolverImportacao(de, especificador, existentes) {
  const base = path.posix.normalize(`${path.posix.dirname(de)}/${especificador}`);
  for (const cand of [base, `${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`]) {
    if (existentes.has(cand)) return cand;
  }
  return null;
}

// O fecho segue os imports relativos DENTRO de frontend/src, menos a infraestrutura compartilhada
// (biblioteca, hooks, providers, shell, mocks, serviços e tipos globais, aparência): esses não são a tela.
export const DIRS_COMPARTILHADOS = [
  "frontend/src/brand/", "frontend/src/components/", "frontend/src/config/", "frontend/src/guards/",
  "frontend/src/hooks/", "frontend/src/layouts/", "frontend/src/lib/", "frontend/src/mocks/",
  "frontend/src/navigation/", "frontend/src/providers/", "frontend/src/services/", "frontend/src/styles/",
  "frontend/src/types/", "frontend/src/modules/appearance/",
];

export function fechoDaTela(pagina, existentes, ler) {
  const vistos = new Set([pagina]);
  const fila = [pagina];
  while (fila.length) {
    const atual = fila.shift();
    const texto = ler(atual);
    const especificadores = new Set();
    for (const m of texto.matchAll(/(?:import|export)\s+(?:[^'"]*?\sfrom\s+)?["'](\.[^"']+)["']/g)) especificadores.add(m[1]);
    for (const m of texto.matchAll(/import\(["'](\.[^"']+)["']\)/g)) especificadores.add(m[1]);
    for (const esp of especificadores) {
      const alvo = resolverImportacao(atual, esp, existentes);
      if (alvo && alvo.startsWith("frontend/src/") && !DIRS_COMPARTILHADOS.some((d) => alvo.startsWith(d)) && !vistos.has(alvo)) {
        vistos.add(alvo);
        fila.push(alvo);
      }
    }
  }
  return [...vistos].sort();
}

export const CHECAGENS = [
  ["header-ausente", (t) => !/<PageHeader\b/.test(t)],
  ["header-proprio", (t) => /className="page-heading/.test(t)],
  ["header-copiado", (t) => /pat-page-header__/.test(t)],
  ["acoes-na-linha", (t) => /key:\s*"actions"|header:\s*"(Ações|AÇÕES)"/.test(t)],
  ["kpi-popup", (t) => /ClickableKpiCard|KpiDetailModal/.test(t)],
  ["sem-acesso", (t) => !/tone="forbidden"/.test(t)],
  ["desatualizado", (t) => !/StaleDataBanner/.test(t)],
  ["vazio", (t) => !/tone="empty"/.test(t)],
  ["erro", (t) => !/tone="error"/.test(t)],
  ["carregando", (t) => !/pat-skel|<Skeleton\b/.test(t)],
  ["lista-sem-detalhe", (t) => /<DenseTable\b|<table\b|DenseListPagination/.test(t) && !/renderDetail=|<DenseExpandableRow|renderSummary=/.test(t)],
];

// D-DONO-2012-BESPOKE-REFERENCIA ("Vale a referência", 20/12): nestas rotas o layout é o da referência renderizada,
// então os códigos de LAYOUT não são dívida. Estados, cor e peça continuam cobrados. Isenção por rota nomeada.
export const BESPOKE_COM_REFERENCIA = ["/platform/overview", "/platform/tenants/:tenantId"];
// D-DONO-2811-MAPA-SEM-TITULO ("Sem título, como o seu desenho", 28/11): o mapa não tem cabeçalho visível (o h1 para
// leitor de tela continua). Só este código, só esta rota.
export const SEM_TITULO_VISIVEL = ["/operations/map"];
export const CODIGOS_DE_LAYOUT = ["header-ausente", "header-proprio", "header-copiado", "acoes-na-linha", "kpi-popup", "lista-sem-detalhe"];

export function avaliarTela(textos) {
  const junto = textos.join("\n");
  return CHECAGENS.filter(([, falha]) => falha(junto)).map(([codigo]) => codigo);
}

export function mapearRotas(fonteApp, existentes) {
  const importacoes = new Map();
  for (const m of fonteApp.matchAll(/import\s+\{([^}]+)\}\s+from\s+"(\.[^"]+)"/g)) {
    const alvo = resolverImportacao("frontend/src/App.tsx", m[2], existentes);
    for (const nome of m[1].split(",")) {
      const limpo = nome.trim().replace(/^type\s+/, "");
      if (limpo && alvo) importacoes.set(limpo, alvo);
    }
  }
  for (const m of fonteApp.matchAll(/const\s+(\w+)\s*=\s*lazy\(\(\)\s*=>\s*import\("(\.[^"]+)"\)/g)) {
    const alvo = resolverImportacao("frontend/src/App.tsx", m[2], existentes);
    if (alvo) importacoes.set(m[1], alvo);
  }
  const rotas = [];
  for (const pedaco of fonteApp.split(/<Route\b/).slice(1)) {
    const rota = pedaco.match(/path="([^"]+)"/);
    if (!rota || rota[1] === "*" || /<Navigate\b/.test(pedaco)) continue;
    let pagina = null;
    for (const m of pedaco.matchAll(/\b([A-Z]\w*Page)\b/g)) {
      if (importacoes.has(m[1])) { pagina = importacoes.get(m[1]); break; }
    }
    rotas.push({ rota: rota[1], pagina });
  }
  return rotas;
}

export function varrerTelas(raiz) {
  const arquivos = listarFontes(raiz).filter((a) => /\.tsx?$/.test(a));
  const existentes = new Set(arquivos);
  const ler = (a) => readFileSync(path.join(raiz, a), "utf8");
  const rotas = mapearRotas(ler("frontend/src/App.tsx"), existentes);
  const semPagina = rotas.filter((r) => !r.pagina).map((r) => r.rota);
  if (semPagina.length) throw new Error(`rotas sem página mapeada: ${semPagina.join(", ")}`);
  const telas = {};
  for (const { rota, pagina } of rotas) {
    const fecho = fechoDaTela(pagina, existentes, ler);
    const codigos = avaliarTela(fecho.map(ler)).filter(
      (c) => !(BESPOKE_COM_REFERENCIA.includes(rota) && CODIGOS_DE_LAYOUT.includes(c)) && !(c === "header-ausente" && SEM_TITULO_VISIVEL.includes(rota)),
    );
    if (codigos.length) telas[rota] = codigos;
  }
  return { rotasTotal: rotas.length, telas };
}

export function contarHex(texto) {
  return (texto.match(HEX_RE) ?? []).length;
}

export function varrerCores(raiz) {
  const arquivos = listarFontes(raiz);
  const cores = {};
  for (const arquivo of arquivos) {
    if (ARQUIVOS_TOKEN.has(arquivo)) continue;
    const valores = valoresHex(readFileSync(path.join(raiz, arquivo), "utf8"));
    if (Object.keys(valores).length) cores[arquivo] = valores;
  }
  return { arquivosTotal: arquivos.length, cores };
}

export function compararTelas(congelado, atual) {
  const problemas = [];
  if (atual.rotasTotal < congelado.rotasTotal) problemas.push(`piso de rotas violado: ${atual.rotasTotal} < ${congelado.rotasTotal}`);
  for (const [rota, codigos] of Object.entries(atual.telas)) {
    if (!Object.hasOwn(congelado.telas, rota)) {
      problemas.push(`tela nova fora do padrão: ${rota} (${codigos.join(", ")})`);
      continue;
    }
    const novos = codigos.filter((c) => !congelado.telas[rota].includes(c));
    if (novos.length) problemas.push(`regressão em ${rota}: ${novos.join(", ")}`);
  }
  return problemas;
}

export function entradasMortasTelas(congelado, rotasAtuais) {
  return Object.keys(congelado.telas).filter((r) => !rotasAtuais.has(r));
}

export function compararCores(congelado, atual) {
  const problemas = [];
  if (atual.arquivosTotal < congelado.arquivosTotal) problemas.push(`piso de arquivos violado: ${atual.arquivosTotal} < ${congelado.arquivosTotal}`);
  for (const [arquivo, valores] of Object.entries(atual.cores)) {
    const n = Object.values(valores).reduce((a, b) => a + b, 0);
    if (!Object.hasOwn(congelado.cores, arquivo)) {
      problemas.push(`arquivo novo com hex fora de token: ${arquivo} (${n})`);
      continue;
    }
    for (const [valor, qtd] of Object.entries(valores)) {
      if (!Object.hasOwn(congelado.cores[arquivo], valor)) {
        problemas.push(`cor nova em ${arquivo}: ${valor} (${qtd})`);
        continue;
      }
      if (qtd > congelado.cores[arquivo][valor]) problemas.push(`regressão de cor em ${arquivo}: ${valor} ${congelado.cores[arquivo][valor]} -> ${qtd}`);
    }
  }
  return problemas;
}

export function entradasMortasCores(congelado, atuais) {
  return Object.keys(congelado.cores).filter((a) => !Object.hasOwn(atuais, a));
}

function main() {
  const argv = process.argv.slice(2);
  const raiz = argv.includes("--root") ? argv[argv.indexOf("--root") + 1] : path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
  const saida = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : path.join(raiz, "tests/fixtures");
  const telas = varrerTelas(raiz);
  const cores = varrerCores(raiz);
  mkdirSync(saida, { recursive: true });
  writeFileSync(path.join(saida, "padrao-telas-telas-fora.json"), `${JSON.stringify({ geradoPor: "scripts/padrao-telas-census.mjs", ...telas }, null, 2)}\n`);
  writeFileSync(path.join(saida, "padrao-telas-cores.json"), `${JSON.stringify({ geradoPor: "scripts/padrao-telas-census.mjs", versao: 2, ...cores }, null, 2)}\n`);
  console.log(`[padrao-telas-census] rotas=${telas.rotasTotal} telasFora=${Object.keys(telas.telas).length} arquivos=${cores.arquivosTotal} arquivosComHex=${Object.keys(cores.cores).length} hexTotal=${Object.values(cores.cores).reduce((a, valores) => a + Object.values(valores).reduce((x, y) => x + y, 0), 0)}`);
}

if (process.argv[1] && path.basename(process.argv[1]) === "padrao-telas-census.mjs") main();
