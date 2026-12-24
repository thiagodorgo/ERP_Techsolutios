#!/usr/bin/env node
// Agregador do job FINAL da matriz (backend e backend-postgres). CONFERE A COBERTURA POR
// ARQUIVO, nunca por número escrito: o conjunto esperado é RECOMPUTADO da MESMA descoberta que
// os runners usam — backend resolve com `expandTestFiles` de scripts/run-backend-tests.mjs (menos
// `EXCLUDED_FROM_DEFAULT_PARALLEL`); postgres com `discoverPostgresSuites` de
// scripts/discover-postgres-suites.mjs. Não há segunda cópia da regra: é a MESMA função importada.
//
// Cada fatia grava no próprio TAP a lista EXATA de arquivos que passou ao `node --test`
// (linhas `# file <caminho>`). O agregador compara a UNIÃO dessas listas com o esperado, nome a
// nome: nenhum faltando, nenhum repetido, nenhum sobrando. O total de testes (`# tests`) vira
// INFORMAÇÃO de log — não é mais gate; um arquivo novo ou removido não quebra nenhum número
// escrito. O piso é por ARQUIVO: arquivo da lista sem nenhum teste executado é vermelho (backend:
// evento de conclusão por arquivo e ponto top-level para arquivos vazios; postgres: linha `[postgres-suite] ok <arquivo>`).
// Pulados: orçamento NOMEADO (o mesmo que os runners já têm — SKIP_BUDGET_DB=2 no servidor, zero
// no postgres), conferido por fatia e na soma, SEM exigir igualdade.
//
// Uso:
//   node scripts/verify-partition-summary.mjs \
//     --expected-parts 4 --discovery backend --skip-budget 2 <tap1> <tap2> <tap3> <tap4>
//   node scripts/verify-partition-summary.mjs \
//     --expected-parts 4 --discovery postgres --skip-budget 0 <tap1> <tap2> <tap3> <tap4>
//
// Semântica:
//   --expected-parts P => exige EXATAMENTE P arquivos de TAP (fatia ausente/cancelada = vermelho)
//   --discovery D      => backend|postgres: de onde recomputar o conjunto esperado de arquivos
//   --skip-budget B    => orçamento NOMEADO de pulos; `> B` numa fatia ou na soma = vermelho

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { discoverPostgresSuites } from "./discover-postgres-suites.mjs";
import {
  EXCLUDED_FROM_DEFAULT_PARALLEL,
  evaluateDbSkipBudget,
  expandTestFiles,
  findSilentTestFiles,
  findUnreportedTestFiles,
} from "./run-backend-tests.mjs";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TESTS_DIR = path.join(REPO_ROOT, "tests");

/** Chave canônica "tests/<arquivo>" de um caminho absoluto ou relativo (comparação nome a nome). */
export function canonicalFile(file) {
  const norm = String(file).split("\\").join("/");
  const idx = norm.lastIndexOf("tests/");
  return idx >= 0 ? norm.slice(idx) : norm;
}

/**
 * Extrai de um TAP de fatia o sumário (# tests/pass/fail/skipped/todo/cancelled) e a lista
 * declarada de arquivos (`# file <caminho>`). Lança se `# tests` estiver ausente — TAP ilegível é
 * vermelho, nunca verde.
 */
