import assert from "node:assert/strict";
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

// GUARD DA PARTIÇÃO EM FATIAS (matriz da CI: 8 partes em `backend`, 4 em `backend-postgres`).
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
const BACKEND_PARTS = 8; // 02/01: a fatia do censo de leitura de OS bateu o teto de 45 min com 6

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

test("P1–P5 · suíte do SERVIDOR (run-backend-tests) partida em 8", () => {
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

// O número de fatias vive em 5 lugares do ci.yml: se um ficar para trás, uma fatia some da soma ou nunca roda.
for (const job of ["backend", "postgres"] as const) {
  test(`ci.yml · ${job}: matriz, --part, laço, --expected-parts e lista de TAP dizem o mesmo número`, () => {
    const workflow = readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8").replace(/\r\n/g, "\n");
    const [matrixJob, upload, discovery] = job === "backend" ? ["backend-part", "backend-part", "backend"] : ["backend-postgres-part", "postgres-part", "postgres"];
    const start = workflow.indexOf(`\n  ${matrixJob}:\n`);
    const end = workflow.indexOf(`--discovery ${discovery}`, start);
    assert.ok(start >= 0 && end > start, `${job}: blocos da matriz e do agregador não encontrados`);
    const block = workflow.slice(start, workflow.indexOf("\n\n", end));
    const only = (pattern: RegExp) => {
      const found = [...block.matchAll(pattern)].map((match) => match[1]!);
      assert.equal(found.length, 1, `${job}: ${pattern} devia aparecer uma vez`);
      return found[0]!;
    };
    const parts = only(/^ {8}part: \[([\d, ]+)\]$/gm).split(", ").map(Number);
    assert.deepEqual(parts, parts.map((_, index) => index + 1));
    if (job === "backend") assert.equal(parts.length, BACKEND_PARTS);
    assert.equal(Number(only(/--part \$\{\{ matrix\.part \}\}\/(\d+) /g)), parts.length);
    assert.deepEqual(only(/for p in ([\d ]+); do/g).split(" ").map(Number), parts);
    assert.equal(Number(only(/--expected-parts (\d+) /g)), parts.length);
    assert.deepEqual(
      [...block.matchAll(new RegExp(`^ {12}parts/${upload}-(\\d+)/${upload}-(\\d+)\\.tap`, "gm"))].map((match) => [Number(match[1]), Number(match[2])]),
      parts.map((part) => [part, part]),
    );
  });
}

// Papel e permissão vivem em tabela: sem provisionar, o resultado depende de qual arquivo caiu antes na mesma fatia.
for (const [job, command, suite] of [
  ["backend-part", "npm run db:provision-rbac", "scripts/run-backend-tests.mjs --part"],
  ["backend-postgres-part", "npm run db:seed", "scripts/run-postgres-tests.mjs"],
] as const) {
  test(`ci.yml · ${job}: cada fatia provisiona os papéis depois das migrações e antes dos testes`, () => {
    const workflow = readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8").replace(/\r\n/g, "\n");
    const body = workflow.match(new RegExp(`^  ${job}:\\n([\\s\\S]*?)(?=^  [a-zA-Z][a-zA-Z0-9_-]*:)`, "m"))?.[1] ?? "";
    const migrate = body.indexOf("        run: npx prisma migrate deploy\n");
    const provision = body.indexOf(`        run: ${command}\n`);
    const tests = body.indexOf(suite);
    assert.ok(migrate >= 0 && provision > migrate && tests > provision, `${job}: migrar (${migrate}), provisionar (${provision}), testar (${tests})`);
  });
}

// Localização do arquivo de pesos, para quem for depurar a CI: o agregador usa o mesmo DEFAULT.
test("DEFAULT_WEIGHTS_FILE aponta dentro de scripts/", () => {
  assert.ok(DEFAULT_WEIGHTS_FILE.endsWith(path.join("scripts", "ci-test-weights.json")));
});