import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { DEFAULT_ROLES, getRolePermissions, PERMISSION_CATALOG } from "../src/modules/core-saas/permissions/catalog.js";
import { assertLegacyImportIssuePayoutGate } from "../src/modules/legacy-import/legacy-import-issues.repository.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  novoUsuario,
  portador,
} from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, gravarAlcance } from "./helpers/work-order-yard.js";

const RECONCILE = "payouts:reconcile";
const AUTHORIZED_ROLES = ["finance", "tenant_admin"] as const;
const M14_READ = ["legacy_import:read", "legacy_import:read_holds"] as const;
const M14_RESOLVE = "legacy_import:hold_resolve";

test("T-10 sem banco: catálogo publica a chave uma vez e somente para os dois papéis", () => {
  assert.equal(PERMISSION_CATALOG.filter((key: string) => key === RECONCILE).length, 1);
  assert.deepEqual(
    DEFAULT_ROLES.filter((role) => getRolePermissions(role).some((key: string) => key === RECONCILE)).sort(),
    [...AUTHORIZED_ROLES],
  );
});

for (const role of AUTHORIZED_ROLES) {
  test(`T-10 sem banco: chave de ${role} passa pelo portão M05_E07 com perfil válido`, async () => {
    const hasReconcile = getRolePermissions(role).some((key: string) => key === RECONCILE);
    await assert.doesNotReject(assertLegacyImportIssuePayoutGate("M05_E07", hasReconcile, async () => true));
  });
}

test("T-10 db: chave única após migrate deploy e concessões nominais após provisionar RBAC", { timeout: 120_000 }, async () => {
  const db = await connectMigratedDatabase();
  try {
    const keys = await db.permission.findMany({ where: { key: RECONCILE }, select: { key: true } });
    assert.deepEqual(keys, [{ key: RECONCILE }]);
    const unexpectedRoles = (await reconcileRoleKeys(db)).filter(
      (key) => !AUTHORIZED_ROLES.some((role) => role === key),
    );
    assert.deepEqual(unexpectedRoles, []);

    provisionRbac();
    assert.deepEqual(await reconcileRoleKeys(db), [...AUTHORIZED_ROLES]);
  } finally {
    await db.$disconnect();
  }
});

