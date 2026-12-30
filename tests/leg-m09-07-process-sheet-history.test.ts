import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { M09ProcessSheetRepository } from "../src/modules/reports/m09-process-sheet.repository.js";

const repository = new M09ProcessSheetRepository();
const tenantId = randomUUID();
const processId = randomUUID();

test("T-DFE-01 leitor mantém o número original e consulta só a página em uma instrução", async () => {
  let calls = 0;
  const tx = { $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
    calls++;
    const text = sql.join("?").replace(/\s+/g, " ");
    assert.match(text, /LEFT JOIN historical_records/);
    assert.match(text, /h\.source_key IS NOT NULL/);
    assert.match(text, /h\.tenant_id = \?::uuid/);
    assert.match(text, /m\.tenant_id = \?::uuid/);
    assert.match(text, /m\.target_id = ANY\(\?::uuid\[\]\)/);
    assert.match(text, /m\.target_model = 'ImpoundProcess'/);
    assert.match(text, /m\.source_table = 'veiculos'/);
    assert.match(text, /h\.source_system = m\.source_system/);
    assert.match(text, /h\.source_table = m\.source_table/);
    assert.match(text, /h\.source_key = m\.source_key/);
    assert.match(text, /h\.payload->'ve_num_dfe'/);
    assert.ok(!text.includes("h.payload AS") && !text.includes("SELECT *"));
    assert.equal(values.filter((value) => value === tenantId).length, 2);
    assert.deepEqual(values.find(Array.isArray), [processId]);
    return [{ processId, sourcePresent: true, fiscalNumber: "000123" }];
  } } as never;
  assert.deepEqual([...(await repository.readFiscalNumbers(tx, tenantId, [processId]))], [[processId, "000123"]]);
  assert.equal(calls, 1);
});

test("T-DFE-02 página vazia não lê histórico", async () => {
  const tx = { $queryRaw: async () => { assert.fail("página vazia não consulta"); } } as never;
  assert.equal((await repository.readFiscalNumbers(tx, tenantId, [])).size, 0);
});

test("T-DFE-03 ausência de DF-e não inventa número e mantém zero fornecido", async () => {
  for (const value of [null, "", "   "]) {
    const tx = { $queryRaw: async () => [{ processId, sourcePresent: true, fiscalNumber: value }] } as never;
    assert.equal((await repository.readFiscalNumbers(tx, tenantId, [processId])).size, 0);
  }
  const empty = { $queryRaw: async () => [] } as never;
  assert.equal((await repository.readFiscalNumbers(empty, tenantId, [processId])).size, 0);
  const zero = { $queryRaw: async () => [{ processId, sourcePresent: true, fiscalNumber: 0 }] } as never;
  assert.equal((await repository.readFiscalNumbers(zero, tenantId, [processId])).get(processId), "0");
});

test("T-DFE-04 resultado ambíguo recusa mesmo com números iguais ou ausentes", async () => {
  for (const numbers of [["1", "2"], ["1", "1"], [null, null], [null, "1"]]) {
    const tx = { $queryRaw: async () => numbers.map((fiscalNumber) => ({ processId, sourcePresent: true, fiscalNumber })) } as never;
    await assert.rejects(repository.readFiscalNumbers(tx, tenantId, [processId]), { reason: "export_failed" });
  }
});

test("T-DFE-05 resultado fora da página ou número inválido recusa o arquivo", async () => {
  const outside = { $queryRaw: async () => [{ processId: randomUUID(), sourcePresent: true, fiscalNumber: "123" }] } as never;
  await assert.rejects(repository.readFiscalNumbers(outside, tenantId, [processId]), { reason: "export_failed" });
  for (const fiscalNumber of [{ n: "123" }, ["123"], true, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const tx = { $queryRaw: async () => [{ processId, sourcePresent: true, fiscalNumber }] } as never;
    await assert.rejects(repository.readFiscalNumbers(tx, tenantId, [processId]), { reason: "export_failed" });
  }
});

test("T-DFE-10 mapa sem original não prova ausência de DF-e", async () => {
  const tx = { $queryRaw: async () => [{ processId, fiscalNumber: null, sourcePresent: false }] } as never;
  await assert.rejects(repository.readFiscalNumbers(tx, tenantId, [processId]), { reason: "export_failed" });
});
