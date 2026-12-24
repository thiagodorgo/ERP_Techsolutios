import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { discoverPostgresSuites } from "../scripts/discover-postgres-suites.mjs";
import { EXCLUDED_FROM_DEFAULT_PARALLEL, expandTestFiles } from "../scripts/run-backend-tests.mjs";
import {
  REPO_ROOT,
  canonicalFile,
  expectedFilesForDiscovery,
  parseSliceText,
  verifySlices,
} from "../scripts/verify-partition-summary.mjs";

// GUARD DO AGREGADOR DA MATRIZ (conserto do PR #1175 — contagem cravada).
//
// DEFEITO QUE ESTE ARQUIVO IMPEDE DE VOLTAR: o agregador dos jobs `backend`/`backend-postgres`
// comparava o total com `--expected-tests 14507/4005` e `--expected-files 637` ESCRITOS no
// ci.yml. Todo PR que criasse ou apagasse UM arquivo de teste ficava vermelho SEM defeito (o
// número cravado não acompanhava a suíte). O conserto remove o número: o esperado é RECOMPUTADO
// do commit com a MESMA descoberta dos runners, e a conferência é POR ARQUIVO (união do que cada
// fatia declara executar == descoberta, nome a nome).
//
// PROVAS (testes que ficam vermelhos sem o conserto — mandato):
//   (a) arquivo novo entra e o agregador fica VERDE sem editar número nenhum;
//   (b) arquivo que some de uma fatia = VERMELHO, com o nome;
//   (c) arquivo em duas fatias = VERMELHO;
//   (d) fatia ausente/cancelada = VERMELHO;
//   (e) pulado acima do orçamento = VERMELHO (por fatia e na soma).

const TESTS_DIR = path.join(REPO_ROOT, "tests");

/** Fatia sintética: o que o agregador lê de cada TAP de fatia. */
function slice(
  files: string[],
  over: Partial<Record<"tests" | "pass" | "fail" | "skipped" | "todo" | "cancelled", number>> = {},
  text = ["# duration_ms 1", "# file-results-begin", ...files.map((file) => `# executed ${file}`), "# file-results-end"].join("\n"),
) {
  return {
    label: `fatia`,
    files,
    text,
    summary: {
      tests: over.tests ?? Math.max(1, files.length),
      pass: over.pass ?? Math.max(1, files.length),
      fail: over.fail ?? 0,
      skipped: over.skipped ?? 0,
      todo: over.todo ?? 0,
      cancelled: over.cancelled ?? 0,
    },
  };
}

