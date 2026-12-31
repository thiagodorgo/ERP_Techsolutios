// clcorte-2812 — leitura do acervo para o retrato do M03: só leitura, só o lote e a organização pedidos, só o que o retrato usa.
import assert from "node:assert/strict";
import { test } from "node:test";

import { composeM03ArchiveSnapshot, main, type M03ArchiveRequest } from "../scripts/legacy-import/m03-archive-snapshot.js";
import { readM03Archive } from "../src/modules/legacy-import/m03-archive-reader.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { unreadableAfterOpening } from "../src/modules/legacy-import/rollback-readability.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const batchId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const payment = {
  pag_id: "p1", pag_processo: "proc-1", pag_conta: "conta-1", pag_mes: "2026-01", pag_beneficiario: "patio", pag_calculado: "10.00",
  pag_cobrado: "10.00", pag_pago: "10.00", pag_estornado: "0.00", pag_liquido: "10.00", pag_saldo: "0.00",
};
const bill = {
  ct_id: "10", ct_receber_pagar: "R", ct_docto: "proc-9", ct_cliente_forn: "7", ct_banco: "3", ct_emissao: "2026-01-05", ct_vencto: "2026-01-20",
  ct_valor: "100.00", ct_pagto: null, ct_valorpago: null, ct_taxa: null, ct_quitado: "N", ct_baixado_por: null,
  ct_canc: "N", ct_apagado: null, ct_status_nome: null,
};
const paid = { ct_id: "11", ct_quitado: "S", ct_pagto: "2026-02-03", ct_valorpago: "100.00", ct_baixado_por: "42" };
/** A prova que a carga recebe do extrator para cada conta. */
const proof = {
  accountState: { state: "open", isTest: false }, accountProducer: { table: "bancos", sourceKey: "3" },
} as const;
const settled = { ...proof, settlementProof: { author: { table: "usuarios", sourceKey: "42" }, paymentMethod: "pix" } } as const;
const row = (table: string, key: string, payload: unknown, tenant = tenantId, batch = batchId) =>
  ({ id: `${table}-${key}`, tenant_id: tenant, import_batch_id: batch, source_table: table, source_key: key, payload });
const archive = () => [
  row("m10_pagamentos", "p1", { ...payment, pag_nome: "não pode sair" }),
  row("m10_pagamentos", "alheio", { ...payment, pag_id: "alheio" }, "44444444-4444-4444-8444-444444444444"),
  row("m10_pagamentos", "outro-lote", { ...payment, pag_id: "outro-lote" }, tenantId, "55555555-5555-4555-8555-555555555555"),
  row("m04fin__contas", "m04rev:a", { ...bill, ct_historico: "não pode sair" }),
  row("m04fin__contas", "m04rev:b", { ...bill, ...paid }),
];

/** Só o banco é inventado: aplica os filtros e as colunas que a consulta recebeu e anota cada uma. */
function database(rows = archive()) {
  const calls: { sql: string; columns: string[]; where: unknown[] }[] = [];
  const $queryRaw = async (sql: TemplateStringsArray, ...values: unknown[]) => {
    assert.ok(calls.length < 10, "a leitura não termina");
    const [columns, tenant, batch, table, after, take] = values as [string[], string, string, string, string, number];
    calls.push({ sql: sql.join("?").replace(/\s+/g, " "), columns, where: [tenant, batch, table] });
    return rows.filter((item) => item.tenant_id === tenant && item.import_batch_id === batch && item.source_table === table && item.id > after)
      .sort((a, b) => a.id < b.id ? -1 : 1).slice(0, take).map(({ id, source_key, payload }) =>
        ({ id, source_key, payload: Object.fromEntries(columns.map((name) => [name, (payload as Record<string, unknown> | null)?.[name] ?? null])) }));
  };
  return { calls, tx: { $queryRaw } as unknown as Parameters<typeof readM03Archive>[0] };
}
const base = {
  batchId, money: [], fiscal: [], media: [], parity: [],
  tables: [{ sourceTable: "m10_pagamentos", sourceKeys: ["p1"], preservedKeys: ["p1"], heldKeys: [], structureOnlyKeys: [] },
    { sourceTable: "m04fin__contas", sourceKeys: ["m04rev:a", "m04rev:b"], preservedKeys: ["m04rev:a", "m04rev:b"], heldKeys: [], structureOnlyKeys: [] }],
} as unknown as LegacyReconciliationSnapshot;
const link = { obligationKey: "o1", settlementKey: "l1", currency: "BRL" };
const request = (): M03ArchiveRequest => ({
  tenantId, actorUserId, base, source: [{ table: "m10_pagamentos", payload: payment, ...link, state: "paid" }],
  bills: [{ row: bill, proof }, { row: { ...bill, ...paid }, proof: settled }],
});
type Request = { -readonly [K in keyof M03ArchiveRequest]: M03ArchiveRequest[K] };
const compose = async (rows = archive(), change: (request: Request) => void = () => {}) => {
  const asked: Request = request();
  change(asked);
  const { snapshot, holds } = composeM03ArchiveSnapshot(asked, await readM03Archive(database(rows).tx, { tenantId, batchId }));
  return { snapshot, holds: holds.map(({ side, key, reason }) => `${side}:${key}:${reason}`), report: reconcileLegacySnapshot(snapshot) };
};
/** Troca a conta 11 na cópia e no acervo; a prova é a mesma da carga. */
const withBill = (change: Record<string, unknown>, given: object = settled) => {
  const changed = { ...bill, ...paid, ...change };
  const rows = archive();
  rows[4]!.payload = changed;
  return compose(rows, (asked) => { asked.bills = [asked.bills[0]!, { row: changed, proof: given }]; });
};

