// clcorte-2812 — a volta depois de abrir pelo portão financeiro REAL: o relatório que ele exige traz dinheiro,
// paridade e fiscal. A remedição relê cada um no acervo do lote, em centavos, pelo mesmo cálculo da carga.
// O que não tem chave para ser relido continua indisponível, com o nome da dimensão no motivo.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { FINGERPRINT_TABLES, type LoadFingerprint } from "../scripts/legacy-import/load-fingerprint.js";
import { openCopy, runReturn, type ReturnRequest } from "../scripts/legacy-import/rehearsal-returns.js";
import { carriedPartsOf, readCarriedParts } from "../src/modules/legacy-import/carried-parts.js";
import { toLegacyM10ReconciliationSnapshot, transformLegacyM10PaymentsFiscal } from "../src/modules/legacy-import/importers/m10.import.js";
import type { LegacyMoneyCell, LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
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
  readonly shape?: (snapshot: LegacyReconciliationSnapshot, archive: Row[], lot: Lot) => void;
  /** Relatório novo: a carga resume do banco o que o retrato não detalha. */
  readonly carried?: boolean;
  readonly changeLot?: (lot: Lot) => void;
};
/** Peças de mídia e ligações de endereço do lote, como o banco as guarda. */
type Lot = { attachments: Row[]; maps: Row[]; codes: Row[] };
/** Filtro mínimo do Prisma. Leitura sem organização reprova. */
const table = (rows: () => Row[]) => ({ async findMany({ where }: Row) {
  assert.ok(where.tenant_id || where.OR?.some((row: Row) => row.tenant_id), "toda leitura filtra a organização");
  const fits = (row: Row, filter: Row): boolean => Object.entries(filter).every(([key, value]) => {
    if (key === "OR") return value.some((option: Row) => fits(row, option));
    if (value?.in) return value.in.includes(row[key]);
    if (value?.lt) return row[key] < value.lt;
    return row[key] === value;
  });
  return rows().filter((row) => fits(row, where));
} });
/** Abre pelo portão real, com a evidência completa do próprio retrato gravado, e volta depois de abrir. */
async function returnThroughRealGate({ parity = PAID_COLUMN, change, shape, carried, changeLot }: Case = {}) {
  const tenantId = randomUUID();
  const batchId = randomUUID();
  const people = { platform: randomUUID(), group: randomUUID(), finance: randomUUID() };
  const entries: Row[] = [];
  const lot: Lot = { attachments: [], maps: [], codes: [] };
  const lotTables = {
    historicalAttachment: table(() => lot.attachments), legacyRecordMap: table(() => lot.maps), geographicCode: table(() => lot.codes),
  };
  const memory = createRollbackDrillMemory(tenantId, batchId, { custody: [], payments: [], fiscal: [], dispatches: [] });
  const none = { async findMany() { return []; }, async count() { return 0; } };
  const db = { $transaction: (run: (tx: unknown) => unknown, options?: never) => memory.$transaction((tx) => {
    const known: Row = {
      ...lotTables, custodyEvent: none, impoundPaymentReceipt: none, fiscalDocument: none,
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
  const snapshot = { ...base, money: base.money.map((row) => ({ ...row, recordClass: "historical" })), parity: structuredClone(parity) as LegacyReconciliationSnapshot["parity"] };
  shape?.(snapshot, archive, lot);
  for (const row of [...lot.attachments, ...lot.maps]) Object.assign(row, { tenant_id: tenantId, import_batch_id: batchId });
  if (carried) {
    const tx = { ...lotTables, historicalRecord: table(() => archive), legacyImportIssue: table(() => []) } as never;
    Object.assign(snapshot, { carried: await readCarriedParts(tx, { tenantId, importBatchId: batchId }, carriedPartsOf(snapshot)) });
  }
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
      changeLot?.(lot);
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

test("relatório antigo, sem o que é preciso para reler: abre, e a volta fica indisponível, com a dimensão no motivo", async () => {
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
    ["complemento sem as células", { parity: [{ reportCode: RESULT, sourceCents: "35050", targetCents: "35050" }] }],
    ["formato antigo do M13-07, mesmo com as células", { parity: [complement("m13-07.result.revenue.total", "35050", paidCell("1"), paidCell("2"))] }],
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

const amountsOf = (cents: string) => ({ calculatedCents: cents, chargedCents: cents, paidCents: cents, refundedCents: "0", netCents: cents, balanceCents: "0" });
const paidCell = (sourceKey: string): LegacyMoneyCell => ({ sourceTable: "m10_pagamentos", sourceColumn: "pag_pago", sourceKey });
const piece = (source_key: string, over: Row = {}): Row => ({
  id: randomUUID(), source_system: "antigo", source_table: "fotos", source_key, source_column: "arquivo", piece_role: "photo", variant: null, status: "stored",
  checksum_sha256: "e".repeat(64), size_bytes: 10n, integrity_verified_at: new Date("2026-12-01T00:00:00.000Z"), created_at: new Date("2026-12-01T00:00:00.000Z"), ...over,
});
const missing = { status: "missing", checksum_sha256: null, size_bytes: null, integrity_verified_at: null };
/** Duas fotos do lote: uma levada e uma que já faltava na carga, citada como o dono decidiu. */
const withMedia: NonNullable<Case["shape"]> = (snapshot, _archive, lot) => {
  lot.attachments.push(piece("1"), piece("2", missing));
  snapshot.media.push({ referenceKey: "f1", objectPresent: true, requiredForCutover: true }, { referenceKey: "f2", objectPresent: false, requiredForCutover: false });
};
const withGeography: NonNullable<Case["shape"]> = (snapshot, archive, lot) => {
  lot.codes.push({ id: "codigo", tenant_id: null, kind: "MUNICIPIO", code: "2611606", version: "v1", name: "Recife", uf: "PE" });
  lot.maps.push({ id: "m1", source_table: "cidades", source_key: "7", target_model: "GeographicCode", target_id: "codigo" });
  archive.push({ ...archive[0]!, source_table: "cidades", source_key: "7", payload: { cid_id: "7", cid_nome: "RECIFE" } });
  snapshot.tables.push({ sourceTable: "cidades", sourceKeys: ["7"], preservedKeys: ["7"], heldKeys: [], structureOnlyKeys: [] });
  snapshot.geography = [{ sourceTable: "cidades", sourceKey: "7", field: "cid_nome", sourceValue: "RECIFE", targetValue: "RECIFE" }];
};
const withM03: NonNullable<Case["shape"]> = (snapshot) => {
  const fact = (key: string, cents: string) => {
    const [cells, none] = [[paidCell(key)], [] as LegacyMoneyCell[]];
    return {
      obligationKey: key, settlementKey: key, currency: "BRL", process: `p-${key}`, account: "a", month: "2026-11", beneficiary: "b", state: "paid",
      amounts: amountsOf(cents), cells: { calculated: cells, charged: cells, paid: cells, refunded: none, net: cells, balance: none },
    };
  };
  const facts = [fact("1", "10000"), fact("2", "25050")];
  Object.assign(snapshot, { m03Money: { source: structuredClone(facts), target: structuredClone(facts) } });
};
const withTestRow: NonNullable<Case["shape"]> = (snapshot, archive) => {
  find(archive, "m10_pagamentos", "2").record_class = "test";
  // As linhas do retrato saem na ordem do importador: pagamentos 1 e 2, depois o estorno.
  snapshot.money[1]!.recordClass = "test";
  for (const row of snapshot.parity) Object.assign(row, { sourceCents: "10000", targetCents: "10000" });
};
const complement = (code: string, targetCents: string, ...cells: LegacyMoneyCell[]) => ({ reportCode: code, sourceCents: targetCents, targetCents, cells });
const RESULT = "m13_07.result.2026-11.org.revenue.total";

test("relatório novo: mídia, endereços, extrato por grupo, linhas de teste e complementos são relidos e a volta conclui", async () => {
  const cases: [string, Case][] = [
    ["mídia", { carried: true, shape: withMedia }],
    ["endereços", { carried: true, shape: withGeography }],
    ["extrato por grupo", { shape: withM03 }],
    ["linhas de teste", { carried: true, shape: withTestRow }],
    ["complemento do M13-07", { parity: [complement(RESULT, "35050", paidCell("1"), paidCell("2")),
      complement("m13_07.cash_flow.2026-11-01_2026-11-30.0a1b2c3d.total.confirmed_in", "35050", paidCell("1"), paidCell("2"))] }],
    ["todas juntas", { carried: true, shape: (...given) => { withMedia(...given); withGeography(...given); withM03(...given); } }],
    // O que chega depois de abrir é operação, não diferença da carga.
    ["foto nova e foto que faltava, recebidas depois", { carried: true, shape: withMedia, changeLot: ({ attachments }) => {
      const later = new Date("2027-01-04T00:00:00.000Z");
      Object.assign(attachments[1]!, piece("2", { created_at: attachments[1]!.created_at, integrity_verified_at: later }));
      attachments.push({ ...attachments[0]!, ...piece("3", { created_at: later, integrity_verified_at: later }) });
    } }],
  ];
  for (const [name, options] of cases) assert.deepEqual(await returnThroughRealGate(options), ["passed", null, null], name);
});

test("relatório novo: qualquer diferença no que foi relido não conclui", async () => {
  const composed: Case = { parity: [complement(RESULT, "35050", paidCell("1"), paidCell("2"))] };
  const cent = (archive: Row[]) => { find(archive, "m10_pagamentos", "2").payload.pag_pago = "250.49"; };
  const cases: [string, Case][] = [
    ["foto levada que sumiu", { carried: true, shape: withMedia, changeLot: ({ attachments }) => { Object.assign(attachments[0]!, missing); } }],
    ["foto com outro conteúdo", { carried: true, shape: withMedia, changeLot: ({ attachments }) => { attachments[0]!.checksum_sha256 = "f".repeat(64); } }],
    ["referência que sumiu", { carried: true, shape: withMedia, changeLot: ({ attachments }) => { attachments.pop(); } }],
    ["foto de outra organização", { carried: true, shape: withMedia, changeLot: ({ attachments }) => { attachments[0]!.tenant_id = randomUUID(); } }],
    ["foto de outro lote", { carried: true, shape: withMedia, changeLot: ({ attachments }) => { attachments[0]!.import_batch_id = randomUUID(); } }],
    ["endereço ligado a outro código", { carried: true, shape: withGeography, changeLot: ({ codes }) => { codes[0]!.code = "2507507"; } }],
    ["código de outra organização", { carried: true, shape: withGeography, changeLot: ({ codes }) => { codes[0]!.tenant_id = randomUUID(); } }],
    ["ligação que sumiu", { carried: true, shape: withGeography, changeLot: ({ maps }) => { maps.pop(); } }],
    ["linha de endereço mudada", { carried: true, shape: withGeography, change: (archive) => { find(archive, "cidades", "7").payload.cid_nome = "OLINDA"; } }],
    ["um centavo no grupo do extrato", { shape: withM03, change: cent }],
    ["linha de teste citada como dinheiro no extrato", { carried: true, shape: (...given) => { withM03(...given); withTestRow(...given); } }],
    ["linha de teste mudada", { carried: true, shape: withTestRow, change: cent }],
    ["linha de teste que virou dinheiro", { carried: true, shape: withTestRow, change: (archive) => { find(archive, "m10_pagamentos", "2").record_class = "historical"; } }],
    ["um centavo no complemento", { ...composed, change: cent }],
    ["célula do complemento que sumiu", { ...composed, change: (archive) => { find(archive, "m10_pagamentos", "2").import_batch_id = randomUUID(); } }],
    ["composição que não fecha com o valor", { parity: [complement(RESULT, "35050", paidCell("1"))] }],
  ];
  for (const [name, options] of cases) assert.deepEqual(await returnThroughRealGate(options), blocked, name);
});
