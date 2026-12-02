import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M14-04 · RLS exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await h.admin.legacyRecordMap.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: h.tenantIds } } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("B-LEG-M14-04 R1: as duas tabelas têm ENABLE + FORCE e USING/WITH CHECK", async () => {
    const h = await harness();
    const rows = await h.admin.$queryRawUnsafe<
      Array<{ table: string; enabled: boolean; forced: boolean; policies: number; using_count: number; check_count: number }>
    >(
      `SELECT c.relname::text AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname AND p.qual LIKE '%app.current_tenant_id%') AS using_count,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname AND p.with_check LIKE '%app.current_tenant_id%') AS check_count
         FROM pg_class c
        WHERE c.relname IN ('legacy_import_batches','legacy_record_maps')
        ORDER BY c.relname`,
    );
    assert.deepEqual(rows, ["legacy_import_batches", "legacy_record_maps"].map((table) => ({
      table, enabled: true, forced: true, policies: 1, using_count: 1, check_count: 1,
    })));
  });

  test("B-LEG-M14-04 R2: três organizações não vazam lote/mapa e escrita cruzada falha", async () => {
    const h = await harness();
    const posture = await h.role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    const repository = new PrismaLegacyImportRepository(h.role.client as PrismaClient);
    const batches = [];
    for (const tenantId of h.tenantIds) {
      const batch = await repository.createBatch(tenantId, {
        sourceSnapshot: "synthetic-snapshot",
        extractorVersion: "extractor-v1",
        transformerVersion: "transformer-v1",
        dictionaryVersion: "dictionary-v1",
        scope: "archive",
      });
      batches.push(batch);
      await repository.putRecordMap(tenantId, {
        sourceSystem: "synthetic_legacy",
        sourceTable: "status_veiculos",
        sourceKey: "5",
        targetModel: "HistoricalRecord",
        targetId: randomUUID(),
        relationType: "1:1",
        importBatchId: batch.id,
      });
    }

    for (const tenantId of h.tenantIds) {
      const counts = await withTenantRls(h.role.client as PrismaClient, tenantId, async (tx) => ({
        batches: await tx.legacyImportBatch.count({ where: { tenant_id: tenantId } }),
        maps: await tx.legacyRecordMap.count({ where: { tenant_id: tenantId } }),
      }));
      assert.deepEqual(counts, { batches: 1, maps: 1 });
    }

    await assert.rejects(
      withTenantRls(h.role.client as PrismaClient, h.tenantIds[1]!, (tx) =>
        tx.legacyRecordMap.create({
          data: {
            tenant_id: h.tenantIds[0]!,
            source_system: "synthetic_legacy",
            source_table: "status_veiculos",
            source_key: "cross-tenant",
            source_key_normalized: "CROSS-TENANT",
            target_model: "HistoricalRecord",
            target_id: randomUUID(),
            relation_type: "1:1",
            import_batch_id: batches[0]!.id,
          },
        }),
      ),
    );
    const deleted = await withTenantRls(h.role.client as PrismaClient, h.tenantIds[1]!, (tx) =>
      tx.legacyRecordMap.deleteMany({ where: { tenant_id: h.tenantIds[0] } }),
    );
    assert.equal(deleted.count, 0);
    assert.equal(await h.admin.legacyRecordMap.count({ where: { tenant_id: h.tenantIds[0] } }), 1);
  });

  async function bootstrap() {
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    const tenantIds: string[] = [];
    for (const tag of ["a", "b", "c"]) {
      const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
      const tenant = await admin.tenant.create({ data: { name: `RLS importação ${tag}-${suffix}`, slug: `legacy-import-rls-${tag}-${suffix}` } });
      tenantIds.push(tenant.id);
    }
    return { admin, role, tenantIds };
  }
}
