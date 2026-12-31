// clcorte-2812 — a volta depois de abrir pelo portão financeiro REAL: o relatório que ele exige traz dinheiro,
// paridade e fiscal. A remedição relê cada um no acervo do lote, em centavos, pelo mesmo cálculo da carga.
// O que não tem chave para ser relido continua indisponível, com o nome da dimensão no motivo.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { FINGERPRINT_TABLES, type LoadFingerprint } from "../scripts/legacy-import/load-fingerprint.js";
import { openCopy, runReturn, type ReturnRequest } from "../scripts/legacy-import/rehearsal-returns.js";
import { toLegacyM10ReconciliationSnapshot, transformLegacyM10PaymentsFiscal } from "../src/modules/legacy-import/importers/m10.import.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import { finalEvidenceFor } from "./helpers/m04-financial-cutover-evidence.js";
import { prepareReturnCopy } from "./helpers/rehearsal-return-copy.js";
import { createRollbackDrillMemory } from "./helpers/rollback-drill-memory.js";

type Row = Record<string, any>;
const T0 = "2027-01-03T00:00:00.000Z";
const payment = (id: string, process: string, paid: string) => ({
  pag_id: id, pag_processo: process, pag_conta: "conta-1", pag_mes: "2026-11", pag_beneficiario: `ben-${id}`,
  pag_calculado: paid, pag_cobrado: paid, pag_pago: paid, pag_liquido: paid, pag_estornado: "0.00", pag_saldo: "0.00", pag_data: "2026-11-10",
});
/** Carga fictícia: dois pagamentos em grupos diferentes, um estorno e uma nota, pelo importador do produto. */
const loaded = () => transformLegacyM10PaymentsFiscal({
  payments: [payment("1", "proc-1", "100.00"), payment("2", "proc-2", "250.50")],
  stornos: [{ est_id: "9", est_processo: "proc-3", est_conta: "conta-1", est_mes: "2026-11", est_beneficiario: "ben-9", est_valor: "30.00", est_data: "2026-11-12" }],
  notasFiscais: [{ nf_id: "5", nf_chave: "chave", nf_tipo: "nfse", nf_serie: "1", nf_status: "emitida", nf_processo: "proc-1", nf_valor: "100.00", nf_data: "2026-11-10" }],
});
const PAID_COLUMN = [{ reportCode: "m10_pagamentos.pag_pago", sourceCents: "35050", targetCents: "35050" }];

