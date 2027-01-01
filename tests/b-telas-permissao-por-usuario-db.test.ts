// B-TELAS-PERMISSAO-POR-USUARIO-a · Fatia a — suíte PostgreSQL do grant/restore de concessão
// individual de tela com MOTIVO OBRIGATÓRIO (CA-03) e da allowlist de auditoria (CA-07).
//
//   T-03-db (CA-03): upsert com motivo persiste e devolve resposta allowlist; revoke com motivo
//                    grava `restoreReason` na auditoria e revoga o grant; DELETE da rota exige
//                    motivo não branco (400 `grant_reason_required` sem ele; 204 com ele) e 404
//                    uniforme (ator de outro tenant ≡ grant/usuário inexistente, nunca oráculo).
//   T-07-db (CA-07): allowlist — a auditoria do grant/restore nunca carrega `tenant_id`, e-mail,
//                    token, path, segredo, ator ou id de permissão fora do snapshot do contrato.
//
// Vermelho-controle medido no diário ANTES do código (M-03/M-07): cada caso falha por exercitar o
// produto (motivo do restore caía fora da auditoria; a resposta do grant expunha a linha inteira).
// Nenhum `assert.fail` fixo.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import type { PrismaCoreSaasService } from "../src/modules/core-saas/services/prisma-core-saas.service.js";

