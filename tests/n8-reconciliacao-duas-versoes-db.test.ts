import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { LegacyReconciliationReport } from "../src/modules/legacy-import/reconciliation.types.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("PostgreSQL: preserva cada versão, recusa conflito e mantém o lote bloqueado em ambas as ordens", async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatório");
  const client = createPrismaClient(connectionString);
  const tenantIds: string[] = [];
  try {
    const suffix = randomUUID();
    const tenant = await client.tenant.create({ data: { name: `n8-reconcil-${suffix}`, slug: `n8-reconcil-${suffix}` } });
    tenantIds.push(tenant.id);
    const repository = new PrismaLegacyReconciliationRepository(client);
    const service = new LegacyReconciliationService(repository, {
      listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
    });
    const actor = {
      tenantId: tenant.id, userId: randomUUID(), roles: [], explicitPermissions: true,
      permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] as const,
    };

    for (const v1First of [true, false]) {
      await t.test(v1First ? "@2 depois de @1" : "@1 depois de @2", async () => {
        const batch = await client.legacyImportBatch.create({ data: {
          tenant_id: tenant.id, source_snapshot: "synthetic", extractor_version: "v1",
          transformer_version: "v1", dictionary_version: "v1", scope: "archive",
        } });
        const snapshot = { ...syntheticReconciliationSnapshot(), batchId: batch.id };
        const v1 = reconcileLegacySnapshot(snapshot);
        const v2 = reconcileLegacySnapshot({ ...snapshot, geography: [
          { sourceTable: "cidades", sourceKey: "city-1", field: "cid_nome", sourceValue: "A", targetValue: "B" },
        ] });
        const [first, second] = v1First ? [v1, v2] : [v2, v1];
        await repository.save(tenant.id, null, first);
        const original = await repository.list(tenant.id, batch.id);
        await repository.save(tenant.id, null, second);
        await repository.save(tenant.id, null, second);
        const sameVersion = reconcileLegacySnapshot({ ...snapshot, parity: [
          { reportCode: "legacy-total", sourceCents: "1000", targetCents: "2000" },
        ] });
        await assert.rejects(repository.save(tenant.id, null, sameVersion), /reconciliation_integrity_mismatch/);
        const unknown = { ...v1, version: "legacy_reconciliation@99" } as unknown as LegacyReconciliationReport;
        await assert.rejects(repository.save(tenant.id, null, unknown), /reconciliation_version_mismatch/);

        const rows = await repository.list(tenant.id, batch.id);
        assert.equal(rows.length, 11);
        assert.deepEqual(rows.filter((row) => row.report_version === first.version), original);
        assert.deepEqual(rows.filter((row) => row.dimension === "geography").map((row) => row.report_version), [v2.version]);
        const response = await service.get(actor, batch.id);
        assert.equal(response.status, "blocked");
        assert.deepEqual(response.reports?.map(({ version, integritySha256 }) => [version, integritySha256]), [
          [v1.version, v1.integritySha256], [v2.version, v2.integritySha256],
        ]);
      });
    }
  } finally {
    await client.legacyReconciliationResult.deleteMany({ where: { tenant_id: { in: tenantIds } } });
    await client.legacyImportBatch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
    await client.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await client.$disconnect();
  }
});
