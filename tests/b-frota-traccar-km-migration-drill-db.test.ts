import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

const DATABASE_URL = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = path.join(ROOT, "prisma", "migrations", "20261219224704_maintenance_due_odometer", "migration.sql");

if (!DATABASE_URL) {
  test("B-FROTA-TRACCAR-KM migration drill exige DATABASE_URL", { skip: "backend-postgres" });
} else {
  const db = createPrismaClient(DATABASE_URL);
  after(async () => db.$disconnect());

  test("[CA-07] migração aditiva é transacional e catálogo casa por nome e definição inteira", async () => {
    const sql = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
    assert.match(sql, /^BEGIN;\n/);
    assert.match(sql, /\nCOMMIT;\s*$/);

    const columns = await db.$queryRawUnsafe<Array<{ column_name: string; data_type: string; is_nullable: string }>>(
      `SELECT column_name, data_type, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'maintenance_orders' AND column_name = 'next_due_odometer'`,
    );
    assert.deepEqual(columns, [{ column_name: "next_due_odometer", data_type: "integer", is_nullable: "YES" }]);

    const indexes = await db.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
      `SELECT indexname, regexp_replace(indexdef, '\\s+', ' ', 'g') AS indexdef
         FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'maintenance_orders'
          AND indexname = 'maintenance_orders_tenant_status_next_due_odometer_idx'`,
    );
    assert.deepEqual(indexes, [{
      indexname: "maintenance_orders_tenant_status_next_due_odometer_idx",
      indexdef: "CREATE INDEX maintenance_orders_tenant_status_next_due_odometer_idx ON public.maintenance_orders USING btree (tenant_id, status, next_due_odometer)",
    }]);

    const marker = new Error("rollback-drill");
    await assert.rejects(
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`CREATE TEMP TABLE frotakm_maintenance_orders_drill (tenant_id uuid NOT NULL, status text NOT NULL)`);
        await tx.$executeRawUnsafe(`ALTER TABLE frotakm_maintenance_orders_drill ADD COLUMN next_due_odometer INTEGER`);
        await tx.$executeRawUnsafe(`ALTER TABLE frotakm_maintenance_orders_drill ADD CONSTRAINT frotakm_next_due_nonnegative CHECK (next_due_odometer IS NULL OR next_due_odometer >= 0)`);
        await tx.$executeRawUnsafe(`CREATE INDEX frotakm_due_idx ON frotakm_maintenance_orders_drill (tenant_id, status, next_due_odometer)`);
        const drilled = await tx.$queryRawUnsafe<Array<{ column_name: string }>>(
          `SELECT column_name FROM information_schema.columns WHERE table_name = 'frotakm_maintenance_orders_drill' AND column_name = 'next_due_odometer'`,
        );
        assert.deepEqual(drilled, [{ column_name: "next_due_odometer" }]);
        throw marker;
      }),
      (error: unknown) => error === marker,
    );
    const residue = await db.$queryRawUnsafe<Array<{ regclass: string | null }>>(
      `SELECT to_regclass('pg_temp.frotakm_maintenance_orders_drill')::text AS regclass`,
    );
    assert.deepEqual(residue, [{ regclass: null }], "ROLLBACK externo não deixa resíduo");
  });
}
