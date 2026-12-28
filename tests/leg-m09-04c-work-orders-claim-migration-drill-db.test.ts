import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { DEFAULT_ROLES, getRolePermissions } from "../src/modules/core-saas/permissions/catalog.js";

const migration = "20270110134300_m0904c_work_orders_claim";
const permission = "work_orders:claim";
const nominalRole = "field_technician";

test("04c · migração nominal de tomada reverte cada prefixo e termina com a concessão exata", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "backend-postgres requer DATABASE_URL");
  const sql = readFileSync(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8");
  const statements = sql.replace(/^\s*--.*$/gm, "").split(";").map((statement) => statement.trim()).filter(Boolean);
  assert.equal(statements[0], "BEGIN");
  assert.equal(statements.at(-1), "COMMIT");
  const writes = statements.slice(1, -1);
  assert.equal(writes.length, 2);

  const db = createPrismaClient(url);
  const rollback = new Error("rollback do schema do drill 04c");
  try {
    assert.deepEqual(DEFAULT_ROLES.filter((role) => getRolePermissions(role).includes(permission)), [nominalRole]);
    const schema = `m0904c_claim_${randomUUID().replaceAll("-", "")}`;
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}", public`);
      await tx.$executeRaw`CREATE TABLE roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text NOT NULL, tenant_id uuid)`;
      await tx.$executeRaw`CREATE TABLE permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text UNIQUE NOT NULL, description text NOT NULL)`;
      await tx.$executeRaw`CREATE TABLE role_permissions (role_id uuid REFERENCES roles(id), permission_id uuid REFERENCES permissions(id), UNIQUE(role_id, permission_id))`;
      for (const role of DEFAULT_ROLES) {
        await tx.$executeRaw`INSERT INTO roles (key, tenant_id) VALUES (${role}, NULL), (${role}, gen_random_uuid())`;
      }
      await tx.$executeRaw`INSERT INTO permissions (key, description) VALUES ('authority_removals:receive', 'recebimento existente')`;
      await tx.$executeRaw`
        INSERT INTO role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
        WHERE r.key = 'tenant_admin' AND r.tenant_id IS NULL AND p.key = 'authority_removals:receive'
      `;

      const state = async () => ({
        keys: (await tx.$queryRaw<Array<{ key: string }>>`SELECT key FROM permissions ORDER BY key`).map(({ key }) => key),
        grants: await tx.$queryRaw<Array<{ role: string; tenant_id: string | null; permission: string }>>`
          SELECT r.key AS role, r.tenant_id, p.key AS permission
            FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
            ORDER BY p.key, r.key, r.tenant_id
        `,
      });
      const initial = await state();
      const expected = {
        keys: ["authority_removals:receive", permission],
        grants: [...initial.grants, { role: nominalRole, tenant_id: null, permission }],
      };
      for (let length = 1; length <= writes.length; length++) {
        await tx.$executeRaw`SAVEPOINT claim_prefix`;
        for (const write of writes.slice(0, length)) await tx.$executeRawUnsafe(write);
        assert.deepEqual(await state(), length === 1 ? { keys: expected.keys, grants: initial.grants } : expected);
        await assert.rejects(tx.$queryRaw`SELECT 1 / 0`, /division by zero/);
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT claim_prefix`;
        await tx.$executeRaw`RELEASE SAVEPOINT claim_prefix`;
        assert.deepEqual(await state(), initial);
      }
      for (const write of writes) await tx.$executeRawUnsafe(write);
      assert.deepEqual(await state(), expected);
      for (const write of writes) await tx.$executeRawUnsafe(write);
      assert.deepEqual(await state(), expected);
      throw rollback;
    }, { timeout: 30_000 }), (error: unknown) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
