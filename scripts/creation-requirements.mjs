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

/** Âncora literal da mutação M-02 (1 ocorrência em todo o repositório). NÃO renomear sem emenda. */
export const semCriterioSomenteEncolhe = true;

export function caminhoRegistro() {
  return REGISTRO_PATH;
}

export function lerRegistro() {
  return JSON.parse(readFileSync(REGISTRO_PATH, "utf8"));
}

function listaArquivosTs(base) {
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
      } else if (item.name.endsWith(".ts")) {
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
export function enumerarModelosComCreate() {
  const { delegados } = nomesDeModeloDoSchema();
  const encontrados = new Set();
  for (const arquivo of listaArquivosTs(path.join(ROOT, "src"))) {
    const texto = lerTexto(arquivo);
    for (const match of texto.matchAll(/\b([a-z][A-Za-z0-9]*)\.create(Many|ManyAndReturn)?\s*\(/g)) {
      if (delegados.has(match[1])) encontrados.add(match[1]);
    }
  }
  return [...encontrados].sort();
}

/** Enumera as tabelas com `INSERT INTO` direto em `src/**`. */
export function enumerarTabelasComInsert() {
  const encontrados = new Set();
  for (const arquivo of listaArquivosTs(path.join(ROOT, "src"))) {
    const texto = lerTexto(arquivo);
    for (const match of texto.matchAll(/\bINSERT\s+INTO\s+([a-z_][a-z0-9_]*)/gi)) {
      encontrados.add(match[1].toLowerCase());
    }
  }
  return [...encontrados].sort();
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
export function verificarCobertura({ rotas, modelos, tabelas, registro }) {
  const violacoes = [];
  const cadastros = (registro.cadastros ?? {});
  const internos = (registro.internos ?? {});
  const semCriterio = new Set(registro.semCriterio ?? []);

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
  }

  const faltando = [];
  for (const rota of rotas ?? []) {
    if (!rotasCobertas.has(rota) && !semCriterio.has(`ROTA ${rota}`)) faltando.push(`ROTA ${rota}`);
  }
  for (const modelo of modelos ?? []) {
    if (!modelosCobertos.has(modelo) && !semCriterio.has(`MODELO ${modelo}`)) faltando.push(`MODELO ${modelo}`);
  }
  for (const tabela of tabelas ?? []) {
    if (!modelosCobertos.has(tabela) && !semCriterio.has(`TABELA ${tabela}`)) faltando.push(`TABELA ${tabela}`);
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