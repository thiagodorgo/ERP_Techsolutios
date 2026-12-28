import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("PostgreSQL · T-M0608-VERSAO persiste @1 e M06 no mesmo lote e preserva as linhas no replay", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatório");
  const client = createPrismaClient(connectionString);
  let tenantId: string | undefined;
  try {
    const suffix = randomUUID();
    const tenant = await client.tenant.create({ data: { name: `m0608-${suffix}`, slug: `m0608-${suffix}` } });
    tenantId = tenant.id;
    const batch = await client.legacyImportBatch.create({ data: {
      tenant_id: tenant.id, source_snapshot: "synthetic", extractor_version: "v1",
      transformer_version: "v1", dictionary_version: "v1", scope: "archive",
    } });
    const repository = new PrismaLegacyReconciliationRepository(client);
    const service = new LegacyReconciliationService(repository, {
      listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
    });
    const actor = {
      tenantId: tenant.id, userId: randomUUID(), roles: [], explicitPermissions: true,
      permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] as const,
    };
    const snapshot = { ...syntheticReconciliationSnapshot(), batchId: batch.id };
    const m06: LegacyReconciliationSnapshot = {
      ...snapshot,
      reportVersion: "legacy_reconciliation_m06@1",
      tables: [{ sourceTable: "synthetic_auction", sourceKeys: ["sale"], preservedKeys: [], heldKeys: [], structureOnlyKeys: [] }],
      money: [],
      fiscal: [],
      media: [],
      parity: [],
    };
    const originalReport = await service.generate(tenant.id, null, snapshot);
    const originalRows = await repository.list(tenant.id, batch.id);
    const m06Report = await service.generate(tenant.id, null, m06);
    const allRows = await repository.list(tenant.id, batch.id);
    const m06Rows = allRows.filter(({ report_version }) => report_version === "legacy_reconciliation_m06@1");
    assert.equal(allRows.length, 10);
    assert.deepEqual(allRows.filter(({ report_version }) => report_version === "legacy_reconciliation@1"), originalRows);
    assert.deepEqual(m06Rows.map(({ dimension }) => dimension), ["counts", "fiscal", "media", "money", "parity"]);
    for (const row of m06Rows) {
      assert.equal(row.tenant_id, tenant.id);
      assert.equal(row.import_batch_id, batch.id);
      assert.equal(row.status, "blocked");
      assert.equal(row.integrity_sha256, m06Report.integritySha256);
    }

    assert.deepEqual(await service.generate(tenant.id, null, m06), m06Report);
    const conflicting = { ...m06, tables: [{ ...m06.tables[0]!, heldKeys: ["sale"] }] };
    await assert.rejects(service.generate(tenant.id, null, conflicting), /reconciliation_integrity_mismatch/);
    const byId = <T extends { id: string }>(rows: readonly T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(byId(await repository.list(tenant.id, batch.id)), byId(allRows));

    const historical = await service.get(actor, batch.id, "legacy_reconciliation@1");
    assert.equal(historical.status, "ready");
    assert.equal(historical.integritySha256, originalReport.integritySha256);
    const auction = await service.get(actor, batch.id, "legacy_reconciliation_m06@1");
    assert.equal(auction.status, "blocked");
    assert.equal(auction.integritySha256, m06Report.integritySha256);
    const combined = await service.get(actor, batch.id);
    assert.equal(combined.status, "blocked");
    assert.deepEqual(combined.reports?.map(({ version }) => version), ["legacy_reconciliation@1", "legacy_reconciliation_m06@1"]);
  } finally {
    try {
      if (tenantId) {
        await client.legacyReconciliationResult.deleteMany({ where: { tenant_id: tenantId } });
        await client.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
        await client.tenant.delete({ where: { id: tenantId } });
      }
    } finally {
      await client.$disconnect();
    }
  }
});
