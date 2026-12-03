import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PREFIX = "20261201200000_add_m03_access_contract";
const FINANCE_CATALOG_PREFIX = "20261202020000_grant_finance_billing_catalog";
const migration = fs.readFileSync(path.join(ROOT, "prisma", "migrations", PREFIX, "migration.sql"), "utf8");
const financeCatalogMigration = fs.readFileSync(
  path.join(ROOT, "prisma", "migrations", FINANCE_CATALOG_PREFIX, "migration.sql"),
  "utf8",
);
const connectionString = process.env.DATABASE_URL;
const m03Migrations = fs
  .readdirSync(path.join(ROOT, "prisma", "migrations"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => ({
    name: entry.name,
    sql: fs.readFileSync(path.join(ROOT, "prisma", "migrations", entry.name, "migration.sql"), "utf8"),
  }))
  .filter((entry) => entry.sql.includes("B-LEG-M03-01"))
  .sort((left, right) => left.name.localeCompare(right.name));

function executableStatements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\r?\n|$)/)
    .map((statement) => statement.trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("B-LEG-M03-01 migration drill: transação e catálogo idempotente", () => {
  assert.match(migration, /^BEGIN;/m);
  assert.match(migration, /^COMMIT;/m);
  assert.match(migration, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(migration, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  for (const key of [
    "charging:project",
    "charging:reverse_settlement",
    "impound_payments:cancel",
    "impound_payments:read",
    "impound_payments:requery",
    "screen:billing_catalog",
    "screen:financial_receipt_detail",
    "screen:impound_charges",
    "screen:impound_online_payment",
    "screen:impound_settlement",
    "screen:owner_portal_payment",
  ]) {
    assert.match(migration, new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), key);
  }
});

test("B-LEG-M03-01 migration drill: autoridade não conserva quitação", () => {
  assert.match(migration, /DELETE FROM role_permissions/);
  assert.match(migration, /legacy_unit_authority_manager/);
  assert.match(migration, /p\.key = 'charging:settle'/);
  const authorityGrant = migration.match(/\('legacy_unit_authority_manager', '([^']+)'\)/)?.[1] ?? "";
  assert.doesNotMatch(authorityGrant, /charging:settle|charging:online_payment|charging:reverse_settlement|impound_payments:cancel/);
});

test("B-LEG-M03-01 migration drill: grant aditivo do catálogo financeiro", () => {
  assert.match(financeCatalogMigration, /^BEGIN;/m);
  assert.match(financeCatalogMigration, /^COMMIT;/m);
  assert.match(financeCatalogMigration, /screen:billing_catalog/);
  assert.match(financeCatalogMigration, /r\.key = 'finance'/);
  assert.match(financeCatalogMigration, /r\.tenant_id IS NULL/);
  assert.match(financeCatalogMigration, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
});

if (!connectionString) {
  test("B-LEG-M03-01: paridade finance exige DATABASE_URL e CREATE DATABASE", {
    skip: "Executado no backend-postgres do CI.",
  });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  test("B-LEG-M03-01: banco migrado sem seed concede screen:billing_catalog ao finance", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_m03_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);

    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    db = createPrismaClient(target.toString());
    await db.$executeRawUnsafe(`
      CREATE TABLE roles (
        id uuid PRIMARY KEY,
        key text NOT NULL,
        tenant_id uuid NULL
      );
      CREATE TABLE permissions (
        id uuid PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
        key text NOT NULL UNIQUE,
        description text NOT NULL
      );
      CREATE TABLE role_permissions (
        role_id uuid NOT NULL REFERENCES roles(id),
        permission_id uuid NOT NULL REFERENCES permissions(id),
        PRIMARY KEY (role_id, permission_id)
      );
      INSERT INTO roles (id, key, tenant_id)
      VALUES ('10000000-0000-0000-0000-000000000001', 'finance', NULL);
    `);

    for (const entry of m03Migrations) {
      await db.$transaction(
        executableStatements(entry.sql).map((statement) => db!.$executeRawUnsafe(statement)),
      );
    }

    const rows = await db.$queryRawUnsafe<Array<{ count: number }>>(`
      SELECT count(*)::int AS count
      FROM role_permissions rp
      JOIN roles r ON r.id = rp.role_id
      JOIN permissions p ON p.id = rp.permission_id
      WHERE r.key = 'finance'
        AND r.tenant_id IS NULL
        AND p.key = 'screen:billing_catalog'
    `);
    assert.equal(
      rows[0]?.count,
      1,
      "produção usa migrate deploy sem seed: finance precisa receber screen:billing_catalog por migração",
    );
  });
}
