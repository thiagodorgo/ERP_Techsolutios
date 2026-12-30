// clcorte-2812 — leitura do acervo para o retrato do M03: só leitura, só o lote e a organização pedidos, só o que o retrato usa.
import assert from "node:assert/strict";
import { test } from "node:test";

import { composeM03ArchiveSnapshot, main, type M03ArchiveRequest } from "../scripts/legacy-import/m03-archive-snapshot.js";
import { readM03Archive } from "../src/modules/legacy-import/m03-archive-reader.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const batchId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const payment = {
  pag_id: "p1", pag_processo: "proc-1", pag_conta: "conta-1", pag_mes: "2026-01", pag_beneficiario: "patio", pag_calculado: "10.00",
  pag_cobrado: "10.00", pag_pago: "10.00", pag_estornado: "0.00", pag_liquido: "10.00", pag_saldo: "0.00",
};
const row = (table: string, key: string, payload: unknown, tenant = tenantId, batch = batchId) =>
  ({ id: `${table}-${key}`, tenant_id: tenant, import_batch_id: batch, source_table: table, source_key: key, payload });
const archive = () => [
  row("m10_pagamentos", "p1", { ...payment, pag_nome: "não pode sair" }),
  row("m10_pagamentos", "alheio", { ...payment, pag_id: "alheio" }, "44444444-4444-4444-8444-444444444444"),
  row("m10_pagamentos", "outro-lote", { ...payment, pag_id: "outro-lote" }, tenantId, "55555555-5555-4555-8555-555555555555"),
  row("contas", "c1", { ct_id: "c1", ct_valor: "10.00", ct_cpfcnpj: "não pode sair" }),
  row("conta_corrente", "e1", { cc_id: "e1", cc_valor: "10.00", cc_nome_pessoa: "não pode sair" }),
];

/** Só o banco é inventado: aplica os filtros recebidos e anota cada consulta. */
function database(rows = archive()) {
  const calls: { where: Record<string, unknown>; select: Record<string, boolean>; take: number }[] = [];
  const findMany = async (query: (typeof calls)[number]) => {
    calls.push(query);
    const { id, ...equal } = query.where as { id?: { gt: string } };
    return rows.filter((item) => Object.entries(equal).every(([column, value]) => item[column as keyof typeof item] === value) && (!id || item.id > id.gt))
      .sort((a, b) => a.id < b.id ? -1 : 1).slice(0, query.take)
      .map((item) => Object.fromEntries(Object.keys(query.select).map((column) => [column, item[column as keyof typeof item]])));
  };
  return { calls, tx: { historicalRecord: { findMany } } as unknown as Parameters<typeof readM03Archive>[0] };
}
const base = {
  batchId, money: [], fiscal: [], media: [], parity: [],
  tables: [{ sourceTable: "m10_pagamentos", sourceKeys: ["p1"], preservedKeys: ["p1"], heldKeys: [] }],
} as unknown as LegacyReconciliationSnapshot;
const link = { obligationKey: "o1", settlementKey: "l1", currency: "BRL" };
const request = (): M03ArchiveRequest => ({
  tenantId, actorUserId, base, source: [{ table: "m10_pagamentos", payload: payment, ...link, state: "paid" }],
  links: [{ table: "contas", key: "c1", ...link }, { table: "conta_corrente", key: "e1", ...link }],
});

test("cada tabela é lida com organização, lote e tabela, e só o que o retrato usa sai da leitura", async () => {
  const { tx, calls } = database();
  const read = await readM03Archive(tx, { tenantId, batchId });
  assert.deepEqual(calls.map(({ where }) => where.source_table), ["m10_pagamentos", "m10_estornos", "conta_corrente", "contas"]);
  for (const { where, select } of calls) {
    assert.deepEqual([where.tenant_id, where.import_batch_id], [tenantId, batchId]);
    assert.deepEqual(Object.keys(select), ["id", "source_key", "payload"]);
  }
  assert.deepEqual(read.money, [{ table: "m10_pagamentos", payload: payment }]);
  assert.deepEqual(read.mirrors, [{ table: "conta_corrente", key: "e1", value: "10.00" }, { table: "contas", key: "c1", value: "10.00" }]);
  assert.ok(!JSON.stringify(read).includes("não pode sair"));
});

