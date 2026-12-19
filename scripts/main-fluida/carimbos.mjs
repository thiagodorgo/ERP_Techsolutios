#!/usr/bin/env node
// B-MF-1 — carimbos de migração sem colisão (C1/C2/C3 + alocador + recarimbar).
// ZERO dependência nova. Um passo no CI (job backend, fora da main) chama
// `node scripts/main-fluida/carimbos.mjs --base origin/main` e este script derruba o PR quando um carimbo
// de migração colide com a base (ou é antigo demais), antes do merge.
//
// Regras (uma linha de violação por caso; sai 1):
//   C1  nome sem 14 dígitos iniciais (não é um carimbo `YYYYMMDDHHMMSS`).
//   C2  carimbo que já aparece em diretório da base, ou que aparece em mais de uma migração nova.
//       EM-MF-R1 EM.5: a comparação é contra os NOMES da base (prefixo de 14 dígitos de um diretório real).
//   C3  carimbo novo menor ou IGUAL ao maior carimbo da base (migração "no passado").
//   PR  (--prs-abertos) outro PR aberto usa o mesmo carimbo — sai 3, dizendo o número do PR.
//
// O alocador real vive em scripts/nova-migracao.mjs; aqui fica o núcleo puro `alocarCarimbo(...)`, injetável
// para o teste M4 (alocador que ignora os PRs abertos deixa o teste vermelho).

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIGRATIONS_DIR = path.join(repoRoot, "prisma", "migrations");
const MIGRATIONS_RELPATH = "prisma/migrations";

export const CARIMBO_RE = /^\d{14}$/;

/** Prefixo de 14 dígitos de um nome de diretório de migração (o "carimbo"). */
export function carimboDe(name) {
  return String(name).slice(0, 14);
}

