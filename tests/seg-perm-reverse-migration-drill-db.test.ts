import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const connectionString = process.env.DATABASE_URL;
const MIGRATION_NAME = "20261212220000_seg_perm_reverse_platform_admins";
const migrationUrl = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);

if (!connectionString) {
  test("T-DB-2 exige DATABASE_URL e PostgreSQL migrado", { skip: "Defina DATABASE_URL para o drill." });
} else {
  test("T-DB-2: migração revoga somente os dois papéis e replay/rollback preservam os pares", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const db = createPrismaClient(connectionString);
    const tenantId = randomUUID();
    const roleIds = Object.fromEntries(
      ["super_admin", "platform_admin", "tenant_admin", "finance", "legacy_finance"].map((key) => [key, randomUUID()]),
    );
    const actorId = randomUUID();
    try {
      const sql = await readFile(migrationUrl, "utf8");
      assert.match(sql, /^BEGIN;/m);
      assert.match(sql, /SET LOCAL row_security = off;/);
      assert.match(sql, /COMMIT;/m);
      await db.$executeRawUnsafe(`
        INSERT INTO tenants (id,name,slug) VALUES ('${tenantId}','T-DB-2','tdb2-${tenantId}');
        INSERT INTO users (id,tenant_id,name,email) VALUES ('${actorId}','${tenantId}','T-DB-2','tdb2-${actorId}@example.invalid');
      `);
      for (const [key, id] of Object.entries(roleIds)) {
        await db.$executeRawUnsafe(`INSERT INTO roles (id,tenant_id,key,name,scope) VALUES ('${id}','${tenantId}','${key}','T-DB-2 ${key}','tenant')`);
      }
      await db.$executeRawUnsafe(`
        INSERT INTO permissions (id,key,description) VALUES ('${randomUUID()}','financial_entries:reverse','T-DB-2')
        ON CONFLICT (key) DO NOTHING;
        INSERT INTO role_permissions (role_id,permission_id)
        SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
        WHERE r.tenant_id='${tenantId}' AND p.key='financial_entries:reverse';
        INSERT INTO user_permission_grants (tenant_id,user_id,permission_id,effect,expires_at,reason,created_by,updated_by)
        SELECT '${tenantId}','${actorId}',id,'allow',now()+interval '1 day','T-DB-2','${actorId}','${actorId}'
        FROM permissions WHERE key='financial_entries:reverse';
      `);
      const snapshot = async () => db.$queryRawUnsafe<Array<{ key: string; role_id: string }>>(`
        SELECT r.key, r.id::text AS role_id FROM role_permissions rp
        JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id
        WHERE r.tenant_id='${tenantId}' AND p.key='financial_entries:reverse' ORDER BY r.key`);
      const grantSnapshot = async () => db.$queryRawUnsafe<Array<{ id: string; effect: string }>>(`
        SELECT g.id::text AS id,g.effect FROM user_permission_grants g
        WHERE g.tenant_id='${tenantId}' ORDER BY g.id`);
      const before = await snapshot();
      const beforeGrants = await grantSnapshot();
      assert.deepEqual(before.map((row) => row.key), ["finance", "legacy_finance", "platform_admin", "super_admin", "tenant_admin"]);
      await db.$executeRawUnsafe(sql);
      const after = await snapshot();
      assert.deepEqual(after.map((row) => row.key), ["finance", "legacy_finance", "tenant_admin"]);
      assert.deepEqual(await grantSnapshot(), beforeGrants, "a retirada não apaga allow individual");
      await db.$executeRawUnsafe(sql);
      assert.deepEqual(await snapshot(), after, "o segundo replay remove zero pares");
      for (const pair of before.filter((row) => !after.some((remaining) => remaining.role_id === row.role_id))) {
        await db.$executeRawUnsafe(`INSERT INTO role_permissions (role_id,permission_id)
          SELECT '${pair.role_id}',id FROM permissions WHERE key='financial_entries:reverse'`);
      }
      assert.deepEqual(await snapshot(), before, "rollback operacional repõe somente os pares capturados");
      assert.deepEqual(await grantSnapshot(), beforeGrants);
    } finally {
      await db.$disconnect();
    }
  });
}