test("cada tabela é lida com organização, lote e tabela, e o banco só devolve o que o retrato usa", async () => {
  const { tx, calls } = database();
  const read = await readM03Archive(tx, { tenantId, batchId });
  assert.deepEqual(calls.map(({ where }) => where), ["m10_pagamentos", "m10_estornos", "m04fin__contas"].map((table) => [tenantId, batchId, table]));
  for (const { sql, columns } of calls) {
    assert.match(sql, /WHERE "tenant_id" = \?::uuid AND "import_batch_id" = \?::uuid AND "source_table" = \? AND "id" > \?::uuid ORDER BY/);
    assert.match(sql, /^ SELECT "id"::text AS "id", "source_key", \(SELECT jsonb_object_agg\(name, "payload" -> name\) FROM unnest\(\?::text\[\]\) AS name\) AS "payload" FROM/);
    assert.deepEqual(columns.filter((name) => /cpf|cnpj|nome|historico/.test(name) && name !== "ct_status_nome"), []);
  }
  assert.deepEqual(read.money, [{ table: "m10_pagamentos", payload: payment }]);
  assert.deepEqual(read.bills, [{ archiveKey: "m04rev:a", row: bill }, { archiveKey: "m04rev:b", row: { ...bill, ...paid } }]);
  assert.ok(!JSON.stringify(read).includes("não pode sair"), "dado de pessoa saiu da leitura");
});

test("tabela maior que a página é lida até o fim, sem repetir nem perder linha", async () => {
  const many = Array.from({ length: 5001 }, (_, index) => row("m04fin__contas", `c${String(index).padStart(5, "0")}`, { ct_id: String(index) }));
  const { bills } = await readM03Archive(database(many).tx, { tenantId, batchId });
  assert.equal(new Set(bills.map(({ archiveKey }) => archiveKey)).size, 5001);
  assert.equal(bills.length, 5001);
});

test("linha guardada sem conteúdo, ou com outra chave dentro, interrompe a leitura", async () => {
  await assert.rejects(readM03Archive(database([row("m04fin__contas", "c1", null)]).tx, { tenantId, batchId }), /legacy_archived_payload_invalid/);
  await assert.rejects(readM03Archive(database([row("m10_pagamentos", "p2", payment)]).tx, { tenantId, batchId }), /legacy_archived_payload_invalid/);
});

