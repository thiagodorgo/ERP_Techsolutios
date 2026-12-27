import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { Client } from "pg";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const key = "purchase_quotes:share";
const migration = new URL("../prisma/migrations/20270106100500_add_purchase_quote_share_permission/migration.sql", import.meta.url);

test("drill provisiona uma identidade de compartilhamento sem conceder acesso", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "o drill exige DATABASE_URL");
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const deployed = await client.query("SELECT id FROM public.permissions WHERE key = $1", [key]);
    assert.equal(deployed.rowCount, 1, "migrate deploy provisiona a identidade");

    for (const table of ["roles", "permissions", "role_permissions", "user_permission_grants"]) {
      await client.query(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING ALL)`);
    }
    const roles = [...new Set(["super_admin", "platform_admin", "tenant_admin", ...Object.keys(ROLE_PERMISSIONS)])];
    const seeded = await client.query(
      "INSERT INTO roles (key, name, scope) SELECT key, key, 'TENANT' FROM unnest($1::text[]) AS keys(key)",
      [roles],
    );
    assert.equal(seeded.rowCount, roles.length);

    const sql = await readFile(migration, "utf8");
    await client.query(sql);
    const first = await client.query<{ id: string }>("SELECT id FROM permissions WHERE key = $1", [key]);
    assert.equal(first.rowCount, 1);
    await client.query(sql);
    const reapplied = await client.query<{ id: string }>("SELECT id FROM permissions WHERE key = $1", [key]);
    assert.deepEqual(reapplied.rows, first.rows, "a reaplicação preserva a identidade");
    assert.equal((await client.query("SELECT 1 FROM role_permissions")).rowCount, 0);
    assert.equal((await client.query("SELECT 1 FROM user_permission_grants")).rowCount, 0);
  } finally {
    await client.end();
  }
});
