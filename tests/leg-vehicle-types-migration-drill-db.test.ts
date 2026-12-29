import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { reapplyOwnRows } from "./helpers/migration-own-rows.js";
import { provisionMigrationGrants } from "./helpers/migration-grant-statements.js";
import { withTenantRls } from "../src/database/rls.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M12-06 (D-MIG-TIPOS-VEICULO-A-E-B) — drill das migrações aditivas do cadastro de tipos de
// veículo, contra o banco aplicado:
//   20261130000000_add_vehicle_types             → tabela + RLS FORCE + chave única por tenant + FK;
//   20261130010000_grant_vehicle_types_permissions → vehicle_types:read/manage provisionadas no banco.
// Padrão: tests/patio-diaria-suspensao-migration-drill-db.test.ts (tabela/RLS) e
//         tests/b-san3-12a-permissions-migration-drill-db.test.ts (grant/idempotência).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TABLE_MIGRATION = "20261130000000_add_vehicle_types";
const GRANT_MIGRATION = "20261130010000_grant_vehicle_types_permissions";
const TABLE = "vehicle_types";
const KEYS = ["vehicle_types:read", "vehicle_types:manage"] as const;
const READ_ROLES = ["super_admin", "tenant_admin", "manager", "operator", "field_dispatcher", "technician", "field_technician", "viewer", "auditor"] as const;
const MANAGE_ROLES = ["super_admin", "tenant_admin", "manager"] as const;
const YARD_CLASS_MIGRATION = "20261130020000_yard_vehicle_class_category_map";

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