type Case = {
  readonly parity?: LegacyReconciliationSnapshot["parity"];
  /** O que muda no acervo depois da abertura e antes da remedição. */
  readonly change?: (archive: Row[], add: (row: Row) => void) => void;
  readonly shape?: (snapshot: LegacyReconciliationSnapshot) => void;
};
/** Abre pelo portão real, com a evidência completa do próprio retrato gravado, e volta depois de abrir. */
async function returnThroughRealGate({ parity = PAID_COLUMN, change, shape }: Case = {}) {
  const tenantId = randomUUID();
  const batchId = randomUUID();
  const people = { platform: randomUUID(), group: randomUUID(), finance: randomUUID() };
  const entries: Row[] = [];
  const memory = createRollbackDrillMemory(tenantId, batchId, { custody: [], payments: [], fiscal: [], dispatches: [] });
  const none = { async findMany() { return []; }, async count() { return 0; } };
  const db = { $transaction: (run: (tx: unknown) => unknown, options?: never) => memory.$transaction((tx) => {
    const known: Row = {
      custodyEvent: none, impoundPaymentReceipt: none, fiscalDocument: none,
      legacyCutoverState: { ...tx.legacyCutoverState, findFirst: tx.legacyCutoverState.findFirstOrThrow },
      financialAccount: { async create() { return { id: randomUUID() }; } },
      financialEntry: {
        async create({ data }: Row) {
          entries.push({ id: randomUUID(), deleted_at: null, ...data, amount: { mul: () => ({ toNumber: () => Math.round(Number(data.amount) * 100) }) } });
        },
        async findMany({ where }: Row) { return entries.filter((row) => row.created_at >= where.OR[0].created_at.gte); },
      },
    };
    return run(new Proxy(tx as object, { get: (target, name) => known[name as string] ?? (target as Row)[name as string] ?? none })) as never;
  }, options) } as unknown as PrismaClient;
  const request: ReturnRequest = {
    tenantId, executionRef: "ensaio_1", people, confirmationRef: "confirmacao_1", maxWorkSeconds: 0.01,
    identity: {
      batch_ref: batchId, snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
      approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
    },
  };
  const load = loaded();
  const archive: Row[] = load.records.map((record) => ({
    tenant_id: tenantId, import_batch_id: batchId, source_system: record.sourceSystem, source_table: record.sourceTable, source_key: record.sourceKey,
    record_class: record.recordClass, period_state: record.periodState, payload: structuredClone(record.payload),
    payload_schema_version: record.payloadSchemaVersion, integrity_sha256: record.integritySha256,
  }));
  const base = toLegacyM10ReconciliationSnapshot(batchId, load);
  // O portão só aceita as classes dele; a classe não entra no dinheiro nem no selo do relatório.
  const snapshot = { ...base, money: base.money.map((row) => ({ ...row, recordClass: "historical" })), parity: [...parity] };
  shape?.(snapshot);
  const evidence = finalEvidenceFor(request.identity, batchId, snapshot);
  await prepareReturnCopy(db, request, batchId, T0, snapshot, archive);
  const readActor = async (_tx: unknown, _tenant: string, userId: string) => (
    { platformOperator: userId === people.platform, groupManager: userId === people.group, finance: userId === people.finance, identityId: userId });
  const open = openCopy(db, request, async () => evidence, { readActor, covered: async () => true });
  const record = await runReturn("return_post_open", db, request, {
    readActor,
    readFingerprint: async () => Object.fromEntries(Object.keys(FINGERPRINT_TABLES).map((table) => [table, { rows: "2", cents: "0", sha256: "d".repeat(64) }])) as LoadFingerprint,
    open: async (scope) => {
      await open(scope);
      const extra: Row[] = [];
      change?.(archive, (row) => extra.push(row));
      if (extra.length) await db.$transaction((tx) => tx.historicalRecord.createMany({ data: extra as never }));
    },
  });
  return [record.status, record.reason, record.detail ?? null];
}
const blocked = ["failed", "return_reconciliation_blocked", null];
const find = (archive: Row[], table: string, key: string) => archive.find((row) => row.source_table === table && row.source_key === key)!;

test("portão financeiro real → abre → volta depois de abrir conclui, com dinheiro, paridade e fiscal relidos", async () => {
  assert.deepEqual(await returnThroughRealGate(), ["passed", null, null]);
});

test("diferença no que foi relido não conclui: centavo, efeito a mais, grupo ausente, outra organização, nota", async () => {
  const cases: [string, NonNullable<Case["change"]>][] = [
    ["um centavo a menos", (archive) => { find(archive, "m10_pagamentos", "2").payload.pag_pago = "250.49"; }],
    ["um centavo trocado entre dois grupos, com a mesma soma", (archive) => {
      find(archive, "m10_pagamentos", "1").payload.pag_pago = "100.01";
      find(archive, "m10_pagamentos", "2").payload.pag_pago = "250.49";
    }],
    ["um efeito a mais", (archive, add) => { add({ ...find(archive, "m10_pagamentos", "1"), source_key: "3", payload: { ...payment("3", "proc-9", "0.00") } }); }],
    ["grupo ausente", (archive) => { find(archive, "m10_pagamentos", "2").import_batch_id = randomUUID(); }],
    ["linha de outra organização", (archive) => { find(archive, "m10_pagamentos", "2").tenant_id = randomUUID(); }],
    ["grupo trocado", (archive) => { find(archive, "m10_pagamentos", "2").payload.pag_conta = "conta-2"; }],
    ["estorno mudado", (archive) => { find(archive, "m10_estornos", "9").payload.est_valor = "29.99"; }],
    ["nota com outra situação", (archive) => { find(archive, "m10_notas_fiscais", "5").payload.nf_status = "cancelada"; }],
  ];
  for (const [name, change] of cases) assert.deepEqual(await returnThroughRealGate({ change }), blocked, name);
});