export function parseSliceText(text, label = "<tap>") {
  /** @type {Record<string, number>} */
  const summary = {};
  for (const match of text.matchAll(/^# (tests|pass|fail|skipped|todo|cancelled) (\d+)$/gm)) {
    summary[match[1]] = Number(match[2]);
  }
  if (summary.tests === undefined) throw new Error(`${label}: não achei "# tests" — fatia sem TAP legível`);

  const files = [];
  for (const match of text.matchAll(/^# file (.+)$/gm)) {
    const value = match[1].trim();
    if (value !== "") files.push(value);
  }
  return { text, label, summary, files };
}

/** Lê um arquivo de TAP de fatia do disco. */
export function readSliceTap(tapPath) {
  return parseSliceText(readFileSync(tapPath, "utf8"), tapPath);
}

/** Recomputa o conjunto ESPERADO com a MESMA descoberta que o runner daquela suíte usa. */
export function expectedFilesForDiscovery(discovery) {
  if (discovery === "backend") {
    return expandTestFiles(TESTS_DIR)
      .filter((file) => !EXCLUDED_FROM_DEFAULT_PARALLEL.has(path.basename(file)))
      .map(canonicalFile)
      .sort();
  }
  if (discovery === "postgres") {
    return discoverPostgresSuites().byDestination.postgres.map(canonicalFile).sort();
  }
  throw new Error(`[verify-partition] --discovery desconhecida: ${discovery} (use backend|postgres)`);
}

/**
 * Postgres: o TAP da fatia traz `[postgres-suite] ok|not ok <arquivo>` por arquivo executado
 * (impresso por scripts/run-postgres-tests.mjs). `ok` só acontece quando aquele arquivo executou
 * > 0 teste, com fail/skip/todo/cancelled zero — por isso "arquivo na lista sem linha `ok`" é o
 * piso por arquivo desta suíte, medido direto do TAP.
 */
function postgresOkStatus(text) {
  const status = new Map();
  for (const match of text.matchAll(/^\[postgres-suite\] (ok|not ok) (\S+)/gm)) {
    status.set(canonicalFile(match[2]), match[1]);
  }
  return status;
}

/**
 * Núcleo da conferência. `slices` é uma lista de { summary, files, text, label }. Devolve
 * { ok, problems, totals }; cada problem é UMA linha que NOMEIA o arquivo/a fatia que viola.
 * @param {Array<{summary: Record<string, number>, files: string[], text: string, label: string}>} slices
 * @param {{expectedFiles?: string[], skipBudget?: number, expectedParts?: number, discovery?: string, env?: NodeJS.ProcessEnv, repoRoot?: string}} [options]
 */
export function verifySlices(
  slices,
  {
    expectedFiles,
    skipBudget = 0,
    expectedParts = slices.length,
    discovery = "backend",
    env = process.env,
    repoRoot = REPO_ROOT,
  } = {},
) {
  const problems = [];
  const note = (msg) => problems.push(msg);
  const sum = (key) => slices.reduce((n, s) => n + (s.summary[key] ?? 0), 0);

  if (slices.length !== expectedParts) {
    note(`esperava ${expectedParts} fatia(s), vieram ${slices.length} — fatia ausente/cancelada?`);
  }

  // Cobertura por arquivo: união do que as fatias declaram vs esperado, nome a nome.
  const declaredCount = new Map();
  for (const s of slices) {
    for (const raw of s.files) {
      const c = canonicalFile(raw);
      declaredCount.set(c, (declaredCount.get(c) ?? 0) + 1);
    }
  }
  for (const [file, count] of declaredCount) {
    if (count > 1) note(`arquivo em ${count} fatias (repetido): ${file}`);
  }
  const expectedSet = new Set(expectedFiles);
  for (const file of declaredCount.keys()) {
    if (!expectedSet.has(file)) note(`arquivo sobrando (fora da descoberta): ${file}`);
  }
  for (const file of expectedFiles) {
    if (!declaredCount.has(file)) note(`arquivo faltando (nenhuma fatia executou): ${file}`);
  }

  slices.forEach((s, i) => {
    if (s.files.length === 0) note(`fatia ${i + 1} (${s.label}) declarou 0 arquivo`);
    if (s.summary.tests === 0) note(`fatia ${i + 1} (${s.label}) executou 0 teste`);
    if (s.summary.fail !== 0) note(`fatia ${i + 1} (${s.label}) tem # fail ${s.summary.fail}`);
    if ((s.summary.todo ?? 0) !== 0) note(`fatia ${i + 1} (${s.label}) tem # todo ${s.summary.todo}`);
    if ((s.summary.cancelled ?? 0) !== 0) note(`fatia ${i + 1} (${s.label}) tem # cancelled ${s.summary.cancelled}`);

    // Orçamento de skip NOMEADO, por fatia (mesma semântica do runner: evaluateDbSkipBudget).
    const sliceSkip = evaluateDbSkipBudget(s.summary, env, skipBudget);
    if (sliceSkip.exceeded) {
      note(`fatia ${i + 1} (${s.label}) pulou ${s.summary.skipped} > orçamento ${skipBudget}`);
    }

    // Piso por arquivo: arquivo da lista sem nenhum teste executado é vermelho (se o TAP der para medir).
    if (discovery === "backend") {
      const silent = [...new Set([...findSilentTestFiles(s.text, s.files, repoRoot), ...findUnreportedTestFiles(s.text, s.files, repoRoot)])];
      for (const file of silent) note(`arquivo sem nenhum teste executado: ${file} (fatia ${i + 1})`);
    } else if (discovery === "postgres") {
      const status = postgresOkStatus(s.text);
      for (const raw of s.files) {
        const file = canonicalFile(raw);
        if (status.get(file) !== "ok") note(`arquivo sem nenhum teste executado (ok ausente): ${file} (fatia ${i + 1})`);
      }
    }
  });

  // Pulados NA SOMA: o orçamento nomeado vale no total também, sem exigir igualdade (<= B).
  const totalSkipped = sum("skipped");
  if (evaluateDbSkipBudget({ skipped: totalSkipped }, env, skipBudget).exceeded) {
    note(`soma de pulos ${totalSkipped} > orçamento ${skipBudget}`);
  }

  const totalFail = sum("fail");
  if (totalFail !== 0) note(`# fail total ${totalFail} != 0`);

  return {
    ok: problems.length === 0,
    problems,
    totals: {
      tests: sum("tests"),
      pass: sum("pass"),
      fail: totalFail,
      skipped: totalSkipped,
      todo: sum("todo"),
      cancelled: sum("cancelled"),
    },
  };
}

function main(argv) {
  const flags = [];
  const taps = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) flags.push([argv[i], argv[i + 1]]), i++;
    else taps.push(argv[i]);
  }
  const get = (name) => {
    const found = flags.find(([f]) => f === name);
    return found ? found[1] : undefined;
  };
  const num = (name, fallback = null) => {
    const raw = get(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) throw new Error(`--${name.slice(2)} inválido: ${raw}`);
    return value;
  };

  const discovery = get("--discovery");
  if (discovery !== "backend" && discovery !== "postgres") {
    throw new Error("faltou/desconhecida --discovery (use backend|postgres)");
  }
  const expectedParts = num("--expected-parts", taps.length);
  const skipBudget = num("--skip-budget", 0);
  const expectedFiles = expectedFilesForDiscovery(discovery);

  const slices = [];
  for (const tap of taps) {
    try {
      slices.push(readSliceTap(tap));
    } catch (error) {
      console.error(`[verify-partition] ${error.message}`);
      process.exit(1);
    }
  }

  const result = verifySlices(slices, { expectedFiles, skipBudget, expectedParts, discovery });

  console.log(
    `[verify-partition] ${slices.length}/${expectedParts} fatia(s) · esperado ${expectedFiles.length} arquivo(s) · ` +
      `tests ${result.totals.tests} · pass ${result.totals.pass} · fail ${result.totals.fail} · ` +
      `skipped ${result.totals.skipped} (orçamento ${skipBudget}) · todo ${result.totals.todo} · cancelled ${result.totals.cancelled}`,
  );
  for (const problem of result.problems) console.error(`[verify-partition] ${problem}`);

  if (!result.ok) process.exit(1);
  console.log(
    `[verify-partition] OK — união das fatias == descoberta (${expectedFiles.length} arquivos), sem falta, sem repetido, sem sobra; pulos dentro do orçamento.`,
  );
}

const invokedPath = process.argv[1];
const isDirectRun =
  invokedPath !== undefined &&
  (import.meta.url === pathToFileURL(invokedPath).href || path.basename(invokedPath) === "verify-partition-summary.mjs");

if (isDirectRun) {
  main(process.argv.slice(2));
}