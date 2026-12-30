// B-GRV-USUARIO-ALVO-ESCOPO (M09-06) — interseção ator × alvo × organização × pátio nas rotas de escopo de
// usuário (GET/PUT /api/v1/users/:userId/access-scope), medida pela ROTA, sob o papel efêmero
// NOSUPERUSER NOBYPASSRLS, com o leitor canônico (filial legada + pátios derivados).
// Decisões do dono: P-SEG-ESCOPO-ESCRITA-RESTRITO ("só dentro do dele": quem é restrito não concede
// organização inteira nem mexe no próprio escopo), P-SEG-USUARIO-ALVO-LEITURA ("só quem cruza com ele",
// 404 na busca direta) e P-SEG-USUARIO-ALVO-ALCANCE (um predicado único).
// Vermelho-controle: na main, toda leitura/escrita de alvo do mesmo tenant devolve 200 (autopromoção inclusa).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;

if (!url) {
  test("B-GRV-USUARIO-ALVO-ESCOPO db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const admin: PrismaClient = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  const tenantIds: string[] = [];
  const roleIds: string[] = [];
  const suffix = randomUUID().slice(0, 8);

  type Seeded = {
    tenants: { X: string; Y: string; Z: string };
    yards: { XA: string; XB: string; YA: string; YB: string; ZA: string; ZB: string };
    branches: { XB1: string; XB2: string };
    team: string;
    authority: string;
    users: Record<string, { id: string; tenantId: string; headers: Record<string, string> }>;
  };
  let s: Seeded;

  async function clearOwn(): Promise<void> {
    if (tenantIds.length === 0) return;
    const where = { tenant_id: { in: [...tenantIds] } };
    await admin.userAccessScope.deleteMany({ where });
    await admin.auditLog.deleteMany({ where });
    await admin.userRoleAssignment.deleteMany({ where });
    if (roleIds.length > 0) await admin.rolePermission.deleteMany({ where: { role_id: { in: [...roleIds] } } });
    await admin.role.deleteMany({ where: { tenant_id: { in: [...tenantIds] } } });
    await admin.user.deleteMany({ where });
    await admin.yard.deleteMany({ where });
    await admin.branch.deleteMany({ where });
    await admin.team.deleteMany({ where });
    await admin.jurisdictionProfile.deleteMany({ where });
    await admin.tenant.deleteMany({ where: { id: { in: [...tenantIds] } } });
  }

  async function permissionId(key: string): Promise<string> {
    const row = await admin.permission.upsert({ where: { key }, update: {}, create: { key, description: `Permissao ${key}` } });
    return row.id;
  }

  before(async () => {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const manageId = await permissionId("users.manage");
    const readId = await permissionId("users.read");

    const tenantOf = async (letter: string) => {
      const tenant = await admin.tenant.create({ data: { name: `Organização Alvo ${letter} ${suffix}`, slug: `grv-alvo-${letter.toLowerCase()}-${suffix}` } });
      tenantIds.push(tenant.id);
      return tenant.id;
    };
    const X = await tenantOf("X");
    const Y = await tenantOf("Y");
    const Z = await tenantOf("Z");

    const branchOf = async (tenantId: string, code: string) =>
      (await admin.branch.create({ data: { tenant_id: tenantId, name: `Filial ${code}`, code: `${code}-${suffix}` } })).id;
    const yardOf = async (tenantId: string, name: string, branchId: string | null) =>
      (await admin.yard.create({ data: { tenant_id: tenantId, name: `Pátio ${name} ${suffix}`, address: `Rua ${name}`, address_city: "Cidade", address_state: "SP", branch_id: branchId ?? await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId) } })).id;

    const XB1 = await branchOf(X, "XB1");
    const XB2 = await branchOf(X, "XB2");
    const yards = {
      XA: await yardOf(X, "XA", XB1),
      XB: await yardOf(X, "XB", XB2),
      YA: await yardOf(Y, "YA", null),
      YB: await yardOf(Y, "YB", null),
      ZA: await yardOf(Z, "ZA", null),
      ZB: await yardOf(Z, "ZB", null),
    };
    const team = (await admin.team.create({ data: { tenant_id: X, name: `Equipe X ${suffix}` } })).id;
    const authority = (await admin.jurisdictionProfile.create({ data: {
      tenant_id: X, name: `Perfil X ${suffix}`, scope: "PUBLIC_AGREEMENT", owner_notif_days: 5,
      notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15,
      daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [],
    } })).id;

    // Papel do tenant com users.manage (o portão das duas rotas) e um papel sem a chave.
    const rolesByTenant = new Map<string, { manage: string; plain: string }>();
    for (const tenantId of [X, Y, Z]) {
      const manage = await admin.role.create({ data: { tenant_id: tenantId, key: "manager", name: "Gestor", scope: "tenant" } });
      const plain = await admin.role.create({ data: { tenant_id: tenantId, key: "operator", name: "Operador", scope: "tenant" } });
      roleIds.push(manage.id, plain.id);
      await admin.rolePermission.create({ data: { role_id: manage.id, permission_id: manageId } });
      await admin.rolePermission.create({ data: { role_id: manage.id, permission_id: readId } });
      rolesByTenant.set(tenantId, { manage: manage.id, plain: plain.id });
    }

    type Scope = { type: "ORGANIZATION" | "BRANCH" | "YARD" | "TEAM" | "AUTHORITY"; id?: string };
    const users: Seeded["users"] = {};
    const userOf = async (key: string, tenantId: string, opts: { manage?: boolean; scopes?: Scope[]; legacyBranch?: string } = {}) => {
      const user = await admin.user.create({ data: {
        tenant_id: tenantId, name: `Usuário ${key}`, email: `grv-alvo-${key.toLowerCase()}-${suffix}@example.invalid`, status: "active",
        ...(opts.legacyBranch ? { branch_id: opts.legacyBranch } : {}),
      } });
      const roles = rolesByTenant.get(tenantId)!;
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: opts.manage === false ? roles.plain : roles.manage } });
      for (const scope of opts.scopes ?? []) {
        await admin.userAccessScope.create({ data: {
          tenant_id: tenantId, user_id: user.id, scope_type: scope.type, created_by: user.id, updated_by: user.id,
          branch_id: scope.type === "BRANCH" ? scope.id! : null,
          yard_id: scope.type === "YARD" ? scope.id! : null,
          team_id: scope.type === "TEAM" ? scope.id! : null,
          jurisdiction_profile_id: scope.type === "AUTHORITY" ? scope.id! : null,
        } });
      }
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: [opts.manage === false ? "operator" : "manager"] });
      users[key] = { id: user.id, tenantId, headers: { authorization: `Bearer ${token}` } };
    };

    // Atores de X.
    await userOf("actorA", X, { scopes: [{ type: "YARD", id: yards.XA }, { type: "TEAM", id: team }, { type: "AUTHORITY", id: authority }] });
    await userOf("actorOrg", X, { scopes: [{ type: "ORGANIZATION" }] });
    await userOf("actorNoManage", X, { manage: false, scopes: [{ type: "YARD", id: yards.XA }] });
    // Alvos de X.
    await userOf("tDirect", X, { manage: false, scopes: [{ type: "YARD", id: yards.XA }] });
    await userOf("tGrant", X, { manage: false, scopes: [{ type: "YARD", id: yards.XA }] });
    await userOf("tGrantOrg", X, { manage: false, scopes: [{ type: "YARD", id: yards.XA }] });
    await userOf("tBranch", X, { manage: false, scopes: [{ type: "BRANCH", id: XB1 }] });
    await userOf("tLegacy", X, { manage: false, legacyBranch: XB1 });
    await userOf("tOnlyB", X, { manage: false, scopes: [{ type: "YARD", id: yards.XB }] });
    await userOf("tAB", X, { manage: false, scopes: [{ type: "YARD", id: yards.XA }, { type: "YARD", id: yards.XB }] });
    await userOf("tEmpty", X, { manage: false });
    await userOf("tTeamOnly", X, { manage: false, scopes: [{ type: "TEAM", id: team }] });
    await userOf("tAuthOnly", X, { manage: false, scopes: [{ type: "AUTHORITY", id: authority }] });
    await userOf("tOrg", X, { manage: false, scopes: [{ type: "ORGANIZATION" }] });
    // Usuários de Y e Z (outras organizações, dois pátios cada).
    await userOf("yUser", Y, { manage: false, scopes: [{ type: "YARD", id: yards.YA }] });
    await userOf("zUser", Z, { manage: false, scopes: [{ type: "YARD", id: yards.ZB }] });

    s = { tenants: { X, Y, Z }, yards, branches: { XB1, XB2 }, team, authority, users };

    role = await createEphemeralRole(admin, url);
    // O cliente global vira o papel efêmero ANTES de qualquer import que abra o Prisma da casa
    // (src/database/prisma.ts lê `globalThis.prisma`): store de escrita e leitor canônico rodam sob RLS sem bypass.
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const client = role.client;

    const [
      { default: express },
      { attachAuthenticatedActor },
      { PrismaCoreSaasService },
      { PrismaCoreSaasStore },
      { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository },
      { createPersistentAuthorizationResolver, createPersistentRbacContextMiddleware },
      { tenantContextMiddleware },
      { createUsersRouter },
    ] = await Promise.all([
      import("express"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
      import("../src/modules/core-saas/middleware/tenant-context.middleware.js"),
      import("../src/modules/core-saas/routes/users.routes.js"),
    ]);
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
    const app = express();
    app.use(express.json());
    app.use(
      "/api/v1/users",
      attachAuthenticatedActor(),
      tenantContextMiddleware,
      createPersistentRbacContextMiddleware({ resolveAuthorization: createPersistentAuthorizationResolver(client) }),
      createUsersRouter(coreSaas as never),
    );
    server = app.listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);
  });

  after(async () => {
    try {
      if (server) await closeServer(server);
      await clearOwn();
    } finally {
      try { if (role) await role.drop(); } finally { await admin.$disconnect(); }
    }
  });

  async function call(method: "GET" | "PUT" | "PATCH", path: string, actorKey: string, body?: unknown) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", ...s.users[actorKey]!.headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let json: { error?: { reason?: string }; data?: { scopes?: Array<{ scopeType: string; resourceId: string | null }> } } = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
    return { status: response.status, text, json };
  }

  const scopePath = (userId: string) => `/api/v1/users/${userId}/access-scope`;
  const idOf = (key: string) => s.users[key]!.id;

  async function scopeRows(userIds: readonly string[]) {
    const rows = await admin.userAccessScope.findMany({
      where: { user_id: { in: [...userIds] } },
      orderBy: [{ user_id: "asc" }, { scope_type: "asc" }, { id: "asc" }],
    });
    return rows.map((row) => ({ ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() }));
  }

  test("T-01 leitura canônica de escopo aplica 404 uniforme e controles positivos", async () => {
    const unknown = await call("GET", scopePath(randomUUID()), "actorA");
    assert.equal(unknown.status, 404, "UUID inexistente = 404");

    // Fora do cruzamento de pátio/filial: 404 byte a byte igual ao do UUID inexistente.
    for (const key of ["tOnlyB", "tEmpty", "tTeamOnly", "tAuthOnly"]) {
      const response = await call("GET", scopePath(idOf(key)), "actorA");
      assert.equal(response.status, 404, `${key}: fora do cruzamento → 404 (veio ${response.status})`);
      assert.equal(response.text, unknown.text, `${key}: corpo igual ao do UUID inexistente`);
    }

    // Controles positivos: próprio, pátio direto, filial persistida (pátio derivado), filial legada e alvo ORGANIZATION.
    for (const key of ["actorA", "tDirect", "tBranch", "tLegacy", "tOrg", "tAB"]) {
      const response = await call("GET", scopePath(idOf(key)), "actorA");
      assert.equal(response.status, 200, `${key}: com pátio/filial em comum → 200 (veio ${response.status})`);
    }

    // Ator ORGANIZATION lê qualquer alvo da organização, inclusive o vazio e o só-B.
    for (const key of ["tOnlyB", "tEmpty", "tTeamOnly", "tDirect"]) {
      assert.equal((await call("GET", scopePath(idOf(key)), "actorOrg")).status, 200, `${key}: ator ORGANIZATION → 200`);
    }
  });

  test("T-02 escrita distingue alvo invisível de alvo visível não gerenciável", async () => {
    const watched = [idOf("tOnlyB"), idOf("tEmpty"), idOf("tAB")];
    const before = await scopeRows(watched);
    const body = { scopes: [{ scope_type: "YARD", resource_id: s.yards.XA }] };

    const unknown = await call("PUT", scopePath(randomUUID()), "actorA", body);
    assert.equal(unknown.status, 404);
    for (const key of ["tOnlyB", "tEmpty"]) {
      const response = await call("PUT", scopePath(idOf(key)), "actorA", body);
      assert.equal(response.status, 404, `${key}: alvo invisível → 404 (veio ${response.status})`);
      assert.equal(response.text, unknown.text, `${key}: corpo igual ao do UUID inexistente`);
    }

    const visible = await call("PUT", scopePath(idOf("tAB")), "actorA", body);
    assert.equal(visible.status, 403, `A+B visível mas maior que o ator → 403 (veio ${visible.status})`);
    assert.equal(visible.json.error?.reason, "target_not_manageable");

    assert.deepEqual(await scopeRows(watched), before, "nenhuma escrita recusada alterou o banco");
  });

  test("T-03 permissão e alcance: restrito não amplia nem muda o próprio escopo; ORGANIZATION mantém controle positivo", async () => {
    // Permissão antes do alcance: sem users.manage → 403 nas duas rotas.
    assert.equal((await call("GET", scopePath(idOf("tDirect")), "actorNoManage")).status, 403);
    assert.equal((await call("PUT", scopePath(idOf("tDirect")), "actorNoManage", { scopes: [] })).status, 403);

    const watched = [idOf("actorA"), idOf("tGrant")];
    const before = await scopeRows(watched);

    // Autopromoção: o restrito não mexe no próprio escopo (nem para ORGANIZATION, nem para o mesmo conjunto).
    for (const scopes of [[{ scope_type: "ORGANIZATION" }], [{ scope_type: "YARD", resource_id: s.yards.XA }]]) {
      const self = await call("PUT", scopePath(idOf("actorA")), "actorA", { scopes });
      assert.equal(self.status, 403, `autoedição do restrito → 403 (veio ${self.status})`);
      assert.equal(self.json.error?.reason, "own_scope_forbidden");
    }

    // Concessão fora do alcance a alvo gerenciável: ORGANIZATION e pátio alheio → 403 scope_not_grantable.
    for (const scopes of [[{ scope_type: "ORGANIZATION" }], [{ scope_type: "YARD", resource_id: s.yards.XB }]]) {
      const grant = await call("PUT", scopePath(idOf("tGrant")), "actorA", { scopes });
      assert.equal(grant.status, 403, `concessão fora do alcance → 403 (veio ${grant.status})`);
      assert.equal(grant.json.error?.reason, "scope_not_grantable");
    }
    assert.deepEqual(await scopeRows(watched), before, "nenhuma escrita recusada alterou o banco (autopromoção negada)");

    // Controle positivo do restrito: dentro do alcance, sobre alvo gerenciável → 200.
    const inside = await call("PUT", scopePath(idOf("tGrant")), "actorA", { expected_scopes: [{ scope_type: "YARD", resource_id: s.yards.XA }], scopes: [{ scope_type: "YARD", resource_id: s.yards.XA }] });
    assert.equal(inside.status, 200);
    assert.deepEqual(inside.json.data?.scopes, [{ scopeType: "YARD", resourceId: s.yards.XA }]);

    // Controle positivo do ator ORGANIZATION: concede ORGANIZATION e edita o próprio escopo.
    const orgGrant = await call("PUT", scopePath(idOf("tGrantOrg")), "actorOrg", { expected_scopes: [{ scope_type: "YARD", resource_id: s.yards.XA }], scopes: [{ scope_type: "ORGANIZATION" }] });
    assert.equal(orgGrant.status, 200);
    assert.deepEqual(orgGrant.json.data?.scopes, [{ scopeType: "ORGANIZATION", resourceId: null }]);
    const orgSelf = await call("PUT", scopePath(idOf("actorOrg")), "actorOrg", { expected_scopes: [{ scope_type: "ORGANIZATION" }], scopes: [{ scope_type: "ORGANIZATION" }] });
    assert.equal(orgSelf.status, 200);
    // O próprio usuário (restrito) continua lendo o próprio escopo.
    assert.equal((await call("GET", scopePath(idOf("actorA")), "actorA")).status, 200);
  });

  test("T-04 papel efetivo e isolamento entre três organizações e dois pátios", async () => {
    const flags = await role!.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }], "conexão efetiva sem superuser e sem bypass");

    const watched = [idOf("tOnlyB"), idOf("yUser"), idOf("zUser")];
    const before = await scopeRows(watched);
    const zBefore = await admin.user.findUnique({ where: { id: idOf("zUser") } });
    const body = { scopes: [{ scope_type: "ORGANIZATION" }] };

    const unknown = await call("PUT", scopePath(randomUUID()), "actorA", body);
    assert.equal(unknown.status, 404);
    // X/A → X/B (mesma organização, outro pátio) e X/A → Y: 404 uniforme.
    for (const key of ["tOnlyB", "yUser"]) {
      const response = await call("PUT", scopePath(idOf(key)), "actorA", body);
      assert.equal(response.status, 404, `X/A → ${key} → 404 (veio ${response.status})`);
      assert.equal(response.text, unknown.text, `X/A → ${key}: corpo igual ao do UUID inexistente`);
    }
    // Ator ORGANIZATION de X → usuário de Y e de Z: 404 uniforme (o guard de existência barra antes do predicado).
    const unknownOrg = await call("PUT", scopePath(randomUUID()), "actorOrg", body);
    for (const key of ["yUser", "zUser"]) {
      const response = await call("PUT", scopePath(idOf(key)), "actorOrg", body);
      assert.equal(response.status, 404, `X/ORGANIZATION → ${key} → 404 (veio ${response.status})`);
      assert.equal(response.text, unknownOrg.text, `X/ORGANIZATION → ${key}: corpo igual ao do UUID inexistente`);
    }
    // PATCH X → Z continua recusado pela proteção já presente.
    const patch = await call("PATCH", `/api/v1/users/${idOf("zUser")}`, "actorA", { name: "Renomeado por outra organização" });
    assert.equal(patch.status, 404, `PATCH X → Z → 404 (veio ${patch.status})`);

    assert.deepEqual(await scopeRows(watched), before, "escopos de X/B, Y e Z intactos");
    assert.deepEqual(await admin.user.findUnique({ where: { id: idOf("zUser") } }), zBefore, "usuário de Z intacto");
  });
}
