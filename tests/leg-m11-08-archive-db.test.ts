import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { PrismaLegacyArchiveRepository } from "../src/modules/legacy-archive/legacy-archive.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (connectionString) {
  test("T-05/T-06 banco: três tenants, predicado da lista e FORCE RLS sob NOBYPASSRLS", async () => {
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    const tenantIds: string[] = [];
    try {
      const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      for (let i = 0; i < 3; i++) {
        const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
        const tenant = await admin.tenant.create({ data: { name: `Acervo sintético ${i}`, slug: `m11-08-${suffix}` } });
        tenantIds.push(tenant.id);
      }
      const writer = new PrismaLegacyArchiveRepository(role.client);
      const records = [];
      for (const [i, tenantId] of tenantIds.entries()) {
        records.push(await writer.createRecord(tenantId!, {
          sourceTable: "usuarios", sourceKey: `synthetic-${i}`, recordClass: "historical", periodState: "closed",
          payload: { us_id: i + 1, us_nome: `Pessoa sintética ${i}` },
        }));
      }
      const reader = new PrismaLegacyArchiveReadRepository(role.client);
      const input = { screen: "people", sourceTable: "usuarios", limit: 50 } as const;
      const page = await reader.list(tenantIds[0]!, input);
      assert.deepEqual(page.records.map((record) => record.id), [records[0]!.id]);
      assert.equal(await reader.findById(tenantIds[0]!, records[1]!.id), null);
      const invisible = await role.client.$queryRawUnsafe<Array<{ count: number }>>(
        "SELECT count(*)::int AS count FROM historical_records WHERE tenant_id = $1::uuid", tenantIds[1],
      );
      assert.equal(invisible[0]?.count, 0);
      const visible = await withTenantRls(role.client, tenantIds[1]!, (tx) => tx.historicalRecord.findMany({
        where: { tenant_id: tenantIds[1] }, select: { id: true },
      }));
      assert.deepEqual(visible.map((record) => record.id), [records[1]!.id]);
      const policy = await admin.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean; qual: string | null; with_check: string | null }>>(
        `SELECT c.relrowsecurity, c.relforcerowsecurity, p.qual, p.with_check
           FROM pg_class c JOIN pg_policies p ON p.tablename = c.relname
          WHERE c.relname = 'historical_records' AND p.schemaname = 'public'`,
      );
      assert.equal(policy.length, 1);
      assert.equal(policy[0]?.relrowsecurity, true);
      assert.equal(policy[0]?.relforcerowsecurity, true);
      assert.match(policy[0]?.qual ?? "", /app.current_tenant_id/);
      assert.match(policy[0]?.with_check ?? "", /app.current_tenant_id/);
    } finally {
      try {
        if (tenantIds.length) {
          await admin.historicalRecord.deleteMany({ where: { tenant_id: { in: tenantIds } } });
          await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
        }
      } finally {
        await role.drop();
        await admin.$disconnect();
      }
    }
  });
}
