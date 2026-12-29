import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

// B-LEG-M09-07 · 07a — evidência do censo versionado: todo evidence_ref do
// docs/migracao-legado/m09/rastreabilidade.csv aponta um arquivo que existe na ref,
// uma linha real e não vazia; quando o arquivo é de teste, a linha citada declara o
// título do teste (test/it/describe). Referência repetida entre itens é recusada
// (A-03: evidência duplicada bloqueia). Valores fechados, sem texto livre.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n").trimEnd().split("\n");

const STATUS = new Set(["pendente", "comprovado"]);
const KINDS_COMPROVADO = new Set(["teste", "codigo", "misto"]);
const KINDS_PENDENTE = new Set(["pendente", "entrega_pendente", "referencia_a_conferir"]);
const TEST_FILE = /\.test\.(?:ts|tsx|mjs)$/;
const TITLE_LINE = /^\s*(?:await\s+)?(?:t\.)?(?:test|it|describe)\s*\(\s*[`"']/;

function rows() {
  const lines = read("docs/migracao-legado/m09/rastreabilidade.csv");
  assert.equal(lines.shift(), "item_id;bloco;como_resolve;evidence_ref;evidence_kind;status");
  return lines.map((line) => {
    const cells = line.split(";");
    assert.equal(cells.length, 6, `esperava 6 colunas: ${line.slice(0, 60)}`);
    return cells as [string, string, string, string, string, string];
  });
}

function checkRef(id: string, ref: string) {
  const match = /^(.*):(\d+)$/.exec(ref);
  assert.ok(match, `${id}: evidência precisa de arquivo:linha (veio "${ref}")`);
  const file = match![1]!;
  const line = Number(match![2]);
  assert.ok(file.length > 0 && Number.isSafeInteger(line) && line >= 1, `${id}: referência inválida "${ref}"`);
  assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), `${id}: arquivo não existe: ${file}`);
  const lines = read(file);
  assert.ok(line <= lines.length, `${id}: linha ${line} fora de ${file} (1..${lines.length})`);
  const text = lines[line - 1]!;
  assert.ok(text.trim().length > 0, `${id}: linha citada vazia em ${ref}`);
  const isTestFile = TEST_FILE.test(file);
  return { isTestFile, title: isTestFile && TITLE_LINE.test(text), text };
}

test("T-07A-EV toda evidence_ref aponta arquivo existente e título de teste citado existe", () => {
  const data = rows();
  assert.equal(data.length, 61);
  const seen = new Map<string, string>();
  const totals = { comprovado: 0, pendente: 0 };
  for (const [id, bloco, comoResolve, refCell, kind, status] of data) {
    assert.ok(id && bloco && comoResolve && refCell && kind && status, `${id}: célula vazia`);
    assert.ok(STATUS.has(status), `${id}: status "${status}" fora do conjunto fechado`);
    totals[status as keyof typeof totals] += 1;
    if (status === "pendente") {
      assert.ok(KINDS_PENDENTE.has(kind), `${id}: kind "${kind}" inválido para pendente`);
      if (kind === "pendente") {
        assert.equal(refCell, "pendente", `${id}: kind pendente exige evidence_ref pendente`);
        continue;
      }
      // Apontador parcial de entrega pendente: também tem de resolver na ref.
      for (const ref of refCell.split("|")) checkRef(id, ref);
      continue;
    }
    assert.ok(KINDS_COMPROVADO.has(kind), `${id}: kind "${kind}" inválido para comprovado`);
    const refs = refCell.split("|");
    assert.ok(refs.length >= 1 && refs.every((value) => value.length > 0), `${id}: comprovado sem referência`);
    let testRefs = 0;
    let otherRefs = 0;
    for (const ref of refs) {
      assert.ok(!seen.has(ref), `evidência duplicada entre itens: ${ref} (${seen.get(ref)} e ${id})`);
      seen.set(ref, id);
      const { isTestFile, title } = checkRef(id, ref);
      if (isTestFile) {
        testRefs += 1;
        assert.ok(title, `${id}: linha citada em ${ref} não declara título de teste (test/it/describe)`);
      } else {
        otherRefs += 1;
      }
    }
    if (kind === "teste") assert.ok(testRefs >= 1 && otherRefs === 0, `${id}: kind teste exige somente referências de teste`);
    if (kind === "codigo") assert.ok(otherRefs >= 1 && testRefs === 0, `${id}: kind codigo exige somente referências de código`);
    if (kind === "misto") assert.ok(testRefs >= 1 && otherRefs >= 1, `${id}: kind misto exige referência de teste e de código`);
  }
  assert.equal(totals.comprovado + totals.pendente, 61);
});

test("T-07A-EV vermelho-controle: arquivo ausente, linha fora e linha sem título são recusados", () => {
  assert.throws(() => checkRef("ctr", "tests/leg-m09-07-arquivo-inexistente.test.ts:1"), /arquivo não existe/);
  assert.throws(() => checkRef("ctr", "docs/migracao-legado/m09/rastreabilidade.csv:99999"), /fora de/);
  assert.throws(() => checkRef("ctr", "rastreabilidade-sem-caminho"), /arquivo:linha/);
  // Linha 10 do readiness declara um auxiliar, não um título: tem de ser recusada como título.
  const helper = checkRef("ctr", "tests/leg-m09-07-readiness.test.ts:10");
  assert.equal(helper.isTestFile, true);
  assert.equal(helper.title, false);
  // Controle positivo: linha que declara título é aceita.
  const titled = checkRef("ctr", "tests/leg-m09-07-readiness.test.ts:54");
  assert.equal(titled.title, true);
  assert.match(titled.text, /T-07A-01/);
});
