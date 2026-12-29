import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(new URL("../prisma/migrations/20261229113300_b_leg_m05_01_tenant_payout_permissions/migration.sql", import.meta.url), "utf8");
const statements = migration.replace(/^\s*--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
const platformMigration = readFileSync(new URL("../prisma/migrations/20270110135900_grant_platform_payout_share_manage/migration.sql", import.meta.url), "utf8");
const platformStatements = platformMigration.split(";").map((statement) => statement.trim()).filter(Boolean);
const operations = [...statements, ...platformStatements].filter((statement) => statement !== "BEGIN" && statement !== "COMMIT");

test("T-13 provisão: migração é transacional, idempotente e só concede aos papéis aprovados", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para T-13 tenant");
  assert.equal(statements[0], "BEGIN");
  assert.equal(statements.at(-1), "COMMIT");
  assert.equal(platformStatements[0], "BEGIN");
  assert.equal(platformStatements.at(-1), "COMMIT");
  assert.equal(operations.length, 5);
  const { prisma } = await import("../src/database/prisma.js");
  const schema = `m05_perm_${randomUUID().replaceAll("-", "")}`;
  await assert.rejects(prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}", public`);
    await tx.$executeRawUnsafe("CREATE TABLE roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text NOT NULL, tenant_id uuid)");
    await tx.$executeRawUnsafe("CREATE TABLE permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text UNIQUE NOT NULL, description text NOT NULL)");
    await tx.$executeRawUnsafe("CREATE TABLE role_permissions (role_id uuid NOT NULL REFERENCES roles(id), permission_id uuid NOT NULL REFERENCES permissions(id), UNIQUE(role_id, permission_id))");
    await tx.$executeRawUnsafe("INSERT INTO roles (key,tenant_id) VALUES ('tenant_admin',NULL),('finance',NULL),('manager',NULL),('auditor',NULL),('operator',NULL),('super_admin',NULL),('platform_admin',NULL),('finance',gen_random_uuid())");
    for (let round = 0; round < 2; round++) for (const statement of operations) await tx.$executeRawUnsafe(statement);
    const grants = await tx.$queryRawUnsafe<Array<{ role: string; permission: string }>>(
      "SELECT r.key AS role,p.key AS permission FROM roles r JOIN role_permissions rp ON rp.role_id=r.id JOIN permissions p ON p.id=rp.permission_id ORDER BY r.key,p.key",
    );
    assert.deepEqual(grants, [
      { role: "auditor", permission: "payouts:read" },
      { role: "finance", permission: "payouts:manage_rules" },
      { role: "finance", permission: "payouts:read" },
      { role: "manager", permission: "payouts:read" },
      { role: "super_admin", permission: "platform:payout-share:manage" },
      { role: "tenant_admin", permission: "payouts:manage_rules" },
      { role: "tenant_admin", permission: "payouts:read" },
    ]);
    const permissions = await tx.$queryRawUnsafe<Array<{ key: string }>>("SELECT key FROM permissions ORDER BY key");
    assert.deepEqual(permissions.map((p) => p.key), ["payouts:manage_rules", "payouts:read", "platform:payout-share:manage"]);
    throw new Error("rollback do drill");
  }, { timeout: 60_000 }), /rollback do drill/);
  const remaining = await prisma.$queryRaw<Array<{ namespace: string | null }>>`SELECT to_regnamespace(${schema})::text AS namespace`;
  assert.equal(remaining[0]?.namespace, null);
});

test("T-13 provisão: cada prefixo reverte sua escrita", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para T-13 tenant");
  const { prisma } = await import("../src/database/prisma.js");
  for (let prefix = 1; prefix <= operations.length; prefix++) {
    const schema = `m05_prefix_${randomUUID().replaceAll("-", "")}`;
    await assert.rejects(prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}", public`);
      await tx.$executeRawUnsafe("CREATE TABLE roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text NOT NULL, tenant_id uuid)");
      await tx.$executeRawUnsafe("CREATE TABLE permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text UNIQUE NOT NULL, description text NOT NULL)");
      await tx.$executeRawUnsafe("CREATE TABLE role_permissions (role_id uuid NOT NULL REFERENCES roles(id), permission_id uuid NOT NULL REFERENCES permissions(id), UNIQUE(role_id, permission_id))");
      await tx.$executeRawUnsafe("INSERT INTO roles (key,tenant_id) VALUES ('tenant_admin',NULL),('finance',NULL),('manager',NULL),('auditor',NULL),('super_admin',NULL)");
      for (const statement of operations.slice(0, prefix)) await tx.$executeRawUnsafe(statement);
      throw new Error(`rollback prefixo ${prefix}`);
    }, { timeout: 60_000 }), new RegExp(`rollback prefixo ${prefix}`));
    const remaining = await prisma.$queryRaw<Array<{ namespace: string | null }>>`SELECT to_regnamespace(${schema})::text AS namespace`;
    assert.equal(remaining[0]?.namespace, null, `prefixo ${prefix}`);
  }
});
