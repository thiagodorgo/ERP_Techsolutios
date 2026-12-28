import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaLegacyUserReconciliationRepository } from "../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { LEGACY_USER_COLUMNS, reconcileLegacyUser, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { PrismaCoreSaasService } from "../src/modules/core-saas/services/prisma-core-saas.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

const PROFILE_MAP = syntheticLegacyProfileMap([{ legacyProfileKey: "PERFIL-A", categories: "CONS" }]);
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M11-02 · persistência e RLS exigem DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      if (h.tenantIds.length) {
        for (const table of ["legacy_user_reconciliations", "legacy_record_maps", "historical_records", "legacy_import_batches", "users"]) {
          await h.admin.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
        }
        await h.admin.tenant.deleteMany({ where: { id: { in: h.tenantIds } } });
      }
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  test("B-LEG-M11-02 R1: tabela tem RLS ENABLE/FORCE e política tenant-scoped", async () => {
    const h = await harness();
    const [row] = await h.admin.$queryRawUnsafe<Array<{ enabled: boolean; forced: boolean; policies: number }>>(
      `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              (SELECT count(*)::int FROM pg_policies p WHERE p.tablename=c.relname AND p.qual LIKE '%app.current_tenant_id%' AND p.with_check LIKE '%app.current_tenant_id%') AS policies
         FROM pg_class c WHERE c.relname='legacy_user_reconciliations'`,
    );
    assert.deepEqual(row, { enabled: true, forced: true, policies: 1 });
  });

  test("B-LEG-M11-02 R2: três organizações ficam isoladas, replay não duplica e cadastro não autentica", async () => {
    const h = await harness();
    const tenants = await Promise.all([newTenant(h, "a"), newTenant(h, "b"), newTenant(h, "c")]);
    const imports = new PrismaLegacyImportRepository(h.role.client as PrismaClient);
    const users = new PrismaLegacyUserReconciliationRepository(h.role.client as PrismaClient);
    const ids: string[] = [];
    for (const tenantId of tenants) {
      const batch = await imports.createBatch(tenantId, {
        sourceSnapshot: "snapshot-sintetico",
        extractorVersion: "1",
        transformerVersion: "m11-02@1",
        dictionaryVersion: "m14-04@1",
        scope: "people",
      });
      const decision = eligibleDecision();
      const first = await users.persist(tenantId, { importBatchId: batch.id, businessTimeZone: "America/Sao_Paulo", decision });
      const replay = await users.persist(tenantId, { importBatchId: batch.id, businessTimeZone: "America/Sao_Paulo", decision });
      assert.equal(replay.id, first.id);
      assert.equal(first.status, "awaiting_invitation");
      assert.equal(first.activity_source_ref, "evento-sintetico");
      assert.ok(first.user_id);
      ids.push(first.user_id!);
      const [counts] = await withTenantRls(h.role.client as PrismaClient, tenantId, (tx) => tx.$queryRawUnsafe<Array<{ reconciliations: number; users: number; credentials: number; sessions: number }>>(
        `SELECT (SELECT count(*)::int FROM legacy_user_reconciliations) reconciliations,
                (SELECT count(*)::int FROM users WHERE status='inactive') users,
                (SELECT count(*)::int FROM local_auth_credentials) credentials,
                (SELECT count(*)::int FROM auth_sessions) sessions`,
      ));
      assert.deepEqual(counts, { reconciliations: 1, users: 1, credentials: 0, sessions: 0 });
    }
    assert.equal(new Set(ids).size, 3, "a mesma chave antiga não reutiliza PK global entre organizações");
    assert.deepEqual(await countsWithoutContext(h.role.client), { reconciliations: 0, users: 0 });
    assert.equal((await users.listByTenant(tenants[0]!)).length, 1);
    const core = new PrismaCoreSaasService(undefined, h.role.client as PrismaClient);
    const summaries = await core.listLegacyUserSummariesForTenant(tenants[0]!);
    assert.equal(summaries.length, 1);
    assert.deepEqual(
      {
        status: summaries[0]!.status,
        reason: summaries[0]!.reason,
        name: summaries[0]!.name,
        email: summaries[0]!.email,
      },
      {
        status: "awaiting_invitation",
        reason: "eligible_recent_activity",
        name: "Pessoa Sintética",
        email: "usuario@example.invalid",
      },
    );
  });
}

function eligibleDecision() {
  const base = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as Record<(typeof LEGACY_USER_COLUMNS)[number], unknown>;
  const row = { ...base, us_id: "LEG-001", us_cod: "COD-001", us_nome: "Pessoa Sintética", us_email: "usuario@example.invalid", us_status: "S", us_empresa: "EMP-A", us_empresa_acesso: "EMP-A", us_nivel: "PERFIL-A" } as LegacyUserRow;
  return reconcileLegacyUser(row, {
    cutoverAt: new Date("2026-12-01T15:00:00.000Z"), businessTimeZone: "America/Sao_Paulo",
    activityEvidence: { occurredAt: new Date("2026-12-01T14:00:00.000Z"), sourceRef: "evento-sintetico", unambiguous: true },
    organizationMapping: { version: "mapa-v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
    permissionMapping: resolveLegacyPermissionMapping(row, PROFILE_MAP), operationalScopeResolved: true,
  });
}

async function bootstrap() {
  const admin = createPrismaClient(connectionString!);
  const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
  return { admin, role, tenantIds: [] as string[] };
}
type Harness = Awaited<ReturnType<typeof bootstrap>>;
async function newTenant(h: Harness, tag: string): Promise<string> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const tenant = await h.admin.tenant.create({ data: { name: `Migração usuários ${tag}-${suffix}`, slug: `legacy-users-${tag}-${suffix}` } });
  h.tenantIds.push(tenant.id);
  return tenant.id;
}
async function countsWithoutContext(client: PrismaClient): Promise<{ reconciliations: number; users: number }> {
  const [row] = await client.$queryRawUnsafe<Array<{ reconciliations: number; users: number }>>(
    "SELECT (SELECT count(*)::int FROM legacy_user_reconciliations) reconciliations, (SELECT count(*)::int FROM users) users",
  );
  return row!;
}
