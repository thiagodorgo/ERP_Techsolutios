import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_URL = new URL(
  "../prisma/migrations/20261220010003_add_field_dispatch_tow_vehicle/migration.sql",
  import.meta.url,
);

test("T-J5-09 · migração é forward/backward segura", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^BEGIN;\n/);
  assert.match(sql, /ADD COLUMN tow_vehicle_id uuid;/);
  assert.match(sql, /FOREIGN KEY \(tenant_id, tow_vehicle_id\)\n  REFERENCES vehicles \(tenant_id, id\)\n  ON DELETE RESTRICT\n  ON UPDATE CASCADE;/);
  assert.match(sql, /CREATE INDEX field_dispatches_tenant_id_tow_vehicle_id_status_idx\n  ON field_dispatches \(tenant_id, tow_vehicle_id, status\);/);
  assert.doesNotMatch(sql, /(?:DROP|TRUNCATE|DELETE\s+FROM)/i);
  assert.match(sql, /\nCOMMIT;\n?$/);
});

test("T-J5-09 · catálogo aplicado tem FK e índice exatos e preserva RLS", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const [column] = await db.$queryRawUnsafe<Array<{ attnotnull: boolean }>>(
      `SELECT a.attnotnull
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
        WHERE c.relname = 'field_dispatches' AND a.attname = 'tow_vehicle_id'`,
    );
    assert.deepEqual(column, { attnotnull: false }, "linhas antigas continuam válidas com coluna nula");

    const constraints = await db.$queryRawUnsafe<Array<{ name: string; definition: string }>>(
      `SELECT con.conname AS name, pg_get_constraintdef(con.oid, true) AS definition
         FROM pg_constraint con
         JOIN pg_class rel ON rel.oid = con.conrelid
        WHERE rel.relname = 'field_dispatches'
          AND con.conname = 'field_dispatches_tenant_id_tow_vehicle_id_fkey'`,
    );
    assert.deepEqual(constraints, [{
      name: "field_dispatches_tenant_id_tow_vehicle_id_fkey",
      definition: "FOREIGN KEY (tenant_id, tow_vehicle_id) REFERENCES vehicles(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    }]);

    const indexes = await db.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
      `SELECT indexname, regexp_replace(indexdef, '\\s+', ' ', 'g') AS indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename = 'field_dispatches'
          AND indexname = 'field_dispatches_tenant_id_tow_vehicle_id_status_idx'`,
    );
    assert.deepEqual(indexes, [{
      indexname: "field_dispatches_tenant_id_tow_vehicle_id_status_idx",
      indexdef: "CREATE INDEX field_dispatches_tenant_id_tow_vehicle_id_status_idx ON public.field_dispatches USING btree (tenant_id, tow_vehicle_id, status)",
    }]);

    const [rls] = await db.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'field_dispatches'",
    );
    assert.deepEqual(rls, { relrowsecurity: true, relforcerowsecurity: true });
  } finally {
    await db.$disconnect();
  }
});
