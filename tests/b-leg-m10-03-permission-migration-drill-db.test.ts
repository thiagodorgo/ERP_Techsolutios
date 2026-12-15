import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

// B-LEG-M10-03b (R4 ramo A) — drill da migração 20261214150000_grant_mobile_tow_intake.
// T-03A-DB06: a chave existe e nasce SEM role grant (zero pares role_permissions); a segunda aplicação
// do corpo é idempotente. A entrega é exclusivamente por concessão nominal (user_permission_grants).

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261214150000_grant_mobile_tow_intake";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const KEY = "mobile:tow:intake";

if (!connectionString) {
  test("B-LEG-M10-03b T-03A-DB06 exige DATABASE_URL e CREATE DATABASE", { skip: "PostgreSQL indisponível." });
} else {
  process.env.LOG_LEVEL = "silent";
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;
  let url = "";
  const sql = () => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
  const prismaCli = () => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  function bodyStatements(): string[] {
    return sql().split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
      .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
      .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
  }
  async function applyBody(): Promise<void> {
    await db.$transaction(bodyStatements().map((statement) => db.$executeRawUnsafe(statement)));
  }
  async function permissionRowCount(): Promise<number> {
    const rows = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM permissions WHERE key=$1`, KEY) as Array<{ n: number }>;
    return rows[0].n;
  }
  async function roleGrantCount(): Promise<number> {
    const rows = await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE p.key = $1`, KEY,
    ) as Array<{ n: number }>;
    return rows[0].n;
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-LEG-M10-03b T-03A-DB06: migration registra mobile tow intake sem role grant", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    createdDatabase = `${base}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(createdDatabase, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${createdDatabase}" TEMPLATE template0`);
    const target = new URL(connectionString!); target.pathname = `/${createdDatabase}`; url = target.toString();
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    db = createPrismaClient(url);

    const applied = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name=$1 AND finished_at IS NOT NULL`, MIGRATION_NAME) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1);

    // A permissão existe (via migração) e zero role_permissions a entregam a qualquer papel.
    assert.equal(await permissionRowCount(), 1, "a permissão mobile:tow:intake existe");
    assert.equal(await roleGrantCount(), 0, "zero pares role_permissions para mobile:tow:intake");

    // Replay do corpo: idempotente e continua sem role grant.
    await applyBody(); await applyBody();
    assert.equal(await permissionRowCount(), 1, "a segunda aplicação não duplica a permissão");
    assert.equal(await roleGrantCount(), 0, "a segunda aplicação não cria role grant");

    // Fail-closed no runtime: nenhum papel do catálogo deriva a chave.
    for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS as Record<string, readonly string[]>)) {
      assert.equal(permissions.includes(KEY), false, `${role} não deriva ${KEY}`);
    }
  });
}