import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { discoverPostgresSuites } from "../scripts/discover-postgres-suites.mjs";
import {
  DEFAULT_WEIGHTS_FILE,
  loadWeights,
  partitionFiles,
  resolvePartArg,
  unionOfParts,
  weighFile,
} from "../scripts/partition-tests.mjs";
import { EXCLUDED_FROM_DEFAULT_PARALLEL, expandTestFiles } from "../scripts/run-backend-tests.mjs";

// GUARD DA PARTIÇÃO EM FATIAS (matriz da CI: 6 partes em `backend`, 4 em `backend-postgres`).
//
// PROPRIEDADES QUE ESTE ARQUIVO TRAVA (mandato: "TODO arquivo roda em exatamente uma parte; o teste
// prova que a união das partes é igual ao conjunto e que não há repetido; arquivo novo sem peso também
// entra"):
//   P1 · união das fatias == conjunto de entrada (nada some);
//   P2 · nenhum arquivo repetido entre fatias (todo arquivo em EXATAMENTE uma);
//   P3 · arquivo NOVO (sem peso no mapa) entra numa fatia via reserva — nunca é descartado;
//   P4 · determinismo — mesma entrada duas vezes ⇒ mesma partição;
//   P5 · fatias não vazias e balanceadas (nicho: só cobertura/unicidade, não ótimo).

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const testsDir = path.join(repoRoot, "tests");
const PARTS = 4;
const BACKEND_PARTS = 6; // 28/12: a suíte do servidor encostava no teto de 45 min com 4 fatias

test("o processo Node executa a ordem recebida, sem reordenar por nome", () => {
  const files = ["z-heavy.mjs", "a-light.mjs"].map((file) => path.join(testsDir, "fixtures/runner-order", file));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [path.join(repoRoot, "scripts/backend-test-entry.mjs"), ...files], { encoding: "utf8", timeout: 10000, windowsHide: true, env });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /# tests 2/);
  assert.match(result.stdout, /# fail 0/);
  assert.ok(result.stdout.indexOf("ok 1 - heavy-first") >= 0, result.stdout);
  assert.ok(result.stdout.indexOf("ok 2 - light-second") >= 0, result.stdout);
});

test("a execução de cada fatia começa pelo maior custo, com desempate estável", () => {
  const weights = { reserveDbMs: 1, reserveNonDbMs: 1, files: {
    "tests/a.test.ts": 1, "tests/b.test.ts": 9, "tests/c.test.ts": 9,
  } };
  const input = ["tests/c.test.ts", "tests/a.test.ts", "tests/b.test.ts"];
  const parts = partitionFiles(input, weights, 1);
  assert.deepEqual(parts, [["tests/b.test.ts", "tests/c.test.ts", "tests/a.test.ts"]]);
  assert.deepEqual(input, ["tests/c.test.ts", "tests/a.test.ts", "tests/b.test.ts"]);
  assertCoverageNoDup(parts, [...input].sort());
});

test("o censo 07c tem custo medido e começa sua fatia sem perder cobertura", () => {
  const weights = loadWeights();
  const census = "tests/o6r07c-census-guard.test.ts";
  assert.equal(weights.files[census], 530595, "T0 + T12 no TAP verde, arredondados para cima");
  const full = serverFileSet();
  const parts = partitionFiles(full, weights, BACKEND_PARTS);
  const slice = parts.find((files) => files.includes(census));
  assert.ok(slice);
  assert.equal(slice[0], census);
  assertCoverageNoDup(parts, full);
});

/** Chave canônica "tests/<arquivo>" de um caminho absoluto ou relativo. */
function canonical(file) {
  const norm = String(file).split("\\").join("/");
  const idx = norm.lastIndexOf("tests/");
  return idx >= 0 ? norm.slice(idx) : norm;
}

function serverFileSet() {
  return expandTestFiles(testsDir)
    .filter((file) => !EXCLUDED_FROM_DEFAULT_PARALLEL.has(path.basename(file)))
    .map((file) => canonical(file))
    .sort();
}

function postgresFileSet() {
  return discoverPostgresSuites().byDestination.postgres.map((file) => canonical(file)).sort();
}

function assertCoverageNoDup(parts, fullSet) {
  const union = unionOfParts(parts).map((file) => canonical(file)).sort();
  assert.deepEqual(union, fullSet, "[P1/P2] união das fatias tem de ser o conjunto completo, sem repetir");

  const flat = parts.flat().length;
  assert.equal(flat, new Set(union).size, "[P2] cada arquivo exatamente uma vez — soma das fatias == tamanho do conjunto");
  const seen = new Set();
  for (const file of parts.flat()) {
    const c = canonical(file);
    assert.ok(!seen.has(c), `[P2] repetido: ${c}`);
    seen.add(c);
  }
}

test("resolvePartArg aceita i/N e rejeita malformado", () => {
  assert.deepEqual(resolvePartArg(["--part", "2/4"]), { index: 1, total: 4, rest: [] });
  assert.deepEqual(resolvePartArg(["--destination", "postgres", "--part", "3/4"]), { index: 2, total: 4, rest: ["--destination", "postgres"] });
  assert.equal(resolvePartArg(["--destination", "postgres"]), null);
  assert.throws(() => resolvePartArg(["--part", "abc"]));
  assert.throws(() => resolvePartArg(["--part", "5/4"]));
  assert.throws(() => resolvePartArg(["--part", "0/4"]));
});

