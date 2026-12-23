import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { CENSORED_TENANT_TABLES } from "../src/modules/subscription-billing/metering/censored-tables.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const MIGRATION = "20261203020000_add_fiscal_configuration";
const GROUP_SOURCE_MIGRATION = "20261203210000_add_economic_group_fiscal_source";
const connectionString = process.env.DATABASE_URL;
let prismaPromise: Promise<PrismaClient> | undefined;
function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then(({ prisma }) => prisma as PrismaClient));
}

test(`${GROUP_SOURCE_MIGRATION}: fonte fiscal do grupo é global, canônica e sem payload fiscal`, () => {
  const sql = readFileSync(
    new URL(`../prisma/migrations/${GROUP_SOURCE_MIGRATION}/migration.sql`, import.meta.url),
    "utf8",
  );
  assert.match(sql, /CREATE TABLE "economic_group_fiscal_sources"/);
  assert.match(sql, /PRIMARY KEY \("group_id"\)/);
  assert.match(sql, /FOREIGN KEY \("source_tenant_id"\) REFERENCES "tenants"\("id"\)/);
  assert.doesNotMatch(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.doesNotMatch(sql, /issuer_tax_id|municipal_registration|special_tax_regime/);
});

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

  test(`${MIGRATION}: concessões separam leitura de gestão`, () => {
    // A suíte backend compartilha a base entre arquivos concorrentes; medir role_permissions aqui
    // produziria corrida com drills antigos. A execução real da migração já foi provada acima.
    const sql = readFileSync(new URL(`../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url), "utf8");
    assert.match(sql, /p\.key = 'fiscal_documents:read' AND r\.key IN \('tenant_admin', 'manager', 'finance', 'auditor'\)/);
    assert.match(sql, /p\.key = 'fiscal_config:manage' AND r\.key IN \('tenant_admin', 'manager'\)/);
    assert.doesNotMatch(sql, /p\.key = 'fiscal_config:manage'[^\n]+finance/);
    assert.doesNotMatch(sql, /p\.key = 'fiscal_config:manage'[^\n]+auditor/);
  });
}