test("tabela maior que a página é lida até o fim, sem repetir nem perder linha", async () => {
  const many = Array.from({ length: 5001 }, (_, index) => row("contas", `c${String(index).padStart(5, "0")}`, { ct_valor: "1.00" }));
  const { mirrors } = await readM03Archive(database(many).tx, { tenantId, batchId });
  assert.equal(new Set(mirrors.map(({ key }) => key)).size, 5001);
  assert.equal(mirrors.length, 5001);
});

test("linha guardada sem conteúdo, ou com outra chave dentro, interrompe a leitura", async () => {
  await assert.rejects(readM03Archive(database([row("contas", "c1", null)]).tx, { tenantId, batchId }), /legacy_archived_payload_invalid/);
  await assert.rejects(readM03Archive(database([row("m10_pagamentos", "p2", payment)]).tx, { tenantId, batchId }), /legacy_archived_payload_invalid/);
});

test("o retrato fecha com o acervo; valor trocado no acervo aparece e não some", async () => {
  const closed = composeM03ArchiveSnapshot(request(), await readM03Archive(database().tx, { tenantId, batchId }));
  assert.deepEqual(closed.holds, []);
  assert.equal(closed.snapshot.m03Money?.source.length, 1);
  assert.deepEqual(closed.snapshot.m03Money?.target[0]?.amounts, closed.snapshot.m03Money?.source[0]?.amounts);
  const changed = archive();
  changed[0]!.payload = { ...payment, pag_pago: "9.99" };
  const { snapshot } = composeM03ArchiveSnapshot(request(), await readM03Archive(database(changed).tx, { tenantId, batchId }));
  assert.equal(snapshot.m03Money?.target[0]?.amounts.paidCents, "999");
});

test("moeda, obrigação, liquidação e estado que a origem não provou ficam em espera; extrato sem ligação também", async () => {
  const read = await readM03Archive(database().tx, { tenantId, batchId });
  const { source: [first], ...rest } = request();
  const { currency: _currency, ...unproved } = first!;
  const { holds } = composeM03ArchiveSnapshot({ ...rest, source: [unproved], links: [] }, read);
  assert.deepEqual(holds.map(({ side, reason }) => `${side}:${reason}`).sort(),
    ["source:currency_unknown", "source:mirror_unlinked", "source:mirror_unlinked", "target:currency_unknown"]);
});

test("lote sem linha de dinheiro, ligação repetida ou de linha que não está no acervo são recusados", async () => {
  const read = await readM03Archive(database().tx, { tenantId, batchId });
  assert.throws(() => composeM03ArchiveSnapshot(request(), { money: [], mirrors: [] }), { reason: "evidence_archive_empty" });
  const links = request().links;
  assert.throws(() => composeM03ArchiveSnapshot({ ...request(), links: [...links, links[0]!] }, read), { reason: "evidence_request_invalid" });
  assert.throws(() => composeM03ArchiveSnapshot({ ...request(), links: [{ ...links[0]!, key: "c9" }] }, read), { reason: "evidence_request_invalid" });
});

test("o comando recusa produção, banco de fora e uso errado antes de abrir o banco", async () => {
  const env = { DATABASE_URL: "postgresql://u:s@127.0.0.1:1/erp_ensaio" };
  await assert.rejects(main(["pedido.json"], { ...env, NODE_ENV: "production" }), { reason: "evidence_production_forbidden" });
  await assert.rejects(main(["pedido.json"], { DATABASE_URL: "postgresql://u:s@banco.exemplo/erp" }), { reason: "evidence_database_not_disposable" });
  for (const args of [[], ["--record", "pedido.json"], ["a.json", "b.json"], ["--outro"]]) {
    await assert.rejects(main(args, env), { reason: "m03_archive_usage" });
  }
});
