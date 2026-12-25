#!/usr/bin/env node
// F1 (R0) — gerador do CENSO de requisitos de criação e verificador de cobertura.
//
// Enumera, lendo o código de `src/**` (e o schema Prisma), as bocas que criam registro:
//   1. rotas de criação POST (enumeradas pelas montagens reais de `src/app.ts`, via o MESMO walk do censo de
//      módulos `tests/helpers/route-walk.ts` — a enumeração autoritativa de rota);
//   2. modelos com escrita de criação pelo Prisma (`.<delegado>.create`/`createMany` em `src/**`, onde o
//      delegado é um nome de modelo do `prisma/schema.prisma` com a 1ª letra minúscula);
//   3. tabelas com `INSERT INTO` direto em `src/**` (SQL cru).
//
// O REGISTRO `config/requisitos-de-criacao.json` é a fonte única de critérios; a guarda `T-01`
// (tests/requisitos-de-criacao-guard.test.ts) cruza o censo com o registro e fica VERMELHA quando:
//   - nasce porta de criação sem linha no registro e sem estrar em `semCriterio` (a lista `semCriterio` SÓ ENCOLHE);
//   - `conferidoEm` aponta arquivo que não existe;
//   - um `FILHO` não traz campo de pai em `exige`.
//
// `semCriterioSomenteEncolhe` é a âncora da mutação M-02: desligar (false) remove a trava de crescimento
// da lista `semCriterio`, e a guarda deixa de acusar porta nova — é o que a mutação tem de matar (T-01).

import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRO_PATH = path.join(ROOT, "config", "requisitos-de-criacao.json");
const CONGELADO_PATH = path.join(ROOT, "tests", "fixtures", "semcriterio-congelado.json");

/** Âncora literal da mutação M-02 (1 ocorrência em todo o repositório). NÃO renomear sem emenda. */
export const semCriterioSomenteEncolhe = true;

/** Âncora da mutação do CONGELAMENTO (#1180): desligar remove a trava "semCriterio ⊆ lista congelada".
 *  NÃO renomear sem emenda. */
export const semCriterioCongelado = true;

/** Âncora da mutação do MOTIVO (#1180): desligar remove a conferência de motivo escrito nos `internos`.
 *  NÃO renomear sem emenda. */
export const motivoInternoObrigatorio = true;

/**
 * Motivos que NÃO justificam "não é cadastro" — são texto genérico de preenchimento. A forma normalizada
 * (minúscula, sem acento) é comparada; um motivo também reprova se for curto demais (< 12 caracteres),
 * porque "motivo escrito" exige uma frase substantiva, não um rótulo.
 */
const MOTIVOS_GENERICOS = new Set([
  "",
  "-",
  "--",
  "a definir",
  "acao",
  "acao generica",
  "classe interno",
  "classe interno (linha 52-53 ou infra)",
  "classe interno (linhas 52-53 ou infra)",
  "generico",
  "interno",
  "justificativa",
  "motivo",
  "n/a",
  "nao e cadastro",
  "nao-e-cadastro",
  "nao se aplica",
  "operacao",
  "pendente",
  "sem criterio",
  "sem criterio definido",
  "vazio",
]);

export function caminhoRegistro() {
  return REGISTRO_PATH;
}

export function caminhoCongelado() {
  return CONGELADO_PATH;
}

export function lerRegistro() {
  return JSON.parse(readFileSync(REGISTRO_PATH, "utf8"));
}

/** A lista INICIAL de `semCriterio`, congelada num arquivo próprio de teste (só pode encolher, nunca crescer). */
export function lerSemCriterioCongelado() {
  return JSON.parse(readFileSync(CONGELADO_PATH, "utf8"));
}

/** Motivo escrito de um `interno` é válido quando é uma frase substantiva (não vazia nem genérica). */
export function motivoInternoEhValido(motivo) {
  if (typeof motivo !== "string") return false;
  const aparado = motivo.trim();
  if (aparado.length === 0) return false;
  const normalizado = aparado.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (MOTIVOS_GENERICOS.has(normalizado)) return false;
  return normalizado.length >= 12;
}

function listaArquivosCodigo(base) {
  const saida = [];
  const empilhar = (dir) => {
    let itens;
    try {
      itens = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of itens) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (item.name === "node_modules" || item.name === "dist") continue;
        empilhar(full);
      } else if (/\.(?:ts|js|mjs|cjs|sql)$/i.test(item.name)) {
        saida.push(full);
      }
    }
  };
  empilhar(base);
  return saida;
}

function lerTexto(arquivo) {
  try {
    return readFileSync(arquivo, "utf8");
  } catch {
    return "";
  }
}