test("conta aberta e conta paga viram obrigação e pagamento em reais, cada um no seu mês, e a volta sabe reler", async () => {
  const { snapshot, holds, report } = await compose();
  assert.deepEqual(holds, []);
  assert.equal(report.status, "ready", JSON.stringify(report.blockers));
  const facts = snapshot.m03Money!.target.filter(({ obligationKey }) => obligationKey !== "o1");
  assert.deepEqual(facts.map((fact) => [fact.obligationKey, fact.settlementKey, fact.currency, fact.month, fact.state, fact.amounts.chargedCents, fact.amounts.paidCents, fact.amounts.balanceCents]), [
    ["10", "obligation", "BRL", "2026-01", "receivable:open", "10000", "0", "10000"],
    ["11", "obligation", "BRL", "2026-01", "receivable:paid", "10000", "0", "10000"],
    ["11", "settlement", "BRL", "2026-02", "receivable:paid", "0", "10000", "-10000"],
  ]);
  assert.deepEqual([facts[0]!.process, facts[0]!.account, facts[0]!.beneficiary], ["proc-9", "3", "7"]);
  assert.deepEqual(facts[2]!.cells!.balance, [{ sourceTable: "m04fin__contas", sourceColumn: "ct_valorpago", sourceKey: "m04rev:b", negative: true }]);
  assert.deepEqual(unreadableAfterOpening(report), []);
  assert.ok(snapshot.m03Money!.source.every(({ cells }) => !cells), "só o acervo tem células");
});

test("conta sem documento e pagamento menor que a conta seguem no retrato, com o estado que a carga grava", async () => {
  const { snapshot, holds, report } = await withBill({ ct_docto: null, ct_quitado: "N", ct_valorpago: "40.00", ct_receber_pagar: "P" });
  assert.deepEqual([holds, report.status], [[], "ready"]);
  const last = snapshot.m03Money!.target.at(-1)!;
  assert.deepEqual([last.process, last.state, last.amounts.paidCents], ["sem documento", "payable:partially_paid", "4000"]);
});

test("D-DONO-3012: a quitada a menor fecha com saldo zero, e pago é só o que entrou", async () => {
  const { snapshot, holds, report } = await withBill({ ct_valorpago: "40.00" });
  assert.deepEqual([holds, report.status], [[], "ready"]);
  const [obligation, settlement] = snapshot.m03Money!.target.filter(({ obligationKey }) => obligationKey === "11");
  assert.deepEqual([obligation!.state, settlement!.state], ["receivable:paid", "receivable:paid"]);
  assert.deepEqual([settlement!.amounts.paidCents, settlement!.amounts.netCents, settlement!.amounts.balanceCents], ["4000", "4000", "-10000"]);
  assert.equal(BigInt(obligation!.amounts.balanceCents) + BigInt(settlement!.amounts.balanceCents), 0n);
  assert.deepEqual([settlement!.cells!.paid[0]!.sourceColumn, settlement!.cells!.balance[0]!.sourceColumn], ["ct_valorpago", "ct_valor"]);
  assert.deepEqual(unreadableAfterOpening(report), []);
});

test("valor trocado no acervo aparece e bloqueia, na conta e no pagamento", async () => {
  for (const [index, change] of [[0, { pag_pago: "9.99" }], [3, { ct_valor: "100.01" }], [4, { ct_quitado: "N", ct_valorpago: "99.99" }]] as const) {
    const rows = archive();
    rows[index]!.payload = { ...(rows[index]!.payload as object), ...change };
    const { report, holds } = await compose(rows);
    assert.deepEqual([holds, report.status], [[], "blocked"], JSON.stringify(change));
  }
});

test("cada motivo de espera é o da carga, dos dois lados, e bloqueia", async () => {
  const cases: readonly (readonly [string, Record<string, unknown>, object?])[] = [
    ["valor_invalido", { ct_pagto: "0000-00-00" }],
    ["valor_invalido", { ct_valor: "0.00" }],
    ["valor_invalido", { ct_cliente_forn: null }],
    ["sobrepagamento", { ct_valorpago: "100.01" }],
    ["caixa_ja_efetivado", { ct_taxa: "1.00" }],
    ["autor_baixa_ausente", { ct_baixado_por: null }],
    ["autor_baixa_ausente", {}, proof],
    // D-DONO-3012: sem banco, só a que não foi quitada espera; a quitada vai para o histórico.
    ["par_incompleto", { ct_banco: null, ct_quitado: "N" }],
    ["conta_bancaria_a_confirmar", { ct_banco: "4" }],
    ["status_desconhecido", {}, {}],
  ];
  for (const [reason, change, given] of cases) {
    const { holds, report } = await withBill(change, given);
    assert.deepEqual([holds, report.status], [[`source:11:${reason}`, `target:11:${reason}`], "blocked"], JSON.stringify(change));
  }
});

