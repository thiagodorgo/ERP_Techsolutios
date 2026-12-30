#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baseFile = path.join(root, "config/census/metering/base.json");
const changesDir = path.join(root, "config/census/metering/changes");
export const meteringTarget = path.join(root, "src/modules/subscription-billing/metering/censored-tables.ts");
const METERING_BASE_SOURCE_REF = "0067e299ea6048d1b2b12ba62711fa5dc31151f9";
const METERING_BASE_TABLES_SHA256 = "5cc6cb44db7aad3ee9821a605764803d05383895e175f4303050d9130aef96d1";

function assertName(name, label) {
  if (typeof name !== "string" || !/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`${label}: tabela inválida ${name}`);
}

function buildMeteringCensus() {
  const technical = new Set();
  const base = JSON.parse(readFileSync(baseFile, "utf8"));
  if (base.schemaVersion !== 1 || !Array.isArray(base.tables)) throw new Error("metering/base.json inválido");
  if (base.sourceRef !== METERING_BASE_SOURCE_REF) throw new Error("metering/base.json: sourceRef histórico foi alterado");
  const digest = createHash("sha256").update(JSON.stringify(base.tables)).digest("hex");
  if (digest !== METERING_BASE_TABLES_SHA256) throw new Error("metering/base.json: baseline histórico foi alterado");
  const tables = new Set();
  for (const table of base.tables) {
    assertName(table, "base");
    if (tables.has(table)) throw new Error(`base: tabela duplicada ${table}`);
    tables.add(table);
  }
  const ids = new Set();
  for (const name of readdirSync(changesDir).filter((item) => item.endsWith(".json")).sort()) {
    const event = JSON.parse(readFileSync(path.join(changesDir, name), "utf8"));
    if (event.schemaVersion !== 1 || typeof event.id !== "string" || typeof event.reason !== "string" || typeof event.decisionRef !== "string") throw new Error(`${name}: evento inválido`);
    if (ids.has(event.id)) throw new Error(`${name}: id duplicado ${event.id}`);
    ids.add(event.id);
    for (const operation of event.operations ?? []) {
      assertName(operation.table, name);
      if (operation.kind === "technical") {
        if (technical.has(operation.table)) throw new Error(`${name}: classificação técnica duplicada ${operation.table}`);
        technical.add(operation.table);
      } else if (operation.kind === "include") {
        if (tables.has(operation.table)) throw new Error(`${name}: inclusão duplicada ${operation.table}`);
        tables.add(operation.table);
      } else if (operation.kind === "exclude") {
        if (!tables.delete(operation.table)) throw new Error(`${name}: exclusão inexistente ${operation.table}`);
      } else throw new Error(`${name}: operação desconhecida ${operation.kind}`);
    }
  }
  for (const table of technical) {
    if (tables.has(table)) throw new Error(`tabela técnica incluída no rateio: ${table}`);
  }
  return { billable: [...tables].sort(), technical: [...technical].sort() };
}

export function buildMeteringTables() {
  return buildMeteringCensus().billable;
}

export function buildTechnicalTables() {
  return buildMeteringCensus().technical;
}

export function renderMeteringModule(tables = buildMeteringTables()) {
  return [
    "// B-INFRA-CENSOS — export gerado por `node scripts/build-metering-census.mjs`.",
    "// Fonte independente: config/census/metering; não editar este artefato.",
    "export const CENSORED_TENANT_TABLES = [",
    ...tables.map((name) => `  \"${name}\",`),
    "] as const;",
    "",
  ].join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const expected = renderMeteringModule();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(buildMeteringTables()));
  } else if (process.argv.includes("--check")) {
    if (!existsSync(meteringTarget)) throw new Error(`artefato ausente: ${meteringTarget}`);
    const actual = readFileSync(meteringTarget, "utf8").replace(/\r\n/g, "\n");
    if (actual !== expected) throw new Error("artefato de medição diverge dos registros aprovados; rode o gerador");
    console.log(`build-metering-census: ${buildMeteringTables().length} tabelas, artefato idêntico`);
  } else {
    writeFileSync(meteringTarget, expected, "utf8");
    console.log(`build-metering-census: ${buildMeteringTables().length} tabelas geradas`);
  }
}