test("T-10 db: migração é idempotente e cada prefixo reverte em caso de erro", { timeout: 120_000 }, async () => {
  const migration = readFileSync(new URL(
    "../prisma/migrations/20270106114600_add_payouts_reconcile_permission/migration.sql", import.meta.url,
  ), "utf8");
  const statements = migration.replace(/^\s*--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
  assert.equal(statements[0], "BEGIN");
  assert.equal(statements.at(-1), "COMMIT");
  const writes = statements.slice(1, -1);
  assert.equal(writes.length, 2);

  const db = await connectMigratedDatabase();
  try {
    const schema = `payout_perm_${randomUUID().replaceAll("-", "")}`;
    const snapshot = async (tx: Pick<PrismaClient, "$queryRaw">) => ({
      keys: await tx.$queryRaw`SELECT key FROM permissions ORDER BY key`,
      grants: await tx.$queryRaw`
        SELECT r.key, r.tenant_id, p.key AS permission
        FROM roles r JOIN role_permissions rp ON rp.role_id = r.id
        JOIN permissions p ON p.id = rp.permission_id
        ORDER BY r.key, r.tenant_id, p.key
      `,
    });
    const rolledBack = new Error("rollback do prefixo da migração");
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}", public`);
      await tx.$executeRaw`CREATE TABLE roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text NOT NULL, tenant_id uuid)`;
      await tx.$executeRaw`CREATE TABLE permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text UNIQUE NOT NULL, description text NOT NULL)`;
      await tx.$executeRaw`CREATE TABLE role_permissions (role_id uuid REFERENCES roles(id), permission_id uuid REFERENCES permissions(id), UNIQUE(role_id, permission_id))`;
      await tx.$executeRaw`
        INSERT INTO roles (key, tenant_id)
        VALUES ('tenant_admin', NULL), ('finance', NULL), ('super_admin', NULL), ('platform_admin', NULL),
               ('manager', NULL), ('auditor', NULL), ('operator', NULL),
               ('tenant_admin', gen_random_uuid()), ('finance', gen_random_uuid())
      `;

      const initial = await snapshot(tx);
      const expected = {
        keys: [{ key: RECONCILE }],
        grants: AUTHORIZED_ROLES.map((key) => ({ key, tenant_id: null, permission: RECONCILE })),
      };
      for (const [index, write] of writes.entries()) {
        await tx.$executeRaw`SAVEPOINT before_permission_migration`;
        try {
          for (const previous of writes.slice(0, index)) await tx.$executeRawUnsafe(previous);
          await tx.$executeRawUnsafe(write);
          assert.deepEqual(await snapshot(tx), index === 0 ? { keys: expected.keys, grants: [] } : expected);
          throw rolledBack;
        } catch (error) {
          if (error !== rolledBack) throw error;
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT before_permission_migration`;
        }
        await tx.$executeRaw`RELEASE SAVEPOINT before_permission_migration`;
        assert.deepEqual(await snapshot(tx), initial);
      }
      for (const write of writes) await tx.$executeRawUnsafe(write);
      for (const write of writes) await tx.$executeRawUnsafe(write);
      assert.deepEqual(await snapshot(tx), expected);
      throw rolledBack;
    }), (error: unknown) => error === rolledBack);
  } finally {
    await db.$disconnect();
  }
});

test("T-10 db: sessão persistida exige as duas permissões para decidir M05_E07", { timeout: 180_000 }, async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  provisionRbac();
  const h = await montarSessaoReal(databaseUrl());
  try {
    const { tenantId, userId: fixtureOwner } = await novaOrganizacao(h, "payouts-reconcile");
    const { branchId, yardId } = await garantirPatioDaOs(h.admin, tenantId);
    const profile = await h.admin.yardPayoutProfile.create({
      data: {
        tenant_id: tenantId, yard_id: yardId, receipt_mode: "CARD_MACHINE_MANUAL", status: "ACTIVE",
        version: 1, created_by: fixtureOwner, updated_by: fixtureOwner,
      },
    });
    const batch = await h.admin.legacyImportBatch.create({
      data: {
        tenant_id: tenantId, source_snapshot: "repasse-sintetico", extractor_version: "1",
        transformer_version: "1", dictionary_version: "1", scope: "finance",
      },
    });
    const { legacyIssueKeyRef } = await import("../src/modules/legacy-import/legacy-import-issues.service.js");
    const m14 = await h.admin.permission.findMany({
      where: { key: { in: [...M14_READ, M14_RESOLVE] } },
    });
    assert.equal(m14.length, 3);
    const reconcile = await h.admin.permission.findUniqueOrThrow({ where: { key: RECONCILE } });
    const provisionedRoles = new Set(await reconcileRoleKeys(h.admin));
    const scenarios = [
      { role: "tenant_admin", m14: true, status: 200 },
      { role: "finance", m14: true, status: 200 },
      { role: "finance", m14: false, status: 403 },
      { role: "tenant_admin", m14: true, denyReconcile: true, status: 403 },
      { role: "super_admin", m14: true, status: 403 },
      { role: "platform_admin", m14: true, status: 403 },
      { role: "manager", m14: true, status: 403 },
      { role: "auditor", m14: true, status: 403 },
      { role: "operator", m14: true, status: 403 },
    ] as const;

    for (const [index, scenario] of scenarios.entries()) {
      const { role, status } = scenario;
      const denyReconcile = "denyReconcile" in scenario;
      await t.test(`${role}, M14=${scenario.m14}, negar repasse=${denyReconcile}: HTTP ${status}`, async () => {
        const user = await novoUsuario(h, tenantId, `payout-${index}`, role);
        const persistedRole = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: role } });
        const inherited = m14.filter(({ key }) => key !== M14_RESOLVE || role !== "finance");
        const permissionIds = inherited.map(({ id }) => id);
        if (provisionedRoles.has(role)) permissionIds.push(reconcile.id);
        await h.admin.rolePermission.createMany({
          data: permissionIds.map((permission_id) => ({ role_id: persistedRole.id, permission_id })),
          skipDuplicates: true,
        });
        // A autorização adicional do Financeiro existe somente na fixture.
        if (role === "finance" && scenario.m14) {
          const resolve = m14.find(({ key }) => key === M14_RESOLVE);
          assert.ok(resolve);
          await h.admin.userPermissionGrant.create({ data: {
            tenant_id: tenantId, user_id: user.userId, permission_id: resolve.id, effect: "allow",
            expires_at: new Date(Date.now() + 3600_000), reason: "Autorização M14 da fixture",
            created_by: fixtureOwner, updated_by: fixtureOwner,
          } });
        }
        if (denyReconcile) {
          await h.admin.userPermissionGrant.create({ data: {
            tenant_id: tenantId, user_id: user.userId, permission_id: reconcile.id, effect: "deny",
            reason: "Negação de repasse da fixture", created_by: fixtureOwner, updated_by: fixtureOwner,
          } });
        }
        await gravarAlcance(h.admin, tenantId, user.userId, "empresa");

        const source = {
          tenant_id: tenantId, source_system: "legado-sintetico", source_table: "patios", source_key: `patio-${index}`,
        };
        await h.admin.historicalRecord.create({ data: {
          ...source, branch_id: branchId, import_batch_id: batch.id, record_class: "historical",
          period_state: "open", payload: {}, payload_schema_version: "patios@1",
        } });
        await h.admin.legacyRecordMap.create({ data: {
          ...source, import_batch_id: batch.id, source_key_normalized: source.source_key,
          target_id: yardId, target_model: "Yard", relation_type: "1:1",
        } });
        const issue = await h.admin.legacyImportIssue.create({ data: {
          tenant_id: tenantId, import_batch_id: batch.id, source_table: source.source_table,
          source_key_ref: legacyIssueKeyRef(source.source_system, source.source_table, source.source_key),
          issue_code: "M05_E07", severity: "blocking", reason: "Conferir o perfil de repasse do pátio",
        } });
        const { accessToken } = await entrar(h, { tenantId, email: user.email, password: user.password });
        const note = "Perfil de repasse conferido.";
        const result = await requestJson(h.baseUrl, `/api/v1/legacy-import/issues/${issue.id}/resolve`, {
          method: "POST", headers: portador(accessToken), body: { state: "resolved", resolution_note: note },
        });
        assert.equal(result.status, status, JSON.stringify(result.body));
        const stored = await h.admin.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: tenantId, id: issue.id } });
        const audit = await h.admin.auditLog.findMany({
          where: { tenant_id: tenantId, entity_id: issue.id, action: "legacy_import.issue.decided" },
          select: { actor_user_id: true },
        });
        assert.equal((await h.admin.yardPayoutProfile.findFirstOrThrow({
          where: { tenant_id: tenantId, id: profile.id },
        })).status, "ACTIVE");
        if (status === 200) {
          assert.equal((result.body.data as { state: string }).state, "resolved");
          assert.equal(stored.state, "resolved");
          assert.equal(stored.resolved_by, user.userId);
          assert.equal(stored.resolution_note, note);
          assert.ok(stored.resolved_at);
          assert.deepEqual(audit, [{ actor_user_id: user.userId }]);
        } else {
          if (!scenario.m14) assert.equal(result.body.error?.reason, "permission_required");
          else if (role !== "super_admin" && role !== "platform_admin") {
            assert.equal(result.body.error?.reason, "payouts_reconcile_required");
          }
          assert.deepEqual(stored, issue);
          assert.deepEqual(audit, []);
        }
      });
    }
  } finally {
    await desmontarSessaoReal(h);
  }
});

function databaseUrl(): string {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para T-10 db");
  return process.env.DATABASE_URL;
}

function provisionRbac(): void {
  execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, DATABASE_URL: databaseUrl() },
    stdio: "pipe",
    timeout: 90_000,
  });
}

async function reconcileRoleKeys(db: PrismaClient): Promise<string[]> {
  const grants = await db.rolePermission.findMany({
    where: { permission: { key: RECONCILE }, role: { tenant_id: null } },
    select: { role: { select: { key: true } } },
  });
  return grants.map(({ role }) => role.key).sort();
}

async function connectMigratedDatabase() {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  return createPrismaClient(databaseUrl());
}