/** Ambientes: sem banco (skip não dispara) e com banco (skip com orçamento dispara). */
const SEM_BANCO = {};
const COM_BANCO = { DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/erp?schema=public" };

// ---------------------------------------------------------------------------
// (a) O esperado sai do commit, não de número escrito
// ---------------------------------------------------------------------------

test("(a) expectedFilesForDiscovery('backend') == descoberta do runner (sem 2ª cópia da regra)", () => {
  const oracle = expandTestFiles(TESTS_DIR)
    .filter((file) => !EXCLUDED_FROM_DEFAULT_PARALLEL.has(path.basename(file)))
    .map(canonicalFile)
    .sort();
  assert.deepEqual(expectedFilesForDiscovery("backend"), oracle);
});

test("(a) expectedFilesForDiscovery('postgres') == discoverPostgresSuites (sem 2ª cópia da regra)", () => {
  const oracle = discoverPostgresSuites().byDestination.postgres.map(canonicalFile).sort();
  assert.deepEqual(expectedFilesForDiscovery("postgres"), oracle);
});

test("(a) arquivo de teste NOVO entra no esperado SEM editar contagem nenhuma", () => {
  // Este próprio arquivo não existia quando o número 14.507 foi cravado: se o esperado viesse de
  // constante, este guard não estaria lá. A descoberta o inclui sozinha — prova (a) do mandato.
  const backend = expectedFilesForDiscovery("backend");
  assert.ok(
    backend.includes("tests/ci-partition-summary-guard.test.ts"),
    "o guard novo tem de entrar na descoberta do backend automaticamente",
  );
  // E um arquivo que mora em subpasta também entra (a descoberta é recursiva).
  assert.ok(
    backend.includes("tests/parties/party-registry-search-db.test.ts") ||
      backend.includes("tests/release/release-recipient-party.test.ts"),
    "subpastas da suíte também entram na descoberta",
  );
});

test("parseSliceText lê sumário e a lista `# file` de um TAP de fatia", () => {
  const tap = [
    "TAP version 13",
    "# file tests/a.test.ts",
    "# file tests/parties/b.test.ts",
    "1..3",
    "# tests 3",
    "# pass 3",
    "# fail 0",
    "# cancelled 0",
    "# skipped 0",
    "# todo 0",
    "",
  ].join("\n");

  const parsed = parseSliceText(tap, "f.tap");
  assert.deepEqual(parsed.files, ["tests/a.test.ts", "tests/parties/b.test.ts"]);
  assert.equal(parsed.summary.tests, 3);
  assert.equal(parsed.summary.skipped, 0);
});

test("parseSliceText sem `# tests` LANÇA (TAP ilegível é vermelho, nunca verde)", () => {
  assert.throws(() => parseSliceText("TAP version 13\nok 1 - algo\n", "f.tap"), /não achei "# tests"/);
});

test("canonicalFile reduz absoluto/relativo/backslash a `tests/<arquivo>`", () => {
  assert.equal(canonicalFile("E:\\ERP\\wt\\x\\tests\\a.test.ts"), "tests/a.test.ts");
  assert.equal(canonicalFile("/home/runner/work/tests/a.test.ts"), "tests/a.test.ts");
  assert.equal(canonicalFile("tests/a.test.ts"), "tests/a.test.ts");
  assert.equal(canonicalFile("tests\\parties\\b.test.ts"), "tests/parties/b.test.ts");
});

// ---------------------------------------------------------------------------
// (b) arquivo que some de uma fatia
// ---------------------------------------------------------------------------

test("(b) arquivo que some de uma fatia = VERMELHO, com o nome", () => {
  const result = verifySlices(
    [slice(["tests/a.test.ts"]), slice(["tests/b.test.ts"])],
    { expectedFiles: ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts"], discovery: "backend", env: SEM_BANCO },
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((p) => p.includes("tests/c.test.ts") && p.includes("faltando")),
    `tem de nomear o arquivo que sumiu: ${result.problems.join(" | ")}`,
  );
});

// ---------------------------------------------------------------------------
// (c) arquivo em duas fatias
// ---------------------------------------------------------------------------

test("(c) arquivo em duas fatias = VERMELHO, com o nome", () => {
  const result = verifySlices(
    [slice(["tests/a.test.ts", "tests/b.test.ts"]), slice(["tests/b.test.ts", "tests/c.test.ts"])],
    { expectedFiles: ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts"], discovery: "backend", env: SEM_BANCO },
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((p) => p.includes("tests/b.test.ts") && p.includes("repetido")),
    `tem de nomear o arquivo repetido: ${result.problems.join(" | ")}`,
  );
});

// ---------------------------------------------------------------------------
// (d) fatia ausente / cancelada
// ---------------------------------------------------------------------------

test("(d) fatia ausente = VERMELHO (esperava P fatias, vieram menos)", () => {
  const result = verifySlices(
    [slice(["tests/a.test.ts"]), slice(["tests/b.test.ts"]), slice(["tests/c.test.ts"])],
    { expectedParts: 4, expectedFiles: ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts", "tests/d.test.ts"], discovery: "backend", env: SEM_BANCO },
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((p) => p.includes("4") && p.includes("fatia")),
    `tem de acusar a fatia ausente: ${result.problems.join(" | ")}`,
  );
});

// ---------------------------------------------------------------------------
// (e) pulado acima do orçamento
// ---------------------------------------------------------------------------

test("(e) pulado acima do orçamento numa fatia = VERMELHO (com banco presente)", () => {
  const result = verifySlices(
    [slice(["tests/a.test.ts"], { skipped: 3 }), slice(["tests/b.test.ts"], { skipped: 0 })],
    { expectedFiles: ["tests/a.test.ts", "tests/b.test.ts"], skipBudget: 2, discovery: "backend", env: COM_BANCO },
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((p) => p.includes("> orçamento")),
    `tem de acusar o pulo acima do orçamento: ${result.problems.join(" | ")}`,
  );
});

test("(e) pulado acima do orçamento NA SOMA = VERMELHO (cada fatia dentro, total estoura)", () => {
  // Duas fatias, cada uma com 2 pulos (dentro do orçamento por fatia), total 4 > orçamento 2.
  const result = verifySlices(
    [slice(["tests/a.test.ts"], { skipped: 2 }), slice(["tests/b.test.ts"], { skipped: 2 })],
    { expectedFiles: ["tests/a.test.ts", "tests/b.test.ts"], skipBudget: 2, discovery: "backend", env: COM_BANCO },
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((p) => p.includes("soma de pulos")),
    `tem de acusar a soma acima do orçamento: ${result.problems.join(" | ")}`,
  );
});

test("(e) dentro do orçamento (por fatia e na soma) = VERDE, sem exigir igualdade", () => {
  // 2 pulos no total (um único slice), dentro do orçamento 2 — não exige == 2, aceita <= 2.
  const result = verifySlices(
    [slice(["tests/a.test.ts"], { skipped: 2 }), slice(["tests/b.test.ts"], { skipped: 0 }), slice(["tests/c.test.ts"], { skipped: 0 })],
    { expectedFiles: ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts"], skipBudget: 2, discovery: "backend", env: COM_BANCO },
  );
  assert.equal(result.ok, true, result.problems.join(" | "));
});

// ---------------------------------------------------------------------------
// Caso VERDE de referência (cobertura exata, sem falha, sem pulo)
// ---------------------------------------------------------------------------

test("cobertura exata em 4 fatias = VERDE (total de testes é só log, não gate)", () => {
  const result = verifySlices(
    [
      slice(["tests/a.test.ts", "tests/b.test.ts"]),
      slice(["tests/c.test.ts"]),
      slice(["tests/d.test.ts"]),
      slice(["tests/e.test.ts"]),
    ],
    {
      expectedParts: 4,
      expectedFiles: ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts", "tests/d.test.ts", "tests/e.test.ts"],
      discovery: "backend",
      env: SEM_BANCO,
    },
  );
  assert.equal(result.ok, true, result.problems.join(" | "));
  // O total de testes é informação de log, não gate: mesmo um total arbitrário passa, desde que
  // por arquivo a cobertura feche. Prova (a): acreção/redução de testes não quebra nada.
  assert.equal(result.totals.tests, 5);
});

// ---------------------------------------------------------------------------
// Piso por arquivo (arquivo da lista sem nenhum teste executado)
// ---------------------------------------------------------------------------

test("backend: arquivo declarado sem nenhum teste executado = VERMELHO, com o nome", () => {
  // Ponto top-level do TAP nomeado pelo caminho + `# suites 0` = arquivo que não registrou teste.
  const tapDeMudo = ["TAP version 13", "ok 1 - tests/mudo.test.ts", "# tests 1", "# suites 0", "# pass 1", "# fail 0", "# duration_ms 1", "# file-results-begin", "# executed tests/mudo.test.ts", "# file-results-end", ""].join("\n");
  const result = verifySlices(
    [slice(["tests/mudo.test.ts"], { tests: 1, pass: 1 }, tapDeMudo)],
    { expectedFiles: ["tests/mudo.test.ts"], discovery: "backend", env: SEM_BANCO },
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((p) => p.includes("tests/mudo.test.ts") && p.includes("sem nenhum teste")),
    `tem de nomear o arquivo mudo: ${result.problems.join(" | ")}`,
  );
});

test("postgres: arquivo declarado sem linha `ok [postgres-suite]` = VERMELHO, com o nome", () => {
  // O TAP do postgres traz `[postgres-suite] ok <arquivo>` por arquivo executado. Arquivo sem `ok`
  // (não rodou, ou rodou com teste=0/fail/skip) = piso por arquivo violado.
  const result = verifySlices(
    [slice(["tests/a-db.test.ts"], { tests: 1, pass: 1 }, "[postgres-suite] not ok tests/a-db.test.ts")],
    { expectedFiles: ["tests/a-db.test.ts"], discovery: "postgres", env: SEM_BANCO },
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((p) => p.includes("tests/a-db.test.ts") && p.includes("sem nenhum teste")),
    `tem de nomear o arquivo sem ok: ${result.problems.join(" | ")}`,
  );
});

test("backend: arquivo declarado mas ausente de todos os resultados do processo = VERMELHO", () => {
  const tap = [
    "TAP version 13",
    "# file tests/a.test.ts",
    "# file tests/omitido.test.ts",
    "ok 1 - teste presente",
    "# tests 1", "# pass 1", "# fail 0", "# cancelled 0", "# skipped 0", "# todo 0", "# duration_ms 1",
    "# file-results-begin", "# executed tests/a.test.ts", "# file-results-end", "",
  ].join("\n");
  const result = verifySlices([parseSliceText(tap)], {
    expectedFiles: ["tests/a.test.ts", "tests/omitido.test.ts"], discovery: "backend", env: SEM_BANCO,
  });
  assert.equal(result.ok, false, "declaração não é prova de execução");
  assert.ok(result.problems.some((p) => p.includes("tests/omitido.test.ts") && p.includes("sem nenhum teste")));
});

test("backend: runner real registra conclusão das duas fixtures e agregador confere", () => {
  const fixtures = ["a", "b"].map((name) => `tests/fixtures/ci-partition-execution/${name}.fixture.mjs`);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.DATABASE_URL;
  const run = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts/run-backend-tests.mjs"), "--part", "1/1", ...fixtures], {
    cwd: REPO_ROOT, env, encoding: "utf8", timeout: 60_000,
  });
  assert.equal(run.error, undefined, run.error?.message);
  const result = verifySlices([parseSliceText(run.stdout)], {
    expectedFiles: fixtures, discovery: "backend", env: SEM_BANCO,
  });
  assert.equal(result.ok, true, result.problems.join(" | "));
  assert.equal(run.status, 0, run.stderr);
});

test("backend: texto de teste antes do rodapé do reporter não comprova outro arquivo", () => {
  const tap = [
    "# file tests/a.test.ts", "# file tests/omitido.test.ts",
    "# executed tests/omitido.test.ts", // saída de teste, não testemunho do reporter
    "ok 1 - teste presente", "# tests 1", "# pass 1", "# fail 0", "# duration_ms 10",
    "# file-results-begin", "# executed tests/a.test.ts", "# file-results-end", "",
  ].join("\n");
  const result = verifySlices([parseSliceText(tap)], {
    expectedFiles: ["tests/a.test.ts", "tests/omitido.test.ts"], discovery: "backend", env: SEM_BANCO,
  });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes("tests/omitido.test.ts") && p.includes("sem nenhum teste")));
});

test("backend: testemunho de outro workspace mantém a identidade tests/", () => {
  const tap = [
    "# file tests/a.test.ts", "ok 1 - teste", "# tests 1", "# pass 1", "# fail 0", "# duration_ms 1",
    "# file-results-begin", "# executed /home/runner/work/outro/workspace/tests/a.test.ts", "# file-results-end", "",
  ].join("\n");
  const result = verifySlices([parseSliceText(tap)], { expectedFiles: ["tests/a.test.ts"], discovery: "backend", env: SEM_BANCO });
  assert.equal(result.ok, true, result.problems.join(" | "));
});

test("postgres: fatia com todos os arquivos `ok` = VERDE (piso por arquivo satisfeito)", () => {
  const tapOk = [
    "# file tests/a-db.test.ts",
    "# file tests/b-db.test.ts",
    "[postgres-suite] ok tests/a-db.test.ts",
    "[postgres-suite] ok tests/b-db.test.ts",
    "1..4",
    "# tests 4",
    "# pass 4",
    "# fail 0",
    "# skipped 0",
    "# todo 0",
    "",
  ].join("\n");
  const parsed = parseSliceText(tapOk, "pg.tap");
  const result = verifySlices([parsed], { expectedFiles: ["tests/a-db.test.ts", "tests/b-db.test.ts"], discovery: "postgres", env: COM_BANCO, skipBudget: 0 });
  assert.equal(result.ok, true, result.problems.join(" | "));
});