test("arquivo de pesos existe, com reserva numérica e 637 arquivos medidos", () => {
  const weights = loadWeights();
  assert.equal(typeof weights.reserveDbMs, "number");
  assert.equal(typeof weights.reserveNonDbMs, "number");
  assert.ok(Object.keys(weights.files).length >= 637, "esperava pelo menos as 637 suítes do destino postgres medidas");
  assert.equal(weights.files["tests/access-profiles-screen-migration-drill-db.test.ts"] !== undefined, true);
  // arquivo NOVO (não medido): cai na reserva conforme o sufixo, e entra (peso > 0)
  assert.ok(weighFile("tests/nao-existe-db.test.ts", weights) >= weights.reserveDbMs);
  assert.equal(weighFile("tests/nao-existe.test.ts", weights), weights.reserveNonDbMs);
});

test("P1–P5 · suíte do SERVIDOR (run-backend-tests) partida em 6", () => {
  const weights = loadWeights();
  const full = serverFileSet();
  assert.ok(full.length > 100, `suíte do servidor tem de ter 100+ arquivos, veio ${full.length}`);

  const parts = partitionFiles(full, weights, BACKEND_PARTS);
  assert.equal(parts.length, BACKEND_PARTS);
  assertCoverageNoDup(parts, full);
  for (const slice of parts) assert.ok(slice.length > 0, "[P5] fatia não pode ser vazia");

  // P3 · arquivo novo (sem peso) entra numa fatia, nunca some
  const withNew = [...full, "tests/ci-partition-suite-nova-db.test.ts"];
  const partsNew = partitionFiles(withNew, weights, BACKEND_PARTS);
  assertCoverageNoDup(partsNew, withNew.map(canonical).sort());

  // P4 · determinismo
  assert.deepEqual(partitionFiles(full, weights, BACKEND_PARTS), parts);
});

test("P1–P5 · suíte do BANCO (run-postgres-tests, destino postgres) partida em 4", () => {
  const weights = loadWeights();
  const full = postgresFileSet();
  assert.ok(full.length > 0, "o destino postgres tem de ter suítes");

  const parts = partitionFiles(full, weights, PARTS);
  assert.equal(parts.length, PARTS);
  assertCoverageNoDup(parts, full);
  for (const slice of parts) assert.ok(slice.length > 0, "[P5] fatia não pode ser vazia");
  assert.deepEqual(partitionFiles(full, weights, PARTS), parts);
});

test("P5 · balanceamento por tempo: maior fatia não estoura 2× a média", () => {
  const weights = loadWeights();
  const full = postgresFileSet();
  const parts = partitionFiles(full, weights, PARTS);
  const cost = (slice) => slice.reduce((n, file) => n + weighFile(file, weights), 0);
  const costs = parts.map(cost);
  const mean = costs.reduce((a, b) => a + b, 0) / costs.length;
  const max = Math.max(...costs);
  // LPT com pesos medidos: folga de 2× a média é conservadora (não testa ótimo, só sanidade).
  assert.ok(max <= mean * 2, `desbalanceado: custos=${costs.map(Math.round).join(", ")} mean=${Math.round(mean)} max=${Math.round(max)}`);
});

test("P3 · união com arquivo novo via --part não perde o arquivo", () => {
  const weights = loadWeights();
  const full = postgresFileSet();
  const fresh = "tests/ganha-peso-depois-db.test.ts";
  const parts = partitionFiles([...full, fresh], weights, PARTS);
  const union = unionOfParts(parts).map(canonical).sort();
  assert.ok(union.includes(fresh), `arquivo novo ${fresh} tem de entrar na união`);
});

for (const [job, part] of [["backend", "backend-part"], ["backend-postgres", "backend-postgres-part"]] as const) {
  test(`agregador ${job} exige resultado success das partes`, () => {
    const workflow = readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8").replace(/\r\n/g, "\n");
    const match = workflow.match(new RegExp(`^  ${job}:\\n([\\s\\S]*?)(?=^  [a-zA-Z][a-zA-Z0-9_-]*:|$(?![\\s\\S]))`, "m"));
    assert.ok(match, `job ${job} não encontrado`);
    const body = match[1];
    assert.match(body, new RegExp(`^    needs: ${part}$`, "m"));
    assert.match(body, /^    if: always\(\)$/m);
    assert.doesNotMatch(body, /^    continue-on-error:/m);
    const gate = [
      "      - name: Require successful partitions",
      "        env:",
      `          PARTS_RESULT: \${{ needs.${part}.result }}`,
      '        run: test "$PARTS_RESULT" = success',
      "",
      "      - name: Checkout",
    ].join("\n");
    assert.ok(body.includes(gate), `${job}: falta gate obrigatório e não tolerante para o resultado de ${part}`);
  });
}


// Localização do arquivo de pesos, para quem for depurar a CI: o agregador usa o mesmo DEFAULT.
test("DEFAULT_WEIGHTS_FILE aponta dentro de scripts/", () => {
  assert.ok(DEFAULT_WEIGHTS_FILE.endsWith(path.join("scripts", "ci-test-weights.json")));
});
