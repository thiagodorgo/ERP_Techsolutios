import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M14-09 · RLS exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await h.admin.legacyReconciliationResult.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: h.tenantIds } } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("B-LEG-M14-09 R1: a tabela tem ENABLE + FORCE e USING/WITH CHECK", async () => {
    const h = await harness();
    const rows = await h.admin.$queryRawUnsafe<
      Array<{ enabled: boolean; forced: boolean; policies: number; using_count: number; check_count: number }>
    >(
      `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname AND p.qual LIKE '%app.current_tenant_id%') AS using_count,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname AND p.with_check LIKE '%app.current_tenant_id%') AS check_count
         FROM pg_class c
        WHERE c.relname = 'legacy_reconciliation_results'`,
    );
    assert.deepEqual(rows, [{ enabled: true, forced: true, policies: 1, using_count: 1, check_count: 1 }]);
  });

  test("B-LEG-M14-09 R2: A não lê nem grava resultado de B sob RLS real", async () => {
    const h = await harness();
    const posture = await h.role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    const batches: Array<{ id: string; tenant_id: string }> = [];
    for (const tenantId of h.tenantIds) {
      batches.push(await h.admin.legacyImportBatch.create({ data: {
        tenant_id: tenantId,
        source_snapshot: "synthetic-snapshot",
        extractor_version: "v1",
        transformer_version: "v1",
        dictionary_version: "v1",
        scope: "archive",
      }}));
    }
    const repository = new PrismaLegacyReconciliationRepository(h.role.client as PrismaClient);
    const reportA = reconcileLegacySnapshot({ ...syntheticReconciliationSnapshot(), batchId: batches[0]!.id });
    await repository.save(h.tenantIds[0]!, null, reportA);

    const reportB = reconcileLegacySnapshot({ ...syntheticReconciliationSnapshot(), batchId: batches[1]!.id });
    await h.admin.legacyReconciliationResult.create({ data: {
      tenant_id: h.tenantIds[1]!,
      import_batch_id: batches[1]!.id,
      report_version: reportB.version,
      dimension: "counts",
      status: reportB.status,
      result: { data: reportB.counts, blockers: [] },
      integrity_sha256: reportB.integritySha256,
    }});

    const visibleFromA = await withTenantRls(h.role.client as PrismaClient, h.tenantIds[0]!, (tx) =>
      tx.$queryRawUnsafe<Array<{ tenant_id: string }>>("SELECT tenant_id FROM legacy_reconciliation_results"));
    assert.equal(visibleFromA.length, 5);
    assert.deepEqual([...new Set(visibleFromA.map((row) => row.tenant_id))], [h.tenantIds[0]!]);

    const listA = await repository.list(h.tenantIds[0]!, batches[1]!.id);
    assert.deepEqual(listA, []);

    await assert.rejects(
      repository.save(h.tenantIds[0]!, null, reportB),
      (error: unknown) => error instanceof Error && error.message.includes("legacy_import_batch_not_found"),
    );
    const untouched = await h.admin.legacyReconciliationResult.count({ where: { tenant_id: h.tenantIds[1]! } });
    assert.equal(untouched, 1);

    await assert.rejects(
      withTenantRls(h.role.client as PrismaClient, h.tenantIds[0]!, (tx) =>
        tx.$executeRawUnsafe(
          `INSERT INTO legacy_reconciliation_results (tenant_id, import_batch_id, report_version, dimension, status, result, integrity_sha256)
           VALUES ($1::uuid, $2::uuid, 'legacy_reconciliation@1', 'counts', 'ready', '{}'::jsonb, $3)`,
          h.tenantIds[1]!, batches[1]!.id, reportB.integritySha256,
        )),
    );
  });

  async function bootstrap() {
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    const tenantIds: string[] = [];
    for (const tag of ["a", "b"]) {
      const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
      const tenant = await admin.tenant.create({
        data: { name: `RLS reconciliação ${tag}-${suffix}`, slug: `legacy-reconcile-rls-${tag}-${suffix}` },
      });
      tenantIds.push(tenant.id);
    }
    return { admin, role, tenantIds };
  }
}
