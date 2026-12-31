import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

test("arrematante: migracao sobe, desce e sobe", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL obrigatória");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const sql = readFileSync("prisma/migrations/20270105140020_auction_sale_winners/migration.sql", "utf8");
  const rollback = sql.match(/^--   (DROP TABLE "auction_sale_winners";)$/m)?.[1];
  assert.ok(rollback, "rollback documentado na migração");
  const statements = sql.split("\n").filter((line) => !line.startsWith("--")).join("\n")
    .replace(/^\s*BEGIN\s*;/i, "").replace(/COMMIT\s*;\s*$/i, "")
    .split(";").map((part) => part.trim()).filter(Boolean);
  const schema = `winner_drill_${randomUUID().replaceAll("-", "")}`;
  const abort = new Error("drill_rollback");
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      await tx.$executeRawUnsafe('CREATE TABLE auction_attempts (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))');
      const apply = async () => { for (const statement of statements) await tx.$executeRawUnsafe(statement); };
      const catalog = async () => tx.$queryRawUnsafe<Array<{ definition: string }>>(
        `SELECT 'index ' || indexname || ' ' || indexdef AS definition FROM pg_indexes WHERE schemaname = '${schema}' AND tablename = 'auction_sale_winners'
         UNION ALL SELECT 'policy ' || policyname || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '') FROM pg_policies WHERE schemaname = '${schema}' AND tablename = 'auction_sale_winners'
         UNION ALL SELECT 'constraint ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = '${schema}.auction_sale_winners'::regclass
         ORDER BY 1`);
      await apply();
      const first = await catalog();
      assert.ok(first.some((row) => row.definition.includes("auction_sale_winners_tenant_sale_key")));
      assert.ok(first.some((row) => row.definition.includes("auction_sale_winners_tenant_isolation")));
      const rls = await tx.$queryRawUnsafe<Array<{ enabled: boolean; forced: boolean }>>(
        `SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced FROM pg_class WHERE oid = '${schema}.auction_sale_winners'::regclass`);
      assert.deepEqual(rls, [{ enabled: true, forced: true }]);
      const tenant = randomUUID();
      const sale = randomUUID();
      await tx.$executeRawUnsafe("INSERT INTO auction_attempts (tenant_id, id) VALUES ($1::uuid, $2::uuid)", tenant, sale);
      await tx.$executeRawUnsafe("SELECT set_config('app.current_tenant_id', $1, true)", tenant);
      await tx.$executeRawUnsafe("INSERT INTO auction_sale_winners (tenant_id, sale_id, name, document_type, document_number, recorded_by) VALUES ($1::uuid, $2::uuid, 'Pessoa sintética', 'CPF', '123', $3::uuid)", tenant, sale, randomUUID());
      const count = await tx.$queryRawUnsafe<Array<{ n: number }>>("SELECT count(*)::int AS n FROM auction_sale_winners");
      assert.equal(count[0]?.n, 1);
      await tx.$executeRawUnsafe(rollback);
      const absent = await tx.$queryRawUnsafe<Array<{ rel: string | null }>>(`SELECT to_regclass('${schema}.auction_sale_winners')::text AS rel`);
      assert.equal(absent[0]?.rel, null);
      await apply();
      assert.deepEqual(await catalog(), first);
      throw abort;
    }), (error) => error === abort);
  } finally {
    await db.$disconnect();
  }
});

// B-LEILAO V2 (T-E18) — a migração da diferença de resultado: sobe, desce e sobe, com RLS ENABLE+FORCE e o índice
// parcial de uma pendência por processo+rodada.
test("diferenca: migracao sobe, desce e sobe", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL obrigatória");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const sql = readFileSync("prisma/migrations/20270118130200_auction_result_differences/migration.sql", "utf8");
  const rollback = sql.match(/^--   (DROP TABLE "auction_result_differences";)$/m)?.[1];
  assert.ok(rollback, "rollback documentado na migração");
  const statements = sql.split("\n").filter((line) => !line.startsWith("--")).join("\n")
    .replace(/^\s*BEGIN\s*;/i, "").replace(/COMMIT\s*;\s*$/i, "")
    .split(";").map((part) => part.trim()).filter(Boolean);
  const schema = `diff_drill_${randomUUID().replaceAll("-", "")}`;
  const abort = new Error("drill_rollback");
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      await tx.$executeRawUnsafe('CREATE TABLE tenants (id uuid NOT NULL UNIQUE)');
      await tx.$executeRawUnsafe('CREATE TABLE impound_processes (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))');
      await tx.$executeRawUnsafe('CREATE TABLE auction_events (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))');
      await tx.$executeRawUnsafe('CREATE TABLE auction_result_imports (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))');
      const apply = async () => { for (const statement of statements) await tx.$executeRawUnsafe(statement); };
      const catalog = async () => tx.$queryRawUnsafe<Array<{ definition: string }>>(
        `SELECT 'index ' || indexname || ' ' || indexdef AS definition FROM pg_indexes WHERE schemaname = '${schema}' AND tablename = 'auction_result_differences'
         UNION ALL SELECT 'policy ' || policyname || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '') FROM pg_policies WHERE schemaname = '${schema}' AND tablename = 'auction_result_differences'
         UNION ALL SELECT 'constraint ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = '${schema}.auction_result_differences'::regclass
         ORDER BY 1`);
      await apply();
      const first = await catalog();
      assert.ok(first.some((row) => row.definition.includes("auction_result_differences_one_pending")), "índice parcial de uma pendente");
      assert.ok(first.some((row) => row.definition.includes("auction_result_differences_tenant_isolation")), "política de isolamento");
      const rls = await tx.$queryRawUnsafe<Array<{ enabled: boolean; forced: boolean }>>(
        `SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced FROM pg_class WHERE oid = '${schema}.auction_result_differences'::regclass`);
      assert.deepEqual(rls, [{ enabled: true, forced: true }]);
      await tx.$executeRawUnsafe(rollback);
      const absent = await tx.$queryRawUnsafe<Array<{ rel: string | null }>>(`SELECT to_regclass('${schema}.auction_result_differences')::text AS rel`);
      assert.equal(absent[0]?.rel, null);
      await apply();
      assert.deepEqual(await catalog(), first);
      throw abort;
    }), (error) => error === abort);
  } finally {
    await db.$disconnect();
  }
});
