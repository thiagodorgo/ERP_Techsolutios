import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { m04CheckpointOf, prepareM04Archive, readM04PrivatePayload, type M04ProveSource } from "../src/modules/legacy-import/importers/m04.import.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL ?? "";
assert.ok(url, "M04 archive exige DATABASE_URL do backend-postgres.");

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
  .trimEnd().split(/\r?\n/).slice(1).map((line) => {
    const [itemId, , origin, description, , usage] = line.split(";");
    return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
  });
const sources = [...new Set(inventory.map(({ itemId }) => itemId.split(".")[0]!))].sort();

test("T-08A2/T-59/T-60/T-71g · o runner reverte o par no CHECK e retoma as 14 fontes sem alterar a leitura genérica", async (t) => {
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  const tenantId = randomUUID();
  const where = { tenant_id: tenantId };
  t.after(async () => {
    try {
      await admin.historicalLink.deleteMany({ where });
      await admin.legacyRecordMap.deleteMany({ where });
      await admin.legacyImportIssue.deleteMany({ where });
      await admin.historicalRecord.deleteMany({ where });
      await admin.legacyImportBatch.deleteMany({ where });
      await admin.yard.deleteMany({ where });
      await admin.branch.deleteMany({ where });
      await admin.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      try { await role.drop(); } finally { await admin.$disconnect(); }
    }
  });
  await admin.tenant.create({ data: { id: tenantId, name: "Acervo sintético M04", slug: `m04-archive-${tenantId}` } });
  const publicRecord = await admin.historicalRecord.create({ data: {
    ...where, source_system: "synthetic-m04", source_table: "patios", source_key: "origem-patios",
    record_class: "historical", period_state: "historical", payload_schema_version: "patios@1", payload: {},
  } });
  const branch = await admin.branch.create({ data: { ...where, name: "Filial sintética", code: "M04A", kind: "FILIAL" } });
  const yard = await admin.yard.create({ data: { ...where, branch_id: branch.id, name: "Pátio sintético", address: "Endereço sintético" } });
  const archive = new PrismaLegacyArchiveReadRepository(role.client);
  const filters = { screen: "yard", sourceTable: "patios", limit: 50 } as const;
  const genericSnapshot = () => Promise.all([
    archive.list(tenantId, filters),
    archive.listAll(tenantId, filters),
    archive.countBySource(tenantId, ["patios"]),
    archive.findById(tenantId, publicRecord.id, "patios"),
  ]);
  const genericBefore = await genericSnapshot();
  const cashEffects = () => Promise.all([
    admin.financialTitleLaunch.count({ where }),
    admin.financialTitle.count({ where }),
    admin.financialEntry.count({ where }),
  ]);
  assert.deepEqual(await cashEffects(), [0, 0, 0]);
  const rows = Object.fromEntries(sources.map((table) => {
    const row: Record<string, string> = {};
    const column = inventory.find(({ itemId, usage }) => itemId.startsWith(`${table}.`) && usage !== "sempre_vazia");
    if (column) row[column.itemId.split(".")[1]!] = "1";
    if (table === "bancos") row.bc_path_impr = "impressao-sintetica-vedada";
    if (table === "contas") Object.assign(row, { ct_valor: "12,34", ct_json: "credencial-sintetica-vedada" });
    return [table, [{ sourceKey: `origem-${table}`, row }]];
  }));
  const input = {
    tenantId, sourceSystem: "synthetic-m04", sourceSnapshot: "fixture", extractorVersion: "fixture-v1",
    transformerVersion: "fixture-v1", dictionaryVersion: "fixture-v1", scope: "finance",
    columns: [], tables: [], manifest: {},
    m04Projection: { inventory, rows, manifest: Object.fromEntries(sources.map((table) => [table, 1])) },
  } satisfies RunLegacyImportInput;
  const prove: M04ProveSource = ({ origin }) => {
    if (origin.table === "contas") return { pair: { table: "financeiras", sourceKey: "origem-financeiras" } };
    if (origin.table === "financeiras") return { pair: { table: "contas", sourceKey: "origem-contas" } };
    if (origin.table === "patios") return { yardSourceKey: origin.sourceKey };
    return {};
  };
  const repository = new PrismaLegacyImportRepository(role.client, undefined, undefined, undefined, undefined, undefined, prove);
  const prepared = prepareM04Archive(tenantId, input.sourceSystem, input, input.m04Projection, prove);
  const planned = await repository.createBatch(tenantId, { ...input, m04Checkpoint: prepared.initial });
  const yardSeed = await repository.createBatch(tenantId, { ...input, scope: "yard" });
  await admin.legacyRecordMap.create({ data: {
    ...where, source_system: input.sourceSystem, source_table: "patios", source_key: "origem-patios",
    source_key_normalized: "ORIGEM-PATIOS", target_model: "Yard", target_id: yard.id, relation_type: "1:1", import_batch_id: yardSeed.id,
  } });
  const whereBatch = { ...where, import_batch_id: planned.id };
  const snapshot = () => Promise.all([
    admin.legacyImportBatch.findFirstOrThrow({
      where: { ...where, id: planned.id },
      select: { checkpoint: true, rows_read: true, rows_written: true, rows_held: true, rows_skipped_structure_only: true },
    }),
    admin.historicalRecord.findMany({ where: whereBatch, orderBy: { id: "asc" } }),
    admin.legacyRecordMap.findMany({ where: whereBatch, orderBy: { id: "asc" } }),
    admin.legacyImportIssue.findMany({ where: whereBatch, orderBy: { id: "asc" } }),
    admin.historicalLink.findMany({ where: whereBatch, orderBy: { id: "asc" } }),
  ]);
  let beforePair: Awaited<ReturnType<typeof snapshot>> | undefined;
  const pairCursor = prepared.units.findIndex((unit) => unit.length === 2) + 1;
  assert.ok(pairCursor > 1);
  const faultClient = role.client.$extends({
    query: { legacyImportBatch: { async update({ args, query }) {
      if (m04CheckpointOf(args.data.checkpoint)?.nextUnitIndex === pairCursor && args.data.state === "running") {
        beforePair = await snapshot();
        return query({ ...args, data: { ...args.data, rows_read: -1n } });
      }
      return query(args);
    } } },
  });
  const faultRepository = new PrismaLegacyImportRepository(faultClient as unknown as PrismaClient,
    undefined, undefined, undefined, undefined, undefined, prove);
  await assert.rejects(new LegacyImportBatchRunner(faultRepository).run({ ...input, existingBatchId: planned.id }),
    /legacy_import_batches_counters_chk|violates check constraint/i);
  assert.ok(beforePair);
  assert.equal(m04CheckpointOf(beforePair[0].checkpoint)?.nextUnitIndex, pairCursor - 1);
  assert.ok(beforePair[1].length > 0);
  assert.deepEqual(await snapshot(), beforePair);

  const runner = new LegacyImportBatchRunner(repository);
  await assert.rejects(runner.run({ ...input, existingBatchId: planned.id }), /legacy_import_blocking_issues_open/);
  const result = await admin.legacyImportBatch.findFirstOrThrow({ where: { ...where, id: planned.id } });
  assert.equal(result.rows_read, 14n);
  assert.equal(result.state, "failed");
  const completed = await snapshot();
  assert.deepEqual(completed[1].map((record) => record.source_table).sort(), sources.map((table) => `m04fin__${table}`));
  assert.deepEqual(completed[2].map((map) => map.source_key).sort(), sources.map((table) => `origem-${table}`));
  assert.deepEqual(
    completed[2].map(({ source_table, target_model, target_id }) => ({ source_table, target_model, target_id }))
      .sort((left, right) => left.source_table.localeCompare(right.source_table)),
    completed[1].map(({ source_table, id }) => ({ source_table, target_model: "HistoricalRecord", target_id: id }))
      .sort((left, right) => left.source_table.localeCompare(right.source_table)),
  );
  assert.deepEqual(await cashEffects(), [0, 0, 0], "T-55/A: as 14 fontes foram arquivadas sem efeito financeiro");
  const yardRecord = completed[1].find(({ source_table }) => source_table === "m04fin__patios");
  assert.deepEqual(completed[4].map((link) => [link.historical_record_id, link.target_entity_type, link.target_entity_id, link.relation, link.match_confidence]),
    [[yardRecord?.id, "Yard", yard.id, "record_yard", "exact"]]);
  for (const record of completed[1]) {
    assert.ok(record.payload && typeof record.payload === "object" && !Array.isArray(record.payload));
    const read = readM04PrivatePayload(inventory, record.source_table, record.payload_schema_version, record.payload);
    assert.deepEqual(read, record.payload);
    assert.doesNotMatch(JSON.stringify(read), /sintetica-vedada/);
    assert.equal(await archive.findById(tenantId, record.id, "patios"), null);
  }
  assert.deepEqual(await genericSnapshot(), genericBefore);
  await assert.rejects(runner.run({ ...input, existingBatchId: planned.id }), /legacy_import_blocking_issues_open/);
  assert.deepEqual(await snapshot(), completed);
  assert.deepEqual(await cashEffects(), [0, 0, 0]);
});

