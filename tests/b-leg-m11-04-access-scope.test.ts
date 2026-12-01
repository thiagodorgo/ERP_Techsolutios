import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  canAccessScopedResource,
  resolveUserAccessScope,
} from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { UserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { verifyAccessToken } from "../src/modules/auth/index.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { signAuthoritySession } from "../src/modules/portal-shared/portal-session.js";
import { TeamService } from "../src/modules/teams/team.service.js";
import { YardService } from "../src/modules/yard/yard.service.js";

test("sem grant operacional falha fechado; sem filial não significa organização inteira", () => {
  const scope = resolveUserAccessScope([]);

  assert.equal(canAccessScopedResource(scope, {}), false);
  assert.equal(canAccessScopedResource(scope, { branchId: "filial-a" }), false);
});

test("grant de organização é explícito e não nasce de identificador ausente", () => {
  const scope = resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);

  assert.equal(canAccessScopedResource(scope, {}), true);
  assert.equal(canAccessScopedResource(scope, { yardId: "patio-b" }), true);
  assert.throws(
    () => resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: "forjado" }]),
    /organization_scope_must_not_have_resource/,
  );
});

test("filial, pátio, setor e autoridade exigem correspondência integral", () => {
  const scope = resolveUserAccessScope([
    { type: "BRANCH", resourceId: "filial-a" },
    { type: "YARD", resourceId: "patio-a" },
    { type: "TEAM", resourceId: "setor-a" },
    { type: "AUTHORITY", resourceId: "autoridade-a" },
  ]);

  assert.equal(
    canAccessScopedResource(scope, {
      branchId: "filial-a",
      yardId: "patio-a",
      teamId: "setor-a",
      authorityId: "autoridade-a",
    }),
    true,
  );
  assert.equal(canAccessScopedResource(scope, { branchId: "filial-b" }), false);
  assert.equal(canAccessScopedResource(scope, { yardId: "patio-b" }), false);
  assert.equal(canAccessScopedResource(scope, { teamId: "setor-b" }), false);
  assert.equal(canAccessScopedResource(scope, { authorityId: "autoridade-b" }), false);
});

test("um grant operacional correspondente autoriza recurso que também informa dimensões ancestrais", () => {
  const yardScope = resolveUserAccessScope([{ type: "YARD", resourceId: "patio-a" }]);
  const branchScope = resolveUserAccessScope([{ type: "BRANCH", resourceId: "filial-a" }]);

  assert.equal(
    canAccessScopedResource(yardScope, { branchId: "filial-a", yardId: "patio-a" }),
    true,
  );
  assert.equal(
    canAccessScopedResource(branchScope, { branchId: "filial-a", yardId: "patio-a" }),
    true,
  );
});