test("o que outro bloco ou decisão exige no retrato abre, e a volta fica indisponível, com a dimensão no motivo", async () => {
  const cases: [string, Case][] = [
    ["archive.unreadable", { change: (archive) => { find(archive, "m10_pagamentos", "1").payload = null; } }],
    ["archive.unreadable", { change: (archive) => { find(archive, "m10_pagamentos", "1").payload.pag_pago = "cem"; } }],
    ["media", { shape: ({ media }) => { media.push({ referenceKey: "foto-1", objectPresent: true, requiredForCutover: true }); } }],
    ["geography", { shape: (snapshot) => { snapshot.geography = [{ sourceTable: "m10_pagamentos", sourceKey: "1", field: "cidade", sourceValue: "a", targetValue: "a" }]; } }],
    ["money.m03", { shape: (snapshot) => {
      const amounts = { calculatedCents: "1", chargedCents: "1", paidCents: "1", refundedCents: "0", netCents: "1", balanceCents: "0" };
      const fact = { obligationKey: "o", settlementKey: "s", currency: "BRL", process: "p", account: "a", month: "2026-11", beneficiary: "b", state: "paid", amounts };
      Object.assign(snapshot, { m03Money: { source: [fact], target: [{ ...fact, amounts: { ...amounts } }] } });
    } }],
  ];
  for (const [dimension, options] of cases) {
    assert.deepEqual(await returnThroughRealGate(options),
      ["failed", "legacy_rollback_reconciliation_pending", `legacy_rollback_remeasure_unavailable:${dimension}`], dimension);
  }
});

test("o portão real não abre com o que a volta não relê: paridade fora do formato, dinheiro ou nota sem linha no acervo", async () => {
  const withoutRows = (table: string) => ({ tables }: LegacyReconciliationSnapshot) => {
    const [found] = tables.splice(tables.findIndex(({ sourceTable }) => sourceTable === table), 1);
    tables.push({ ...found!, sourceTable: `outra_${table}` });
  };
  const parity = (reportCode: string): Case => ({ parity: [{ reportCode, sourceCents: "35050", targetCents: "35050" }] });
  const cases: [string, Case][] = [
    ["rel-1", parity("rel-1")],
    ["m13-07", parity("m13-07.result.revenue.total")],
    ["coluna que não é dinheiro", parity("m10_pagamentos.pag_conta")],
    ["tabela fora da carga", parity("conta_corrente.cc_saldo")],
    ["nota sem tabela de nota", { shape: withoutRows("m10_notas_fiscais") }],
  ];
  for (const [name, options] of cases) {
    const [status, reason] = await returnThroughRealGate(options);
    assert.deepEqual([status, reason], ["failed", "cutover_financial_blocked"], name);
  }
});

test("a linha só de estrutura não foi gravada pela carga e não vira falta; se aparecer uma linha, é diferença", async () => {
  const shape = ({ tables }: LegacyReconciliationSnapshot) => {
    const notes = tables.find(({ sourceTable }) => sourceTable === "m10_notas_fiscais")!;
    notes.sourceKeys.push("6");
    notes.structureOnlyKeys.push("6");
  };
  assert.deepEqual(await returnThroughRealGate({ shape }), ["passed", null, null]);
  assert.deepEqual(await returnThroughRealGate({ shape, change: (archive, add) => {
    add({ ...find(archive, "m10_notas_fiscais", "5"), source_key: "6" });
  } }), blocked);
});
