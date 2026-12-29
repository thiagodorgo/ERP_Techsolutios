import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { createCutoverReadinessVerifier } from "../src/modules/legacy-import/cutover-gates.js";
import type { CutoverOrigins } from "../src/modules/legacy-import/cutover-origins.js";
import { prismaCutoverStateRepository } from "../src/modules/legacy-import/cutover-state-prisma.repository.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { LEGACY_M06_TABLES } from "../src/modules/legacy-import/importers/m06.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";

const presentations = "veiculos_apresentar";
const primary = "legacy_reconciliation@1";
const auction = "legacy_reconciliation_m06@1";
const names = [presentations, ...Array.from({ length: 26 }, (_, index) => `fixture_${index}`)];
const columns = names.flatMap(table => (table === presentations
  ? LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[presentations].payloadFields
  : ["id"]).map(column => ({
  table, column, itemId: `${table}.${column}`, description: "", usage: "", destination: "historical_record" as const,
})));
const tables = names.map(name => ({
  name, keyColumns: [name === presentations ? "ve_id" : "id"],
  rows: name === presentations ? ["1", "2"].map(ve_id => ({
    ...Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[presentations].payloadFields.map(column => [column, null])),
    ve_id, ve_apagado: "S",
  })) : [],
}));
const inventory = LEGACY_M06_TABLES.flatMap(table => LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields
  .map(column => ({ itemId: `${table}.${column}`, description: "", usage: "" })));
const classification = (id: string) => ({
  ...Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.leilao_classificacao.payloadFields.map(column => [column, null])),
  lc_id: id,
});

