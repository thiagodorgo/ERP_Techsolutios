#!/usr/bin/env node
// B-MF-1 — T-09 / CA-09: ordem de ENTRADA (piso congelado) vs ordem LEXICAL.
// ZERO dependência nova. Molde: scripts/build-metering-census.mjs (default escreve, --check confere).
//
// POR QUE EXISTE (e o que mudou no B-MF-1)
// CA-09 prova que aplicar todas as migrações UMA VEZ na ordem lexical L (o que o `migrate deploy`
// faz em produção) e na ordem de entrada O convergem para o MESMO schema e catálogo. Antes, O era
// derivada de `git log --diff-filter=A`; isso obrigava o PR a reescrever a fixture a cada migração
// nova — exatamente o atrito que o B-MF-1 elimina. Agora O nasce de um PISO CONGELADO
// (`tests/fixtures/migration-entry-order-frozen.json`, gravado UMA vez por `--congelar`): a ordem
// histórica de quem já estava na main fica cravada (sha cobrada no teste), e a ordem de entrada
// passa a ser `inputOrder = [...piso que existe no disco, ...lexical fora do piso]`.
//
// Nenhum PR volta a tocar a fixture: a migração nova entra por último em `inputOrder` (fora do
// piso), na ordem lexical, sem qualquer edição manual. O `--check` só valida a integridade do piso
// (todo nome no disco, sem repetidos, `inputOrder`/`lexical` com o mesmo conjunto); ele NÃO se
// compara com uma fixture derivada — não há fixture para ficar velha.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_RELPATH = "prisma/migrations";
const MIGRATIONS_DIR = path.join(repoRoot, MIGRATIONS_RELPATH);
const FROZEN_FIXTURE = path.join(repoRoot, "tests", "fixtures", "migration-entry-order-frozen.json");
const OLD_FIXTURE = path.join(repoRoot, "tests", "fixtures", "migration-apply-order.json");

function git(args) {
  return execFileSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" });
}

function lexicalOrder() {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** Lê o piso congelado (schemaVersion 2). Lança se o arquivo não tiver a forma esperada. */
export function readFrozenPiso() {
  const raw = readFileSync(FROZEN_FIXTURE, "utf8");
  const frozen = JSON.parse(raw);
  if (frozen.schemaVersion !== 2) {
    throw new Error("migration-entry-order-frozen.json: schemaVersion !== 2 (rode node scripts/migration-apply-order.mjs --congelar)");
  }
  if (!Array.isArray(frozen.inputOrder)) {
    throw new Error("migration-entry-order-frozen.json: inputOrder não é lista");
  }
  return { congeladaEm: String(frozen.congeladaEm ?? ""), inputOrder: frozen.inputOrder };
}

export function buildApplyOrder() {
  const { inputOrder: piso } = readFrozenPiso();
  const lexical = lexicalOrder();
  const disco = new Set(lexical);
  const foraDoPiso = new Set(lexical.filter((name) => !piso.includes(name)));
  const inputOrder = [
    ...piso.filter((name) => disco.has(name)),
    ...lexical.filter((name) => foraDoPiso.has(name)),
  ];
  return { schemaVersion: 2, lexical, inputOrder, piso };
}

function main() {
  const args = process.argv.slice(2);

  if (args.includes("--congelar")) {
    // Usado UMA vez no B-MF-1: converte a fixture antiga (schemaVersion 1, ordem de entrada via git log)
    // no piso congelado (schemaVersion 2), sem edição à mão. `congeladaEm` é o sha da main na hora.
    const old = JSON.parse(readFileSync(OLD_FIXTURE, "utf8"));
    if (!Array.isArray(old.inputOrder) || old.inputOrder.length === 0) {
      process.stderr.write("--congelar: migration-apply-order.json sem inputOrder\n");
      process.exit(1);
    }
    let congeladaEm;
    try {
      congeladaEm = git(["rev-parse", "origin/main"]).trim();
    } catch {
      congeladaEm = git(["rev-parse", "HEAD"]).trim();
    }
    const frozen = { schemaVersion: 2, congeladaEm, inputOrder: old.inputOrder };
    writeFileSync(FROZEN_FIXTURE, `${JSON.stringify(frozen, null, 2)}\n`);
    process.stdout.write(`migration-entry-order-frozen.json: ${frozen.inputOrder.length} migrações congeladas em ${congeladaEm}\n`);
    return;
  }

  const order = buildApplyOrder();

  if (args.includes("--json")) {
    process.stdout.write(`${JSON.stringify(order, null, 2)}\n`);
    return;
  }

  if (args.includes("--check")) {
    const problems = [];
    const disco = new Set(order.lexical);
    const missing = order.piso.filter((name) => !disco.has(name));
    if (missing.length) problems.push(`piso cita migração ausente do disco: ${missing.join(", ")}`);
    const dupDoPiso = order.piso.filter((name, i) => order.piso.indexOf(name) !== i);
    if (dupDoPiso.length) problems.push(`piso com nome repetido: ${[...new Set(dupDoPiso)].join(", ")}`);
    if (order.lexical.some((name) => !order.inputOrder.includes(name))) problems.push("inputOrder perdeu migração do disco");
    if (order.inputOrder.length !== order.lexical.length) problems.push("inputOrder e lexical com tamanhos diferentes");
    if (new Set(order.inputOrder).size !== order.inputOrder.length) problems.push("inputOrder com repetidos");
    if (problems.length) {
      process.stderr.write(`migration-entry-order-frozen.json inconsistente: ${problems.join("; ")}\n`);
      process.exit(1);
    }
    process.stdout.write("migration-entry-order-frozen.json OK\n");
    return;
  }

  process.stdout.write(
    `migration-entry-order-frozen.json: ${order.lexical.length} migrações · piso ${order.piso.length} · entrada ${order.inputOrder.length}\n`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}