#!/usr/bin/env node
// B-GRV-LEGADO-IDEMPOTENCIA — T-09 / CA-09: ordem de entrada (git) vs ordem lexical.
// Gera tests/fixtures/migration-apply-order.json (default) e confere com --check.
// ZERO dependência nova. Molde: scripts/build-metering-census.mjs (default escreve, --check confere).
//
// POR QUE EXISTE
// CA-09 exige provar que aplicar todas as migrações UMA VEZ, na ordem lexical L (o que o `migrate
// deploy` faz em produção) e na ordem de entrada O (a ordem em que cada diretório entrou no
// repositório), converge para o MESMO schema e o MESMO catálogo de permissões. A ordem O não é a
// ordem de deploy — é uma propriedade de segurança: se duas ordens convergem, nenhuma migração
// esconde uma dependência de ordem que só o deploy lexical satisfaz por acaso.
//
// A ordem O é derivada de `git log --diff-filter=A` (introdução de arquivos sob prisma/migrations),
// do mais antigo para o mais novo. A ordem L é a leitura ordenada do diretório. Migrações que
// ainda não foram commitadas (presentes no disco, ausentes no git) entram POR ÚLTIMO em O — é a
// introdução iminente que o commit fará.
//
// C-09: clone raso = PARE (exit 2). A ordem de entrada exige história completa; um clone raso
// enxertaria todas as migrações pré-fronteira num mesmo commit e mentiria a ordem.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_RELPATH = "prisma/migrations";
const MIGRATIONS_DIR = path.join(repoRoot, MIGRATIONS_RELPATH);
const FIXTURE = path.join(repoRoot, "tests", "fixtures", "migration-apply-order.json");

function git(args) {
  return execFileSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" });
}

function assertNotShallow() {
  const shallow = git(["rev-parse", "--is-shallow-repository"]).trim();
  if (shallow === "true") {
    process.stderr.write("C-09: clone raso — história completa gera ordem. PARE.\n");
    process.exit(2);
  }
}

function lexicalOrder() {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function entryOrder() {
  // Um commit por hash, arquivos adicionados logo após; commits vêm do mais novo para o mais antigo.
  const raw = git(["log", "--diff-filter=A", "--name-only", "--format=%H", "--", MIGRATIONS_RELPATH]);
  const commits = [];
  let current = null;
  for (const line of raw.split("\n")) {
    if (/^[0-9a-f]{40}$/.test(line.trim())) {
      current = { files: [] };
      commits.push(current);
    } else if (current && line.trim()) {
      current.files.push(line.trim());
    }
  }
  commits.reverse(); // mais antigo primeiro = ordem de entrada histórica

  const entered = [];
  const seen = new Set();
  const prefix = `${MIGRATIONS_RELPATH}/`;
  // Diretório que entrou no histórico e depois foi renomeado ou removido não está no disco: fica
  // fora de O (o nome novo, que o git registra como rename e não como A, entra por último abaixo).
  const onDisk = new Set(lexicalOrder());
  for (const commit of commits) {
    for (const file of commit.files) {
      if (!file.startsWith(prefix)) continue;
      const dir = file.slice(prefix.length).split("/")[0];
      if (!dir || seen.has(dir) || !onDisk.has(dir)) continue;
      seen.add(dir);
      entered.push(dir);
    }
  }

  // Migrações no disco mas ainda não commitadas entram por último (introdução iminente).
  for (const dir of lexicalOrder()) {
    if (!seen.has(dir)) entered.push(dir);
  }
  return entered;
}

export function buildApplyOrder() {
  assertNotShallow();
  const lexical = lexicalOrder();
  const inputOrder = entryOrder();
  return { schemaVersion: 1, total: lexical.length, lexical, inputOrder };
}

function main() {
  const args = process.argv.slice(2);
  const order = buildApplyOrder();
  const next = `${JSON.stringify(order, null, 2)}\n`;

  if (args.includes("--json")) {
    process.stdout.write(next);
    return;
  }
  if (args.includes("--check")) {
    const current = readFileSync(FIXTURE, "utf8");
    if (current !== next) {
      process.stderr.write("migration-apply-order.json desatualizada: rode node scripts/migration-apply-order.mjs\n");
      process.exit(1);
    }
    process.stdout.write("migration-apply-order.json OK\n");
    return;
  }
  writeFileSync(FIXTURE, next);
  process.stdout.write(`migration-apply-order.json: ${order.total} migrações · lexical ${order.lexical.length} · entrada ${order.inputOrder.length}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}