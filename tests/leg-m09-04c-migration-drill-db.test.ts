import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = "20270106174500_m09_04c_dispatch_one_active";
const index = "field_dispatches_one_active_per_work_order";
const sql = readFileSync(path.join(root, "prisma", "migrations", migration, "migration.sql"), "utf8");
const normalize = (value: string) => value.replace(/\s+/g, " ").trim();

async function bootstrap(url: string) {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  return createPrismaClient(url);
}

if (!connectionString) {
  test("T-25 drill exige DATABASE_URL", { skip: "Defina DATABASE_URL de teste" }, () => {});
} else {
  test("T-25: migração preserva linhas e limita despacho ativo por OS", { timeout: 900_000 }, async () => {
    const admin = await bootstrap(connectionString);
    const source = new URL(connectionString);
    const sourceName = decodeURIComponent(source.pathname.slice(1));
    const name = `m0904c_${randomUUID().replaceAll("-", "")}`;
    const target = new URL(connectionString);
    target.pathname = `/${name}`;
    let db: Awaited<ReturnType<typeof bootstrap>> | undefined;
    let created = false;
    try {
      assert.notEqual(name, sourceName);
      await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
      created = true;
      const prisma = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [prisma, "migrate", "deploy"], {
        cwd: root, env: { ...process.env, DATABASE_URL: target.toString() }, timeout: 600_000, stdio: "pipe",
      });
      db = await bootstrap(target.toString());
      const applied = await db.$queryRaw<Array<{ migration_name: string; finished_at: Date | null }>>`
        SELECT migration_name, finished_at FROM _prisma_migrations WHERE migration_name = ${migration}`;
      assert.equal(applied.length, 1);
      assert.ok(applied[0].finished_at);
      const definitions = await db.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
        SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ${index}`;
      assert.deepEqual(definitions.map((row) => ({ ...row, indexdef: normalize(row.indexdef) })), [{
        indexname: index,
        indexdef: "CREATE UNIQUE INDEX field_dispatches_one_active_per_work_order ON public.field_dispatches USING btree (tenant_id, work_order_id) WHERE (status <> ALL (ARRAY['completed'::text, 'cancelled'::text, 'failed'::text]))",
      }]);
      assert.match(sql, /-- Rollback: DROP INDEX "field_dispatches_one_active_per_work_order";/);

      const slug = `drill-${randomUUID()}`;
      const [tenant] = await db.$queryRawUnsafe<Array<{ id: string }>>(
        "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text", slug);
      const [operator1] = await db.$queryRawUnsafe<Array<{ id: string }>>(
        "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, 'one', $2) RETURNING id::text", tenant.id, `one-${slug}@example.com`);
      const [operator2] = await db.$queryRawUnsafe<Array<{ id: string }>>(
        "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, 'two', $2) RETURNING id::text", tenant.id, `two-${slug}@example.com`);
      const branchId = await insertFilialSql(db, tenant.id);
      const yard = await db.yard.create({
        data: { tenant_id: tenant.id, branch_id: branchId, name: "Pátio do drill", address: "Rua do drill" },
      });
      const [order] = await db.$queryRawUnsafe<Array<{ id: string }>>(
        "INSERT INTO work_orders (tenant_id, code, title, yard_id) VALUES ($1::uuid, $2, 'drill', $3::uuid) RETURNING id::text", tenant.id, slug, yard.id);
      const insert = (status: string) => db!.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO field_dispatches (tenant_id, work_order_id, operator_user_id, status, created_by, accepted_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $3::uuid, CASE WHEN $4 = 'accepted' THEN now() END)
         RETURNING id::text`,
        tenant.id, order.id, operator1.id, status);
      await db.$executeRawUnsafe(`DROP INDEX "${index}"`);
      const [older] = await insert("assigned");
      const [newer] = await insert("accepted");
      const [terminal] = await insert("completed");
      await db.$executeRaw`UPDATE field_dispatches SET created_at = '2026-01-01T00:00:00Z' WHERE id = ${older.id}::uuid`;
      await db.$executeRaw`UPDATE field_dispatches SET created_at = '2026-01-02T00:00:00Z' WHERE id = ${newer.id}::uuid`;
      await db.$executeRaw`UPDATE field_dispatches SET created_at = '2026-01-03T00:00:00Z' WHERE id = ${terminal.id}::uuid`;
      const psqlUrl = new URL(target); psqlUrl.search = "";
      const appliedAgain = spawnSync("psql", ["-X", "-v", "ON_ERROR_STOP=1", psqlUrl.toString()], { input: sql, encoding: "utf8", timeout: 60_000 });
      assert.ifError(appliedAgain.error);
      assert.equal(appliedAgain.status, 0, appliedAgain.stderr);
      const history = await db.$queryRaw<Array<{ id: string; status: string; cancelled: boolean }>>`
        SELECT id::text, status, cancelled_at IS NOT NULL AS cancelled FROM field_dispatches
        WHERE tenant_id = ${tenant.id}::uuid AND work_order_id = ${order.id}::uuid ORDER BY created_at`;
      assert.deepEqual(history, [
        { id: older.id, status: "cancelled", cancelled: true },
        { id: newer.id, status: "accepted", cancelled: false },
        { id: terminal.id, status: "completed", cancelled: false },
      ]);
      const events = await db.$queryRaw<Array<{ dispatch_id: string; event_type: string; from_status: string; to_status: string }>>`
        SELECT dispatch_id::text, event_type, from_status, to_status FROM field_dispatch_events
        WHERE tenant_id = ${tenant.id}::uuid AND work_order_id = ${order.id}::uuid`;
      assert.deepEqual(events, [{
        dispatch_id: older.id, event_type: "field_dispatch_cancelled", from_status: "assigned", to_status: "cancelled",
      }]);
      await assert.rejects(insert("assigned"), /23505|unique constraint/i);
      await db.$executeRawUnsafe("UPDATE field_dispatches SET operator_user_id = $1::uuid, status = 'reassigned' WHERE id = $2::uuid", operator2.id, newer.id);
      const [reassigned] = await db.$queryRawUnsafe<Array<{ operator_user_id: string }>>("SELECT operator_user_id::text FROM field_dispatches WHERE id = $1::uuid", newer.id);
      assert.equal(reassigned.operator_user_id, operator2.id);
      let active = newer.id;
      for (const terminal of ["completed", "cancelled", "failed"]) {
        await db.$executeRawUnsafe("UPDATE field_dispatches SET status = $1 WHERE id = $2::uuid", terminal, active);
        [ { id: active } ] = await insert("assigned");
      }
      for (const status of ["draft", "assigned", "accepted", "on_route", "arrived", "in_service", "reassigned"]) {
        await assert.rejects(insert(status), /23505|unique constraint/i, `${status} é ativo`);
      }
    } finally {
      await db?.$disconnect();
      if (created) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.$disconnect();
    }
  });
}
