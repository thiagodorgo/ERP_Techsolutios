import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { CENSORED_TENANT_TABLES } from "../src/modules/subscription-billing/metering/censored-tables.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const MIGRATION = "20261203020000_add_fiscal_configuration";
const connectionString = process.env.DATABASE_URL;
let prismaPromise: Promise<PrismaClient> | undefined;
function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then(({ prisma }) => prisma as PrismaClient));
}

if (!connectionString) {
  test(`${MIGRATION}: drill exige DATABASE_URL`, { skip: "O drill roda no job backend-postgres." });
} else {
  test(`${MIGRATION}: três tabelas têm FORCE RLS e entram no censo de medição`, async () => {
    const db = await getPrisma();
    const rows = await db.$queryRawUnsafe<Array<{ forced: number; policies: number }>>(`
      SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public' AND c.relname IN ('fiscal_service_classifications','fiscal_tax_rules','tenant_fiscal_settings')
            AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
        (SELECT count(*)::int FROM pg_policies WHERE tablename IN ('fiscal_service_classifications','fiscal_tax_rules','tenant_fiscal_settings')
          AND qual LIKE '%app.current_tenant_id%') AS policies`);
    assert.deepEqual(rows, [{ forced: 3, policies: 3 }]);
    for (const table of ["fiscal_service_classifications", "fiscal_tax_rules", "tenant_fiscal_settings"]) {
      assert.equal(CENSORED_TENANT_TABLES.includes(table as never), true, `${table} entra no rateio`);
    }
  });

  test(`${MIGRATION}: role sem BYPASSRLS não enxerga configuração fiscal de outra organização`, async () => {
    const db = await getPrisma();
    const slugA = `fiscal-a-${randomUUID().slice(0, 8)}`;
    const slugB = `fiscal-b-${randomUUID().slice(0, 8)}`;
    const tenants = await db.$queryRawUnsafe<Array<{ id: string; slug: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1), ($2, $2) RETURNING id, slug", slugA, slugB,
    );
    const tenantA = tenants.find((tenant) => tenant.slug === slugA);
    const tenantB = tenants.find((tenant) => tenant.slug === slugB);
    assert.ok(tenantA && tenantB);
    await db.$executeRawUnsafe(
      `INSERT INTO fiscal_service_classifications (tenant_id, service_code, description, created_by, updated_by)
       VALUES ($1::uuid, 'ISS-TEST', 'Serviço sintético', $2::uuid, $2::uuid)`, tenantA.id, randomUUID(),
    );
    const role = await createEphemeralRole(db, connectionString);
    try {
      const a = await withTenantRls(role.client, tenantA.id, (tx) => tx.$queryRawUnsafe<Array<{ n: number }>>(
        "SELECT count(*)::int AS n FROM fiscal_service_classifications WHERE service_code='ISS-TEST'",
      ));
      const b = await withTenantRls(role.client, tenantB.id, (tx) => tx.$queryRawUnsafe<Array<{ n: number }>>(
        "SELECT count(*)::int AS n FROM fiscal_service_classifications WHERE service_code='ISS-TEST'",
      ));
      assert.deepEqual(a, [{ n: 1 }]);
      assert.deepEqual(b, [{ n: 0 }]);
    } finally { await role.drop(); }
  });

  test(`${MIGRATION}: concessões separam leitura de gestão`, async () => {
    const db = await getPrisma();
    const rows = await db.$queryRawUnsafe<Array<{ role: string; permission: string }>>(`
      SELECT r.key AS role, p.key AS permission FROM role_permissions rp
      JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id
      WHERE p.key IN ('fiscal_documents:read','fiscal_config:manage') ORDER BY 1,2`);
    const keys = rows.map((row) => `${row.role}:${row.permission}`);
    for (const role of ["tenant_admin", "manager", "finance", "auditor"]) assert.ok(keys.includes(`${role}:fiscal_documents:read`));
    for (const role of ["tenant_admin", "manager"]) assert.ok(keys.includes(`${role}:fiscal_config:manage`));
    assert.equal(keys.includes("finance:fiscal_config:manage"), false);
    assert.equal(keys.includes("auditor:fiscal_config:manage"), false);
  });
}
