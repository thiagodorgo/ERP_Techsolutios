// B-J4-FINANCEIRO-DIA (plano-B-J4-FINANCEIRO-DIA, EMENDA R2) — T-07 (migration drill + censo + 03b,
// job backend-postgres).
//
// Regra (decisoes-dono.md:1204-1206 "Só Admin da org mantém"): `financial_entries:reverse` sai de
// super_admin e platform_admin e fica com tenant_admin, finance e legacy_finance. Aqui se prova que a
// revogação é DURÁVEL em todas as camadas:
//   (a) forma da migration DELETE (única sentença, sem BEGIN/COMMIT, sem DROP INDEX, escopo global
//       `tenant_id IS NULL AND key='super_admin'`);
//   (b) o censo RBAC (cadeia completa de mudanças) termina COM reverse em tenant_admin/finance/legacy_finance
//       e SEM em super_admin/platform_admin — e o ÚLTIMO evento de cada par é revoke para os dois admins;
//   (c) o drill de banco aplica/reaplica e REVERTE (rollback de transação) a migration por prefixo exato.
//
// O corte é medido POR ROLE ID (papéis descartáveis com UUIDs aleatórios), não por contagem por chave, para
// não contaminar com o seed real da base migrada. Três probes comprovam o WHERE da migration:
//   super_admin GLOBAL (tenant_id NULL, key super_admin)  -> perde reverse (alvo);
//   tenant_admin GLOBAL (tenant_id NULL, key tenant_admin) -> conserva (filtro `key='super_admin'`);
//   super_admin DE ORG   (tenant_id = tenantA)              -> conserva (filtro `tenant_id IS NULL`).
//
// platform_admin não entra aqui: é pseudo-papel sem linha em `roles` (R-1866); a cobertura dele é o censo e
// o catálogo (T-08).
import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildRbacContract, contractPaths } from "../scripts/census-contracts.mjs";

const TEST_NAME =
  "[CA-07] revogação durável: catálogo+migração+censo+03b; drill aplica/reaplica/reverte por prefixo";
const REVERSE = "financial_entries:reverse";

const connectionString = process.env.DATABASE_URL?.trim();
const migrationPath = new URL(
  "../prisma/migrations/20261220025405_j4_financeiro_dia_reverse_only_org_admin/migration.sql",
  import.meta.url,
);
const migrationSql = readFileSync(migrationPath, "utf8");

type SqlClient = {
  $queryRawUnsafe: <T = unknown>(query: string, ...values: unknown[]) => Promise<T>;
  $executeRawUnsafe: (query: string, ...values: unknown[]) => Promise<number>;
};

function sqlStatements(sql: string): string[] {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, "").trim())
    .filter((line) => line.length > 0)
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

async function roleHasReverse(client: SqlClient, roleId: string): Promise<number> {
  const rows = await client.$queryRawUnsafe<Array<{ n: bigint }>>(
    `SELECT count(*) AS n
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
      WHERE rp.role_id = $1::uuid
        AND p.key = 'financial_entries:reverse'`,
    roleId,
  );
  return Number(rows[0]?.n ?? 0);
}

async function indexSnapshot(client: SqlClient): Promise<string> {
  const rows = await client.$queryRawUnsafe<Array<{ t: string; n: string; i: string }>>(
    `SELECT tablename AS t, indexname AS n, indexdef AS i
       FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename IN ('role_permissions', 'roles', 'permissions')
      ORDER BY tablename, indexname`,
  );
  return rows.map((row) => `${row.t}|${row.n}|${row.i}`).join("\n");
}

function lastEventPerPair(): Map<string, "grant" | "revoke"> {
  const files = readdirSync(contractPaths.rbacChanges)
    .filter((name) => name.endsWith(".json"))
    .sort();
  const last = new Map<string, "grant" | "revoke">();
  for (const file of files) {
    const event = JSON.parse(readFileSync(path.join(contractPaths.rbacChanges, file), "utf8")) as {
      operations?: Array<{ kind: string; role?: string; permission?: string }>;
    };
    for (const operation of event.operations ?? []) {
      if ((operation.kind === "grant" || operation.kind === "revoke") && operation.role && operation.permission) {
        last.set(`${operation.role}/${operation.permission}`, operation.kind);
      }
    }
  }
  return last;
}

