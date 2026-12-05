import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = [
  "20261203160000_add_impound_photo_permissions",
  "20261203210000_add_impound_photo_stage_upload_permissions",
] as const;
const KEYS = [
  "screen:patios:processo:fotos",
  "screen:patios:processo:fotos:invalidar",
  "impound:photos_upload_documents",
  "impound:photos_upload_repairs",
] as const;
const READ_ROLES = [
  "super_admin", "tenant_admin", "manager", "operator", "field_technician",
  "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator",
  "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager",
] as const;
const INVALIDATE_ROLES = ["super_admin", "tenant_admin", "manager", "legacy_unit_manager", "legacy_unit_authority_manager"] as const;
const DOCUMENT_ROLES = ["super_admin", "tenant_admin", "manager", "field_technician", "legacy_unit_manager", "legacy_unit_authority_manager"] as const;
const REPAIR_ROLES = [
  "super_admin", "tenant_admin", "manager", "operator", "legacy_yard_operator", "legacy_release_operator",
  "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager",
] as const;

function bodyStatements(): string[] {
  return MIGRATIONS.flatMap((migrationName) => readFileSync(path.join(ROOT, "prisma", "migrations", migrationName, "migration.sql"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement)));
}

if (!connectionString) {
  test("B-LEG-M02-06b: drill da migração exige DATABASE_URL", { skip: "Executado no job backend-postgres." });
} else {
  let admin: any;
  let db: any;
  let createdDatabase: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-LEG-M02-06b: deploy, concessões, idempotência e falha de prefixo são atômicos", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    createdDatabase = `${baseName}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(createdDatabase, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${createdDatabase}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${createdDatabase}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe" });
    db = createPrismaClient(target.toString());

    const statements = bodyStatements();
    assert.equal(statements.length, 6, "as migrações mantêm dois INSERTs de chaves e quatro concessões por grupo de etapa");
    for (const role of new Set([...READ_ROLES, ...INVALIDATE_ROLES, ...DOCUMENT_ROLES, ...REPAIR_ROLES])) {
      await db.$executeRawUnsafe(
        `INSERT INTO roles (key, name, scope)
         SELECT $1, $1, 'system'
          WHERE NOT EXISTS (SELECT 1 FROM roles WHERE tenant_id IS NULL AND key = $1)`,
        role,
      );
    }
    const apply = () => db.$transaction(statements.map((sql: string) => db.$executeRawUnsafe(sql)));
    await apply();
    await apply();

    const rows = await db.$queryRawUnsafe(
      `SELECT p.key AS permission, array_agg(r.key ORDER BY r.key) AS roles
         FROM permissions p LEFT JOIN role_permissions rp ON rp.permission_id = p.id LEFT JOIN roles r ON r.id = rp.role_id
        WHERE p.key = ANY($1::text[]) GROUP BY p.key ORDER BY p.key`,
      [...KEYS],
    ) as Array<{ permission: string; roles: string[] }>;
    assert.deepEqual(rows, [
      { permission: KEYS[2], roles: [...DOCUMENT_ROLES].sort() },
      { permission: KEYS[3], roles: [...REPAIR_ROLES].sort() },
      { permission: KEYS[0], roles: [...READ_ROLES].sort() },
      { permission: KEYS[1], roles: [...INVALIDATE_ROLES].sort() },
    ]);

    await db.$executeRawUnsafe(`DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key = ANY($1::text[]))`, [...KEYS]);
    await db.$executeRawUnsafe(`DELETE FROM permissions WHERE key = ANY($1::text[])`, [...KEYS]);
    for (let count = 1; count <= statements.length; count += 1) {
      const broken = [...statements.slice(0, count), `SELECT * FROM b_leg_m02_06b_prefix_failure_${count}`];
      await assert.rejects(db.$transaction(broken.map((sql: string) => db.$executeRawUnsafe(sql))));
      const result = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM permissions WHERE key = ANY($1::text[])`, [...KEYS]) as Array<{ n: number }>;
      assert.equal(result[0]?.n, 0, `o prefixo ${count} não deixa permissão parcial`);
    }
  });
}