test("serviços reais aplicam grants do ator e não confiam em filtro opcional da query", async () => {
  const yardCalls: unknown[] = [];
  const impoundCalls: unknown[] = [];
  const teamCalls: unknown[] = [];
  const accessScopes = {
    listByUserForTenant: async () => [
      { scope_type: "BRANCH", branch_id: "filial-a" },
      { scope_type: "YARD", yard_id: "patio-a" },
      { scope_type: "TEAM", team_id: "setor-a" },
      { scope_type: "AUTHORITY", jurisdiction_profile_id: "autoridade-a" },
    ],
  };
  const yardRepository = {
    listYards: async (input: unknown) => {
      yardCalls.push(input);
      return { items: [], total: 0, limit: 50, offset: 0 };
    },
    findYardById: async () => undefined,
  };
  const impoundRepository = {
    listProcesses: async (input: unknown) => {
      impoundCalls.push(input);
      return { items: [], total: 0, limit: 50, offset: 0 };
    },
  };
  const teamRepository = {
    list: async (input: unknown) => {
      teamCalls.push(input);
      return { items: [], total: 0, limit: 50, offset: 0 };
    },
  };
  const actor = { tenantId: "tenant-a", userId: "usuario-a", roles: [], permissions: [] };

  await new YardService(yardRepository as never, accessScopes as never).list(actor, {});
  await new ImpoundService(impoundRepository as never, undefined, accessScopes as never).list(actor, {});
  await new TeamService(teamRepository as never, accessScopes as never).list(actor, {});

  assert.deepEqual(yardCalls, [
    {
      tenantId: "tenant-a",
      branchId: undefined,
      allowedBranchIds: ["filial-a"],
      allowedYardIds: ["patio-a"],
      active: undefined,
      search: undefined,
      limit: 20,
      offset: 0,
    },
  ]);
  assert.deepEqual(impoundCalls, [
    {
      tenantId: "tenant-a",
      statuses: undefined,
      yardId: undefined,
      profileId: undefined,
      allowedBranchIds: ["filial-a"],
      allowedYardIds: ["patio-a"],
      allowedProfileIds: ["autoridade-a"],
      plate: undefined,
      search: undefined,
      periodStart: undefined,
      periodEnd: undefined,
      periodField: "entry",
      authority: undefined,
      sortBy: undefined,
      sortDir: undefined,
      includeListColumns: true,
      limit: 20,
      offset: 0,
    },
  ]);
  assert.deepEqual(teamCalls, [
    {
      tenantId: "tenant-a",
      allowedTeamIds: ["setor-a"],
      isActive: undefined,
      search: undefined,
      limit: 20,
      offset: 0,
    },
  ]);
});

test("recorte legado de empresa preserva no mínimo a filial aprovada, sem ampliar para as irmãs", () => {
  // EM-GLOBAL-empresa-e-filial: a empresa antiga é uma filial dentro da organização.
  const legacyCompanyBranchId = "filial-legada-aprovada";
  const scope = resolveUserAccessScope([
    { type: "BRANCH", resourceId: legacyCompanyBranchId },
  ]);

  assert.equal(canAccessScopedResource(scope, { branchId: legacyCompanyBranchId }), true);
  assert.equal(canAccessScopedResource(scope, { branchId: "filial-irma" }), false);
  assert.equal(canAccessScopedResource(scope, {}), false);
});

test("repositório executa toda consulta com organização e usuário no mesmo filtro", async () => {
  const calls: Array<{ method: string; where: unknown }> = [];
  const client = {
    userAccessScope: {
      findMany: async (args: { where: unknown }) => {
        calls.push({ method: "findMany", where: args.where });
        return [];
      },
      findFirst: async (args: { where: unknown }) => {
        calls.push({ method: "findFirst", where: args.where });
        return null;
      },
    },
  };
  const repository = new UserAccessScopeRepository(client as never);

  await repository.listByUserForTenant("usuario-a", "tenant-a");
  await repository.listByUserForTenant("usuario-b", "tenant-b");
  await repository.findByIdForTenant("escopo-b", "tenant-a");

  assert.deepEqual(calls, [
    {
      method: "findMany",
      where: { tenant_id: "tenant-a", user_id: "usuario-a" },
    },
    {
      method: "findMany",
      where: { tenant_id: "tenant-b", user_id: "usuario-b" },
    },
    {
      method: "findFirst",
      where: { id: "escopo-b", tenant_id: "tenant-a" },
    },
  ]);
});

test("sessão real do portal da autoridade é recusada pelo verificador de token ERP", async () => {
  const portalToken = await signAuthoritySession(
    { credentialId: "credencial-sintetica" },
    { secret: "segredo-sintetico-do-portal" },
  );

  await assert.rejects(() =>
    verifyAccessToken(portalToken, { secret: "segredo-sintetico-do-erp" }),
  );
});

test("migração prende tenant, forma exata do escopo, RLS e transação", async () => {
  const sql = await readFile(
    new URL(
      "../prisma/migrations/20261201200000_add_user_access_scopes/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );

  assert.match(sql, /^BEGIN;/);
  assert.match(sql, /COMMIT;\s*$/);
  assert.match(sql, /user_access_scopes_exact_scope_check/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "yard_id"\)/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "team_id"\)/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "jurisdiction_profile_id"\)/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
});