test("T-72c/T-72d: o executor A cria a espera M04 distinta da de M14 e repete uma revisão sem bloquear", async (t) => {
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  const tenantId = randomUUID();
  const where = { tenant_id: tenantId };
  t.after(async () => {
    try {
      await admin.legacyReconciliationResult.deleteMany({ where });
      await admin.legacyRecordMap.deleteMany({ where });
      await admin.legacyImportIssue.deleteMany({ where });
      await admin.historicalRecord.deleteMany({ where });
      await admin.legacyImportBatch.deleteMany({ where });
      await admin.user.deleteMany({ where });
      await admin.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      try { await role.drop(); } finally { await admin.$disconnect(); }
    }
  });
  await admin.tenant.create({ data: { id: tenantId, name: "Revisão M04 sintética", slug: `m04-review-${tenantId}` } });
  const sourceSystem = "synthetic-m04-review";
  const input = {
    tenantId, sourceSystem, sourceSnapshot: "m04-review", extractorVersion: "fixture",
    transformerVersion: "fixture", dictionaryVersion: "fixture", scope: "finance",
    columns: [], tables: [], manifest: {},
    m04Projection: {
      inventory, manifest: Object.fromEntries(sources.map((table) => [table, table === "bancos" ? 1 : 0])),
      rows: Object.fromEntries(sources.map((table) => [table, table === "bancos"
        ? [{ sourceKey: "bank-review", row: { bc_id: "bank-review", bc_saldo: "1,00" } }] : []])),
    },
  } satisfies RunLegacyImportInput;
  const prove: M04ProveSource = () => ({});
  const repository = new PrismaLegacyImportRepository(role.client, undefined, undefined, undefined, undefined, undefined, prove);
  const prepared = prepareM04Archive(tenantId, sourceSystem, input, input.m04Projection, prove);
  const [unit] = prepared.units;
  assert.ok(unit);
  const [entry] = unit;
  assert.ok(entry);
  const m14 = await repository.createBatch(tenantId, { ...input, sourceSnapshot: "m14-review" });
  const identity = {
    ...where, source_table: entry.record.sourceTable,
    source_key_ref: legacyIssueKeyRef(sourceSystem, entry.record.sourceTable, entry.record.sourceKey),
    issue_code: "UNKNOWN_CODE",
  };
  const m14Issue = await admin.legacyImportIssue.create({ data: {
    ...identity, import_batch_id: m14.id, severity: "blocking", reason: "Motivo sintético anterior do M14",
  } });
  const runner = new LegacyImportBatchRunner(repository);
  const first = await runner.run(input);
  assert.equal(first.state, "done");
  assert.equal(first.rows_held, 1n);
  const firstIssues = await admin.legacyImportIssue.findMany({ where: identity, orderBy: { id: "asc" } });
  assert.equal(firstIssues.length, 2);
  assert.deepEqual(firstIssues.find(({ id }) => id === m14Issue.id), m14Issue);
  const m04Issue = firstIssues.find(({ import_batch_id }) => import_batch_id === first.id);
  assert.ok(m04Issue);
  assert.deepEqual([m04Issue.severity, m04Issue.state, m04Issue.reason], ["review", "open", "m04_campo_estrutural_preenchido"]);
  const second = await runner.run({ ...input, sourceSnapshot: "m04-review-replay" });
  assert.notEqual(second.id, first.id);
  assert.equal(second.state, "done");
  assert.equal(second.rows_held, 1n);
  assert.deepEqual(await admin.legacyImportIssue.findMany({ where: identity, orderBy: { id: "asc" } }), firstIssues);
  assert.equal(await admin.historicalRecord.count({ where }), 1);

  const malformed = {
    ...input.m04Projection,
    reconciliation: true as const,
    rows: { ...input.m04Projection.rows, bancos: [{ sourceKey: "bank-unknown", row: {
      bc_id: "bank-unknown", bc_descricao: "Banco de ensaio", campo_desconhecido: "dado-sintetico",
    } }] },
  };
  const unknownHolds = () => admin.legacyImportIssue.findMany({
    where: { ...where, source_table: "m04fin__bancos", reason: "m04_campo_desconhecido", state: "open" },
  });
  for (const sourceSnapshot of ["m04-unknown-first", "m04-unknown-replay"]) {
    await assert.rejects(runner.run({ ...input, sourceSnapshot, m04Projection: malformed }),
      { message: "legacy_import_blocking_issues_open" });
    const batch = await admin.legacyImportBatch.findFirstOrThrow({ where: { ...where, source_snapshot: sourceSnapshot } });
    assert.equal(batch.state, "failed");
    assert.equal(batch.rows_held, 1n);
    assert.equal(m04CheckpointOf(batch.checkpoint)?.nextUnitIndex, 1);
    assert.equal(m04CheckpointOf(batch.checkpoint)?.heldExisting, sourceSnapshot === "m04-unknown-first" ? 0 : 1);
    const waits = await unknownHolds();
    assert.equal(waits.length, 1);
    assert.deepEqual([waits[0]?.issue_code, waits[0]?.severity], ["UNKNOWN_CODE", "blocking"]);
    const originalBatch = await admin.legacyImportBatch.findFirstOrThrow({
      where: { ...where, source_snapshot: "m04-unknown-first" },
    });
    assert.equal(waits[0]?.import_batch_id, originalBatch.id);
    const heldReport = await admin.legacyReconciliationResult.findFirstOrThrow({
      where: { ...where, import_batch_id: batch.id, dimension: "parity" },
    });
    assert.equal(heldReport.status, "blocked");
    assert.deepEqual((heldReport.result as { data: { retentions?: unknown } }).data.retentions,
      [{ reason: "campo_desconhecido", count: 1 }], "o relatório do lote que contém a origem cita a espera, nova ou reaproveitada");
  }
  const withoutRow = {
    ...malformed, rows: { ...malformed.rows, bancos: [] }, manifest: { ...malformed.manifest, bancos: 0 },
  };
  await assert.rejects(runner.run({ ...input, sourceSnapshot: "m04-unknown-gone", m04Projection: withoutRow }),
    { message: "legacy_import_blocking_issues_open" });
  const blockedBatch = await admin.legacyImportBatch.findFirstOrThrow({
    where: { ...where, source_snapshot: "m04-unknown-gone" },
  });
  assert.equal(blockedBatch.state, "failed");
  assert.equal(blockedBatch.rows_held, 0n);
  const report = await admin.legacyReconciliationResult.findMany({
    where: { ...where, import_batch_id: blockedBatch.id }, orderBy: { dimension: "asc" },
  });
  assert.deepEqual(report.map(({ dimension, status }) => [dimension, status]), [
    ["money", "blocked"], ["parity", "blocked"],
  ]);
  // Sem a origem, o lote fica bloqueado pela espera da organização, mas não a conta como retenção própria.
  assert.equal((report[1]?.result as { data: { retentions?: unknown } }).data.retentions, undefined);
  const [open] = await unknownHolds();
  assert.ok(open);
  const resolver = await admin.user.create({ data: {
    ...where, name: "Revisor sintético", email: `${randomUUID()}@example.invalid`,
  } });
  await admin.legacyImportIssue.update({
    where: { tenant_id_id: { ...where, id: open.id } },
    data: { state: "resolved", resolution_note: "Campo conferido no cenário sintético.", resolved_by: resolver.id, resolved_at: new Date() },
  });
  const resumed = await runner.run({
    ...input, sourceSnapshot: "m04-unknown-gone", existingBatchId: blockedBatch.id, m04Projection: withoutRow,
  });
  assert.equal(resumed.state, "done");
  const revisedReport = await admin.legacyReconciliationResult.findMany({
    where: { ...where, import_batch_id: blockedBatch.id }, orderBy: { dimension: "asc" },
  });
  assert.deepEqual(revisedReport.map(({ id }) => id), report.map(({ id }) => id));
  assert.equal(revisedReport[1]?.integrity_sha256, report[1]?.integrity_sha256, "sem origens nos dois momentos, a evidência é a mesma");
  assert.deepEqual((revisedReport[1]?.result as { data: { retentions?: unknown } }).data.retentions ?? [], []);
  await assert.rejects(runner.run({ ...input, sourceSnapshot: "m04-unknown-reopened", m04Projection: malformed }),
    { message: "legacy_import_blocking_issues_open" });
  const reopened = await unknownHolds();
  assert.equal(reopened.length, 1);
  assert.notEqual(reopened[0]?.id, open.id);
  const revisions = await admin.historicalRecord.findMany({ where: { ...where, source_table: "m04fin__bancos" } });
  assert.equal(revisions.length, 2);
  assert.equal(revisions.some(({ payload }) => (payload as Record<string, unknown>).bc_descricao === "Banco de ensaio"), true);
  assert.doesNotMatch(JSON.stringify(revisions), /campo_desconhecido|dado-sintetico/);
});
