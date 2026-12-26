import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { createPrismaClient } from "../src/database/pg-connection.js";

const sql = ["20261212000000_provider_connections", "20261212000001_provider_permissions"]
  .map(name => readFileSync(`prisma/migrations/${name}/migration.sql`, "utf8")
    .split(";").map(statement => statement.trim()).filter(statement => statement && !["BEGIN", "COMMIT"].includes(statement)));

test("F1 drill aplica os dois corpos, desfaz prefixos e reaplica sem persistir", async () => {
  assert.ok(process.env.DATABASE_URL);
  const client = createPrismaClient(process.env.DATABASE_URL);
  const schema = "drill_provider_" + randomUUID().replaceAll("-", "");
  const rollback = new Error("rollback_drill");
  try {
    await assert.rejects(client.$transaction(async tx => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      await tx.$executeRawUnsafe("CREATE TABLE tenants(id uuid PRIMARY KEY)");
      await tx.$executeRawUnsafe("CREATE TABLE roles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text UNIQUE)");
      await tx.$executeRawUnsafe("CREATE TABLE permissions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text UNIQUE, description text)");
      await tx.$executeRawUnsafe("CREATE TABLE role_permissions(role_id uuid, permission_id uuid, PRIMARY KEY(role_id,permission_id))");
      await tx.$executeRawUnsafe("INSERT INTO roles(key) VALUES ('tenant_admin'),('auditor'),('manager'),('super_admin'),('platform_admin')");
      for (const statements of sql) {
        for (let prefix = 1; prefix <= statements.length; prefix++) {
          await tx.$executeRawUnsafe("SAVEPOINT before_prefix");
          for (const statement of statements.slice(0, prefix)) await tx.$executeRawUnsafe(statement);
          await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT before_prefix");
          await tx.$executeRawUnsafe("RELEASE SAVEPOINT before_prefix");
        }
        for (const statement of statements) await tx.$executeRawUnsafe(statement);
      }
      const tables = await tx.$queryRaw<{relname:string}[]>`SELECT relname FROM pg_class
        WHERE relnamespace = current_schema()::regnamespace AND relrowsecurity AND relforcerowsecurity ORDER BY relname`;
      assert.deepEqual(tables.map(item => item.relname), ["provider_connection_credentials", "provider_connections"]);
      const grants = await tx.$queryRaw<{key:string; count:bigint}[]>`SELECT r.key,count(*) AS count FROM roles r
        JOIN role_permissions rp ON r.id = rp.role_id GROUP BY r.key ORDER BY r.key`;
      assert.deepEqual(grants.map(g => [g.key, Number(g.count)]), [
        ["auditor", 1], ["platform_admin", 2], ["super_admin", 2], ["tenant_admin", 2],
      ]);
      throw rollback;
    }, { timeout: 60000 }), error => error === rollback);
    const [result] = await client.$queryRaw<{absent:boolean}[]>`SELECT to_regnamespace(${schema}::text) IS NULL AS absent`;
    assert.equal(result?.absent, true);
  } finally {
    await client.$disconnect();
  }
});
