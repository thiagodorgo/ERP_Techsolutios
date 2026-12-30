#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { discoverPostgresSuites } from "./discover-postgres-suites.mjs";
import { findSilentTestFiles, parseTapSummary } from "./run-backend-tests.mjs";
import { loadWeights, partitionFiles, resolvePartArg, weighFile } from "./partition-tests.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const m09RehearsalFile = "tests/leg-m09-07-rehearsal-db.test.ts";
const m09ReceiptVersion = "m09_rehearsal@1";

export function m09RehearsalReceipts({ file, ok, output }) {
  if (!ok || file !== m09RehearsalFile) return [];
  const receipts = [];
  const prefix = '# {"version":"' + m09ReceiptVersion + '"';
  for (const line of output.split(/\r?\n/)) {
    const diagnostic = line.trim();
    if (!diagnostic.startsWith(prefix)) continue;
    let receipt;
    try {
      receipt = JSON.parse(diagnostic.slice(2));
    } catch {
      return [];
    }
    const { version, status, executionRef, batchRef, outcomeSha256, snapshotSha256, scopeSha256, elapsedMs } = receipt;
    const digests = [executionRef, batchRef, outcomeSha256, snapshotSha256, scopeSha256];
    if (status !== "ready" || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0 ||
        !digests.every((value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value))) return [];
    receipts.push({ version, status, executionRef, batchRef, outcomeSha256, snapshotSha256, scopeSha256, elapsedMs });
  }
  if (receipts.length !== 2) return [];
  const [first, second] = receipts;
  if (first.executionRef === second.executionRef || first.batchRef === second.batchRef ||
      first.outcomeSha256 !== second.outcomeSha256 || first.snapshotSha256 !== second.snapshotSha256 ||
      first.scopeSha256 !== second.scopeSha256) return [];
  return receipts;
}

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

export function formatPostgresFailure(failure) {
  const detail = failure.file === m09RehearsalFile
    ? "O ensaio M09 não produziu um par de recibos aprovados. Consulte o placar da suíte."
    : failure.output;
  return `[postgres-suite-failure] ${failure.file}\n${detail}`;
}

export async function runPostgresSuites(destination = "postgres", part = null) {
  if (!['postgres', 'postgres-serial'].includes(destination)) throw new Error(`destino inválido: ${destination}`);
  const concurrency = destination === "postgres-serial" ? 1 : Number(process.env.POSTGRES_TEST_CONCURRENCY ?? 4);
  let files = discoverPostgresSuites().byDestination[destination];
  if (files.length === 0) throw new Error(`nenhuma suíte para ${destination}`);

  // `--part i/N` (matriz de 4 partes da CI): fatia SOMENTE o destino `postgres` (o grosso, 637 arquivos).
  // O `postgres-serial` (latência, 5 arquivos) continua SOZINHO e inteiro — a fatia não o divide.
  if (part && destination === "postgres") {
    const weights = loadWeights();
    const slices = partitionFiles(files, weights, part.total);
    // Os mais longos começam primeiro: um arquivo de minutos no fim da fila corre sozinho e estoura o limite.
    files = [...slices[part.index]].sort((a, b) => weighFile(b, weights) - weighFile(a, weights));
    console.log(`[postgres-suite] fatia ${part.index + 1}/${part.total}: ${files.length}/${slices.reduce((n, s) => n + s.length, 0)} arquivo(s)`);
    // Lista EXATA que esta fatia vai executar (e passar ao `node --test` arquivo a arquivo),
    // gravada no TAP para o agregador conferir cobertura por arquivo (sem contagem cravada).
    for (const file of files) console.log(`# file ${file}`);
  }
  const results = new Array(files.length);
  let cursor = 0;
  async function worker() {
    while (cursor < files.length) {
      const index = cursor++;
      results[index] = await runPostgresFile(files[index]);
      const item = results[index];
      if (item.ok && item.file === m09RehearsalFile) {
        const receipts = m09RehearsalReceipts(item);
        if (receipts.length === 0) item.ok = false;
        for (const receipt of receipts) console.log("# " + JSON.stringify(receipt));
      }
      console.log(`[postgres-suite] ${item.ok ? "ok" : "not ok"} ${item.file} ${item.summary ? JSON.stringify(item.summary) : item.error}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  const missing = missingExecutedFiles(files, results);
  const failures = [
    ...results.filter(({ ok }) => !ok),
    ...missing.map((file) => ({ file, ok: false, output: "arquivo selecionado não foi executado" })),
  ];
  for (const failure of failures) console.error(formatPostgresFailure(failure));
  const totals = results.reduce(
    (sum, item) => {
      for (const key of ["tests", "pass", "fail", "skipped", "cancelled", "todo"]) sum[key] += item.summary?.[key] ?? 0;
      return sum;
    },
    { tests: 0, pass: 0, fail: 0, skipped: 0, cancelled: 0, todo: 0 },
  );
  console.log(`1..${totals.tests}`);
  for (const key of ["tests", "pass", "fail", "cancelled", "skipped", "todo"]) console.log(`# ${key} ${totals[key]}`);
  return { ok: failures.length === 0, failures, results, totals };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const destinationArg = process.argv.indexOf("--destination");
  const destination = destinationArg >= 0 ? process.argv[destinationArg + 1] : "postgres";
  const part = resolvePartArg(process.argv.slice(2));
  const result = await runPostgresSuites(destination, part);
  if (!result.ok) process.exitCode = 1;
}