// (a)+(b): forma da SQL e censo — rodam SEM banco, em qualquer bateria.
test(`${TEST_NAME} — censo e forma da SQL (sem banco)`, () => {
  assert.match(migrationSql, /DELETE\s+FROM\s+role_permissions\s+/i);
  assert.match(migrationSql, /USING\s+roles\s+r\s*,\s*permissions\s+p/i);
  assert.match(migrationSql, /r\.tenant_id\s+IS\s+NULL/i);
  assert.match(migrationSql, /r\.key\s*=\s*'super_admin'\s*$/im);
  assert.match(migrationSql, /p\.key\s*=\s*'financial_entries:reverse'\s*;/i);
  assert.doesNotMatch(migrationSql, /^\s*BEGIN\s*;/im, "DELETE único dispensa BEGIN");
  assert.doesNotMatch(migrationSql, /COMMIT\s*;/i, "DELETE único dispensa COMMIT");
  assert.doesNotMatch(migrationSql, /DROP\s+INDEX/i);
  assert.equal(sqlStatements(migrationSql).length, 1, "uma única sentença");

  const contract = buildRbacContract(contractPaths.rbacBase, contractPaths.rbacChanges);
  assert.ok(!contract.ROLE_PERMISSIONS.super_admin.includes(REVERSE), "super_admin sem reverse no censo");
  assert.ok(!contract.ROLE_PERMISSIONS.platform_admin.includes(REVERSE), "platform_admin sem reverse no censo");
  for (const role of ["tenant_admin", "finance", "legacy_finance"]) {
    assert.ok(contract.ROLE_PERMISSIONS[role].includes(REVERSE), `${role} mantém reverse no censo`);
  }

  const last = lastEventPerPair();
  assert.equal(last.get("super_admin/financial_entries:reverse"), "revoke");
  assert.equal(last.get("platform_admin/financial_entries:reverse"), "revoke");
  for (const role of ["tenant_admin", "finance", "legacy_finance"]) {
    assert.equal(last.get(`${role}/financial_entries:reverse`), "grant");
  }
});

