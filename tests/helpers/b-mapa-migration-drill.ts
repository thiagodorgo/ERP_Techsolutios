import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { requireMapaDatabaseUrl } from "./b-mapa-db.js";

// Executado só na janela com CREATE DATABASE; nunca reaplica DDL na base compartilhada.
export async function mapaMigrationDrill(migration: string, table: "vehicle_operator_assignments" | "vehicle_last_positions") {
  const { createPrismaClient } = await import("../../src/database/pg-connection.js");
  const source = requireMapaDatabaseUrl();
  const admin = createPrismaClient(source);
  const name = `mapa_drill_${randomUUID().replaceAll("-", "")}`;
  const target = new URL(source); target.pathname = `/${name}`;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const cli = createRequire(new URL("../../package.json", import.meta.url)).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 600_000 });
    db = createPrismaClient(target.toString());
    const applied = await db.$queryRawUnsafe<Array<{ migration_name: string }>>("SELECT migration_name FROM _prisma_migrations WHERE migration_name=$1 AND finished_at IS NOT NULL", migration);
    assert.deepEqual(applied, [{ migration_name: migration }]);
    const flags = await db.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass", table);
    assert.deepEqual(flags, [{ relrowsecurity: true, relforcerowsecurity: true }]);
    if (table === "vehicle_operator_assignments") {
      const indexes = await db.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>("SELECT indexname,indexdef FROM pg_indexes WHERE tablename=$1 AND indexname IN ('vehicle_operator_assignments_one_open_vehicle','vehicle_operator_assignments_one_open_operator') ORDER BY indexname", table);
      assert.deepEqual(indexes.map(row => ({ ...row, indexdef: row.indexdef.replace(/\s+/g, " ").trim() })), [
        { indexname: "vehicle_operator_assignments_one_open_operator", indexdef: "CREATE UNIQUE INDEX vehicle_operator_assignments_one_open_operator ON public.vehicle_operator_assignments USING btree (tenant_id, operator_user_id) WHERE (ended_at IS NULL)" },
        { indexname: "vehicle_operator_assignments_one_open_vehicle", indexdef: "CREATE UNIQUE INDEX vehicle_operator_assignments_one_open_vehicle ON public.vehicle_operator_assignments USING btree (tenant_id, vehicle_id) WHERE (ended_at IS NULL)" },
      ]);
    } else {
      const columns = await db.$queryRawUnsafe<Array<{ column_name: string }>>("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position", table);
      assert.deepEqual(columns.map(row => row.column_name), ["tenant_id", "vehicle_id", "binding_id", "latitude", "longitude", "accuracy_meters", "fix_time", "received_at"]);
    }
    const sql = readFileSync(new URL(`../../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8");
    assert.match(sql, /^BEGIN;/); assert.match(sql.trimEnd(), /COMMIT;$/);
    // Só no banco recém-criado: desfaz os objetos deste mandato e interrompe o corpo REAL antes do COMMIT.
    const { Client } = await import("pg");
    const connection = new Client({ connectionString: target.toString() });
    await connection.connect();
    try {
      if (table === "vehicle_operator_assignments") await connection.query("DROP TRIGGER vehicle_assignment_vehicle_inactive ON vehicles; DROP TRIGGER vehicle_assignment_user_inactive ON users; DROP TRIGGER vehicle_assignment_profile_inactive ON operator_profiles; DROP FUNCTION close_inactive_vehicle_operator_assignment(); DROP TABLE vehicle_operator_assignments;");
      else await connection.query("DROP TABLE vehicle_last_positions");
      await assert.rejects(connection.query(sql.replace(/COMMIT;\s*$/, "SELECT 1/0; COMMIT;")));
      await connection.query("ROLLBACK");
      const absent = await connection.query("SELECT to_regclass($1) AS object", [`public.${table}`]);
      assert.equal(absent.rows[0].object, null);
      await connection.query(sql);
      const restored = await connection.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass", [table]);
      assert.deepEqual(restored.rows, [{ relrowsecurity: true, relforcerowsecurity: true }]);
    } finally { await connection.end(); }
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.$disconnect();
  }
}
