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
  for (const suite of [
    "tests/b-leg-m05-10-yard-payout-rule-route-db.test.ts",
    "tests/leg-m05-01-rules-db.test.ts",
    "tests/n9-yard-payout-rules-screen-migration-drill-db.test.ts",
    "tests/repasseconfirmagestao-db.test.ts",
    "tests/repasseindices-db.test.ts",
    "tests/repassereverte-db.test.ts",
  ]) {
    assert.ok(result.byDestination.postgres.includes(suite), `F3 de repasse deve rodar no backend-postgres: ${suite}`);
  }
  // Processo isolado: a HC1b (latência) e as suítes que seguram trava GLOBAL do caminho da criação de usuário
  // (concessao, senha, senha-corrida) ou dependem de nenhuma trava alheia (trava-rotas). Em paralelo no mesmo
  // banco, as barreiras das primeiras viravam 503 K14 nas vizinhas.
  // Completar o pátio (barreira de duas requisições) e o drill de feriados (papéis globais) também não toleram vizinhas.
  assert.deepEqual(result.byDestination["postgres-serial"], [
    "tests/b-leg-m03-05b-patio-charge-dispatch-db.test.ts",
    "tests/b-os-completar-patio-db.test.ts",
    "tests/bapporg2s_concessao-db.test.ts",
    "tests/bapporg2s_latencia-db.test.ts",
    "tests/bapporg2s_senha-corrida-db.test.ts",
    "tests/bapporg2s_senha-db.test.ts",
    "tests/bapporg2s_trava-rotas-db.test.ts",
    "tests/holidays-migration-drill-db.test.ts",
  ]);
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /\bSUITES=/);
  // A divisão em 4 fatias (chore/ci-em-partes) trocou o timeout único de 3600 s do job inteiro
  // por um timeout POR FATIA; a propriedade que fica guardada é: a suíte postgres continua a rodar
  // via run-postgres-tests.mjs --destination postgres --part, com timeout numérico (nunca sem limite).
  assert.match(workflow, /timeout \d+ node scripts\/run-postgres-tests\.mjs --destination postgres --part/);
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

test("CI: selecionado precisa ser executado e cada processo inválido derruba a execução", async (t) => {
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
  // O limite de tempo do runner anda só quando o teste manda: com o relógio de verdade, a partida do `node --test`
  // numa máquina disputada passava de 10 s e o runner matava o arquivo verde. Pelo mesmo motivo, um "vermelho" por
  // tempo esgotado contava como se a guarda tivesse mordido; agora cada caso diz por que foi recusado.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const green = await runPostgresFile(paths.green!, { timeoutMs: 10_000 });
  assert.equal(green.ok, true, green.output);
  const expected = {
    red: { fail: 1, skipped: 0, todo: 0, silent: 0 },
    skip: { fail: 0, skipped: 1, todo: 0, silent: 0 },
    todo: { fail: 0, skipped: 0, todo: 1, silent: 0 },
    silent: { fail: 0, skipped: 0, todo: 0, silent: 1 },
  } as const;
  for (const name of ["red", "skip", "todo", "silent"] as const) {
    const result = await runPostgresFile(paths[name]!, { timeoutMs: 10_000 });
    assert.equal(result.ok, false, `${name} não pode retornar verde`);
    assert.equal(result.timedOut, false, `${name}: recusado pela guarda, não pelo tempo`);
    const { fail, skipped, todo } = result.summary!;
    assert.deepEqual({ fail, skipped, todo, silent: result.silent!.length }, expected[name], `${name}: ${result.output}`);
  }
  const pending = runPostgresFile(paths.timeout!, { timeoutMs: 100 });
  t.mock.timers.tick(100);
  const timedOut = await pending;
  assert.equal(timedOut.ok, false, "timeout não pode retornar verde");
  assert.equal(timedOut.timedOut, true);
});

test("CI: o passo dedicado do HC1b roda serial e mantém o relógio como trava", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const lines = workflow.split(/\r?\n/);
  const jobStart = lines.findIndex((line) => /^ {2}backend-postgres:\s*$/.test(line));
  assert.ok(jobStart >= 0, "ci.yml perdeu o job backend-postgres");
  const nextJob = lines.findIndex((line, index) => index > jobStart && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line));
  const jobEnd = nextJob === -1 ? lines.length : nextJob;
  const stepStart = lines.findIndex((line, index) => index > jobStart && index < jobEnd && line.includes("- name: Route HC1b latency suite alone"));
  assert.ok(stepStart >= 0, "o passo Route HC1b latency suite alone precisa existir no job backend-postgres");
  const nextStep = lines.findIndex((line, index) => index > stepStart && /^ {6}- (name|uses):/.test(line));
  const step = lines.slice(stepStart, nextStep === -1 ? jobEnd : Math.min(nextStep, jobEnd)).join("\n");
  assert.match(step, /^\s+env:\s*$/m, "o passo dedicado precisa de env:");
  assert.match(step, /^\s+HC1B_RELOGIO:\s*gate\s*$/m, "o passo dedicado precisa exportar HC1B_RELOGIO: gate");
  assert.match(step, /--destination postgres-serial/, "o passo dedicado roda a suíte serial");
});

test("CI: o teste HC1b consulta o modo do relógio antes de medir e falha fechado", () => {
  const source = readFileSync(new URL("../tests/bapporg2s_latencia-db.test.ts", import.meta.url), "utf8");
  const call = source.indexOf("const relogio = modoRelogio(process.env);");
  assert.ok(call >= 0, "o teste HC1b precisa chamar modoRelogio(process.env)");
  assert.match(source, /if \("erro" in relogio\) \{\s*assert\.fail\(relogio\.erro\);/, "o erro do modo precisa derrubar o teste");
  const attempt = source.indexOf("await service.attempt(");
  assert.ok(attempt > call, "o modo do relógio é resolvido antes de medir");
  assert.match(source, /const relogioEhTrava = relogio\.modo === "gate";/, "o modo gate liga a trava do relógio");
  assert.match(source, /if \(relogioEhTrava\) \{\s*assert\.ok\(\s*median\(right\) < 300,/, "as medianas de 300 ms são trava no modo gate");
});
