#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { discoverPostgresSuites } from "./discover-postgres-suites.mjs";
import { findSilentTestFiles, parseTapSummary } from "./run-backend-tests.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function runPostgresFile(file, options = {}) {
  const timeoutMs = options.timeoutMs ?? Number(process.env.POSTGRES_TEST_FILE_TIMEOUT_MS ?? 900_000);
  const cwd = options.cwd ?? root;
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--test", "--test-concurrency=1", "--test-reporter=tap", "--import", "tsx", file], {
      cwd,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      try {
        const summary = parseTapSummary(output);
        const silent = findSilentTestFiles(output, [file], cwd);
        const ok = status === 0 && !signal && !timedOut && summary.tests > 0 && summary.fail === 0 && summary.skipped === 0 && (summary.todo ?? 0) === 0 && (summary.cancelled ?? 0) === 0 && silent.length === 0;
        resolve({ file, status, signal, timedOut, summary, silent, ok, output });
      } catch (error) {
        resolve({ file, status, signal, timedOut, ok: false, error: error.message, output });
      }
    });
  });
}

export function missingExecutedFiles(selected, results) {
  const executed = new Set(results.map(({ file }) => file));
  return selected.filter((file) => !executed.has(file));
}

export async function runPostgresSuites(destination = "postgres") {
  if (!['postgres', 'postgres-serial'].includes(destination)) throw new Error(`destino inválido: ${destination}`);
  const concurrency = destination === "postgres-serial" ? 1 : Number(process.env.POSTGRES_TEST_CONCURRENCY ?? 4);
  const files = discoverPostgresSuites().byDestination[destination];
  if (files.length === 0) throw new Error(`nenhuma suíte para ${destination}`);
  const results = new Array(files.length);
  let cursor = 0;
  async function worker() {
    while (cursor < files.length) {
      const index = cursor++;
      results[index] = await runPostgresFile(files[index]);
      const item = results[index];
      console.log(`[postgres-suite] ${item.ok ? "ok" : "not ok"} ${item.file} ${item.summary ? JSON.stringify(item.summary) : item.error}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  const missing = missingExecutedFiles(files, results);
  const failures = [
    ...results.filter(({ ok }) => !ok),
    ...missing.map((file) => ({ file, ok: false, output: "arquivo selecionado não foi executado" })),
  ];
  for (const failure of failures) console.error(`[postgres-suite-failure] ${failure.file}\n${failure.output}`);
  const totals = results.reduce(
    (sum, item) => {
      for (const key of ["tests", "pass", "fail", "skipped", "cancelled", "todo"]) sum[key] += item.summary?.[key] ?? 0;
      return sum;
    },
    { tests: 0, pass: 0, fail: 0, skipped: 0, cancelled: 0, todo: 0 },
  );
  console.log(`1..${totals.tests}`);
  for (const key of ["tests", "pass", "fail", "cancelled", "skipped", "todo"]) console.log(`# ${key} ${totals[key]}`);
  console.log(`# files ${results.length}`);
  return { ok: failures.length === 0, failures, results, totals };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const destinationArg = process.argv.indexOf("--destination");
  const destination = destinationArg >= 0 ? process.argv[destinationArg + 1] : "postgres";
  const result = await runPostgresSuites(destination);
  if (!result.ok) process.exitCode = 1;
}
