import "dotenv/config";

import assert from "node:assert/strict";

import { readFileSync } from "node:fs";
import path from "node:path";
import test, { before } from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { reapplyOwnRows } from "./helpers/migration-own-rows.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCREEN_MIGRATION = "20270110140800_grant_authority_unit_yards_screen";
const SCREEN_KEY = "screen:patios.authorityUnitYards";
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

// Só papéis globais, como a migração: outras suítes criam, em paralelo, papéis de organização com a mesma chave.
async function screenGrants(): Promise<string[]> {
  const db = await getPrisma();
  const rows = (await db.$queryRawUnsafe(
    `SELECT r.key AS role
       FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE p.key = $1
        AND r.tenant_id IS NULL
      ORDER BY 1`,
    SCREEN_KEY,
  )) as Array<{ role: string }>;
  return rows.map((row) => row.role);
}

if (!connectionString) {
  test("drill da tela de vínculos das unidades exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar o drill da migração da tela de vínculos das unidades.",
  });
} else {
  // A suíte provisiona o RBAC GLOBAL que mede: o job `backend` só roda `prisma migrate deploy` (sem
  // seed), então `super_admin`/`tenant_admin` globais não existem quando a migração roda e o grant dela
  // (INSERT ... SELECT FROM roles) fica sem papel para pendurar. Cria os dois sob a trava consultiva do
  // provisionamento e re-aplica o corpo da migração (idempotente, ON CONFLICT DO NOTHING). `legacy_*` já
  // nasce da migração 20261201190000_add_user_permission_grants.
  before(async () => {
    const db = await getPrisma();
    await ensureSharedGlobalRole(db, { key: "super_admin" });
    await ensureSharedGlobalRole(db, { key: "tenant_admin" });
    await db.$transaction(screenGrantBodyStatements().map((statement) => db.$executeRawUnsafe(statement)));
  });

  test(`${SCREEN_MIGRATION}: a chave existe e os grants batem com o catálogo`, async () => {
    const db = await getPrisma();
    const count = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM permissions WHERE key = $1`,
      SCREEN_KEY,
    )) as Array<{ n: number }>;
    assert.equal(count[0]!.n, 1, "screen:patios.authorityUnitYards existe no banco");

    // platform_admin também recebe quando o papel global existe, o que depende do que outras suítes já criaram.
    const roles = (await screenGrants()).filter((role) => role !== "platform_admin").sort();
    assert.deepEqual(roles, [...SCREEN_ROLES].slice().sort(), "distribuição de screen:patios.authorityUnitYards");
  });

  // P-DRILL-CONTAGEM-GLOBAL: a idempotência é medida SÓ nas linhas desta migração (a permissão e as concessões dela),
  // numa transação REPEATABLE READ que termina em ROLLBACK. A contagem do banco inteiro andava com os papéis que
  // outros testes criam em paralelo (rp 2788 contra 2786) e derrubou PRs sem que a migração fizesse nada errado.
  const roleKeys = ["platform_admin", ...SCREEN_ROLES];
  const reapply = async (statements: readonly string[], arrange: readonly string[] = []) =>
    reapplyOwnRows(await getPrisma(), { grants: { [SCREEN_KEY]: roleKeys }, scope: "global", statements, arrange });

  test(`${SCREEN_MIGRATION}: reaplicar o corpo não duplica nenhuma linha (idempotente)`, async () => {
    const statements = screenGrantBodyStatements();
    assert.ok(statements.length >= 2, `corpo da migração lido: ${statements.length} sentença(s)`);
    const report = await reapply(statements);
    assert.ok(report.before.some((row) => row.kind === "permission"), "a permissão da tela existe antes de reaplicar");
    assert.ok(report.before.filter((row) => row.kind === "grant").length >= SCREEN_ROLES.length, "as concessões da tela existem antes de reaplicar");
    assert.deepEqual(report.lost, [], "reaplicar o corpo não apaga nem reescreve linha dela");
    assert.deepEqual(report.unexpected, [], "reaplicar o corpo não cria linha que ela não deva criar");
  });
}
