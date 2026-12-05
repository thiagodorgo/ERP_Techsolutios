import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { discoverPostgresSuites } from "../scripts/discover-postgres-suites.mjs";
import { missingExecutedFiles, runPostgresFile } from "../scripts/run-postgres-tests.mjs";

test("CI: seleção-base permanece coberta e suíte nova -db entra sem editar YAML", () => {
  const result = discoverPostgresSuites();
  assert.equal(result.basePreserved, true);
  assert.ok(result.byDestination.postgres.includes("tests/census-rls-db.test.ts"));
  // Processo isolado: a HC1b (latência) e as suítes que seguram trava GLOBAL do caminho da criação de usuário
  // (concessao, senha, senha-corrida) ou dependem de nenhuma trava alheia (trava-rotas). Em paralelo no mesmo
  // banco, as barreiras das primeiras viravam 503 K14 nas vizinhas.
  assert.deepEqual(result.byDestination["postgres-serial"], [
    "tests/bapporg2s_concessao-db.test.ts",
    "tests/bapporg2s_latencia-db.test.ts",
    "tests/bapporg2s_senha-corrida-db.test.ts",
    "tests/bapporg2s_senha-db.test.ts",
    "tests/bapporg2s_trava-rotas-db.test.ts",
  ]);
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /\bSUITES=/);
  assert.match(workflow, /timeout 3600 node scripts\/run-postgres-tests\.mjs --destination postgres/);
  assert.match(workflow, /set -o pipefail/);
});

test("CI: descobridor real emite seleção não vazia e SHA/caminhos", () => {
  const child = spawnSync(process.execPath, ["scripts/discover-postgres-suites.mjs", "--check", "--json"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.ok(result.byDestination.postgres.length > 0);
  assert.ok(result.selected.every(({ suite }: { suite: string }) => suite.startsWith("tests/") && suite.endsWith(".test.ts")));
});

test("CI: runner por arquivo mantém timeout, zero-skip/todo/cancelled e propaga falha", () => {
  const source = readFileSync(new URL("../scripts/run-postgres-tests.mjs", import.meta.url), "utf8");
  for (const marker of ["900_000", "summary.tests > 0", "summary.fail === 0", "summary.skipped === 0", "summary.todo", "summary.cancelled", "process.exitCode = 1"]) {
    assert.ok(source.includes(marker), `runner perdeu guarda: ${marker}`);
  }
});

test("CI: todo arquivo selecionado precisa aparecer entre os executados", () => {
  assert.deepEqual(missingExecutedFiles(["tests/a.test.ts", "tests/b.test.ts"], [{ file: "tests/a.test.ts" }]), [
    "tests/b.test.ts",
  ]);
  assert.deepEqual(missingExecutedFiles(["tests/a.test.ts"], [{ file: "tests/a.test.ts" }]), []);
});

test("CI: selecionado precisa ser executado e cada processo inválido derruba a execução", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "census-postgres-runner-"));
  const fixtures = {
    green: 'import test from "node:test"; test("green", () => {});',
    red: 'import assert from "node:assert/strict"; import test from "node:test"; test("red", () => assert.equal(1, 2));',
    skip: 'import test from "node:test"; test("skip", { skip: "controle" }, () => {});',
    todo: 'import test from "node:test"; test("todo", { todo: "controle" }, () => {});',
    silent: 'console.log("arquivo carregado sem registrar teste");',
    timeout: 'import test from "node:test"; test("timeout", async () => new Promise(() => {}));',
  } as const;
  const paths = Object.fromEntries(
    Object.entries(fixtures).map(([name, source]) => {
      const file = path.join(directory, `${name}.test.ts`);
      writeFileSync(file, source, "utf8");
      return [name, file];
    }),
  );
  const green = await runPostgresFile(paths.green!, { timeoutMs: 10_000 });
  assert.equal(green.ok, true, green.output);
  for (const name of ["red", "skip", "todo", "silent"] as const) {
    const result = await runPostgresFile(paths[name]!, { timeoutMs: 10_000 });
    assert.equal(result.ok, false, `${name} não pode retornar verde`);
  }
  const timedOut = await runPostgresFile(paths.timeout!, { timeoutMs: 100 });
  assert.equal(timedOut.ok, false, "timeout não pode retornar verde");
  assert.equal(timedOut.timedOut, true);
});
