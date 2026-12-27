import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("T-R-04: geography persiste e isola organizações sob RLS", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatório para este teste de banco");
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  const tenants: string[] = [];
  try {
    const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    for (const label of ["a", "b"]) {
      const suffix = randomUUID();
      const tenant = await admin.tenant.create({ data: { name: `geography-${label}-${suffix}`, slug: `geography-${label}-${suffix}` } });
      tenants.push(tenant.id);
    }
    const batch = await admin.legacyImportBatch.create({ data: {
      tenant_id: tenants[0]!, source_snapshot: "synthetic", extractor_version: "v1",
      transformer_version: "v1", dictionary_version: "v1", scope: "archive",
    } });
    const report = reconcileLegacySnapshot({ ...syntheticReconciliationSnapshot(), batchId: batch.id, geography: [
      { sourceTable: "cidades", sourceKey: "synthetic", field: "cid_nome", sourceValue: "a", targetValue: "b" },
    ] });
    const repository = new PrismaLegacyReconciliationRepository(role.client as PrismaClient);
    await repository.save(tenants[0]!, null, report);
    const rows = await repository.list(tenants[0]!, batch.id);
    assert.equal(rows.length, 6);
    assert.equal(rows.find((row) => row.dimension === "geography")?.report_version, "legacy_reconciliation@2");
    assert.deepEqual(await repository.list(tenants[1]!, batch.id), []);
    await assert.rejects(repository.save(tenants[1]!, null, report), /legacy_import_batch_not_found/);
    const oldReport = reconcileLegacySnapshot({ ...syntheticReconciliationSnapshot(), batchId: batch.id });
    await repository.save(tenants[0]!, null, oldReport);
    const both = await repository.list(tenants[0]!, batch.id);
    assert.equal(both.length, 11);
    assert.deepEqual(both.filter((row) => row.report_version === report.version), rows);
    assert.equal(both.filter((row) => row.report_version === oldReport.version).length, 5);
  } finally {
    await admin.legacyReconciliationResult.deleteMany({ where: { tenant_id: { in: tenants } } });
    await admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: tenants } } });
    await admin.tenant.deleteMany({ where: { id: { in: tenants } } });
    await role.drop();
    await admin.$disconnect();
  }
});
