import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { reapplyOwnRows } from "./helpers/migration-own-rows.js";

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

  // P-DRILL-CONTAGEM-GLOBAL: a idempotência é medida SÓ nas linhas desta migração (a permissão e as concessões dela),
  // numa transação REPEATABLE READ que termina em ROLLBACK. A contagem do banco inteiro andava com os papéis que
  // outros testes criam em paralelo (rp 2788 contra 2786) e derrubou PRs sem que a migração fizesse nada errado.
  const roleKeys = ["platform_admin", ...SCREEN_ROLES];
  const reapply = async (statements: readonly string[]) => reapplyOwnRows(await getPrisma(), { permissionKeys: [SCREEN_KEY], statements, roleKeys });

  test(`${SCREEN_MIGRATION}: reaplicar o corpo não duplica nenhuma linha (idempotente)`, async () => {
    const statements = screenGrantBodyStatements();
    assert.ok(statements.length >= 2, `corpo da migração lido: ${statements.length} sentença(s)`);
    const report = await reapply(statements);
    assert.ok(report.before.some((row) => row.kind === "permission"), "a permissão da tela existe antes de reaplicar");
    assert.ok(report.before.filter((row) => row.kind === "grant").length >= SCREEN_ROLES.length, "as concessões da tela existem antes de reaplicar");
    assert.deepEqual(report.lost, [], "reaplicar o corpo não apaga nem reescreve linha dela");
    assert.deepEqual(report.unexpected, [], "reaplicar o corpo não cria linha que ela não deva criar");
  });

  // Mutações: o medidor novo tem de acusar uma migração que apaga, reescreve, concede fora da lista ou duplica a chave.
  const permissionId = `(SELECT id FROM permissions WHERE key = '${SCREEN_KEY}')`;

  test(`${SCREEN_MIGRATION}: mutação — migração que APAGA uma concessão dela deixa o medidor vermelho`, async () => {
    const report = await reapply([
      ...screenGrantBodyStatements(),
      `DELETE FROM role_permissions WHERE permission_id = ${permissionId} AND role_id = (SELECT id FROM roles WHERE tenant_id IS NULL AND key = 'super_admin')`,
    ]);
    assert.equal(report.lost.length, 1);
  });

  test(`${SCREEN_MIGRATION}: mutação — migração que REESCREVE as concessões (apaga e recria) deixa o medidor vermelho`, async () => {
    const report = await reapply([
      ...screenGrantBodyStatements(),
      `WITH gone AS (DELETE FROM role_permissions WHERE permission_id = ${permissionId} RETURNING role_id)
       INSERT INTO role_permissions (role_id, permission_id) SELECT role_id, ${permissionId} FROM gone`,
    ]);
    assert.ok(report.lost.length >= SCREEN_ROLES.length, `perdidas: ${report.lost.length}`);
    assert.ok(report.unexpected.length >= SCREEN_ROLES.length, `inesperadas: ${report.unexpected.length}`);
  });

  test(`${SCREEN_MIGRATION}: mutação — migração que CONCEDE a papel fora da lista dela deixa o medidor vermelho`, async () => {
    const report = await reapply([
      ...screenGrantBodyStatements(),
      `WITH r AS (INSERT INTO roles (key, name, scope) VALUES ('mut-fora-da-lista', 'mut', 'tenant') RETURNING id)
       INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, ${permissionId} FROM r`,
    ]);
    assert.equal(report.unexpected.length, 1);
  });

  test(`${SCREEN_MIGRATION}: mutação — migração que DUPLICA a permissão (sem ON CONFLICT) falha`, async () => {
    await assert.rejects(
      reapply([`INSERT INTO permissions (key, description) VALUES ('${SCREEN_KEY}', 'duplicada')`]),
      /permissions_key_key|duplicate key|Unique constraint|unique/i,
    );
  });
}
