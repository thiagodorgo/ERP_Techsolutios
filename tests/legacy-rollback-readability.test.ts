// clcorte-2812 — a lista única do que a volta depois de abrir relê: o portão financeiro e a volta usam a mesma função.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { m04PrivateSourceTable } from "../src/modules/legacy-import/importers/m04.import.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import { blocksOpening, rereadableParityCell, unreadableAfterOpening, unreadableReason } from "../src/modules/legacy-import/rollback-readability.js";

const zero = { calculatedCents: "0", chargedCents: "0", paidCents: "0", refundedCents: "0", netCents: "0", balanceCents: "0" };
const table = (sourceTable: string, kind: "preservedKeys" | "heldKeys" | "structureOnlyKeys" = "preservedKeys") =>
  ({ sourceTable, sourceKeys: ["1"], preservedKeys: [], heldKeys: [], structureOnlyKeys: [], [kind]: ["1"] });
const settlement = (recordClass = "historical") => ({
  settlementKey: `s-${recordClass}`, recordClass, group: { process: "p", account: "c", month: "2026-11", beneficiary: "b" }, source: zero, target: zero,
});
const note = { documentKey: "n", type: "nfse", series: "1", status: "emitida", sourceCount: 1, targetCount: 1 };
const report = (change: Partial<LegacyReconciliationSnapshot>) => reconcileLegacySnapshot({
  batchId: "8f8f8f8f-1111-4111-8111-111111111111", tables: [], money: [], fiscal: [], media: [], parity: [], ...change,
});
const parityOf = (tables: LegacyReconciliationSnapshot["tables"], ...codes: string[]) =>
  unreadableAfterOpening(report({ tables, parity: codes.map((reportCode) => ({ reportCode, sourceCents: "0", targetCents: "0" })) }));

test("paridade: só coluna de dinheiro da lista, em tabela com linha guardada; a chave da linha é livre", () => {
  const all = ["m10_pagamentos", "m10_estornos", "conta_corrente", "plataforma_valores", m04PrivateSourceTable("contas")].map((name) => table(name));
  assert.deepEqual(parityOf(all,
    "m10_pagamentos.pag_pago", "m10_pagamentos.pag_saldo.77", "m10_estornos.est_valor", "conta_corrente.cc_saldo.001", "plataforma_valores.pv_valor", "m04fin__contas.ct_valor", "m04fin__contas.ct_valorpago"), []);
  const refused = ["rel-1", "m13-07.result.revenue.total", "m10_pagamentos", "m10_pagamentos.pag_conta", "m10_webhooks.pag_pago", "contas.ct_valor", "m04fin__contas.ct_taxa", "constructor.name"];
  assert.deepEqual([...parityOf(all, ...refused)].sort(), refused.map((code) => `parity:${code}`).sort());
  assert.deepEqual(parityOf([table("m10_pagamentos", "heldKeys")], "m10_pagamentos.pag_pago"), []);
  assert.deepEqual(parityOf([table("m10_pagamentos", "structureOnlyKeys")], "m10_pagamentos.pag_pago"), ["parity:m10_pagamentos.pag_pago"]);
  assert.deepEqual(parityOf([], "m10_pagamentos.pag_pago"), ["parity:m10_pagamentos.pag_pago"]);
  assert.deepEqual(rereadableParityCell(report({ tables: all }), "m10_pagamentos.pag_pago.a.b"), { table: "m10_pagamentos", column: "pag_pago", key: "a.b" });
});

test("dinheiro e nota precisam de linha guardada na tabela de onde saíram", () => {
  assert.deepEqual(unreadableAfterOpening(report({ money: [settlement()] })), ["money.settlements"]);
  assert.deepEqual(unreadableAfterOpening(report({ money: [settlement()], tables: [table("m10_estornos")] })), []);
  assert.deepEqual(unreadableAfterOpening(report({ fiscal: [note] })), ["fiscal"]);
  for (const name of ["m10_notas_fiscais", "documentos_fiscais"]) {
    assert.deepEqual(unreadableAfterOpening(report({ fiscal: [note], tables: [table(name)] })), [], name);
  }
});