test("PostgreSQL · T-M0608-JUNTO retoma os dois relatórios, conserva integridade e não grava efeitos financeiros", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL deve apontar para o PostgreSQL migrado");
  const db = createPrismaClient(url);
  let tenantId: string | undefined;
  try {
    const label = `m0608-combinado-${randomUUID()}`;
    const tenant = await db.tenant.create({ data: { name: label, slug: label } });
    tenantId = tenant.id;
    const where = { tenant_id: tenant.id };
    const reconciliation = new PrismaLegacyReconciliationRepository(db);
    const service = new LegacyReconciliationService(reconciliation, {
      listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
    });
    const actor = {
      tenantId: tenant.id, userId: randomUUID(), roles: [], explicitPermissions: true,
      permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] as const,
    };
    let interrupt = true;
    let m05Snapshot: LegacyReconciliationSnapshot | undefined;
    class InterruptedImportRepository extends PrismaLegacyImportRepository {
      override get m06Reconciliation() { return service; }

      override async projectM05Presentations(...args: Parameters<PrismaLegacyImportRepository["projectM05Presentations"]>) {
        const counters = await super.projectM05Presentations(...args);
        m05Snapshot = { batchId: args[1].importBatchId, tables: counters.tables, money: [], fiscal: [], media: [], parity: [] };
        if (interrupt) {
          interrupt = false;
          throw new Error("queda depois da transação de apresentações");
        }
        return counters;
      }
    }
    const runner = new LegacyImportBatchRunner(new InterruptedImportRepository(db));
    const input = {
      tenantId: tenant.id, sourceSystem: "patio_legacy", scope: "archive", sourceSnapshot: "conjunto-sintetico",
      extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1",
      sourceOrganizationMapVersion: "sintetico", sourceOrganizationMap: {},
      columns, tables, manifest: Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length])),
      m05PresentationsProjection: {},
      m06Projection: { inventory, rows: { leilao_classificacao: ["1", "2", "3"].map(classification) } },
    } satisfies RunLegacyImportInput;

    const monetaryEffects = () => Promise.all([
      db.financialTitle.count({ where }), db.financialEntry.count({ where }), db.settlement.count({ where }),
      db.auctionLot.count({ where }), db.auctionAttempt.count({ where }),
      db.impoundDailySuspension.count({ where }), db.auctionLotDispatchOutbox.count({ where }),
      db.impoundOutboxEvent.count({ where }),
    ]);
    const before = await monetaryEffects();
    await assert.rejects(runner.run(input), /queda depois da transação de apresentações/);
    const partial = await db.legacyImportBatch.findFirstOrThrow({ where });
    assert.equal(partial.state, "failed");
    type ReportsCheckpoint = Pick<CutoverOrigins, "expectedReconciliationVersions"> & {
      m06ReconciliationSnapshot: LegacyReconciliationSnapshot;
    };
    const { expectedReconciliationVersions, m06ReconciliationSnapshot } = partial.checkpoint as ReportsCheckpoint;
    assert.deepEqual(expectedReconciliationVersions, [primary, auction]);
    assert.equal(m06ReconciliationSnapshot.reportVersion, auction);
    const savedM05 = await reconciliation.list(tenant.id, partial.id);
    assert.equal(savedM05.length, 5);
    assert.ok(savedM05.every(row => row.report_version === primary));
    assert.equal((await service.get(actor, partial.id)).status, "blocked");
    assert.equal((await service.get(actor, partial.id, primary)).status, "ready");
    assert.deepEqual(await monetaryEffects(), before);
    const identity = {
      batch_ref: partial.id, snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
      approved_head: "c".repeat(40), contract_version: "1", transformer_version: "v1",
    };
    assert.ok(m05Snapshot);
    const readPersisted = () => withTenantRls(db, tenant.id, tx => {
      assert.ok(prismaCutoverStateRepository.readCombinedReconciliation);
      return prismaCutoverStateRepository.readCombinedReconciliation(tx, tenant.id, identity, partial.id);
    });
    assert.deepEqual(await readPersisted(), { identity, content: null });
    const verify = (snapshots: LegacyReconciliationSnapshot[]) => createCutoverReadinessVerifier(async () => ({
      identity, expectedReconciliationVersions, reconciliation: JSON.parse(JSON.stringify(snapshots)),
    }))({ stage: "T-7" });
    assert.equal((await verify([m05Snapshot])).gates.gate_05.passed, false);

    const finished = await runner.run({ ...input, existingBatchId: partial.id });
    assert.equal(finished.state, "done");
    const rows = await reconciliation.list(tenant.id, partial.id);
    assert.equal(rows.length, 10);
    assert.deepEqual(rows.filter(row => row.report_version === primary), savedM05);
    const report = await service.get(actor, partial.id);
    assert.equal(report.status, "ready");
    assert.deepEqual(report.reports?.map(row => row.version), [primary, auction]);
    for (const origin of report.reports ?? []) {
      assert.deepEqual(Object.keys(origin.dimensions).sort(), ["counts", "fiscal", "media", "money", "parity"]);
      assert.match(origin.integritySha256, /^[0-9a-f]{64}$/);
      assert.ok(rows.filter(row => row.report_version === origin.version).every(row => row.integrity_sha256 === origin.integritySha256));
      const counts = origin.dimensions.counts as { data: { tables: { sourceCount: number }[] } };
      assert.equal(counts.data.tables.reduce((sum, row) => sum + row.sourceCount, 0), origin.version === primary ? 2 : 3);
    }
    assert.notEqual(report.reports?.[0]?.integritySha256, report.reports?.[1]?.integritySha256);
    const persisted = await readPersisted();
    assert.equal(persisted?.content?.primary.integritySha256, report.reports?.[0]?.integritySha256);
    assert.equal(persisted?.content?.m06.integritySha256, report.reports?.[1]?.integritySha256);
    const ready = await verify([m05Snapshot, m06ReconciliationSnapshot]);
    assert.equal(ready.gates.gate_05.passed, true);
    assert.equal(ready.summary?.source_count, "2");
    assert.equal(ready.gates.gate_03.passed, false);
    assert.equal(ready.gates.gate_04.passed, false);
    assert.deepEqual(await monetaryEffects(), before);
  } finally {
    try {
      if (tenantId) {
        const where = { tenant_id: tenantId };
        await db.legacyReconciliationResult.deleteMany({ where });
        await db.legacyImportIssue.deleteMany({ where });
        await db.legacyRecordMap.deleteMany({ where });
        await db.historicalRecord.deleteMany({ where });
        await db.legacyImportBatch.deleteMany({ where });
        await db.tenant.delete({ where: { id: tenantId } });
      }
    } finally {
      await db.$disconnect();
    }
  }
});
