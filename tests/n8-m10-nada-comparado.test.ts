import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { LegacyReconciliationResult } from "@prisma/client";
import assert from "node:assert/strict";
import test from "node:test";
import { buildM10ParitySnapshot } from "../src/modules/legacy-import/reconciliation-m10-parity.service.js";

const batchId = "00000000-0000-4000-8000-000000000001";
const empty = { batchId, records: [], maps: [], inspectionMaps: [], targets: new Map() };

test("lote vazio não afirma que houve comparação", () => {
  const snapshot = buildM10ParitySnapshot(empty);
  assert.equal(snapshot.map_integrity.status, "nothing_compared");
  assert.equal(snapshot.field_parity.status, "nothing_compared");
  assert.deepEqual([snapshot.field_parity.result.acervo, snapshot.field_parity.result.compared, snapshot.field_parity.result.held], [0, 0, 0]);
});

test("acervo com campos retidos não afirma que houve comparação de campos", () => {
  const record = { id: "record", source_system: "legacy", source_table: "setores", source_key: "1", branch_id: null, payload: {} };
  const map = { source_system: "legacy", source_table: "setores", source_key: "1", target_model: "AuthorityUnit", target_id: "target", import_batch_id: batchId };
  const snapshot = buildM10ParitySnapshot({ ...empty, records: [record], maps: [map], targets: new Map([["AuthorityUnit", new Map([["target", {}]])]]) });
  assert.equal(snapshot.field_parity.status, "nothing_compared");
  assert.deepEqual([snapshot.field_parity.result.acervo, snapshot.field_parity.result.compared, snapshot.field_parity.result.held], [1, 0, 1]);
});

test("GET de M10 mantém o estado nothing_compared gravado no conteúdo", async () => {
  const { LegacyReconciliationService } = await import("../src/modules/legacy-import/reconciliation.service.js");
  const rows = ["map_integrity", "field_parity"].map((dimension) => ({
    id: batchId, tenant_id: batchId, import_batch_id: batchId, report_version: "m10_parity@1", dimension,
    status: "blocked", result: { status: "nothing_compared", acervo: 0, compared: 0, held: 0 },
    integrity_sha256: "hash", generated_by: null, created_at: new Date(0), updated_at: new Date(0),
  }));
  const service = new LegacyReconciliationService({ async list() { return rows; }, async save() {} },
    { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } as never);
  const actor = { tenantId: batchId, userId: batchId, permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] } as never;
  const result = await service.get(actor, batchId, "m10_parity@1");
  assert.equal(result.status, "nothing_compared");
});

test("parte comparada distingue registros retidos de comparados", () => {
  const rows = [
    { id: "one", source_system: "legacy", source_table: "setores", source_key: "1", branch_id: null, payload: { st_descricao: "A", st_apagado: "N" } },
    { id: "two", source_system: "legacy", source_table: "setores", source_key: "2", branch_id: null, payload: {} },
  ];
  const maps = rows.map((row) => ({ source_system: row.source_system, source_table: row.source_table, source_key: row.source_key,
    target_model: "AuthorityUnit", target_id: row.id, import_batch_id: batchId }));
  const snapshot = buildM10ParitySnapshot({ ...empty, records: rows, maps, targets: new Map([["AuthorityUnit", new Map([
    ["one", { name: "A", is_active: true }], ["two", {}],
  ])]]) });
  assert.equal(snapshot.field_parity.status, "ok");
  assert.equal(snapshot.field_parity.result.acervo, 2);
  assert.equal(snapshot.field_parity.result.compared, 1);
  assert.equal(snapshot.field_parity.result.held, 1);
});

test("portão recusa relatório M10 sem comparação", async () => {
  const { createCutoverReadinessVerifier } = await import("../src/modules/legacy-import/cutover-gates.js");
  const identity = { batch_ref: "batch", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
    approved_head: "c".repeat(40), contract_version: "1", transformer_version: "1" };
  const verify = createCutoverReadinessVerifier(async () => ({ identity, m10Parity: {
    identity, content: { map_integrity: "nothing_compared", field_parity: "nothing_compared" },
  } } as never));
  const result = await verify({ stage: "T0" });
  assert.ok(result.blockers.includes("m10_nothing_compared"));
});

