import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_NAME = "20261220130000_grant_provider_vehicles_screen";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSION = "screen:registry.providerVehicles";
const APPLY_ORDER_URL = new URL("./fixtures/migration-apply-order.json", import.meta.url);
const ROLES = [
  "super_admin",
  "platform_admin",
  "tenant_admin",
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_yard_operator",
  "legacy_release_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
  "legacy_finance",
  "legacy_complement_transport_authorizations",
] as const;

test("B-LEG-M09-07: migração da tela de reboques é transacional, aditiva e idempotente", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, new RegExp(PERMISSION.replace(".", "\\.")));
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.doesNotMatch(sql, /(?:DROP|TRUNCATE|DELETE\s+FROM)/i);
  assert.match(sql, /\nCOMMIT;\s*$/);
  for (const role of ROLES) assert.match(sql, new RegExp(`'${role}'`));
});

test("B-LEG-M09-07: catálogo aplicado contém a permissão da tela de reboques", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { Client } = await import("pg");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  try {
    for (const role of ROLES) {
      await db.$executeRawUnsafe(
        `INSERT INTO roles (key, name, scope)
         SELECT $1, $1, 'system'
          WHERE NOT EXISTS (SELECT 1 FROM roles WHERE tenant_id IS NULL AND key = $1)`,
        role,
      );
    }

    const sql = await readFile(MIGRATION_URL, "utf8");
    await client.connect();
    await client.query(sql);
    const secondApplication = await client.query(sql);
    const commands = Array.isArray(secondApplication) ? secondApplication : [secondApplication];
    const insertCounts = commands.filter((result) => result.command === "INSERT").map((result) => result.rowCount);
    assert.deepEqual(insertCounts, [0, 0], "2ª aplicação precisa devolver INSERT 0 0 para chave e grants");

    const rows = await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT r.key AS role
         FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE r.tenant_id IS NULL AND p.key = $1
        ORDER BY r.key`,
      PERMISSION,
    );
    assert.deepEqual(rows.map((row) => row.role), [...ROLES].sort());
    assert.equal(rows.length, 12, "a tela é concedida aos doze papéis exatos autorizados");
  } finally {
    await client.end();
    await db.$disconnect();
  }
});

test("B-LEG-M09-07 M-09: fixture lexical cobre a migração nova e todo o disco", async () => {
  const fixture = JSON.parse(await readFile(APPLY_ORDER_URL, "utf8")) as {
    total: number;
    lexical: string[];
    inputOrder: string[];
  };
  const migrationRoot = new URL("../prisma/migrations/", import.meta.url);
  const onDisk = (await readdir(migrationRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  assert.equal(fixture.total, onDisk.length);
  assert.deepEqual(fixture.lexical, onDisk);
  assert.deepEqual([...fixture.inputOrder].sort(), onDisk);
  assert.equal(fixture.lexical.at(-1), MIGRATION_NAME);
});
