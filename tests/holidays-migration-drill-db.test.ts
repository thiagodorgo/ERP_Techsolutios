import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { reapplyOwnRows } from "./helpers/migration-own-rows.js";
import { ensureSharedGlobalRole, withPlatformAdminFixtureLock } from "./helpers/shared-global-roles.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M12-02 (M12 §"Feriados") — drill das migrações aditivas do cadastro de feriados, contra o
// banco aplicado:
//   20261202000000_add_holiday_dates            → tabela + RLS FORCE + índices parciais de unicidade + FK
//     (os dois índices valem na forma da 20261229242000_holiday_active_unique, que os recriou só para feriado ativo);
//   20261202010000_grant_holiday_permissions    → holidays:read/manage provisionadas no banco;
//   20261202020000_grant_holiday_screen         → screen:registry.holidays provisionada no banco (tela).
// Padrão: tests/patio-diaria-suspensao-migration-drill-db.test.ts (tabela/RLS) e
//         tests/b-san3-12a-permissions-migration-drill-db.test.ts (grant/idempotência).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TABLE_MIGRATION = "20261202000000_add_holiday_dates";
const GRANT_MIGRATION = "20261202010000_grant_holiday_permissions";
const TABLE = "holiday_dates";
const KEYS = ["holidays:read", "holidays:manage"] as const;
const READ_ROLES = ["super_admin", "tenant_admin", "manager", "operator", "field_dispatcher", "technician", "field_technician", "viewer", "auditor", "finance"] as const;
const MANAGE_ROLES = ["super_admin", "tenant_admin", "manager", "finance"] as const;
const GRANTS = { "holidays:read": READ_ROLES, "holidays:manage": MANAGE_ROLES } as const;
const SCREEN_MIGRATION = "20261202020000_grant_holiday_screen";
const SCREEN_KEY = "screen:registry.holidays";
const SCREEN_ROLES = ["super_admin", "tenant_admin", "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_finance"] as const;

let prismaPromise: Promise<PrismaClient> | undefined;

function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then((module) => module.prisma as PrismaClient));
}

