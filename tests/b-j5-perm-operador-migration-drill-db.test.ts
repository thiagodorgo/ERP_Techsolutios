import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import pg from "pg";
import { createPrismaClient } from "../src/database/pg-connection.js";

const url = process.env.DATABASE_URL?.trim();
const roles = ["super_admin", "platform_admin", "tenant_admin", "manager", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_yard_operator", "legacy_release_operator"].sort();
const migration = new URL("../prisma/migrations/20261227100000_grant_charging_entry_items/migration.sql", import.meta.url);

test("B-J5-PERM CA-7: migração e provisionamento idempotentes preservam concessões individuais", async () => {
  assert.ok(url, "DATABASE_URL obrigatório para teste -db");
  const name = `bj5perm_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(url); target.pathname = `/${name}`;
  const admin = createPrismaClient(url);
  const client = new pg.Client({ connectionString: target.toString() });
  let connected = false;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    const cli = createRequire(import.meta.url).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: target.toString() }, timeout: 900_000, stdio: "pipe" });
    await client.connect(); connected = true;
    const sql = readFileSync(migration, "utf8");
    assert.match(sql, /^BEGIN;$/m); assert.match(sql, /^COMMIT;$/m);
    assert.match(sql, /^SET LOCAL row_security = off;$/m);
    assert.doesNotMatch(sql.replace(/^--.*$/gm, ""), /\b(DELETE|UPDATE)\b/i);
    // Só no banco descartável do drill: platform_admin é pseudo-papel e o provisionador não o cria.
    // A linha sintética mede o predicado da migração para uma eventual cópia global preexistente.
    await client.query("INSERT INTO roles (id,tenant_id,key,name,scope) VALUES ($1,NULL,'platform_admin','platform_admin','platform')", [randomUUID()]);
    const provision = () => execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { env: { ...process.env, DATABASE_URL: target.toString() }, timeout: 900_000, stdio: "pipe" });
    provision(); // Cria charging:create antes de semear as concessões individuais antigas.
    const tenant = randomUUID();
    await client.query("INSERT INTO tenants (id,name,slug) VALUES ($1,$2,$2)", [tenant, `bj5-${tenant}`]);
    for (const role of [...roles, "operator"]) {
      await client.query("INSERT INTO roles (id,tenant_id,key,name,scope) VALUES ($1,$2,$3,$3,'tenant')", [randomUUID(), tenant, role]);
    }
    for (const effect of ["allow", "deny"]) {
      const user = randomUUID();
      await client.query("INSERT INTO users (id,tenant_id,name,email,status) VALUES ($1,$2,'test',$3,'active')", [user, tenant, `${user}@example.invalid`]);
      await client.query("INSERT INTO user_permission_grants (tenant_id,user_id,permission_id,effect,expires_at,reason,created_by,updated_by) SELECT $1,$2,id,$3,now() + interval '1 day','teste',$2,$2 FROM permissions WHERE key='charging:create'", [tenant, user, effect]);
    }
    const original = () => client.query("SELECT g.* FROM user_permission_grants g JOIN permissions p ON p.id=g.permission_id WHERE p.key='charging:create' ORDER BY g.id").then(r => JSON.stringify(r.rows));
    const before = await original();
    const snapshot = async () => {
      const grants = await client.query("SELECT r.key, CASE WHEN r.tenant_id IS NULL THEN 'global' ELSE 'org' END AS scope FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE p.key='charging:entry_items' ORDER BY 1,2");
      const users = await client.query("SELECT g.user_id,g.effect FROM user_permission_grants g JOIN permissions p ON p.id=g.permission_id WHERE p.key='charging:entry_items' ORDER BY 1,2");
      return { grants: grants.rows, users: users.rows };
    };
    await client.query(sql);
    const first = await snapshot();
    assert.deepEqual(first.grants, roles.flatMap(key => [{ key, scope: "global" }, { key, scope: "org" }]));
    assert.deepEqual(first.users.map(x => x.effect).sort(), ["allow", "deny"]);
    assert.equal(await original(), before);
    await client.query(sql);
    assert.deepEqual(await snapshot(), first);
    provision();
    assert.deepEqual(await snapshot(), first);
    provision();
    assert.deepEqual(await snapshot(), first);
    assert.equal(await original(), before);
  } finally {
    if (connected) await client.end();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.$disconnect();
  }
});
