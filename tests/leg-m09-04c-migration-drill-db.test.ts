import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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
      const [order] = await db.$queryRawUnsafe<Array<{ id: string }>>(
        "INSERT INTO work_orders (tenant_id, code, title) VALUES ($1::uuid, $2, 'drill') RETURNING id::text", tenant.id, slug);
      const insert = (status: string) => db!.$queryRawUnsafe<Array<{ id: string }>>(
        "INSERT INTO field_dispatches (tenant_id, work_order_id, operator_user_id, status) VALUES ($1::uuid, $2::uuid, $3::uuid, $4) RETURNING id::text",
        tenant.id, order.id, operator1.id, status);
      await db.$executeRawUnsafe(`DROP INDEX "${index}"`);
      const [first] = await insert("assigned");
      const [second] = await insert("accepted");
      const psqlUrl = new URL(target); psqlUrl.search = "";
      const runMigration = () => spawnSync("psql", ["-X", "-v", "ON_ERROR_STOP=1", psqlUrl.toString()], { input: sql, encoding: "utf8", timeout: 60_000 });
      const rejected = runMigration();
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stderr, /field_dispatches: 1 OS com mais de um despacho ativo; sanear antes de criar o indice/);
      const absent = await db.$queryRaw<Array<{ indexname: string }>>`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ${index}`;
      assert.deepEqual(absent, [], "a pré-verificação reverte sem deixar índice");
      const [count] = await db.$queryRawUnsafe<Array<{ n: number }>>("SELECT count(*)::int AS n FROM field_dispatches WHERE tenant_id = $1::uuid AND work_order_id = $2::uuid", tenant.id, order.id);
      assert.equal(count.n, 2);
      await db.$executeRawUnsafe("UPDATE field_dispatches SET status = 'completed' WHERE id = $1::uuid", second.id);
      const appliedAgain = runMigration();
      assert.equal(appliedAgain.status, 0, appliedAgain.stderr);
      await assert.rejects(insert("assigned"), /23505|unique constraint/i);
      await db.$executeRawUnsafe("UPDATE field_dispatches SET operator_user_id = $1::uuid, status = 'reassigned' WHERE id = $2::uuid", operator2.id, first.id);
      const [reassigned] = await db.$queryRawUnsafe<Array<{ operator_user_id: string }>>("SELECT operator_user_id::text FROM field_dispatches WHERE id = $1::uuid", first.id);
      assert.equal(reassigned.operator_user_id, operator2.id);
      let active = first.id;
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
