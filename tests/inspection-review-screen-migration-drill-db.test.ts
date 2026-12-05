import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

// -----------------------------------------------------------------------------------------------
// B-LEG-M02-09 — drill da migração aditiva da tela "Conferência de vistorias", contra o banco aplicado:
//   20261204150000_grant_inspection_review_screen → screen:patios.inspectionReview provisionada no banco.
// Padrão: tests/holidays-migration-drill-db.test.ts (grant de tela + idempotência).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCREEN_MIGRATION = "20261204150000_grant_inspection_review_screen";
const SCREEN_KEY = "screen:patios.inspectionReview";
const SCREEN_ROLES = [
  "super_admin",
  "tenant_admin",
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_yard_operator",
  "legacy_release_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
  "legacy_finance",
] as const;

let prismaPromise: Promise<PrismaClient> | undefined;

function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then((module) => module.prisma as PrismaClient));
}

const screenGrantSql = () => readFileSync(path.join(ROOT, "prisma", "migrations", SCREEN_MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function screenGrantBodyStatements(): string[] {
  return screenGrantSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.replace(/;\s*$/, "").trim())
    .filter((s) => s && !/^(BEGIN|COMMIT)$/i.test(s));
}

async function screenGrants(): Promise<string[]> {
  const db = await getPrisma();
  const rows = (await db.$queryRawUnsafe(
    `SELECT r.key AS role
       FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE p.key = $1
      ORDER BY 1`,
    SCREEN_KEY,
  )) as Array<{ role: string }>;
  return rows.map((row) => row.role);
}

if (!connectionString) {
  test("B-LEG-M02-09 · drill exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar o drill da migração da tela de conferência de vistorias.",
  });
} else {
  test(`${SCREEN_MIGRATION}: a chave existe e os grants batem com o catálogo`, async () => {
    const db = await getPrisma();
    const count = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM permissions WHERE key = $1`,
      SCREEN_KEY,
    )) as Array<{ n: number }>;
    assert.equal(count[0]!.n, 1, "screen:patios.inspectionReview existe no banco");

    const roles = (await screenGrants()).slice().sort();
    assert.deepEqual(roles, [...SCREEN_ROLES].slice().sort(), "distribuição de screen:patios.inspectionReview");
  });

  test(`${SCREEN_MIGRATION}: reaplicar o corpo não duplica nenhuma linha (idempotente)`, async () => {
    const db = await getPrisma();
    const before = (await db.$queryRawUnsafe(
      `SELECT (SELECT count(*) FROM permissions)::int AS p, (SELECT count(*) FROM role_permissions)::int AS rp`,
    )) as Array<{ p: number; rp: number }>;
    const statements = screenGrantBodyStatements();
    assert.ok(statements.length >= 2, `corpo da migração lido: ${statements.length} sentença(s)`);
    await db.$transaction(statements.map((statement: string) => db.$executeRawUnsafe(statement)));
    const afterRows = (await db.$queryRawUnsafe(
      `SELECT (SELECT count(*) FROM permissions)::int AS p, (SELECT count(*) FROM role_permissions)::int AS rp`,
    )) as Array<{ p: number; rp: number }>;
    assert.deepEqual(afterRows, before, "reaplicar o corpo é idempotente");
  });
}