// Pendente: ligar a origem M10 ao portão; medir testes; provar três mutações; conferir contrato e commit.
test("portão exige origem confiável de paridade M10", async () => {
  const { createCutoverReadinessVerifier } = await import("../src/modules/legacy-import/cutover-gates.js");
  const identity = { batch_ref: "batch", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
    approved_head: "c".repeat(40), contract_version: "1", transformer_version: "1" };
  const result = await createCutoverReadinessVerifier(async () => ({ identity }))({ stage: "T0" });
  assert.ok(result.blockers.includes("m10_parity_missing"));
});

test("portão aceita paridade ok somente da identidade vinculada", async () => {
  const { createCutoverReadinessVerifier } = await import("../src/modules/legacy-import/cutover-gates.js");
  const identity = { batch_ref: "batch", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
    approved_head: "c".repeat(40), contract_version: "1", transformer_version: "1" };
  const proof = { acervo: 1, compared: 1, held: 0 };
  const content = { map_integrity: "ok", field_parity: "ok" } as const;
  const evaluate = (batch_ref: string) => createCutoverReadinessVerifier(async () => ({ identity,
    m10Parity: { identity: { ...identity, batch_ref }, content, counts: { map_integrity: proof, field_parity: proof } } }))({ stage: "T0" });
  assert.equal((await evaluate("batch")).blockers.some((value) => value.startsWith("m10_")), false);
  assert.ok((await evaluate("outro")).blockers.includes("m10_parity_invalid"));
});

const savedRow = {
  id: batchId, tenant_id: batchId, import_batch_id: batchId, integrity_sha256: "hash",
  generated_by: null, created_at: new Date(0), updated_at: new Date(0),
};
const actor = { tenantId: batchId, userId: batchId, permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] } as never;

function reader(rows: LegacyReconciliationResult[]) {
  return new LegacyReconciliationService({ list: async () => rows, async save() {} },
    { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } as never);
}

for (const size of [0, 3]) {
  test("GET e portão exigem contagens no @1 anterior com acervo " + size, async () => {
    const { createCutoverReadinessVerifier } = await import("../src/modules/legacy-import/cutover-gates.js");
    const rows = ["map_integrity", "field_parity"].map((dimension) => ({
      ...savedRow, dimension, report_version: "m10_parity@1", status: "ok",
      result: { maps: [{ acervo: size, mapOk: size }], differences: [] },
    }));
    const service = reader(rows);
    const identity = { batch_ref: "batch", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
      approved_head: "c".repeat(40), contract_version: "1", transformer_version: "1" };
    const gate = await createCutoverReadinessVerifier(async () => ({ identity,
      m10Parity: { identity, content: { map_integrity: "ok", field_parity: "ok" } } }))({ stage: "T0" });
    const report = await service.get(actor, batchId);
    assert.equal((await service.get(actor, batchId, "m10_parity@1")).status, "nothing_compared");
    assert.deepEqual([report.status, gate.blockers.includes("m10_nothing_compared")], ["nothing_compared", true]);
    rows[0].status = "blocked";
    assert.equal((await service.get(actor, batchId, "m10_parity@1")).status, "blocked");
  });
}

test("mapa M09 sem acervo conta uma retenção por origem nos campos", () => {
  const map = { source_system: "legacy", source_table: "setores", source_key: "1", target_model: "AuthorityUnit", target_id: "target", import_batch_id: batchId };
  assert.equal(buildM10ParitySnapshot({ ...empty, maps: [map] }).field_parity.result.held, 1);
});

test("GET só reconhece comparação com contagens coerentes nas duas dimensões", async () => {
  const rows = ["map_integrity", "field_parity"].map((dimension) => ({
    ...savedRow, dimension, report_version: "m10_parity@1", status: "ok",
    result: { status: "ok", acervo: 2, compared: 1, held: 1 },
  }));
  const service = reader(rows);
  assert.equal((await service.get(actor, batchId)).status, "ok");
  for (const change of [{ compared: 0 }, { compared: 3 }, { held: -1 }, { acervo: 1.5 }, { held: undefined }]) {
    Object.assign(rows[1].result, rows[0].result, change);
    const report = await service.get(actor, batchId, "m10_parity@1");
    assert.equal(report.status, "nothing_compared");
    assert.deepEqual(report.dimensionStatuses, { map_integrity: "ok", field_parity: "nothing_compared" });
  }
});