test("conta encerrada, cancelada ou apagada fica só no histórico, mas o que mudou no acervo não some", async () => {
  for (const state of ["closed", "cancelled", "deleted"]) {
    const { snapshot, holds, report } = await withBill({}, { ...settled, accountState: { state, isTest: false } });
    assert.deepEqual([holds, report.status], [[], "ready"]);
    assert.ok(!snapshot.m03Money!.source.some(({ obligationKey }) => obligationKey === "11"), "conta do histórico não vira valor vivo");
  }
  const rows = archive();
  rows[4]!.payload = { ...bill, ...paid, ct_valor: "1.00" };
  const changed = await compose(rows, (asked) => {
    asked.bills = [asked.bills[0]!, { row: { ...bill, ...paid }, proof: { ...settled, accountState: { state: "closed", isTest: false } } }];
  });
  assert.deepEqual([changed.holds, changed.report.status], [["target:11:history_changed"], "blocked"]);
});

test("conta que falta, sobra ou se repete em qualquer lado bloqueia", async () => {
  const missing = await compose(archive().slice(0, 4));
  assert.deepEqual([missing.holds.sort(), missing.report.status], [["source:11:row_not_loaded", "source:m04rev:b:row_missing", "target:11:row_missing"], "blocked"]);
  const unread = await compose(archive(), (asked) => { asked.bills = asked.bills.slice(0, 1); });
  assert.deepEqual(unread.holds.sort(), ["source:m04rev:b:row_missing", "target:11:row_not_loaded"]);
  const twice = await compose([...archive(), row("m04fin__contas", "m04rev:c", bill)], (asked) => { asked.bills = [...asked.bills, asked.bills[0]!]; });
  assert.deepEqual(twice.holds, ["source:10:row_repeated", "target:10:row_repeated"]);
  const uncounted = await compose(archive(), (asked) => { asked.base = { ...base, tables: base.tables.slice(0, 1) }; });
  assert.deepEqual(uncounted.holds, ["source:10:row_not_loaded", "source:11:row_not_loaded"]);
  for (const sourceKeys of [["10", "11"], ["10", "11"].map((key) => legacyIssueKeyRef("patio_legacy", "contas", key))]) {
    const named = await compose(archive(), (asked) => {
      asked.base = { ...base, tables: [base.tables[0]!, { ...base.tables[1]!, sourceTable: "contas", sourceKeys, preservedKeys: sourceKeys }] };
    });
    assert.deepEqual(named.holds, []);
  }
});

test("moeda, obrigação, liquidação e estado que a origem não provou ficam em espera", async () => {
  const { currency: _currency, ...unproved } = request().source[0]!;
  const { holds } = await compose(archive(), (asked) => { asked.source = [unproved]; });
  assert.deepEqual(holds.sort(), ["source:p1:currency_unknown", "target:p1:currency_unknown"]);
});

test("lote só com contas, como no legado conhecido, fecha sem linha de pagamento separada", async () => {
  const { holds, report } = await compose(archive().slice(3), (asked) => {
    asked.source = [];
    asked.base = { ...base, tables: base.tables.slice(1) };
  });
  assert.deepEqual([holds, report.status], [[], "ready"]);
});

test("lote sem linha de dinheiro é recusado", () => {
  assert.throws(() => composeM03ArchiveSnapshot(request(), { money: [], bills: [] }), { reason: "evidence_archive_empty" });
});

test("o comando recusa produção, banco de fora e uso errado antes de abrir o banco", async () => {
  const env = { DATABASE_URL: "postgresql://u:s@127.0.0.1:1/erp_ensaio" };
  await assert.rejects(main(["pedido.json"], { ...env, NODE_ENV: "production" }), { reason: "evidence_production_forbidden" });
  await assert.rejects(main(["pedido.json"], { DATABASE_URL: "postgresql://u:s@banco.exemplo/erp" }), { reason: "evidence_database_not_disposable" });
  for (const args of [[], ["--record", "pedido.json"], ["a.json", "b.json"], ["--outro"]]) {
    await assert.rejects(main(args, env), { reason: "m03_archive_usage" });
  }
});