test("cada parte exigida no retrato é listada, não impede a abertura e avisa; todo o resto impede e diz o que é aceito", () => {
  const fact = { obligationKey: "o", settlementKey: "s", currency: "BRL", process: "p", account: "a", month: "2026-11", beneficiary: "b", state: "paid", amounts: zero };
  const required: [string, Partial<LegacyReconciliationSnapshot>][] = [
    ["geography", { geography: [] }],
    ["media", { media: [{ referenceKey: "foto", objectPresent: true, requiredForCutover: false }] }],
    ["money.m03", { m03Money: { source: [fact], target: [fact] } }],
    ["money.test_rows", { money: [settlement("test")], tables: [table("m10_pagamentos")] }],
  ];
  for (const [dimension, change] of required) {
    assert.ok(unreadableAfterOpening(report(change)).includes(dimension), dimension);
    assert.equal(blocksOpening(dimension), false, dimension);
    assert.match(unreadableReason(dimension), /exigid|decisão do dono/);
    assert.match(unreadableReason(dimension), /fica pendente/);
  }
  for (const dimension of ["money.settlements", "fiscal", "parity:rel-1", "constructor", "dimensao.nova"]) {
    assert.equal(blocksOpening(dimension), true, dimension);
    assert.match(unreadableReason(dimension), /portão não abre\. Aceito: /, dimension);
  }
});

const sha = "a".repeat(64);
test("com o resumo gravado na carga a parte deixa a lista; resumo de outra quantidade não serve", () => {
  const photo = { media: [{ referenceKey: "foto", objectPresent: true, requiredForCutover: false }] };
  const tests = { money: [settlement("test")], tables: [table("m10_pagamentos")] };
  const listed = (change: Partial<LegacyReconciliationSnapshot>) => unreadableAfterOpening(report(change));
  assert.deepEqual(listed({ ...photo, carried: { media: { references: 1, objects: 1, sha256: sha } } }), []);
  assert.deepEqual(listed({ ...photo, carried: { media: { references: 2, objects: 1, sha256: sha } } }), ["media"]);
  assert.deepEqual(listed({ ...photo, carried: { media: { references: 1, objects: 0, sha256: sha } } }), ["media"]);
  assert.deepEqual(listed({ geography: [], carried: { geography: { records: 0, maps: 0, issues: 0, sha256: sha } } }), []);
  assert.deepEqual(listed({ ...tests, carried: { testRows: { count: 1, sha256: sha } } }), []);
  assert.deepEqual(listed({ ...tests, carried: { testRows: { count: 0, sha256: sha } } }), ["money.test_rows"]);
  assert.throws(() => report({ carried: { testRows: { count: -1, sha256: sha } } }), /carried_parts/);
  assert.throws(() => report({ carried: { testRows: { count: 1, sha256: "curto" } } }), /carried_parts/);
});

test("extrato M03: só com as seis composições de todos os fatos; o relatório sem elas mantém o selo de antes", () => {
  const cell = { sourceTable: "conta_corrente", sourceColumn: "cc_saldo", sourceKey: "chave-9" };
  const cells = { calculated: [cell], charged: [cell], paid: [cell], refunded: [], net: [cell], balance: [] };
  const amounts = { ...zero, calculatedCents: "5", chargedCents: "5", paidCents: "5", netCents: "5" };
  const fact = { obligationKey: "o", settlementKey: "s", currency: "BRL", process: "p", account: "a", month: "2026-11", beneficiary: "b", state: "paid", amounts };
  const statement = (...target: Record<string, unknown>[]) => report({ tables: [table("conta_corrente")],
    m03Money: { source: target.map(({ cells: _cells, ...row }) => row) as never, target: target as never } });
  const complete = statement({ ...fact, cells });
  assert.equal(complete.status, "ready", "a composição não entra na comparação dos lados");
  assert.deepEqual(unreadableAfterOpening(complete), []);
  assert.doesNotMatch(JSON.stringify(complete.money), /chave-9/);
  const without = statement(fact);
  assert.equal(Object.hasOwn(without.money.m03!, "composition"), false);
  assert.equal(without.integritySha256, "6b1949e71c7aa695a313eaf35ff820e962d7bd2b081b2a2932086a50906c1b18");
  for (const [name, target] of [
    ["um fato sem composição", [{ ...fact, cells }, { ...fact, settlementKey: "s2" }]],
    ["valor sem célula", [{ ...fact, cells: { ...cells, paid: [] } }]],
    ["coluna que não é dinheiro", [{ ...fact, cells: { ...cells, paid: [{ ...cell, sourceColumn: "cc_docto" }] } }]],
    ["tabela sem linha guardada", [{ ...fact, cells: { ...cells, paid: [{ ...cell, sourceTable: "plataforma_valores", sourceColumn: "pv_valor" }] } }]],
  ] as const) assert.deepEqual(unreadableAfterOpening(statement(...target)), ["money.m03"], name);
});

test("a volta e o portão consultam a mesma função, sem cópia da lista de colunas", () => {
  const source = (name: string) => readFileSync(new URL(`../src/modules/legacy-import/${name}.ts`, import.meta.url), "utf8");
  for (const name of ["rollback-fact-sources", "financial-cutover-gate"]) {
    assert.match(source(name), /unreadableAfterOpening\(report\)/, name);
    assert.doesNotMatch(source(name), /cc_saldo|pv_valor/, name);
  }
});