const grantSql = () => readFileSync(path.join(ROOT, "prisma", "migrations", GRANT_MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function grantBodyStatements(): string[] {
  return grantSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.replace(/;\s*$/, "").trim())
    .filter((s) => s && !/^(BEGIN|COMMIT)$/i.test(s));
}

// Os papéis globais dos grants não existem no job `backend` (só `prisma migrate deploy`, sem seed): a suíte os
// garante (mesma trava do provisionamento) e re-aplica o corpo de grant da própria migração.
async function provisionGlobalGrants(roles: readonly string[], statements: readonly string[]): Promise<void> {
  const db = await getPrisma();
  for (const key of roles) {
    await ensureSharedGlobalRole(db, { key });
  }
  await db.$transaction(statements.map((statement) => db.$executeRawUnsafe(statement)));
}

async function grants(scope: "global" | "organization"): Promise<Record<string, string[]>> {
  const db = await getPrisma();
  const rows = (await db.$queryRawUnsafe(
    `SELECT DISTINCT r.key AS role, p.key AS permission
       FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE p.key = ANY($1::text[])
        AND r.tenant_id IS ${scope === "global" ? "NULL" : "NOT NULL"}
      ORDER BY 1, 2`,
    [...KEYS],
  )) as Array<{ role: string; permission: string }>;
  const out: Record<string, string[]> = {};
  for (const row of rows) (out[row.role] ??= []).push(row.permission);
  return out;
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
        AND r.tenant_id IS NULL
      ORDER BY 1`,
    SCREEN_KEY,
  )) as Array<{ role: string }>;
  return rows.map((row) => row.role);
}

if (!connectionString) {
  test("B-LEG-M12-02 · drill exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar o drill das migrações de feriados.",
  });
} else {
  test(`${TABLE_MIGRATION}: tabela, RLS FORCE, política por tenant, índices parciais e FK`, async () => {
    const db = await getPrisma();
    const catalog = (await db.$queryRawUnsafe(`
      SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = '${TABLE}') AS tables,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = '${TABLE}' AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
        (SELECT count(*)::int FROM pg_policies WHERE tablename = '${TABLE}'
          AND qual LIKE '%app.current_tenant_id%' AND with_check LIKE '%app.current_tenant_id%') AS policies,
        (SELECT count(*)::int FROM pg_indexes WHERE tablename = '${TABLE}' AND indexname = '${TABLE}_tenant_id_id_key') AS unique_id,
        (SELECT count(*)::int FROM pg_indexes WHERE tablename = '${TABLE}' AND indexname = '${TABLE}_tenant_scope_month_day_active_key' AND indexdef LIKE '%WHERE%') AS unique_tenant_month_day,
        (SELECT count(*)::int FROM pg_indexes WHERE tablename = '${TABLE}' AND indexname = '${TABLE}_global_scope_month_day_active_key' AND indexdef LIKE '%WHERE%') AS unique_global_month_day,
        (SELECT count(*)::int FROM pg_constraint WHERE conname = '${TABLE}_tenant_id_fkey' AND contype = 'f') AS fk_tenant
    `)) as Array<{ tables: number; forced: number; policies: number; unique_id: number; unique_tenant_month_day: number; unique_global_month_day: number; fk_tenant: number }>;
    assert.deepEqual(catalog[0], { tables: 1, forced: 1, policies: 1, unique_id: 1, unique_tenant_month_day: 1, unique_global_month_day: 1, fk_tenant: 1 });
  });

  test(`${TABLE_MIGRATION}: RLS isola organização e deixa o catálogo global (tenant_id null) legível`, async (t) => {
    const db = await getPrisma();
    const slug = `leg-hol-${randomUUID().replaceAll("-", "").slice(0, 10)}`;
    const tenantId = randomUUID();
    const globalHolidayId = randomUUID();
    const localHolidayId = randomUUID();
    t.after(async () => {
      await db.holidayDate.deleteMany({ where: { id: { in: [globalHolidayId, localHolidayId] } } });
      await db.tenant.deleteMany({ where: { id: tenantId } });
    });

    await db.$executeRaw`INSERT INTO tenants (id, name, slug) VALUES (${tenantId}::uuid, ${slug}, ${slug})`;
    await db.holidayDate.create({
      data: { id: globalHolidayId, month: 1, day: 1, name: "Confraternização Universal", scope: "NATIONAL" },
    });
    await db.holidayDate.create({
      data: { id: localHolidayId, tenant_id: tenantId, month: 5, day: 1, name: "Aniversário da cidade", scope: "MUNICIPAL" },
    });

    const role = await createEphemeralRole(db, connectionString!);
    try {
      const posture = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const semGuc = (await role.client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
      assert.equal(semGuc[0]!.n, 1, "sem GUC só o catálogo global (tenant_id null) é visível");

      const viaDono = await withTenantRls(role.client, tenantId, async (tx) => {
        return (await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
      });
      assert.equal(viaDono[0]!.n, 2, "GUC da organização dona vê o próprio feriado + o global");

      const viaOutra = await withTenantRls(role.client, randomUUID(), async (tx) => {
        return (await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
      });
      assert.equal(viaOutra[0]!.n, 1, "GUC de outra organização vê só o catálogo global");
    } finally {
      await role.drop();
    }
  });

  test(`${GRANT_MIGRATION}: as 2 chaves existem e os grants batem com o catálogo`, async () => {
    const db = await getPrisma();
    const count = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM permissions WHERE key = ANY($1::text[])`,
      [...KEYS],
    )) as Array<{ n: number }>;
    assert.equal(count[0]!.n, 2, "holidays:read e holidays:manage existem no banco");

    await provisionGlobalGrants(READ_ROLES, grantBodyStatements());
    const map = await grants("global");
    for (const role of READ_ROLES) {
      const keys = (map[role] ?? []).slice().sort();
      if ((MANAGE_ROLES as readonly string[]).includes(role)) {
        assert.deepEqual(keys, ["holidays:manage", "holidays:read"], `manage+read concedidos a ${role}`);
      } else {
        assert.deepEqual(keys, ["holidays:read"], `read concedido a ${role}`);
      }
    }
    for (const [role, keys] of Object.entries(map)) {
      assert.ok((READ_ROLES as readonly string[]).includes(role), `nenhum grant fora da lista: ${role} ${keys.join(",")}`);
    }
    for (const [role, keys] of Object.entries(await grants("organization"))) {
      for (const key of keys) {
        const allowed: readonly string[] = GRANTS[key as keyof typeof GRANTS];
        assert.ok(allowed.includes(role), `nenhum grant de organização fora da lista: ${role} ${key}`);
      }
    }
  });

  // P-DRILL-CONTAGEM-GLOBAL: a idempotência é medida só nas linhas desta migração, numa transação REPEATABLE READ que
  // termina em ROLLBACK (a contagem do banco inteiro andava com os papéis que outros testes criam em paralelo).
  test(`${GRANT_MIGRATION}: reaplicar o corpo não duplica nenhuma linha (idempotente)`, async () => {
    const statements = grantBodyStatements();
    assert.ok(statements.length >= 3, `corpo da migração lido: ${statements.length} sentença(s)`);
    const report = await reapplyOwnRows(await getPrisma(), { grants: GRANTS, scope: "all", statements });
    assert.ok(report.before.filter((row) => row.kind === "permission").length === KEYS.length, "as permissões existem antes de reaplicar");
    assert.deepEqual(report.lost, [], "reaplicar o corpo não apaga nem reescreve linha dela");
    assert.deepEqual(report.unexpected, [], "reaplicar o corpo não cria linha que ela não deva criar");
  });

  // A migração não filtra `tenant_id IS NULL`: papel de organização da lista, criado antes do instantâneo, também recebe.
  test(`${GRANT_MIGRATION}: papel de organização criado antes recebe só as chaves dele; chave a mais ou papel fora da lista acusa`, async () => {
    const slug = `drill-feriado-${randomUUID()}`;
    const arrange = [
      `WITH t AS (INSERT INTO tenants (name, slug) VALUES ('${slug}', '${slug}') RETURNING id)
       INSERT INTO roles (tenant_id, key, name, scope)
       SELECT t.id, k, k, 'tenant' FROM t CROSS JOIN unnest(ARRAY['manager', 'operator', 'fora-da-lista']) AS k`,
    ];
    const run = async (extra: readonly string[] = []) =>
      reapplyOwnRows(await getPrisma(), { grants: GRANTS, scope: "all", statements: [...grantBodyStatements(), ...extra], arrange });
    const grantTo = (role: string, permission: string) =>
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT r.id, p.id FROM roles r JOIN tenants t ON t.id = r.tenant_id CROSS JOIN permissions p
        WHERE t.slug = '${slug}' AND r.key = '${role}' AND p.key = '${permission}'`;

    const clean = await run();
    assert.deepEqual([clean.lost, clean.unexpected], [[], []]);
    assert.ok(clean.after.length >= clean.before.length + 3, "gestor recebe ler e gerir; operador, só ler");
    assert.deepEqual((await run([grantTo("operator", "holidays:manage")])).unexpected.map((row) => row.permissionKey), ["holidays:manage"], "chave a mais");
    assert.deepEqual((await run([grantTo("fora-da-lista", "holidays:read")])).unexpected.map((row) => row.permissionKey), ["holidays:read"], "papel fora da lista");
  });

  test(`${SCREEN_MIGRATION}: a chave existe e os grants batem com o catálogo`, async () => {
    const db = await getPrisma();
    const count = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM permissions WHERE key = $1`,
      SCREEN_KEY,
    )) as Array<{ n: number }>;
    assert.equal(count[0]!.n, 1, "screen:registry.holidays existe no banco");

    await withPlatformAdminFixtureLock(db, async () => {
      await provisionGlobalGrants(SCREEN_ROLES, screenGrantBodyStatements());
      const roles = (await screenGrants()).slice().sort();
      assert.deepEqual(roles, [...SCREEN_ROLES].slice().sort(), "distribuição de screen:registry.holidays");
    });
  });

  test(`${SCREEN_MIGRATION}: reaplicar o corpo não duplica nenhuma linha (idempotente)`, async () => {
    const statements = screenGrantBodyStatements();
    assert.ok(statements.length >= 2, `corpo da migração lido: ${statements.length} sentença(s)`);
    const report = await reapplyOwnRows(await getPrisma(), { grants: { [SCREEN_KEY]: ["platform_admin", ...SCREEN_ROLES] }, scope: "global", statements });
    assert.ok(report.before.some((row) => row.kind === "permission"), "a permissão da tela existe antes de reaplicar");
    assert.deepEqual(report.lost, [], "reaplicar o corpo não apaga nem reescreve linha dela");
    assert.deepEqual(report.unexpected, [], "reaplicar o corpo não cria linha que ela não deva criar");
  });
}