// (c): drill de banco — só com DATABASE_URL (PostgreSQL migrado), job backend-postgres.
if (!connectionString) {
  test(TEST_NAME, { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  test(TEST_NAME, async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    const admin = createPrismaClient(connectionString!);
    const role = await createEphemeralRole(admin, connectionString!);
    const superAdminRoleId = randomUUID();
    const tenantAdminRoleId = randomUUID();
    const tenantSuperRoleId = randomUUID();
    const tenantIdA = randomUUID();
    try {
      // Selo de terreno: papel efêmero NOSUPERUSER NOBYPASSRLS.
      const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const reversePerm = (await ensurePermission(admin, REVERSE)).id;

      // Um único tenant (para a probe do super_admin DE ORG, cuja FK `roles.tenant_id -> tenants` exige linha).
      await admin.$executeRawUnsafe(
        "INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)",
        tenantIdA,
        `j4d-t07-${tenantIdA.slice(0, 8)}`,
      );

      // 3 papéis descartáveis (por ID): super_admin GLOBAL, tenant_admin GLOBAL, super_admin DE ORG.
      await admin.$executeRawUnsafe(
        "INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, NULL, 'super_admin', 'Super Admin', 'system')",
        superAdminRoleId,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, NULL, 'tenant_admin', 'Tenant Admin', 'system')",
        tenantAdminRoleId,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, 'super_admin', 'Super Admin (org)', 'tenant')",
        tenantSuperRoleId,
        tenantIdA,
      );

      // ENVENENA os três com reverse: só o super_admin GLOBAL deve ser cortado.
      for (const roleId of [superAdminRoleId, tenantAdminRoleId, tenantSuperRoleId]) {
        await admin.$executeRawUnsafe(
          "INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)",
          roleId,
          reversePerm,
        );
      }

      // RED-CONTROL: o veneno está de fato presente nos três, antes de qualquer aplicação.
      assert.equal(await roleHasReverse(admin, superAdminRoleId), 1, "RED-CONTROL: super_admin global com reverse antes do drill");
      assert.equal(await roleHasReverse(admin, tenantAdminRoleId), 1, "RED-CONTROL: tenant_admin global com reverse antes do drill");
      assert.equal(await roleHasReverse(admin, tenantSuperRoleId), 1, "RED-CONTROL: super_admin de org com reverse antes do drill");

      const indexBefore = await indexSnapshot(admin);

      // REVERTE: a sentença é atômica — rollback restaura o veneno integralmente.
      await assert.rejects(
        admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(migrationSql);
          assert.equal(await roleHasReverse(tx, superAdminRoleId), 0, "dentro da tx o alvo perde reverse");
          throw new Error("ROLLBACK-SENTINEL");
        }),
        /ROLLBACK-SENTINEL/,
      );
      assert.equal(await roleHasReverse(admin, superAdminRoleId), 1, "rollback restaura reverse do super_admin global");
      assert.equal(await roleHasReverse(admin, tenantAdminRoleId), 1, "rollback preserva tenant_admin global");
      assert.equal(await roleHasReverse(admin, tenantSuperRoleId), 1, "rollback preserva super_admin de org");

      // APLICA/REAPLICA/REVERTE por prefixo exato — SEM COMMIT global. A migration é um DELETE global
      // (`tenant_id IS NULL AND key='super_admin'`) sobre a base COMPARTILHADA dos arquivos -db; o runner
      // `node --test` executa os arquivos em paralelo, então commitá-lo aqui derrubaria o veneno de roles
      // super_admin globais criados concorrentemente pelo T-01 (RED-CONTROL) e poderia fabricar divergência
      // entre execuções. A propriedade "o DELETE persistido corta e converge" já é provada pelo T-01, que
      // aplica e commit a mesma migration e mede o pós. Aqui o drill prova aplicar/reaplicar/reverter e a
      // precisão do WHERE, tudo dentro de uma transação revertida (idempotência + convergência + prefixo).
      await assert.rejects(
        admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(migrationSql);
          assert.equal(await roleHasReverse(tx, superAdminRoleId), 0, "1ª aplicação corta super_admin global");
          assert.equal(await roleHasReverse(tx, tenantAdminRoleId), 1, "1ª aplicação poupa tenant_admin global");
          assert.equal(await roleHasReverse(tx, tenantSuperRoleId), 1, "1ª aplicação poupa super_admin de org");

          await tx.$executeRawUnsafe(migrationSql);
          assert.equal(await roleHasReverse(tx, superAdminRoleId), 0, "2ª aplicação converge (super_admin segue sem reverse)");
          assert.equal(await roleHasReverse(tx, tenantAdminRoleId), 1, "2ª aplicação segue poupando tenant_admin global");
          assert.equal(await roleHasReverse(tx, tenantSuperRoleId), 1, "2ª aplicação segue poupando super_admin de org");
          throw new Error("ROLLBACK-DRILL-SENTINEL");
        }),
        /ROLLBACK-DRILL-SENTINEL/,
      );
      // Rollback devolve tudo: o drill não deixa resíduo global na base compartilhada.
      assert.equal(await roleHasReverse(admin, superAdminRoleId), 1, "rollback do drill restaura super_admin global");
      assert.equal(await roleHasReverse(admin, tenantAdminRoleId), 1, "rollback do drill preserva tenant_admin global");
      assert.equal(await roleHasReverse(admin, tenantSuperRoleId), 1, "rollback do drill preserva super_admin de org");

      assert.equal(await indexSnapshot(admin), indexBefore, "a migration não altera índices");
    } finally {
      // Limpeza em ordem de FK (role_permissions -> roles -> tenants), papel efêmero e admin.
      await admin.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN ($1::uuid, $2::uuid, $3::uuid)", superAdminRoleId, tenantAdminRoleId, tenantSuperRoleId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM roles WHERE id IN ($1::uuid, $2::uuid, $3::uuid)", superAdminRoleId, tenantAdminRoleId, tenantSuperRoleId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantIdA).catch(() => undefined);
      await role.drop();
      await admin.$disconnect();
    }
  });
}