/** Carimbo compacto `YYYYMMDDHHMMSS` do instante `ms` (relógio UTC, piso ao segundo). */
export function carimboUtc(ms) {
  const d = new Date(ms);
  const p = (n, w) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1, 2)}${p(d.getUTCDate(), 2)}${p(d.getUTCHours(), 2)}${p(d.getUTCMinutes(), 2)}${p(d.getUTCSeconds(), 2)}`;
}

/**
 * "+1 segundo" como soma de TEMPO (conserto A2 da conferência do #972): `20261231235959` vira `20270101000000`,
 * nunca `20261231235960`. Carimbo legado com data impossível (ex.: dia 78) tem os campos pequenos demais
 * (mês/dia 00) levados ao mínimo e os grandes normalizados para a frente pelo relógio UTC; o resultado é sempre
 * uma data real e ESTRITAMENTE maior que a entrada, senão lança (falha fechado, nunca carimbo inválido).
 */
export function incrementarCarimbo(carimbo) {
  const c = String(carimbo);
  if (!CARIMBO_RE.test(c)) throw new Error(`incrementarCarimbo: '${c}' não é carimbo de 14 dígitos`);
  const campo = (a, b) => Number(c.slice(a, b));
  const ms = Date.UTC(
    campo(0, 4),
    Math.max(campo(4, 6), 1) - 1,
    Math.max(campo(6, 8), 1),
    campo(8, 10),
    campo(10, 12),
    campo(12, 14),
  );
  const novo = carimboUtc(ms + 1000);
  if (!CARIMBO_RE.test(novo) || novo <= c) {
    throw new Error(`incrementarCarimbo: '${c}' não gera carimbo maior (veio '${novo}')`);
  }
  return novo;
}

/**
 * Alocador puro (M4): carimbo = máximo entre o relógio (UTC ao segundo), o maior da main + 1s e o maior
 * dos PRs abertos + 1s. `prasMax` é a lista de carimbos já usados pelos PRs abertos (um por PR/direção).
 * @param {{ agora?: number, maxMain?: string, prasMax?: string[] }} [opts]
 */
export function alocarCarimbo({ agora = Date.now(), maxMain = "0", prasMax = [] } = {}) {
  // maxMain pode vir como NOME de diretório (o `--recarimbar` passa o maior nome da base): só o carimbo conta.
  // Vazio/"0" = sem base. Qualquer outra coisa que não seja carimbo lança (conserto A1: nunca `NaN_<slug>`).
  const base = maxMain == null || maxMain === "" || maxMain === "0" ? null : carimboDe(maxMain);
  const candidatos = [
    carimboUtc(agora),
    ...(base == null ? [] : [incrementarCarimbo(base)]),
    ...(prasMax ?? []).map((c) => incrementarCarimbo(carimboDe(c))),
  ];
  const carimbo = candidatos.reduce((m, c) => (c > m ? c : m));
  if (!CARIMBO_RE.test(carimbo)) throw new Error(`alocarCarimbo: carimbo inválido '${carimbo}'`);
  return carimbo;
}

/** Novas = diretórios no disco que não estão na base. */
export function listarNovas(baseNames, discoNames) {
  const base = new Set(baseNames);
  return discoNames.filter((name) => !base.has(name));
}

/** Carimbos usados pelos arquivos de migração de um PR (paths `prisma/migrations/<nome>/migration.sql`). */
export function carimbosDosArquivosDePr(files) {
  const carimbos = new Set();
  for (const f of files ?? []) {
    const m = /^prisma\/migrations\/(\d{14})(?:[^/]*)\/migration\.sql$/.exec(f);
    if (m) carimbos.add(m[1]);
  }
  return [...carimbos];
}

/**
 * Auditoria pura das migrações novas (C1/C2/C3). Uma entrada de violação por caso, com a linha pronta para o log.
 * @param {{ baseNames: string[], novas: string[] }} input
 */
export function auditarNovas({ baseNames, novas }) {
  const violations = [];
  const baseCarimbos = new Set(baseNames.map(carimboDe));
  const maxBase = baseNames.reduce((m, n) => (n > m ? n : m), "");
  const maxBaseCarimbo = maxBase ? carimboDe(maxBase) : "";
  const porCarimbo = new Map();
  for (const name of novas) {
    const car = carimboDe(name);
    porCarimbo.set(car, (porCarimbo.get(car) ?? []).concat(name));
  }
  for (const name of novas) {
    const car = carimboDe(name);
    if (!CARIMBO_RE.test(car)) {
      violations.push({
        rule: "C1",
        name,
        line: `C1 ${name}: nome sem 14 dígitos iniciais; crie com node scripts/nova-migracao.mjs <slug>`,
      });
    } else if (baseCarimbos.has(car)) {
      violations.push({
        rule: "C2",
        name,
        line: `C2 ${name}: carimbo ${car} já existe em diretório da base; use um carimbo único (node scripts/nova-migracao.mjs <slug>)`,
      });
    }
  }
  for (const [car, nomes] of porCarimbo) {
    if (nomes.length >= 2) {
      violations.push({
        rule: "C2",
        name: nomes.join(", "),
        line: `C2 ${car}: ${nomes.length} migrações novas com o mesmo carimbo (${nomes.join(", ")}); recarimbre uma delas com node scripts/main-fluida/carimbos.mjs --recarimbar <dir>`,
      });
    }
  }
  // C3 (M3: `<=` — trocar por `<` deixa o carimbo IGUAL ao maior da base passar e quebra o teste).
  for (const name of novas) {
    const car = carimboDe(name);
    if (CARIMBO_RE.test(car) && maxBaseCarimbo && car <= maxBaseCarimbo) {
      violations.push({
        rule: "C3",
        name,
        line: `C3 ${name}: carimbo ${car} menor ou igual ao maior da base (${maxBaseCarimbo}); use node scripts/nova-migracao.mjs <slug>`,
      });
    }
  }
  return violations;
}

/**
 * Recusa de `--recarimbar` (M5): diretório que já existe na base não pode ser recarimbado.
 * @param {string} dir nome do diretório (ou caminho)
 * @param {string[]} baseNames
 */
export function recarimbarRecusado(dir, baseNames) {
  const nome = path.basename(dir);
  if (baseNames.includes(nome)) {
    return { recusado: true, motivo: `${nome} já existe na base; --recarimbar só vale para migração nova` };
  }
  return { recusado: false };
}

function git(args, { allowFailure = false } = {}) {
  try {
    return execFileSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" });
  } catch (error) {
    if (allowFailure) return null;
    throw error;
  }
}

function readDirNames() {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function baseNamesDe(ref) {
  // O slash final importa: `ls-tree -d <ref> prisma/migrations` devolve só o próprio
  // diretório (1 entrada); `prisma/migrations/` devolve os diretórios-filhos.
  const out = git(["ls-tree", "-d", "--name-only", ref, `${MIGRATIONS_RELPATH}/`]);
  const prefix = `${MIGRATIONS_RELPATH}/`;
  return out
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((p) => (p.startsWith(prefix) ? p.slice(prefix.length) : p));
}

/** Maior carimbo (14 dígitos) entre os diretórios-filhos de prisma/migrations em `ref`; `null` se o git falhar. */
export function maiorCarimboDaArvore(ref) {
  let nomes;
  try {
    nomes = baseNamesDe(ref);
  } catch {
    return null;
  }
  const carimbos = nomes.map(carimboDe).filter((c) => CARIMBO_RE.test(c));
  return carimbos.reduce((m, c) => (c > m ? c : m), "") || null;
}

function main() {
  const args = process.argv.slice(2);
  const prsAbertos = args.includes("--prs-abertos");
  const baseIdx = args.indexOf("--base");
  const recIdx = args.indexOf("--recarimbar");

  if (recIdx !== -1) {
    const dir = args[recIdx + 1];
    if (!dir) {
      process.stderr.write("--recarimbar exige o diretório: node scripts/main-fluida/carimbos.mjs --recarimbar <dir>\n");
      process.exit(2);
    }
    const ref = baseIdx !== -1 ? args[baseIdx + 1] : "origin/main";
    const baseNames = baseNamesDe(ref);
    const recusa = recarimbarRecusado(dir, baseNames);
    if (recusa.recusado) {
      process.stderr.write(`${recusa.motivo}\n`);
      process.exit(1);
    }
    const alvoAbs = path.resolve(repoRoot, dir);
    const nome = path.basename(alvoAbs);
    const disco = readDirNames();
    if (!disco.includes(nome)) {
      process.stderr.write(`${nome} não existe em ${MIGRATIONS_RELPATH}\n`);
      process.exit(1);
    }
    const maxMain = baseNames.reduce((m, n) => (n > m ? n : m), "");
    let prasMax = [];
    let aviso = "";
    try {
      const filesJson = execFileSync(
        "gh",
        ["pr", "list", "--state", "open", "--json", "files", "--jq", ".[].files[].path"],
        { cwd: repoRoot, encoding: "utf8" },
      );
      prasMax = carimbosDosArquivosDePr(filesJson.trim().split("\n").filter(Boolean));
    } catch {
      aviso = "aviso: sem rede/gh; ignorei os PRs abertos\n";
    }
    const novoCarimbo = alocarCarimbo({ agora: Date.now(), maxMain, prasMax });
    const slug = CARIMBO_RE.test(carimboDe(nome)) ? nome.slice(15) : nome;
    const novoNome = `${novoCarimbo}_${slug}`;
    const relAntigo = `${MIGRATIONS_RELPATH}/${nome}`;
    const relNovo = `${MIGRATIONS_RELPATH}/${novoNome}`;
    git(["mv", relAntigo, relNovo]);
    const mudanca = [`git mv ${relAntigo} ${relNovo}`];
    let citacoes;
    try {
      citacoes = git(["grep", "-lF", "--", nome], { allowFailure: true });
    } catch {
      citacoes = null;
    }
    if (citacoes) {
      for (const arquivo of citacoes.trim().split("\n").filter(Boolean)) {
        const abs = path.resolve(repoRoot, arquivo);
        const original = readFileSync(abs, "utf8");
        const trocado = original.split(nome).join(novoNome);
        if (trocado !== original) {
          writeFileSync(abs, trocado);
          mudanca.push(`troca ${nome} -> ${novoNome} em ${arquivo}`);
        }
      }
    }
    process.stdout.write(`${mudanca.join("\n")}\n${aviso}recarimbado ${nome} -> ${novoNome}\n`);
    return;
  }

  const ref = baseIdx !== -1 ? args[baseIdx + 1] : "origin/main";
  if (!ref) {
    process.stderr.write("uso: node scripts/main-fluida/carimbos.mjs --base <ref> [--prs-abertos]\n");
    process.exit(2);
  }
  const baseNames = baseNamesDe(ref);
  const novas = listarNovas(baseNames, readDirNames());
  const violations = auditarNovas({ baseNames, novas });

  let prSaiTres = false;
  if (prsAbertos) {
    try {
      const raw = execFileSync("gh", ["pr", "list", "--state", "open", "--json", "number,headRefName,files"], {
        cwd: repoRoot,
        encoding: "utf8",
      });
      const prs = JSON.parse(raw);
      const novosCarimbos = new Set(novas.map(carimboDe));
      for (const pr of prs) {
        const usados = new Set(carimbosDosArquivosDePr(pr.files?.map((f) => f.path) ?? []));
        for (const car of novosCarimbos) {
          if (usados.has(car)) {
            process.stdout.write(`PR #${pr.number} (${pr.headRefName}) já usa o carimbo ${car}\n`);
            prSaiTres = true;
          }
        }
      }
    } catch {
      process.stdout.write("aviso: sem rede/gh; não conferi os PRs abertos\n");
    }
  }

  if (violations.length) {
    for (const v of violations) process.stdout.write(`${v.line}\n`);
    process.exit(1);
  }
  if (prSaiTres) process.exit(3);
  process.stdout.write(
    `carimbos OK: ${novas.length} migração(ões) nova(s) sem colisão (base ${baseNames.length})\n`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}