/** Nomes dos modelos do `prisma/schema.prisma` e seus delegados Prisma (1ª letra minúscula). */
export function nomesDeModeloDoSchema() {
  const schema = path.join(ROOT, "prisma", "schema.prisma");
  const texto = lerTexto(schema);
  const modelos = [...texto.matchAll(/^model\s+([A-Z][A-Za-z0-9_]*)\s*\{/gm)].map((m) => m[1]);
  const delegados = new Set(modelos.map((nome) => nome[0].toLowerCase() + nome.slice(1)));
  return { modelos, delegados };
}

/** Enumera os modelos com escrita de criação pelo Prisma em `src/**`. */
export function enumerarModelosComCreate(raiz = ROOT) {
  const { delegados } = nomesDeModeloDoSchema();
  const encontrados = new Set();
  for (const arquivo of ["src", "scripts"].flatMap((diretorio) => listaArquivosCodigo(path.join(raiz, diretorio)))) {
    const texto = semLinhasDeComentario(lerTexto(arquivo));
    for (const match of texto.matchAll(/\b([a-z][A-Za-z0-9]*)\.create(Many|ManyAndReturn)?\s*\(/g)) {
      if (delegados.has(match[1])) encontrados.add(match[1]);
    }
  }
  return [...encontrados].sort();
}

// Comentário de documentação não é porta de escrita; SQL em strings e templates continua censado.
function semLinhasDeComentario(texto) {
  return texto.split(/\r?\n/).filter((linha) => !/^\s*(?:\/\/|--|\*|\/\*)/.test(linha)).join("\n");
}

/** Enumera tabelas com INSERT em fontes e em scripts, inclusive arquivos SQL. */
export function enumerarTabelasComInsert(raiz = ROOT) {
  const encontrados = new Set();
  for (const arquivo of ["src", "scripts"].flatMap((diretorio) => listaArquivosCodigo(path.join(raiz, diretorio)))) {
    const texto = semLinhasDeComentario(lerTexto(arquivo));
    for (const match of texto.matchAll(/\bINSERT\s+INTO\s+(?:(?:"?[a-z_][a-z0-9_]*"?)\s*\.\s*)?"?([a-z_][a-z0-9_]*)"?/gi)) {
      encontrados.add(match[1].toLowerCase());
    }
  }
  return [...encontrados].sort();
}

/** Mapeia tabela física ao mesmo modelo do registro, sem duplicar sua classificação. */
function tabelasDoSchema() {
  const mapa = new Map();
  const schema = lerTexto(path.join(ROOT, "prisma", "schema.prisma"));
  for (const match of schema.matchAll(/^model\s+([A-Z][A-Za-z0-9_]*)\s*\{([\s\S]*?)^\}/gm)) {
    const tabela = /@@map\("([^"\n]+)"\)/.exec(match[2])?.[1] ?? match[1];
    mapa.set(tabela.toLowerCase(), match[1][0].toLowerCase() + match[1].slice(1));
  }
  return mapa;
}

function arquivoExiste(relativo) {
  return typeof relativo === "string" && relativo.trim() !== "" && existsSync(path.join(ROOT, relativo));
}

function camposDeCobertura(entrada) {
  const modelos = new Set();
  const rotas = new Set();
  for (const [nome, linha] of Object.entries(entrada ?? {})) {
    modelos.add(nome);
    if (linha && typeof linha === "object" && Array.isArray(linha.rotas)) {
      for (const rota of linha.rotas) if (typeof rota === "string") rotas.add(rota);
    }
  }
  return { modelos, rotas };
}

/**
 * Cruza o censo com o registro e devolve as violações (lista de strings; vazia = verde).
 * `rotas` deve vir das montagens REAIS (full path, ex.: `POST /api/v1/customers`).
 */
export function verificarCobertura({ rotas, modelos, tabelas, registro, congelado = null }) {
  const violacoes = [];
  const cadastros = (registro.cadastros ?? {});
  const internos = (registro.internos ?? {});
  const semCriterio = new Set(registro.semCriterio ?? []);
  const congeladoSet = new Set(congelado ?? lerSemCriterioCongelado());

  const cad = camposDeCobertura(cadastros);
  const inter = camposDeCobertura(internos);
  const rotasCobertas = new Set([...cad.rotas, ...inter.rotas]);
  const modelosCobertos = new Set([...cad.modelos, ...inter.modelos]);

  for (const [nome, linha] of Object.entries({ ...cadastros, ...internos })) {
    const alvo = linha?.conferidoEm?.arquivo;
    if (alvo != null && !arquivoExiste(String(alvo))) {
      violacoes.push(`conferidoEm inexistente: ${nome} -> ${alvo}`);
    }
    if (linha?.classe === "FILHO" && !(Array.isArray(linha.exige) && linha.exige.some((f) => /parent|_id$/i.test(String(f))))) {
      violacoes.push(`FILHO ${nome} sem campo de pai em exige`);
    }
    if (cadastros[nome]) {
      for (const campo of linha?.exige ?? []) {
        if (typeof registro.rotulos?.[campo] !== "string" || !registro.rotulos[campo].trim()) violacoes.push(`rótulo ausente: ${nome}.${campo}`);
      }
      if (Array.isArray(linha?.naoCobrados) && linha.naoCobrados.length > 0) {
        const nota = linha.falta?.nota;
        if (typeof linha.falta?.bloco !== "string" || !linha.falta.bloco.trim() || typeof nota !== "string" || !/n[aã]o cobr/i.test(nota) || linha.naoCobrados.some((campo) => !linha.exige?.includes(campo) || !nota.includes(campo))) {
          violacoes.push(`critérios não cobrados sem falta e fatia explícitas: ${nome}`);
        }
      }
    }
  }

  // F1 #1180 — porta nova que NÃO é cadastro entra em `internos` com o MOTIVO escrito (vazio ou genérico reprova).
  if (motivoInternoObrigatorio) {
    for (const [nome, linha] of Object.entries(internos)) {
      if (!motivoInternoEhValido(linha?.motivo)) {
        violacoes.push(
          `internos sem motivo escrito: ${nome} — escreva o porquê de a porta não ser cadastro (motivo vazio ou genérico reprova)`,
        );
      }
    }
  }

  // F1 #1180 — `semCriterio` tem de ser SUBCONJUNTO da lista congelada (nunca cresce). Porta nova escrita em
  // `semCriterio` reprova: o certo é escrever os critérios da porta no registro.
  if (semCriterioCongelado) {
    const novasEmSemCriterio = [...semCriterio].filter((x) => !congeladoSet.has(x)).sort();
    if (novasEmSemCriterio.length > 0) {
      violacoes.push(
        `semCriterio cresceu (porta nova fora da lista congelada): ${novasEmSemCriterio.join(", ")} — escreva os critérios da porta no registro ` +
          `(cadastros) ou, se não for cadastro, registre-a em internos com o motivo`,
      );
    }
  }

  const faltando = [];
  for (const rota of rotas ?? []) {
    if (!rotasCobertas.has(rota) && !semCriterio.has(`ROTA ${rota}`)) faltando.push(`ROTA ${rota}`);
  }
  for (const modelo of modelos ?? []) {
    if (!modelosCobertos.has(modelo) && !semCriterio.has(`MODELO ${modelo}`)) faltando.push(`MODELO ${modelo}`);
  }
  const porTabela = tabelasDoSchema();
  for (const tabela of tabelas ?? []) {
    const modelo = porTabela.get(tabela);
    if (!modelosCobertos.has(tabela) && !semCriterio.has(`TABELA ${tabela}`) &&
        !(modelo && (modelosCobertos.has(modelo) || semCriterio.has(`MODELO ${modelo}`)))) faltando.push(`TABELA ${tabela}`);
  }

  if (semCriterioSomenteEncolhe && faltando.length > 0) {
    violacoes.push(`semCriterio cresceria (porta nova sem critério): ${[...new Set(faltando)].sort().join(", ")}`);
  }

  return { violacoes: [...new Set(violacoes)].sort(), faltando: [...new Set(faltando)].sort() };
}

/** Enumera as rotas de criação POST pelas montagens reais de `src/app.ts` (full path). */
export async function enumerarRotasDeCriacaoPost() {
  const [{ instalarRegistroDeCaminhos, percorrerApp }, { createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../tests/helpers/route-walk.js"),
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  instalarRegistroDeCaminhos();
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const percurso = percorrerApp(app);
  const rotas = [...new Set(percurso.rotas.map((r) => `${r.method} ${r.path}`))].sort();
  return rotas.filter((r) => r.startsWith("POST "));
}

async function main() {
  const argv = process.argv.slice(2);
  const modelos = enumerarModelosComCreate();
  const tabelas = enumerarTabelasComInsert();
  if (argv.includes("--modelos")) {
    console.log(JSON.stringify({ modelos, tabelas }, null, 2));
    return;
  }
  if (argv.includes("--emit-censo")) {
    const rotas = await enumerarRotasDeCriacaoPost();
    console.log(JSON.stringify({ rotas, modelos, tabelas }, null, 2));
    return;
  }
  if (argv.includes("--verificar")) {
    const rotas = await enumerarRotasDeCriacaoPost();
    const resultado = verificarCobertura({ rotas, modelos, tabelas, registro: lerRegistro() });
    console.log(JSON.stringify(resultado, null, 2));
    process.exitCode = resultado.violacoes.length > 0 ? 1 : 0;
    return;
  }
  console.log("uso: node --import tsx scripts/creation-requirements.mjs --emit-censo | --modelos | --verificar");
}

const isMain = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("scripts/creation-requirements.mjs");
if (isMain) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}