import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-LEG-M01-05b exige DATABASE_URL apontando para o PostgreSQL próprio da tarefa.");
const migrationSql = readFileSync(
  "prisma/migrations/20261220072525_impound_reentry_revert/migration.sql",
  "utf8",
);

const normalize = (value: string) => value.replace(/\s+/g, " ").trim().replaceAll('"', "");

test("T-12R drill da migração da 05b confere índices integrais, RLS FORCE e FKs RESTRICT", async () => {
  assert.match(migrationSql, /^-- B-LEG-M01-05b:[^\n]*\r?\nBEGIN;/);
  assert.match(migrationSql, /COMMIT;\s*$/);
  const prisma = createPrismaClient(connectionString);
  try {
    const indexes = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND indexname IN (
        'release_authority_reversals_tenant_actor_action_key',
        'impound_reentries_tenant_actor_action_key',
        'impound_reentries_tenant_origin_key'
      ) ORDER BY indexname
    `;
    const definitions = new Map(indexes.map((row) => [row.indexname, normalize(row.indexdef)]));
    assert.equal(definitions.get("release_authority_reversals_tenant_actor_action_key"),
      "CREATE UNIQUE INDEX release_authority_reversals_tenant_actor_action_key ON public.release_authority_reversals USING btree (tenant_id, actor_user_id, client_action_id)");
    assert.equal(definitions.get("impound_reentries_tenant_actor_action_key"),
      "CREATE UNIQUE INDEX impound_reentries_tenant_actor_action_key ON public.impound_reentries USING btree (tenant_id, actor_id, client_action_id)");
    assert.equal(definitions.get("impound_reentries_tenant_origin_key"),
      "CREATE UNIQUE INDEX impound_reentries_tenant_origin_key ON public.impound_reentries USING btree (tenant_id, origin_process_id)");

    const [rls] = await prisma.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.impound_reentries'::regclass
    `;
    assert.deepEqual(rls, { relrowsecurity: true, relforcerowsecurity: true });

    const constraints = await prisma.$queryRaw<Array<{ conname: string; confdeltype: string; condeferrable: boolean; condeferred: boolean }>>`
      SELECT conname, confdeltype::text, condeferrable, condeferred FROM pg_constraint
      WHERE conrelid = 'public.impound_reentries'::regclass AND contype = 'f' ORDER BY conname
    `;
    assert.equal(constraints.length, 4);
    assert.ok(constraints.every((row) => row.confdeltype === "r"), "todas as FKs devem ser ON DELETE RESTRICT");
    const newProcessFk = constraints.find((row) => row.conname === "impound_reentries_tenant_id_new_process_id_fkey");
    assert.deepEqual(newProcessFk, {
      conname: "impound_reentries_tenant_id_new_process_id_fkey", confdeltype: "r", condeferrable: true, condeferred: true,
    });

    const columns = await prisma.$queryRaw<Array<{ column_name: string; is_nullable: string }>>`
      SELECT column_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'release_authority_reversals'
        AND column_name IN ('client_action_id', 'request_hash') ORDER BY column_name
    `;
    assert.deepEqual(columns, [
      { column_name: "client_action_id", is_nullable: "YES" },
      { column_name: "request_hash", is_nullable: "YES" },
    ]);
  } finally {
    await prisma.$disconnect();
  }
});
