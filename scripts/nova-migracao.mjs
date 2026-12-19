#!/usr/bin/env node
// B-MF-1 — nascedouro de migração nova: `node scripts/nova-migracao.mjs <slug>` cria o diretório
// `prisma/migrations/<carimbo>_<slug>/migration.sql` (com `BEGIN;` / `COMMIT;`) com um carimbo único,
// que NUNCA colide com a base nem com os PRs abertos.
//
// carimbo = máximo entre:
//   - o relógio UTC ao segundo;
//   - o maior carimbo da origin/main + 1 s;
//   - o maior carimbo dos PRs abertos + 1 s.
// Sem rede, usa só o relógio e a main local (e AVISA). Nunca colide: é o alocador puro de carimbos.mjs.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { alocarCarimbo, carimbosDosArquivosDePr } from "./main-fluida/carimbos.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_DIR = path.join(repoRoot, "prisma", "migrations");
const MIGRATIONS_RELPATH = "prisma/migrations";

function git(args) {
  try {
    return execFileSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" });
  } catch {
    return null;
  }
}

function maiorCarimboDeArvore(ref) {
  const out = git(["ls-tree", "-d", "--name-only", ref, MIGRATIONS_RELPATH]);
  if (out == null) return null;
  return out
    .trim()
    .split("\n")
    .filter(Boolean)
    .reduce((m, n) => (n > m ? n : m), "");
}

function main() {
  const slug = process.argv[2];
  if (!slug || !/^[a-z0-9_]+$/.test(slug)) {
    process.stderr.write("uso: node scripts/nova-migracao.mjs <slug>   (slug em [a-z0-9_]+)\n");
    process.exit(2);
  }

  const avisos = [];
  let maxMain = "0";
  const remoto = maiorCarimboDeArvore("origin/main");
  if (remoto != null) {
    maxMain = remoto;
  } else {
    const local = maiorCarimboDeArvore("main");
    if (local != null) {
      maxMain = local;
      avisos.push("sem origin/main; usei a main local");
    } else {
      avisos.push("sem origin/main nem main local; usei só o relógio");
    }
  }

  let prasMax = [];
  try {
    const filesJson = execFileSync(
      "gh",
      ["pr", "list", "--state", "open", "--json", "files", "--jq", ".[].files[].path"],
      { cwd: repoRoot, encoding: "utf8" },
    );
    prasMax = carimbosDosArquivosDePr(filesJson.trim().split("\n").filter(Boolean));
  } catch {
    avisos.push("sem rede/gh; ignorei os PRs abertos");
  }

  const carimbo = alocarCarimbo({ agora: Date.now(), maxMain, prasMax });
  const nome = `${carimbo}_${slug}`;
  const dir = path.join(MIGRATIONS_DIR, nome);
  const sqlFile = path.join(dir, "migration.sql");

  if (existsSync(dir)) {
    process.stderr.write(`${MIGRATIONS_RELPATH}/${nome} já existe; escolha outro slug\n`);
    process.exit(1);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(sqlFile, "BEGIN;\nCOMMIT;\n");

  process.stdout.write(`criado: prisma/migrations/${nome}/migration.sql (carimbo ${carimbo})\n`);
  for (const aviso of avisos) process.stdout.write(`aviso: ${aviso}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}