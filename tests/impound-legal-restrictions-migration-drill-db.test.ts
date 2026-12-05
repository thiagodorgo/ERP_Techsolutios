import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

const MIGRATION = "20261205195900_impound_legal_restrictions_profile";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required for the legal restrictions migration drill");
const db = createPrismaClient(connectionString);
test.after(async () => db.$disconnect());

function statements(): string[] {
  const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
  assert.match(sql, /^BEGIN;/);
  assert.match(sql.trimEnd(), /COMMIT;$/);
  return sql.replace(/\r\n/g, "\n").split("\n").filter((line) => !line.trim().startsWith("--"))
    .join("\n").split(/;\s*\n/).map((part) => part.replace(/;\s*$/, "").trim())
    .filter((part) => part.length > 0 && !/^(BEGIN|COMMIT)$/i.test(part));
}

function normalize(definition: string): string {
  return definition.replace(/\s+/g, " ").replaceAll('"', "").trim();
}

test(`${MIGRATION}: catalog objects have their complete named definitions`, async () => {
  const indexes = await db.$queryRawUnsafe<Array<{ name: string; definition: string }>>(
    `SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname='public' AND tablename IN ('process_operational_profiles','process_legal_restrictions') ORDER BY indexname`,
  );
  const actualIndexes = Object.fromEntries(indexes.map((row) => [row.name, normalize(row.definition)]));
  assert.equal(actualIndexes.process_operational_profiles_tenant_process_uq,
    "CREATE UNIQUE INDEX process_operational_profiles_tenant_process_uq ON public.process_operational_profiles USING btree (tenant_id, process_id)");
  assert.equal(actualIndexes.process_operational_profiles_tenant_created_idx,
    "CREATE INDEX process_operational_profiles_tenant_created_idx ON public.process_operational_profiles USING btree (tenant_id, created_at)");
  assert.equal(actualIndexes.process_legal_restrictions_tenant_process_valid_to_idx,
    "CREATE INDEX process_legal_restrictions_tenant_process_valid_to_idx ON public.process_legal_restrictions USING btree (tenant_id, process_id, valid_to)");
  assert.equal(actualIndexes.process_legal_restrictions_tenant_type_valid_to_idx,
    "CREATE INDEX process_legal_restrictions_tenant_type_valid_to_idx ON public.process_legal_restrictions USING btree (tenant_id, type, valid_to)");
  const checks = await db.$queryRawUnsafe<Array<{ name: string; definition: string }>>(
    `SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid WHERE t.relname IN ('process_operational_profiles','process_legal_restrictions') AND c.contype='c' ORDER BY c.conname`,
  );
  const actualChecks = Object.fromEntries(checks.map((row) => [row.name, normalize(row.definition)]));
  assert.equal(actualChecks.process_legal_restrictions_validity_ck,
    "CHECK (((valid_to IS NULL) OR (valid_to >= valid_from)))");
  assert.equal(actualChecks.process_operational_profiles_removal_km_nonnegative_ck,
    "CHECK (((removal_km IS NULL) OR (removal_km >= (0)::numeric)))");
  const policies = await db.$queryRawUnsafe<Array<{ tablename: string; policyname: string; qual: string; with_check: string }>>(
    `SELECT tablename, policyname, qual, with_check FROM pg_policies WHERE schemaname='public' AND tablename IN ('process_operational_profiles','process_legal_restrictions') ORDER BY tablename`,
  );
  assert.deepEqual(policies.map((row) => ({ table: row.tablename, name: row.policyname,
    using: normalize(row.qual), check: normalize(row.with_check) })), [
    { table: "process_legal_restrictions", name: "process_legal_restrictions_tenant_isolation",
      using: "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)",
      check: "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)" },
    { table: "process_operational_profiles", name: "process_operational_profiles_tenant_isolation",
      using: "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)",
      check: "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)" },
  ]);
});

test(`${MIGRATION}: failure after each DDL prefix rolls back both new tables`, async () => {
  const ddl = statements();
  assert.ok(ddl.length > 10);
  for (let prefix = 1; prefix <= ddl.length; prefix += 1) {
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA m0104_drill`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO m0104_drill, public`);
      for (const statement of ddl.slice(0, prefix)) await tx.$executeRawUnsafe(statement);
      throw new Error(`m0104-prefix-${prefix}`);
    }), new RegExp(`m0104-prefix-${prefix}`));
    const rows = await db.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='m0104_drill'`,
    );
    assert.equal(rows[0]?.count, 0, `prefix ${prefix} left no catalog object`);
  }
});