import {
  cleanupIdentityFixture,
  closeServer,
  createEphemeralRole,
  getBaseUrl,
  jwtFixtureActor,
  type EphemeralRole,
} from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-TELAS-PERMISSAO-POR-USUARIO-a · Fatia a · banco real exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL, rode as migrações para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  // Chave de tela do catálogo da fatia — a concessão individual medida aqui é sobre o MESMO objeto
  // que a derivação (M-01) entrega como padrão para papéis modernos. UM A CHAVE DISTINTA POR TESTE:
  // a chave natural do grant é (tenant, usuário, permissão, efeito) nos testes, então reutilizar a
  // MESMA chave de tela faria todos os upserts colidirem na MESMA linha e a contagem de auditoria
  // acumular entre testes. Quatro chaves de tela reais e deriváveis, uma por grant medido.
  const KEYS = {
    upsert: "screen:registry.financialInstitutions",
    revoke: "screen:registry.parties",
    allowlist: "screen:registry.customers",
    route: "screen:operations.workOrderCreate",
  } as const;

  // Allowlist da RESPOSTA do grant (mapPermissionGrant): o contrato público do usuário, nada além.
  const GRANT_RESPONSE_ALLOWLIST = [
    "id", "userId", "permission", "effect", "startsAt", "expiresAt", "revokedAt",
    "reason", "createdAt", "updatedAt", "accessPolicy",
  ];
  // Allowlist do SNAPSHOT de auditoria (M-07, permissionGrantAuditSnapshot): string ou null nos
  // limites, chave da tela/ação, efeito e motivo — nunca identificador de infra, segredo ou path.
  const SNAPSHOT_ALLOWLIST = new Set([
    "userId", "permission", "effect", "startsAt", "expiresAt", "revoked", "reason", "accessPolicy",
  ]);
  // Chaves que a auditoria do grant/restore JAMAIS pode carregar (CA-07 é allowlist, não deny-list;
  // esta lista é só o controle negativo sobre a varredura recursiva).
  const FORBIDDEN_METADATA_KEYS = new Set([
    "tenant_id", "tenantId", "token", "accessToken", "refreshToken", "refresh_token",
    "password", "password_hash", "passwordHash", "secret", "path", "email",
    "actor_user_id", "created_by", "updated_by", "permission_id", "credential",
    "document", "slug",
  ]);

  function collectKeys(value: unknown, into: Set<string>): void {
    if (Array.isArray(value)) {
      for (const item of value) collectKeys(item, into);
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        into.add(key);
        collectKeys(child, into);
      }
    }
  }

  function assertNoForbiddenKeys(metadata: Record<string, unknown>): void {
    const keys = new Set<string>();
    collectKeys(metadata, keys);
    const leaks = [...keys].filter((key) => FORBIDDEN_METADATA_KEYS.has(key));
    assert.deepEqual(leaks, [], "a auditoria do grant/restore não vaza chave fora da allowlist");
  }

  type Harness = {
    readonly admin: PrismaClient;
    readonly role: EphemeralRole;
    readonly coreSaas: PrismaCoreSaasService;
    readonly tenantId: string;
    readonly otherTenantId: string;
    readonly userId: string;
    readonly actorId: string;
    readonly otherTenantUserId: string;
    readonly userEmail: string;
    readonly baseUrl: string;
    readonly server: Server;
    readonly headers: Record<string, string>;
    readonly grantIds: string[];
  };

  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> =>
    (harnessPromise ??= (async () => {
      const [
        { createPrismaClient },
        { default: express },
        { attachAuthenticatedActor, signAccessToken },
        { PrismaCoreSaasService },
        { PrismaCoreSaasStore },
        { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository },
        { createPersistentAuthorizationResolver, createPersistentRbacContextMiddleware },
        { tenantContextMiddleware },
        { createUsersRouter },
      ] = await Promise.all([
        import("../src/database/pg-connection.js"),
        import("express"),
        import("../src/modules/auth/index.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/core-saas/repositories/index.js"),
        import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
        import("../src/modules/core-saas/middleware/tenant-context.middleware.js"),
        import("../src/modules/core-saas/routes/users.routes.js"),
      ]);

      const admin = createPrismaClient(connectionString);
      const role = await createEphemeralRole(admin, connectionString);
      const client = role.client;

      const coreSaas = new PrismaCoreSaasService(
        new PrismaCoreSaasStore(
          client,
          new TenantRepository(client),
          new UserRepository(client),
          new RoleRepository(client),
          new UserRoleRepository(client),
          new AuditLogRepository(client),
        ),
        client,
      );

      // Fixture: organização + usuário ator/alvo com papel tenant_admin persistido (o RBAC persistente
      // lê `role_permissions` e concessões individuais pelo papel efêmero, nunca o catálogo em código).
      const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const slug = (tag: string): string => tag.toLowerCase().replace(/[^a-z0-9-]/g, "-");
      const tenant = await admin.tenant.create({
        data: { name: `Telas Perm A ${suffix}`, slug: `telas-perm-a-${slug(suffix)}` },
      });
      const user = await admin.user.create({
        data: {
          tenant_id: tenant.id,
          name: `Ator telas-perm ${suffix}`,
          email: `telas-perm-ator-${suffix}@example.test`,
          status: "active",
        },
      });
      const tenantAdminRole = await admin.role.create({
        data: { tenant_id: tenant.id, key: "tenant_admin", name: "Admin do tenant", scope: "tenant" },
      });
      await admin.userRoleAssignment.create({
        data: { tenant_id: tenant.id, user_id: user.id, role_id: tenantAdminRole.id },
      });

      // D-DONO-0101-GESTOR-DO-PATIO-PEDE: administrador concede a outra
      // pessoa, com gestão de usuários e direitos próprios persistidos.
      const writer = await admin.user.create({ data: {
        tenant_id: tenant.id, name: "Administrador que concede",
        email: `telas-perm-writer-${suffix}@example.test`, status: "active",
      } });
      await admin.userRoleAssignment.create({ data: {
        tenant_id: tenant.id, user_id: writer.id, role_id: tenantAdminRole.id,
      } });
      for (const key of ROLE_PERMISSIONS.tenant_admin) {
        const permission = await ensurePermission(admin, key);
        await admin.rolePermission.create({ data: { role_id: tenantAdminRole.id, permission_id: permission.id } });
      }
      for (const person of [writer, user]) await admin.userAccessScope.create({ data: {
        tenant_id: tenant.id, user_id: person.id, scope_type: "ORGANIZATION",
        created_by: writer.id, updated_by: writer.id,
      } });

      // Organização e usuário do OUTRO tenant — servem SÓ de oráculo/controle cross-tenant (404 uniforme).
      const otherTenant = await admin.tenant.create({
        data: { name: `Telas Perm B ${suffix}`, slug: `telas-perm-b-${slug(suffix)}` },
      });
      const otherUser = await admin.user.create({
        data: {
          tenant_id: otherTenant.id,
          name: `Alvo outro tenant ${suffix}`,
          email: `telas-perm-alvo-${suffix}@example.test`,
          status: "active",
        },
      });

      await ensurePermission(admin, KEYS.upsert);
      await ensurePermission(admin, KEYS.revoke);
      await ensurePermission(admin, KEYS.allowlist);
      await ensurePermission(admin, KEYS.route);

      const token = await signAccessToken({
        user_id: writer.id,
        tenant_id: tenant.id,
        email: writer.email,
        roles: ["tenant_admin"],
      });

      const app = express();
      app.use(express.json());
      // A MESMA cadeia do app real: ator do JWT → contexto de organização → RBAC persistente → rotas.
      app.use(
        "/api/v1/users",
        attachAuthenticatedActor(),
        tenantContextMiddleware,
        createPersistentRbacContextMiddleware({
          resolveAuthorization: createPersistentAuthorizationResolver(client),
        }),
        createUsersRouter(coreSaas),
      );
      const server = app.listen(0);

      return {
        admin,
        role,
        coreSaas,
        tenantId: tenant.id,
        otherTenantId: otherTenant.id,
        userId: user.id,
        actorId: writer.id,
        otherTenantUserId: otherUser.id,
        userEmail: user.email,
        baseUrl: await getBaseUrl(server),
        server,
        headers: { authorization: `Bearer ${token}` },
        grantIds: [],
      };
    })());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      await closeServer(h.server);
      // Concessões individuais têm FK RESTRICT para `users`: saem ANTES da limpeza da fixture.
      if (h.grantIds.length > 0) {
        await h.admin.userPermissionGrant.deleteMany({ where: { id: { in: [...h.grantIds] } } });
      }
      await cleanupIdentityFixture(h.admin, [h.tenantId, h.otherTenantId]);
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  const actorOf = (tenantId: string, userId: string) => ({
    tenantId,
    userId,
    authenticatedActor: jwtFixtureActor(tenantId, userId),
    roles: ["tenant_admin"] as const,
    permissions: [] as const,
    explicitPermissions: false,
  });

  async function upsertAllow(
    h: Harness,
    permission: string,
    reason: string,
  ): Promise<{ id: string; reason: string; permission: string; effect: string; revokedAt: Date | null }> {
    const grant = await h.coreSaas.upsertUserPermissionGrant(
      {
        tenantId: h.tenantId,
        userId: h.userId,
        permission,
        effect: "allow",
        accessMode: permission === KEYS.route ? "use" : "view",
        startsAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 3_600_000),
        reason,
      },
      actorOf(h.tenantId, h.actorId),
    );
    h.grantIds.push(grant.id);
    return grant;
  }

  async function requestDelete(
    h: Harness,
    path: string,
    body: unknown,
  ): Promise<{ status: number; text: string; body: { error?: { code?: string; reason?: string } } }> {
    const response = await fetch(`${h.baseUrl}${path}`, {
      method: "DELETE",
      headers: { "content-type": "application/json", ...h.headers },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: { error?: { code?: string; reason?: string } } = {};
    try {
      parsed = (text ? JSON.parse(text) : {}) as { error?: { code?: string; reason?: string } };
    } catch {
      parsed = {};
    }
    return { status: response.status, text, body: parsed };
  }

  // -----------------------------------------------------------------------------------------------
  // T-03-db (CA-03) · serviço — grant com motivo persiste e a resposta é a allowlist do contrato.
  // -----------------------------------------------------------------------------------------------
  test("T-03-db (CA-03) serviço: upsert de grant persiste o motivo e devolve só as chaves da allowlist", async () => {
    const h = await harness();

    const grant = await upsertAllow(h, KEYS.upsert, "Concessão de tela para demonstração do cliente.");

    assert.equal(grant.reason, "Concessão de tela para demonstração do cliente.");
    assert.equal(grant.permission, KEYS.upsert);
    assert.equal(grant.effect, "allow");
    assert.deepEqual(
      Object.keys(grant).sort(),
      [...GRANT_RESPONSE_ALLOWLIST].sort(),
      "a resposta do grant é a allowlist do contrato (nada de tenant/ator/linha crua)",
    );

    // A linha persistida guarda o motivo do grant (CA-03: motivo obrigatório também no upsert).
    const row = await h.admin.userPermissionGrant.findUnique({ where: { id: grant.id } });
    assert.ok(row);
    assert.equal(row.reason, "Concessão de tela para demonstração do cliente.");
  });

  // -----------------------------------------------------------------------------------------------
  // T-03-db (CA-03) · serviço — revoke com motivo grava restoreReason na auditoria e revoga o grant.
  // -----------------------------------------------------------------------------------------------
  test("T-03-db (CA-03) serviço: revoke com motivo grava restoreReason na auditoria e revoga o grant", async () => {
    const h = await harness();
    const grant = await upsertAllow(h, KEYS.revoke, "Acesso temporário para revisão.");

    await h.coreSaas.revokeUserPermissionGrant(
      grant.id,
      h.tenantId,
      actorOf(h.tenantId, h.actorId),
      "Restaurado: engano do operador ao conceder.",
      h.userId,
    );

    const row = await h.admin.userPermissionGrant.findUnique({ where: { id: grant.id } });
    assert.ok(row, "grant persiste (revoke é SOFT, não DELETE)");
    assert.ok(row.revoked_at, "o grant fica revogado (revoked_at não-nulo)");

    const audits = await h.admin.auditLog.findMany({
      where: { action: "user_permission_grant.revoked", entity_id: grant.id },
    });
    assert.equal(audits.length, 1, "exatamente um evento revoked");
    const metadata = audits[0]?.metadata as Record<string, unknown> | null;
    assert.ok(metadata, "o evento de revoke carrega metadata");
    assert.equal(metadata.restoreReason, "Restaurado: engano do operador ao conceder.");
  });

  // -----------------------------------------------------------------------------------------------
  // T-07-db (CA-07) — allowlist: a auditoria do grant/restore não vaza o que não está no contrato.
  // -----------------------------------------------------------------------------------------------
  test("T-07-db (CA-07) allowlist: auditoria do grant e do restore nunca carrega chave fora da allowlist", async () => {
    const h = await harness();
    const grant = await upsertAllow(h, KEYS.allowlist, "Concessão auditável para varredura de chaves.");

    await h.coreSaas.revokeUserPermissionGrant(
      grant.id,
      h.tenantId,
      actorOf(h.tenantId, h.actorId),
      "Restaurado para a varredura de allowlist.",
      h.userId,
    );

    const audits = await h.admin.auditLog.findMany({
      where: { entity_id: grant.id },
      orderBy: { created_at: "asc" },
    });
    assert.equal(audits.length, 2, "upserted + revoked");

    for (const audit of audits) {
      const metadata = audit.metadata as Record<string, unknown> | null;
      assert.ok(metadata, `o evento ${audit.action} carrega metadata`);
      assertNoForbiddenKeys(metadata);

      // A política é parte explícita do contrato, sem permitir campos extras.
      for (const snapshotKey of ["before", "after"] as const) {
        const policy = (metadata[snapshotKey] as { accessPolicy?: unknown } | null)?.accessPolicy;
        if (policy) assert.deepEqual(Object.keys(policy).sort(), ["allow", "deny", "mode"]);
      }

      // Os snapshots before/after são o snapshot de contrato (M-07), exatamente.
      for (const snapshotKey of ["before", "after"] as const) {
        const snapshot = metadata[snapshotKey];
        if (snapshot && typeof snapshot === "object") {
          const snapshotKeys = new Set(Object.keys(snapshot as Record<string, unknown>));
          for (const key of snapshotKeys) {
            assert.ok(SNAPSHOT_ALLOWLIST.has(key), `snapshot ${snapshotKey} expõe chave fora da allowlist: ${key}`);
          }
        }
      }
    }
  });

  // -----------------------------------------------------------------------------------------------
  // T-03-db (CA-03) — 404 uniforme: grant/usuário de outro tenant ≡ inexistente, nunca oráculo.
  // -----------------------------------------------------------------------------------------------
  test("T-03-db (CA-03) 404 uniforme: grant inexistente e ator/user de outro tenant não oraculam", async () => {
    const h = await harness();
    const crossTenantActor = actorOf(h.otherTenantId, h.otherTenantUserId);

    await assert.rejects(
      () => h.coreSaas.revokeUserPermissionGrant(randomUUID(), h.tenantId, actorOf(h.tenantId, h.actorId), "motivo", h.userId),
      (error: unknown) =>
        error instanceof Error &&
        "reason" in error && (error as { reason?: unknown }).reason === "grant_not_found",
      "grant inexistente responde 404 grant_not_found",
    );

    await assert.rejects(
      // Ator resolve o grant no próprio tenant do ator, mas o grant pertence a OUTRO tenant: 404 uniforme.
      () => h.coreSaas.revokeUserPermissionGrant(randomUUID(), h.tenantId, crossTenantActor, "motivo", h.otherTenantUserId),
      (error: unknown) =>
        error instanceof Error &&
        "reason" in error && (error as { reason?: unknown }).reason === "grant_not_found",
      "ator de outro tenant responde 404 grant_not_found (nunca oráculo cross-tenant)",
    );

    await assert.rejects(
      () => h.coreSaas.getUserForTenant(h.otherTenantUserId, h.tenantId),
      (error: unknown) =>
        error instanceof Error &&
        "reason" in error && (error as { reason?: unknown }).reason === "user_not_found",
      "usuário de outro tenant responde 404 user_not_found",
    );
  });

  // -----------------------------------------------------------------------------------------------
  // T-03-db (CA-03) · rota — DELETE exige motivo não branco; com motivo revoga (204) e audita o restore.
  // -----------------------------------------------------------------------------------------------
  test("T-03-db (CA-03) rota: DELETE sem motivo → 400 grant_reason_required; com motivo → 204 e grant revogado", async () => {
    const h = await harness();
    const grant = await upsertAllow(h, KEYS.route, "Concessão para o teste de rota do DELETE/restore.");
    const path = `/api/v1/users/${h.userId}/permission-grants/${grant.id}`;

    // Sem motivo (corpo vazio) → 400, e o grant NÃO é revogado.
    const semMotivo = await requestDelete(h, path, {});
    assert.equal(semMotivo.status, 400);
    assert.equal(semMotivo.body.error?.code, "BAD_REQUEST");
    assert.equal(semMotivo.body.error?.reason, "grant_reason_required");
    const stillActive = await h.admin.userPermissionGrant.findUnique({ where: { id: grant.id } });
    assert.ok(stillActive && stillActive.revoked_at === null, "a recusa por motivo não revoga o grant");

    // Com motivo não branco → 204, grant revogado e auditoria com restoreReason.
    const comMotivo = await requestDelete(h, path, { reason: "Restaurado pela rota de administração." });
    assert.equal(comMotivo.status, 204);
    assert.equal(comMotivo.text, "");

    const revokedRow = await h.admin.userPermissionGrant.findUnique({ where: { id: grant.id } });
    assert.ok(revokedRow && revokedRow.revoked_at, "a rota revoga o grant");

    const audits = await h.admin.auditLog.findMany({
      where: { action: "user_permission_grant.revoked", entity_id: grant.id },
    });
    assert.equal(audits.length, 1);
    const metadata = audits[0]?.metadata as Record<string, unknown> | null;
    assert.ok(metadata && metadata.restoreReason === "Restaurado pela rota de administração.");
  });
}