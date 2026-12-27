import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

const migrationUrl = new URL(
  "../prisma/migrations/20270105140600_add_workshop_appointment/migration.sql",
  import.meta.url,
);

test("[CA-06/08] oficina: cada prefixo reverte e a migração preserva a ordem anterior", async () => {
  const sql = readFileSync(migrationUrl, "utf8").trim();
  const statements = sql.split(/;\s*(?:\r?\n|$)/).map((statement) => statement.trim()).filter(Boolean);
  assert.equal(statements.shift(), "BEGIN");
  assert.equal(statements.pop(), "COMMIT");
  assert.equal(statements.length, 5);

  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL deve apontar para o PostgreSQL de teste");
  const db = new Client({ connectionString });
  await db.connect();
  try {
    await db.query(`
      CREATE TEMP TABLE maintenance_orders (
        tenant_id uuid NOT NULL, vehicle_id uuid NOT NULL, is_active boolean NOT NULL, description text NOT NULL
      );
      CREATE TEMP TABLE permissions (key text PRIMARY KEY, description text NOT NULL);
      CREATE TEMP TABLE role_permissions (permission_key text REFERENCES permissions (key));
      INSERT INTO maintenance_orders VALUES (
        '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', true, 'ordem histórica'
      );
    `);
    const snapshot = async () => ({
      orders: (await db.query("SELECT * FROM pg_temp.maintenance_orders")).rows,
      permissions: (await db.query("SELECT key FROM pg_temp.permissions ORDER BY key")).rows,
      grants: (await db.query("SELECT * FROM pg_temp.role_permissions")).rows,
      objects: (await db.query(`
        SELECT conname AS name FROM pg_constraint WHERE conrelid = 'pg_temp.maintenance_orders'::regclass
        UNION ALL
        SELECT indexrelid::regclass::text FROM pg_index WHERE indrelid = 'pg_temp.maintenance_orders'::regclass
        ORDER BY 1
      `)).rows,
    });
    const before = await snapshot();
    for (let length = 1; length <= statements.length; length++) {
      await assert.rejects(db.query(`BEGIN; ${statements.slice(0, length).join(";")}; SELECT 1 / 0; COMMIT;`), {
        code: "22012",
      });
      await db.query("ROLLBACK");
      assert.deepEqual(await snapshot(), before, `prefixo ${length}`);
    }

    await db.query(sql);
    const after = await snapshot();
    assert.deepEqual(after.orders, [{
      ...before.orders[0], workshop_status: "scheduled", vehicle_stopped_at: null, vehicle_restored_at: null,
    }]);
    assert.deepEqual(after.permissions, [{ key: "maintenance_orders:workshop" }]);
    assert.deepEqual(after.grants, []);
    assert.deepEqual(after.objects, [
      { name: "maintenance_orders_active_workshop_vehicle_key" },
      { name: "maintenance_orders_workshop_active_check" },
      { name: "maintenance_orders_workshop_status_check" },
    ]);
  } finally {
    await db.end();
  }
});
