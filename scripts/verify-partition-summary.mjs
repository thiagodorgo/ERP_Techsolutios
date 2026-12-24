#!/usr/bin/env node
// Agregador do job FINAL da matriz: confere que TODAS as fatias vieram, cada uma verde, e que
// o total de testes/arquivos é IGUAL ao da suíte inteira (nenhum arquivo sumiu nem dobrou na
// partição). Falha ALTO em qualquer violação; é um guard MONOTÔNICO (nunca transforma vermelho em verde).
//
// Uso:
//   node scripts/verify-partition-summary.mjs \
//     --expected-parts 4 --expected-tests 4005 --expected-files 637 \
//     --skip-budget 0 --expected-skipped 0 <tap1> <tap2> <tap3> <tap4>
//
// Semântica:
//   --expected-parts  P  => exige EXATAMENTE P arquivos de TAP (fatia ausente/cancelada = vermelho)
//   --expected-tests  N  => soma de "# tests" tem de ser N
//   --expected-files  N  => soma de "# files" tem de ser N (suítes que emitem "# files")
//   --skip-budget     B  => CADA fatia pode pular no máximo B testes
//   --expected-skipped S => soma dos pulos tem de ser S (o total conhecido da suíte inteira)

import { readFileSync } from "node:fs";

function readSummary(tap) {
  const text = readFileSync(tap, "utf8");
  const summary = {}; // tests/pass/fail/skipped/todo/cancelled/files
  for (const match of text.matchAll(/^# (tests|pass|fail|skipped|todo|cancelled|files) (\d+)$/gm)) {
    summary[match[1]] = Number(match[2]);
  }
  if (summary.tests === undefined) throw new Error(`${tap}: não achei "# tests" — fatia sem TAP legível`);
  return summary;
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

  const expectedParts = num("--expected-parts", taps.length);
  const expectedTests = num("--expected-tests");
  const expectedFiles = num("--expected-files", null);
  const skipBudget = num("--skip-budget", 0);
  const expectedSkipped = num("--expected-skipped", 0);

  if (expectedTests === null) throw new Error("faltou --expected-tests");
  if (taps.length !== expectedParts) {
    console.error(`[verify-partition] esperava ${expectedParts} fatia(s), vieram ${taps.length} — fatia ausente/cancelada?`);
    process.exit(1);
  }

  const summaries = taps.map((tap) => {
    try {
      return readSummary(tap);
    } catch (error) {
      console.error(`[verify-partition] ${error.message}`);
      process.exit(1);
    }
  });

  const add = (key) => summaries.reduce((n, s) => n + (s[key] ?? 0), 0);
  const totals = {};
  for (const key of ["tests", "pass", "fail", "skipped", "todo", "cancelled", "files"]) totals[key] = add(key);

  let bad = false;
  const note = (msg) => {
    console.error(`[verify-partition] ${msg}`);
    bad = true;
  };

  summaries.forEach((s, i) => {
    if (s.tests === 0) note(`fatia ${i + 1} (${taps[i]}) executou 0 teste`);
    if (s.fail !== 0) note(`fatia ${i + 1} (${taps[i]}) tem # fail ${s.fail}`);
    if (s.skipped > skipBudget) note(`fatia ${i + 1} (${taps[i]}) pulou ${s.skipped} > orçamento ${skipBudget}`);
    if ((s.todo ?? 0) !== 0) note(`fatia ${i + 1} (${taps[i]}) tem # todo ${s.todo}`);
    if ((s.cancelled ?? 0) !== 0) note(`fatia ${i + 1} (${taps[i]}) tem # cancelled ${s.cancelled}`);
  });

  if (totals.tests !== expectedTests) note(`# tests total ${totals.tests} != esperado ${expectedTests}`);
  if (expectedFiles !== null && totals.files !== expectedFiles) note(`# files total ${totals.files} != esperado ${expectedFiles}`);
  if (totals.fail !== 0) note(`# fail total ${totals.fail} != 0`);
  if (totals.skipped !== expectedSkipped) note(`# skipped total ${totals.skipped} != esperado ${expectedSkipped}`);

  console.log(
    `[verify-partition] ${taps.length} fatia(s) · tests ${totals.tests} · fail ${totals.fail} · ` +
      `skipped ${totals.skipped} · files ${totals.files}`,
  );

  if (bad) {
    process.exit(1);
  }
  console.log("[verify-partition] OK — união das fatias cobre a suíte inteira, sem repetido.");
}

main(process.argv.slice(2));