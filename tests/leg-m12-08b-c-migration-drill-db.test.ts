import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { readFileSync } from "node:fs";

test("T-C9 catálogo da migração conserva índice único e RLS forçado", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessário");
  const { prisma } = await import("../src/database/prisma.js");
  const index = await prisma.$queryRaw<Array<{ indexdef: string }>>`
    SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
      AND indexname = 'financial_title_classification_actions_actor_key'
  `;
  assert.equal(index.length, 1);
  assert.equal(index[0]!.indexdef.replace(/\s+/g, " "), "CREATE UNIQUE INDEX financial_title_classification_actions_actor_key ON public.financial_title_classification_actions USING btree (tenant_id, actor_user_id, client_action_id)");
  const table = await prisma.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
    SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.financial_title_classification_actions'::regclass
  `;
  assert.deepEqual(table, [{ relrowsecurity: true, relforcerowsecurity: true }]);
  const policies = await prisma.$queryRaw<Array<{ policyname: string }>>`
    SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'financial_title_classification_actions'
  `;
  assert.deepEqual(policies, [{ policyname: "tenant_isolation" }]);
});

test("T-C9 migração declara transação, FKs e política de organização", () => {
  const sql = readFileSync(new URL("../prisma/migrations/20270105140501_leg_m12_08b_classification_actions/migration.sql", import.meta.url), "utf8");
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "title_id"\) REFERENCES "financial_titles"\("tenant_id", "id"\)/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "cost_center_id"\) REFERENCES "cost_centers"\("tenant_id", "id"\)/);
  assert.match(sql, /FOREIGN KEY \("origin_category_id"\) REFERENCES "financial_categories"\("id"\)/);
  assert.match(sql, /CREATE POLICY "tenant_isolation"[\s\S]*WITH CHECK[\s\S]*app\.current_tenant_id/);
});
test("T-C9 cada prefixo falho reverte a criação da tabela", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessário");
  const { prisma } = await import("../src/database/prisma.js");
  const sql = readFileSync(new URL("../prisma/migrations/20270105140501_leg_m12_08b_classification_actions/migration.sql", import.meta.url), "utf8");
  const statements = sql.split(";").map((part) => part.trim()).filter((part) => part && part !== "BEGIN" && part !== "COMMIT");
  assert.equal(statements.length, 5);
  const schema = "classification_drill_" + randomUUID().replaceAll("-", "");
  const rollback = new Error("descartar esquema do drill");
  await assert.rejects(prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
    await tx.$executeRawUnsafe("CREATE TABLE tenants (id uuid PRIMARY KEY)");
    await tx.$executeRawUnsafe("CREATE TABLE financial_titles (tenant_id uuid, id uuid, PRIMARY KEY (tenant_id, id))");
    await tx.$executeRawUnsafe("CREATE TABLE cost_centers (tenant_id uuid, id uuid, PRIMARY KEY (tenant_id, id))");
    await tx.$executeRawUnsafe("CREATE TABLE financial_categories (id uuid PRIMARY KEY)");
    for (let prefix = 1; prefix <= statements.length; prefix++) {
      await tx.$executeRawUnsafe("SAVEPOINT classification_prefix");
      for (const statement of statements.slice(0, prefix)) await tx.$executeRawUnsafe(statement);
      const created = await tx.$queryRaw<Array<{ present: boolean }>>`SELECT to_regclass('financial_title_classification_actions') IS NOT NULL AS present`;
      assert.equal(created[0]?.present, true, `prefixo ${prefix} não criou a tabela antes da falha`);
      await assert.rejects(tx.$executeRawUnsafe("SELECT * FROM classification_drill_missing_object"));
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT classification_prefix");
      const rows = await tx.$queryRaw<Array<{ object: string | null }>>`SELECT to_regclass('financial_title_classification_actions')::text AS object`;
      assert.equal(rows[0]?.object, null, `prefixo ${prefix} deixou a tabela`);
      await tx.$executeRawUnsafe("RELEASE SAVEPOINT classification_prefix");
    }
    throw rollback;
  }, { timeout: 120_000 }), (error: unknown) => error === rollback);
  const discarded = await prisma.$queryRaw<Array<{ absent: boolean }>>`SELECT to_regnamespace(${schema}) IS NULL AS absent`;
  assert.equal(discarded[0]?.absent, true);
  const restored = await prisma.$queryRaw<Array<{ object: string | null }>>`SELECT to_regclass('public.financial_title_classification_actions')::text AS object`;
  assert.equal(restored[0]?.object, "financial_title_classification_actions");
  const restoredIndex = await prisma.$queryRaw<Array<{ object: string | null }>>`SELECT to_regclass('public.financial_title_classification_actions_actor_key')::text AS object`;
  assert.equal(restoredIndex[0]?.object, "financial_title_classification_actions_actor_key");
});