const yardClassSql = () => readFileSync(path.join(ROOT, "prisma", "migrations", YARD_CLASS_MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function yardClassStatements(): string[] {
  return yardClassSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.replace(/;\s*$/, "").trim())
    .filter((s) => s && !/^(BEGIN|COMMIT)$/i.test(s));
}

async function grants(): Promise<Record<string, string[]>> {
  const db = await getPrisma();
  const rows = (await db.$queryRawUnsafe(
    `SELECT DISTINCT r.key AS role, p.key AS permission
       FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE p.key = ANY($1::text[])
        AND r.tenant_id IS NULL
      ORDER BY 1, 2`,
    [...KEYS],
  )) as Array<{ role: string; permission: string }>;
  const out: Record<string, string[]> = {};
  for (const row of rows) (out[row.role] ??= []).push(row.permission);
  return out;
}

if (!connectionString) {
  test("B-LEG-M12-06 · drill exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar o drill das migrações de tipos de veículo.",
  });
} else {
  // A chave única da criação virou parcial (só tipo ativo) na 20261229240000_vehicle_type_active_unique.
  test(`${TABLE_MIGRATION}: tabela, RLS FORCE, política por tenant, chave única por nome e FK`, async () => {
    const db = await getPrisma();
    const catalog = (await db.$queryRawUnsafe(`
      SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = '${TABLE}') AS tables,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = '${TABLE}' AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
        (SELECT count(*)::int FROM pg_policies WHERE tablename = '${TABLE}'
          AND qual LIKE '%app.current_tenant_id%' AND with_check LIKE '%app.current_tenant_id%') AS policies,
        (SELECT count(*)::int FROM pg_indexes WHERE tablename = '${TABLE}' AND indexname = '${TABLE}_tenant_name_active_unique') AS unique_name,
        (SELECT count(*)::int FROM pg_constraint WHERE conname = '${TABLE}_tenant_id_fkey' AND contype = 'f') AS fk_tenant
    `)) as Array<{ tables: number; forced: number; policies: number; unique_name: number; fk_tenant: number }>;
    assert.deepEqual(catalog[0], { tables: 1, forced: 1, policies: 1, unique_name: 1, fk_tenant: 1 });
  });

  test(`${TABLE_MIGRATION}: leitura de outra organização sob RLS devolve 0 linhas`, async () => {
    const db = await getPrisma();
    const slug = `leg-vt-${randomUUID().replaceAll("-", "").slice(0, 10)}`;
    const tenants = (await db.$queryRawUnsafe(
      `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`,
      slug,
    )) as Array<{ id: string }>;
    const tenantId = tenants[0]!.id;

    await db.$executeRawUnsafe(
      `INSERT INTO ${TABLE} (tenant_id, name, category) VALUES ($1::uuid, 'Moto', 'MOTORCYCLE')`,
      tenantId,
    );

    const role = await createEphemeralRole(db, connectionString!);
    try {
      const posture = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const semGuc = (await role.client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
      assert.equal(semGuc[0]!.n, 0, "sem GUC, a tabela devolve zero linhas");

      const viaA = await withTenantRls(role.client, tenantId, async (tx) => {
        return (await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
      });
      assert.equal(viaA[0]!.n, 1, "GUC da organização dona vê a própria linha");

      const viaOther = await withTenantRls(role.client, randomUUID(), async (tx) => {
        return (await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
      });
      assert.equal(viaOther[0]!.n, 0, "GUC de outra organização vê zero linhas");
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
    assert.equal(count[0]!.n, 2, "vehicle_types:read e vehicle_types:manage existem no banco");

    await provisionMigrationGrants(db, READ_ROLES, grantBodyStatements());
    const map = await grants();
    for (const role of READ_ROLES) {
      const keys = (map[role] ?? []).slice().sort();
      if ((MANAGE_ROLES as readonly string[]).includes(role)) {
        assert.deepEqual(keys, ["vehicle_types:manage", "vehicle_types:read"], `manage+read concedidos a ${role}`);
      } else {
        assert.deepEqual(keys, ["vehicle_types:read"], `read concedido a ${role}`);
      }
    }
    for (const [role, keys] of Object.entries(map)) {
      assert.ok((READ_ROLES as readonly string[]).includes(role), `nenhum grant fora da lista: ${role} ${keys.join(",")}`);
    }
  });

  // P-DRILL-CONTAGEM-GLOBAL: a idempotência é medida só nas linhas desta migração, numa transação REPEATABLE READ que
  // termina em ROLLBACK (a contagem das concessões a papéis globais andava com os papéis que outros testes criam).
  test(`${GRANT_MIGRATION}: reaplicar o corpo não duplica nenhuma linha (idempotente)`, async () => {
    const statements = grantBodyStatements();
    assert.ok(statements.length >= 3, `corpo da migração lido: ${statements.length} sentença(s)`);
    const report = await reapplyOwnRows(await getPrisma(), { grants: { "vehicle_types:read": READ_ROLES, "vehicle_types:manage": MANAGE_ROLES }, scope: "all", statements });
    assert.equal(report.before.filter((row) => row.kind === "permission").length, KEYS.length, "as permissões existem antes de reaplicar");
    assert.deepEqual(report.lost, [], "reaplicar o corpo não apaga nem reescreve linha dela");
    assert.deepEqual(report.unexpected, [], "reaplicar o corpo não cria linha que ela não deva criar");
  });

  test(`${YARD_CLASS_MIGRATION}: converte HEAVY→TRUCK em áreas/vagas e preserva ANY`, async () => {
    const db = await getPrisma();
    const slug = `leg-yc-${randomUUID().replaceAll("-", "").slice(0, 10)}`;
    const tenants = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    const tenantId = tenants[0]!.id;

    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenantId);
    const yards = (await db.$queryRawUnsafe(
      `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio drill', 'Rua X') RETURNING id`,
      tenantId, branchId,
    )) as Array<{ id: string }>;
    const yardId = yards[0]!.id;

    const areas = (await db.$queryRawUnsafe(
      `INSERT INTO yard_areas (tenant_id, yard_id, kind, name, vehicle_class) VALUES ($1::uuid, $2::uuid, 'BLOCK', 'Quadra A', 'HEAVY') RETURNING id`,
      tenantId,
      yardId,
    )) as Array<{ id: string }>;
    const areaId = areas[0]!.id;

    await db.$executeRawUnsafe(`INSERT INTO yard_spots (tenant_id, area_id, code, vehicle_class) VALUES ($1::uuid, $2::uuid, 'A-01', 'HEAVY')`, tenantId, areaId);
    await db.$executeRawUnsafe(`INSERT INTO yard_spots (tenant_id, area_id, code, vehicle_class) VALUES ($1::uuid, $2::uuid, 'A-02', 'ANY')`, tenantId, areaId);

    const statements = yardClassStatements();
    assert.ok(statements.length >= 2, `corpo da migração lido: ${statements.length} sentença(s)`);
    await db.$transaction(statements.map((statement: string) => db.$executeRawUnsafe(statement)));

    const areaAfter = (await db.$queryRawUnsafe(
      `SELECT vehicle_class FROM yard_areas WHERE id = $1::uuid`,
      areaId,
    )) as Array<{ vehicle_class: string }>;
    assert.equal(areaAfter[0]!.vehicle_class, "TRUCK");

    const spots = (await db.$queryRawUnsafe(
      `SELECT code, vehicle_class FROM yard_spots WHERE area_id = $1::uuid ORDER BY code`,
      areaId,
    )) as Array<{ code: string; vehicle_class: string }>;
    assert.deepEqual(spots, [{ code: "A-01", vehicle_class: "TRUCK" }, { code: "A-02", vehicle_class: "ANY" }]);
  });

  test(`${YARD_CLASS_MIGRATION}: papel sem bypass falha fechado em vez de converter zero linhas`, async () => {
    const db = await getPrisma();
    const slug = `leg-yc-rls-${randomUUID().replaceAll("-", "").slice(0, 10)}`;
    const tenants = (await db.$queryRawUnsafe(
      `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`,
      slug,
    )) as Array<{ id: string }>;
    const tenantId = tenants[0]!.id;

    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenantId);
    const yards = (await db.$queryRawUnsafe(
      `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio drill RLS', 'Rua Y') RETURNING id`,
      tenantId, branchId,
    )) as Array<{ id: string }>;
    const yardId = yards[0]!.id;
    const areas = (await db.$queryRawUnsafe(
      `INSERT INTO yard_areas (tenant_id, yard_id, kind, name, vehicle_class) VALUES ($1::uuid, $2::uuid, 'BLOCK', 'Quadra RLS', 'HEAVY') RETURNING id`,
      tenantId,
      yardId,
    )) as Array<{ id: string }>;
    const areaId = areas[0]!.id;
    await db.$executeRawUnsafe(
      `INSERT INTO yard_spots (tenant_id, area_id, code, vehicle_class) VALUES ($1::uuid, $2::uuid, 'RLS-01', 'HEAVY')`,
      tenantId,
      areaId,
    );

    const role = await createEphemeralRole(db, connectionString!);
    try {
      const posture = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const statements = yardClassStatements();
      await assert.rejects(
        role.client.$transaction(statements.map((statement: string) => role.client.$executeRawUnsafe(statement))),
        /42501|row-level security|row_security|segurança no nível de linha/i,
        "a migração deve abortar quando FORCE RLS impedir visão global",
      );

      const unchanged = (await db.$queryRawUnsafe(
        `SELECT
           (SELECT vehicle_class FROM yard_areas WHERE id = $1::uuid) AS area_class,
           (SELECT vehicle_class FROM yard_spots WHERE area_id = $1::uuid AND code = 'RLS-01') AS spot_class`,
        areaId,
      )) as Array<{ area_class: string; spot_class: string }>;
      assert.deepEqual(unchanged, [{ area_class: "HEAVY", spot_class: "HEAVY" }]);

      await db.$transaction(statements.map((statement: string) => db.$executeRawUnsafe(statement)));
      const converted = (await db.$queryRawUnsafe(
        `SELECT
           (SELECT vehicle_class FROM yard_areas WHERE id = $1::uuid) AS area_class,
           (SELECT vehicle_class FROM yard_spots WHERE area_id = $1::uuid AND code = 'RLS-01') AS spot_class`,
        areaId,
      )) as Array<{ area_class: string; spot_class: string }>;
      assert.deepEqual(converted, [{ area_class: "TRUCK", spot_class: "TRUCK" }]);
    } finally {
      await role.drop();
    }
  });
}
