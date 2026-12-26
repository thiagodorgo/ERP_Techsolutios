// B-GRAVE-HIERARQUIA-ACESSO · Fatia A — suíte PostgreSQL do reset de SENHA por administrador com a
// MESMA régua de hierarquia do reset do 2º fator (D-DONO-0712-2FA-HIERARQUIA-A, Q1 = A;
// D-DONO-0912-HIERARQUIA-3-SIM item 2: a régua vale no reset de senha, DIRETO e PELA FAMÍLIA).
// Vermelho-controle: medido no diário ANTES do código, na main `929363df2` (já com o #806). Cada caso
// falha por exercitar o produto — o reset de senha devolve 200 onde a régua exige 403 —, nunca por
// `assert.fail` fixo.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import {
  cleanupIdentityFixture,
  closeServer,
  createEphemeralRole,
  createOrgWithUser,
  getBaseUrl,
  type EphemeralRole,
} from "./helpers/auth-identity-fixture.js";
import { dropDisposableGlobalRoles, ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-GRAVE-HIERARQUIA-ACESSO · Fatia A · banco real exige DATABASE_URL e um PostgreSQL migrado e semeado", {
    skip: "Defina DATABASE_URL, rode as migrações e o seed para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const RESET_PATH = "/reset-password";
  const routeOf = (userId: string): string => `/api/v1/auth/users/${userId}${RESET_PATH}`;
  const GRANT_PATH = "/api/v1/users/access-grants";

  // Allowlist das chaves de metadata da auditoria do reset de SENHA: as padrão do gravador + as do
  // fluxo (`revoked_sessions`, `must_change_password`, `affected_patios` e, no pátio peer,
  // `origin_patio_name`). Nenhuma delas carrega segredo nem identificador de outro pátio.
  const AUDIT_METADATA_ALLOWLIST = new Set([
    "actorType", "actorEmail", "outcome", "severity", "correlationId", "requestId", "ipAddress",
    "userAgent", "resourceType", "resourceId", "revoked_sessions", "must_change_password",
    "affected_patios", "origin_patio_name",
  ]);

  type Responses = Array<{ status: number; text: string; headers: string }>;

  type Harness = {
    readonly admin: PrismaClient;
    readonly role: EphemeralRole;
    readonly tenantIds: string[];
    readonly createdGlobalRoleIds: string[];
    readonly groupIds: string[];
    readonly grantIds: string[];
    readonly baseUrl: string;
    readonly server: Server;
    readonly responses: Responses;
    readonly makeService: (budget?: Record<string, number>) => Promise<unknown>;
    readonly startApp: (service: unknown) => Promise<{ readonly baseUrl: string; readonly server: Server }>;
  };

  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> =>
    (harnessPromise ??= (async () => {
      const [
        { createPrismaClient },
        { default: express },
        { createAuthRouter, IdentityLinkService, getLocalAuthLoginService, verifyPassword, attachAuthenticatedActor },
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

      const makeService = async (budget?: Record<string, number>) =>
        new IdentityLinkService(
          client,
          async (input) => (await getLocalAuthLoginService()).authenticateLocalCredential(input),
          (tx) => new AuditLogRepository(tx),
          verifyPassword,
          budget ? { resetBudget: budget as never } : undefined,
        );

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

      const startApp = async (service: unknown) => {
        const app = express();

        app.use(express.json());
        app.use(
          "/api/v1/auth",
          createAuthRouter({
            getCoreSaasService: async () => coreSaas,
            getIdentityLinkService: async () => service as never,
            // O RBAC persistente da rota lê papéis, permissões e as concessões INDIVIDUAIS pelo papel
            // efêmero — nunca pelo catálogo em código.
            resolvePersistentAuthorization: createPersistentAuthorizationResolver(client),
          }),
        );
        // A rota do "dar acesso" (TA-06, contorno A-953-02) na MESMA cadeia do app real: ator do JWT,
        // contexto de organização e RBAC persistente pelo papel efêmero.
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

        return { baseUrl: await getBaseUrl(server), server };
      };

      const main = await startApp(await makeService());

      return {
        admin,
        role,
        tenantIds: [],
        createdGlobalRoleIds: [],
        groupIds: [],
        grantIds: [],
        baseUrl: main.baseUrl,
        server: main.server,
        responses: [],
        makeService,
        startApp,
      };
    })());

  after(async () => {
    if (!harnessPromise) {
      return;
    }

    const h = await harnessPromise;

    try {
      await closeServer(h.server);
      // As concessões individuais têm FK RESTRICT para `users`: saem ANTES da limpeza da fixture.
      if (h.grantIds.length > 0) {
        await h.admin.userPermissionGrant.deleteMany({ where: { id: { in: [...h.grantIds] } } });
      }
      // As linhas de alcance gravadas (B-USUARIOS-POR-PATIO F2) também referenciam `users`: saem antes.
      await h.admin.userAccessScope.deleteMany({ where: { tenant_id: { in: [...h.tenantIds] } } });
      if (h.groupIds.length > 0) {
        await h.admin.economicGroupMember.deleteMany({ where: { group_id: { in: [...h.groupIds] } } });
        await h.admin.economicGroup.deleteMany({ where: { id: { in: [...h.groupIds] } } });
      }
      await cleanupIdentityFixture(h.admin, h.tenantIds);
      // Papel de chave provisionada é catálogo compartilhado entre as suítes: fica (helpers/shared-global-roles.ts).
      await dropDisposableGlobalRoles(h.admin, h.createdGlobalRoleIds);
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  async function call(
    h: Harness,
    path: string,
    init: {
      method?: string;
      headers?: Record<string, string>;
      body?: unknown;
      baseUrl?: string;
      sendBody?: boolean;
    } = {},
  ) {
    const response = await fetch(`${init.baseUrl ?? h.baseUrl}${path}`, {
      method: init.method ?? "POST",
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
      ...(init.sendBody === false ? {} : { body: JSON.stringify(init.body ?? {}) }),
    });
    const text = await response.text();
    const headers = JSON.stringify([...response.headers.entries()]);
    let body: Record<string, any> = {};

    try {
      body = (text ? JSON.parse(text) : {}) as Record<string, any>;
    } catch {
      body = {};
    }

    // Guarda corpo e cabeçalhos para a varredura de não vazamento (TA-07, molde S1·g).
    if (path.includes(RESET_PATH)) {
      h.responses.push({ status: response.status, text, headers });
    }

    return { status: response.status, text, headers, body };
  }

  type Org = Awaited<ReturnType<typeof createOrgWithUser>> & { readonly name: string };

  async function newOrg(
    h: Harness,
    tag: string,
    email: string,
    password: string,
    options: { readonly roleKey?: string; readonly userStatus?: string } = {},
  ): Promise<Org> {
    const suffix = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const name = `Reset Senha Hier ${suffix}`;
    const org = await createOrgWithUser(h.admin, {
      name,
      slug: `hier-senha-${suffix.replace(/[^a-z0-9-]/g, "-")}`,
      email,
      password,
      ...(options.roleKey ? { roleKey: options.roleKey } : {}),
      ...(options.userStatus ? { userStatus: options.userStatus } : {}),
    });

    h.tenantIds.push(org.tenantId);

    return { ...org, name };
  }

  // Ator com papel PERSISTIDO (o RBAC persistente lê `role_permissions` e as concessões individuais da
  // tabela, nunca o catálogo em código). `grantedPermissions` cria a CONCESSÃO INDIVIDUAL — exatamente
  // o caminho da Q1 = A que a régua de hierarquia alcança.
  async function actorOf(h: Harness, org: Org, roleKey: string, grantedPermissions: readonly string[] = []) {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const role = await papelDoPatio(h, org.tenantId, roleKey);
    const user = await h.admin.user.create({
      data: {
        tenant_id: org.tenantId,
        name: `Ator ${roleKey}`,
        email: `ator-${roleKey}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`,
        status: "active",
      },
    });

    await h.admin.userRoleAssignment.create({ data: { tenant_id: org.tenantId, user_id: user.id, role_id: role.id } });

    for (const key of grantedPermissions) await concessaoNoPar(h, org.tenantId, user.id, key);
    await h.admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });

    const token = await signAccessToken({
      user_id: user.id,
      tenant_id: org.tenantId,
      email: user.email,
      roles: [roleKey],
    });

    return { userId: user.id, headers: { authorization: `Bearer ${token}` } };
  }

  // Ator de PLATAFORMA (TA-10): o papel de plataforma é o GLOBAL (tenant_id nulo, `scope: platform`),
  // atribuído ao par no pátio do teste; o claim carrega a chave e a concessão individual entrega o
  // `users.manage` que a rota exige.
  async function atorDePlataforma(h: Harness, org: Org) {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const { PLATFORM_ROLES } = await import("../src/modules/core-saas/permissions/catalog.js");
    const platformKey = PLATFORM_ROLES[0]!;
    const platform = await ensureSharedGlobalRole(h.admin, { key: platformKey, name: `Papel ${platformKey}`, scope: "platform" });
    const user = await h.admin.user.create({
      data: {
        tenant_id: org.tenantId,
        name: `Ator ${platformKey}`,
        email: `ator-plat-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`,
        status: "active",
      },
    });

    await h.admin.userRoleAssignment.create({ data: { tenant_id: org.tenantId, user_id: user.id, role_id: platform.id } });
    await h.admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    await concessaoNoPar(h, org.tenantId, user.id, "users.manage");

    const token = await signAccessToken({
      user_id: user.id,
      tenant_id: org.tenantId,
      email: user.email,
      roles: [platformKey],
    });

    return { userId: user.id, platformKey, headers: { authorization: `Bearer ${token}` } };
  }

  // Alvo com papel próprio: a régua de hierarquia lê o PODER do alvo nesta organização.
  async function targetOf(h: Harness, org: Org, roleKey: string, options: { readonly status?: string } = {}) {
    const role = await papelDoPatio(h, org.tenantId, roleKey);
    const user = await h.admin.user.create({
      data: {
        tenant_id: org.tenantId,
        name: `Alvo ${roleKey}`,
        email: `alvo-${roleKey}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`,
        status: options.status ?? "active",
      },
    });

    await h.admin.userRoleAssignment.create({ data: { tenant_id: org.tenantId, user_id: user.id, role_id: role.id } });

    return { userId: user.id, email: user.email };
  }

  const hashOf = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

  async function seedSession(h: Harness, tenantId: string, userId: string) {
    return h.admin.authSession.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        refresh_token_hash: hashOf(randomUUID()),
        expires_at: new Date(Date.now() + 600_000),
        second_factor_at: new Date(),
        second_factor_method: "totp",
      },
    });
  }

  type Snapshot = {
    readonly credential: {
      readonly hash: string;
      readonly algorithm: string;
      readonly mustChange: boolean;
      readonly updatedAt: string;
    } | null;
    readonly liveSessions: number;
    readonly resetAudits: number;
    readonly peerAudits: number;
    readonly links: number;
    readonly linkEvents: number;
  };

  // Fotografia completa do par (§7.1): é o "nada muda" de todas as recusas.
  async function snapshot(h: Harness, tenantId: string, userId: string): Promise<Snapshot> {
    const row = await h.admin.localAuthCredential.findFirst({
      where: { tenant_id: tenantId, user_id: userId },
      select: {
        password_hash: true,
        password_algorithm: true,
        must_change_password: true,
        password_updated_at: true,
      },
    });

    return {
      credential: row
        ? {
            hash: row.password_hash,
            algorithm: row.password_algorithm,
            mustChange: row.must_change_password,
            updatedAt: row.password_updated_at.toISOString(),
          }
        : null,
      liveSessions: await h.admin.authSession.count({
        where: { tenant_id: tenantId, user_id: userId, revoked_at: null },
      }),
      resetAudits: await h.admin.auditLog.count({
        where: { tenant_id: tenantId, action: "user.password_reset" },
      }),
      peerAudits: await h.admin.auditLog.count({
        where: { tenant_id: tenantId, action: "user.password_reset_by_group_patio" },
      }),
      links: await h.admin.authIdentityLink.count({ where: { tenant_id: tenantId, user_id: userId } }),
      linkEvents: await h.admin.authIdentityLinkEvent.count({ where: { tenant_id: tenantId, user_id: userId } }),
    };
  }

  function assertSameSnapshot(actual: Snapshot, expected: Snapshot, label: string): void {
    assert.deepEqual(actual, expected, `nada podia mudar na credencial/sessoes/auditoria (${label})`);
  }

  // Família: vínculos de identidade NÃO-religação + grupo econômico (molde `novaFamilia` da suíte do
  // 2º fator, que por sua vez vem de `tests/bapporg2s_familia-helper.ts`).
  async function novaFamilia(
    h: Harness,
    tag: string,
    pairs: number,
    options: { readonly inGroup?: readonly boolean[]; readonly roleKey?: string } = { roleKey: "support" },
  ) {
    const suffix = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const email = `famhier-${suffix}@example.test`;
    const password = "SenhaFamilia!123";
    const orgs: Org[] = [];

    for (let index = 0; index < pairs; index += 1) {
      const name = `Familia Senha ${String.fromCharCode(88 + index)} ${suffix}`;
      const base = await createOrgWithUser(h.admin, {
        name,
        slug: `famhier-${index}-${suffix}`,
        email,
        password,
        ...(options.roleKey ? { roleKey: options.roleKey } : {}),
      });

      h.tenantIds.push(base.tenantId);
      orgs.push({ ...base, name });
    }

    const identity = await h.admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO auth_identities (id, created_at) VALUES (gen_random_uuid(), now()) RETURNING id::text AS id
    `;
    const identityId = identity[0]!.id;

    for (const [index, org] of orgs.entries()) {
      const attachedVia = index === 0 ? "backfill" : "concessao";

      await h.admin.$executeRaw`
        INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
        VALUES (${identityId}::uuid, ${org.tenantId}::uuid, ${org.userId}::uuid, ${attachedVia})
      `;

      if (attachedVia === "concessao") {
        await h.admin.userCreationLog.create({
          data: {
            tenant_id: org.tenantId,
            user_id: org.userId,
            origin_tenant_id: orgs[0]!.tenantId,
            state: "concessao",
            email_key: hashOf(email.trim().toLowerCase()),
          },
        });
      }
    }

    const group = await h.admin.economicGroup.create({ data: { name: `Grupo Senha ${suffix}` } });

    h.groupIds.push(group.id);

    for (const [index, org] of orgs.entries()) {
      if (options.inGroup && options.inGroup[index] === false) {
        continue;
      }

      await h.admin.economicGroupMember.create({
        data: {
          tenant_id: org.tenantId,
          group_id: group.id,
          valid_from: new Date("2026-01-01T00:00:00Z"),
          valid_to: null,
        },
      });
    }

    return { email, password, identityId, groupId: group.id, orgs };
  }

  // Outras suítes `-db` criam a mesma chave do catálogo em paralelo na mesma base (a do job `backend`
  // só é migrada, sem seed): o `upsert` do Prisma lê e depois insere, e quem perde a corrida recebe
  // P2002. A linha já existe nesse caso; relê-la é o resultado que o `upsert` teria devolvido.
  async function permissaoDoCatalogo(h: Harness, key: string) {
    try {
      return await h.admin.permission.upsert({
        where: { key },
        update: {},
        create: { key, description: `Permissao ${key}` },
      });
    } catch (error) {
      if ((error as { code?: unknown }).code !== "P2002") throw error;
      return h.admin.permission.findUniqueOrThrow({ where: { key } });
    }
  }

  async function papelDoPatio(h: Harness, tenantId: string, key: string) {
    return (
      (await h.admin.role.findFirst({ where: { tenant_id: tenantId, key } })) ??
      (await h.admin.role.create({
        data: { tenant_id: tenantId, key, name: `Papel ${key}`, scope: "tenant" },
      }))
    );
  }

  // `role_permissions` no papel DAQUELE pátio. Papel criado em teste nasce sem nenhuma linha, então é
  // assim que (i) o alvo ganha poder "pelo perfil" — TA-04(c) — e (ii) o ator legado passa pelo gate
  // `users.manage` sem concessão individual, como exige o D3 — TA-13.
  async function permissaoNoPapel(
    h: Harness,
    tenantId: string,
    roleKey: string,
    permissionKey: string,
  ): Promise<void> {
    const role = await papelDoPatio(h, tenantId, roleKey);
    const permission = await permissaoDoCatalogo(h, permissionKey);

    await h.admin.rolePermission.upsert({
      where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
      update: {},
      create: { role_id: role.id, permission_id: permission.id },
    });
  }

  // Concessão INDIVIDUAL. `effect` e `revoked` decidem TA-04: a régua só lê `effect = "allow"` com
  // `revoked_at` nulo.
  async function concessaoNoPar(
    h: Harness,
    tenantId: string,
    userId: string,
    permissionKey: string,
    options: { readonly effect?: string; readonly revoked?: boolean } = {},
  ): Promise<void> {
    const permission = await permissaoDoCatalogo(h, permissionKey);
    const grant = await h.admin.userPermissionGrant.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        permission_id: permission.id,
        effect: options.effect ?? "allow",
        reason: "concessao-individual-do-teste",
        expires_at: new Date(Date.now() + 3_600_000),
        ...(options.revoked ? { revoked_at: new Date(Date.now() - 60_000) } : {}),
        created_by: userId,
        updated_by: userId,
      },
    });

    h.grantIds.push(grant.id);
  }

  // Mais um papel no MESMO par: a régua lê o MAIS ALTO, em qualquer ordem de inserção.
  async function acrescimoDePapel(h: Harness, tenantId: string, userId: string, roleKey: string): Promise<void> {
    const role = await papelDoPatio(h, tenantId, roleKey);

    await h.admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: role.id } });
  }

  // Ator com UM OU MAIS papéis persistidos; o token carrega as chaves dadas (os papéis do ator vêm do
  // claim — P-2FA-PAPEIS-DO-ATOR-PELO-CLAIM). `peloPerfil` cria `role_permissions` nos papéis do ator
  // naquele pátio (o caminho do D3); `concessoes` cria concessão individual (o caminho da Q1 = A).
  async function atorComPapeis(
    h: Harness,
    org: Org,
    roleKeys: readonly string[],
    options: { readonly peloPerfil?: readonly string[]; readonly concessoes?: readonly string[] } = {},
  ) {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const user = await h.admin.user.create({
      data: {
        tenant_id: org.tenantId,
        name: `Ator ${roleKeys.join("+")}`,
        email: `atorhier-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`,
        status: "active",
      },
    });

    for (const key of roleKeys) await acrescimoDePapel(h, org.tenantId, user.id, key);
    for (const key of options.peloPerfil ?? []) {
      for (const roleKey of roleKeys) await permissaoNoPapel(h, org.tenantId, roleKey, key);
    }
    for (const key of options.concessoes ?? []) await concessaoNoPar(h, org.tenantId, user.id, key);
    await h.admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });

    const token = await signAccessToken({
      user_id: user.id,
      tenant_id: org.tenantId,
      email: user.email,
      roles: [...roleKeys],
    });

    return { userId: user.id, headers: { authorization: `Bearer ${token}` } };
  }

  // Alvo com UM OU MAIS papéis, credencial viva e sessão viva: é o estado que a recusa tem de deixar
  // INTACTO e que o alcance tem de mudar.
  async function alvoArmado(h: Harness, org: Org, roleKeys: readonly string[], options: { readonly status?: string } = {}) {
    const user = await h.admin.user.create({
      data: {
        tenant_id: org.tenantId,
        name: `Alvo ${roleKeys.join("+")}`,
        email: `alvohier-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`,
        status: options.status ?? "active",
      },
    });

    for (const key of roleKeys) await acrescimoDePapel(h, org.tenantId, user.id, key);
    await seedSession(h, org.tenantId, user.id);

    return { userId: user.id, email: user.email };
  }

  async function pairRole(h: Harness, org: Org, roleKey: string): Promise<void> {
    const role = await papelDoPatio(h, org.tenantId, roleKey);
    const assignment = await h.admin.userRoleAssignment.findFirstOrThrow({
      where: { tenant_id: org.tenantId, user_id: org.userId },
    });

    await h.admin.userRoleAssignment.update({ where: { id: assignment.id }, data: { role_id: role.id } });
  }

  // Pátio Z sem usuário nem vínculo, com id ESCOLHIDO maior que o de referência: `resolveResetFamily`
  // percorre os pátios em ordem CRESCENTE de id e deixa o GUC no ÚLTIMO sondado. Com Z no fim, o GUC
  // residual nunca é o pátio do par (S-01 do replano do 2º fator).
  async function patioMaior(h: Harness, tag: string, referencia: string): Promise<string> {
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const id = `ffffffff-ffff-ffff-ffff-${randomUUID().replace(/-/g, "").slice(0, 12)}`;

    assert.ok(id > referencia, `o patio Z de ${tag} precisa ter id MAIOR que a referencia (${id} > ${referencia})`);

    const criado = await h.admin.tenant.create({
      data: { id, name: `Patio Z Senha ${tag} ${suffix}`, slug: `zhier-${tag}-${suffix}`.toLowerCase() },
    });

    assert.equal(criado.id, id, "o id escolhido foi gravado");
    h.tenantIds.push(criado.id);

    return criado.id;
  }

  // O par armado para a SENHA: sessão viva além da credencial da fixture.
  async function armarPar(h: Harness, org: Org): Promise<void> {
    await seedSession(h, org.tenantId, org.userId);
  }

  async function assertRecusaHierarquia(
    response: { readonly status: number; readonly text: string; readonly body: Record<string, any> },
    label: string,
  ): Promise<void> {
    assert.equal(response.status, 403, `${label}: esperava 403, veio ${response.status}: ${response.text}`);
    assert.equal(response.body.error.reason, "target_not_manageable", label);
    assert.equal(response.body.error.code, "FORBIDDEN", label);
    assert.equal(
      response.body.error.message,
      "This account cannot be managed by an organization administrator.",
      `${label}: a recusa reusa a mensagem fixa do reason`,
    );
    assert.equal(
      response.text.includes("temporary_password"),
      false,
      `${label}: a recusa NAO carrega senha provisoria (CA-A6)`,
    );
  }

  // Vínculos e eventos das organizações envolvidas, antes e depois.
  async function vinculos(h: Harness, tenantIds: readonly string[]) {
    return {
      links: await h.admin.authIdentityLink.count({ where: { tenant_id: { in: [...tenantIds] } } }),
      events: await h.admin.authIdentityLinkEvent.count({ where: { tenant_id: { in: [...tenantIds] } } }),
    };
  }

  // O "alcança" da senha: 200 com as contagens certas, a provisória gravada em CADA par (hash novo e
  // marca de troca ligada) e as sessões do alvo revogadas.
  async function assertAlcanceSenha(
    h: Harness,
    label: string,
    response: { readonly status: number; readonly text: string; readonly body: Record<string, any> },
    pares: ReadonlyArray<{ readonly tenantId: string; readonly userId: string; readonly hashAntes: string | null }>,
  ): Promise<void> {
    assert.equal(response.status, 200, `${label}: esperava 200, veio ${response.status}: ${response.text}`);
    assert.equal(response.body.data.affected_patios, pares.length, `${label}: affected_patios`);
    assert.equal(response.body.data.must_change_password, true, `${label}: marca de troca obrigatoria`);
    assert.equal(
      typeof response.body.data.temporary_password,
      "string",
      `${label}: a provisoria sai UMA vez, nesta resposta`,
    );
    assert.ok(response.body.data.temporary_password.length >= 8, `${label}: provisoria nao vazia`);

    const hashes = new Set<string>();

    for (const par of pares) {
      const credencial = await h.admin.localAuthCredential.findFirstOrThrow({
        where: { tenant_id: par.tenantId, user_id: par.userId },
        select: { password_hash: true, must_change_password: true },
      });

      assert.notEqual(credencial.password_hash, par.hashAntes, `${label}: a provisoria foi gravada no par`);
      assert.equal(credencial.must_change_password, true, `${label}: marca de troca ligada no par`);
      assert.equal(
        await h.admin.authSession.count({
          where: { tenant_id: par.tenantId, user_id: par.userId, revoked_at: null },
        }),
        0,
        `${label}: as sessoes do par caem`,
      );
      hashes.add(credencial.password_hash);
    }

    assert.equal(hashes.size, 1, `${label}: um hash so em todos os pares da familia`);
  }

  async function hashDaCredencial(h: Harness, tenantId: string, userId: string): Promise<string | null> {
    const row = await h.admin.localAuthCredential.findFirst({
      where: { tenant_id: tenantId, user_id: userId },
      select: { password_hash: true },
    });

    return row?.password_hash ?? null;
  }

  // Barreira determinística: espera a transação do papel efêmero ficar BLOQUEADA numa trava cujo texto
  // contenha `fragment`. Espera com teto e falha declarada — não é retry de asserção.
  async function waitForBlocked(h: Harness, fragment: string): Promise<void> {
    const deadline = Date.now() + 20_000;

    for (;;) {
      const rows = await h.admin.$queryRaw<Array<{ query: string }>>`
        SELECT query FROM pg_stat_activity
        WHERE usename = ${h.role.roleName} AND wait_event_type = 'Lock' AND state = 'active'
          AND query ILIKE ${`%${fragment}%`}
      `;

      if (rows.length >= 1) {
        return;
      }

      assert.ok(Date.now() < deadline, `o reset nao chegou a bloquear na trava (${fragment})`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  // Segura a linha da CREDENCIAL do par com FOR UPDATE (molde `cruzar` de
  // `tests/bapporg2s_senha-corrida-db.test.ts:51`): é nela que `writeTemporaryPassword` trava.
  async function holdCredentialLock(h: Harness, tenantId: string, userId: string) {
    let release!: () => void;
    let markReady!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const done = h.admin
      .$transaction(
        async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM local_auth_credentials
            WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid
            FOR UPDATE
          `;

          markReady();
          await gate;
        },
        { maxWait: 10_000, timeout: 60_000 },
      )
      .catch(() => undefined);

    await ready;

    return async () => {
      release();
      await done;
    };
  }
  // Papel GLOBAL (tenant_id nulo, `scope: platform`) somado ao par daquele pátio — molde do T-19 da
  // suíte do 2º fator. É o par com papel de plataforma que a família tem de recusar sempre.
  async function acrescimoDePapelDePlataforma(h: Harness, tenantId: string, userId: string): Promise<string> {
    const { PLATFORM_ROLES } = await import("../src/modules/core-saas/permissions/catalog.js");
    const platformKey = PLATFORM_ROLES[0]!;
    const platform = await ensureSharedGlobalRole(h.admin, { key: platformKey, name: `Papel ${platformKey}`, scope: "platform" });

    await h.admin.userRoleAssignment.create({
      data: { tenant_id: tenantId, user_id: userId, role_id: platform.id },
    });

    return platformKey;
  }

  // -----------------------------------------------------------------------------------------------
  // TA-01..TA-04 — a régua DIRETA no pátio do ator (E-850, Q1 = A, herdada do 2º fator sem tabela
  // própria). O ator chega ao gate `users.manage` pela CONCESSÃO INDIVIDUAL — o caminho que a régua
  // limita; o degrau do alvo é `resetTargetRank` (poder, não só nome).
  // -----------------------------------------------------------------------------------------------
  test("TA-01 senha regua direta: ator finance + concessao users.manage x alvo manager, finance e operator -> 403 target_not_manageable, banco intacto", async () => {
    const h = await harness();
    const casos: ReadonlyArray<readonly [string, string]> = [
      ["ta01a", "manager"],
      ["ta01b", "finance"],
      ["ta01c", "operator"],
    ];

    for (const [tag, papelAlvo] of casos) {
      const org = await newOrg(h, tag, `${tag}-${Date.now()}@example.test`, "SenhaAlvoTA01!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, [papelAlvo]);
      const actor = await actorOf(h, org, "finance", ["users.manage"]);
      const before = await snapshot(h, org.tenantId, alvo.userId);
      const beforeVinculos = await vinculos(h, [org.tenantId]);

      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, `TA-01(${tag}): finance x ${papelAlvo}`);
      assertSameSnapshot(await snapshot(h, org.tenantId, alvo.userId), before, `TA-01(${tag})`);
      assert.deepEqual(await vinculos(h, [org.tenantId]), beforeVinculos, `TA-01(${tag}): vinculos e eventos`);
    }
  });

  test("TA-02 senha controle menor: ator finance + concessao x alvo auditor -> 200, provisoria gravada, sessoes revogadas, auditoria na allowlist", async () => {
    const h = await harness();
    const org = await newOrg(h, "ta02", `ta02-${Date.now()}@example.test`, "SenhaAlvoTA02!", { roleKey: "viewer" });
    const alvo = await alvoArmado(h, org, ["auditor"]);
    const hashAntes = await hashDaCredencial(h, org.tenantId, alvo.userId);
    const actor = await actorOf(h, org, "finance", ["users.manage"]);

    const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

    await assertAlcanceSenha(h, "TA-02", response, [
      { tenantId: org.tenantId, userId: alvo.userId, hashAntes },
    ]);
    assert.equal(
      response.headers.toLowerCase().includes("no-store"),
      true,
      "TA-02: a provisoria sai com Cache-Control: no-store",
    );

    const audits = await h.admin.auditLog.findMany({
      where: { tenant_id: org.tenantId, action: "user.password_reset" },
      select: { metadata: true, entity: true, entity_id: true, actor_user_id: true },
    });

    assert.equal(audits.length, 1, "TA-02: uma linha de auditoria de sucesso");
    assert.equal(audits[0]!.entity_id, alvo.userId, "TA-02: a auditoria aponta o alvo");
    assert.equal(audits[0]!.actor_user_id, actor.userId, "TA-02: a auditoria aponta o ator");

    const metadata = (audits[0]!.metadata ?? {}) as Record<string, unknown>;

    for (const key of Object.keys(metadata)) {
      assert.equal(AUDIT_METADATA_ALLOWLIST.has(key), true, `TA-02: chave de metadata fora da allowlist: ${key}`);
    }
    assert.equal(
      JSON.stringify(metadata).includes(String(response.body.data.temporary_password)),
      false,
      "TA-02: a provisoria nunca entra na auditoria",
    );
    assert.equal(metadata.affected_patios, 1, "TA-02: um patio atingido");
  });

  test("TA-03 senha regra do poder catalogo: ator support + concessao x cada papel de organizacao que gerencia acesso -> 403 em todos, banco intacto", async () => {
    const h = await harness();
    const { ROLE_PERMISSIONS, TENANT_ASSIGNABLE_ROLES } = await import(
      "../src/modules/core-saas/permissions/catalog.js"
    );
    const servico = (await import("../src/modules/auth/services/identity-link.service.js")) as Partial<{
      ACCESS_MANAGEMENT_PERMISSIONS: readonly string[];
    }>;
    // A lista de permissões vem do produto; o fallback são as SEIS chaves do §4 item 2 da emenda
    // A-952-01, para o vermelho-controle não virar erro de import.
    const lista = new Set<string>(
      servico.ACCESS_MANAGEMENT_PERMISSIONS ?? [
        "users.manage",
        "roles.manage",
        "tenant.manage",
        "sessions:revoke",
        "authority_credentials:manage",
        "platform:users:create_admin",
      ],
    );
    // A lista de papéis é GERADA do catálogo (nunca escrita à mão): papel novo com poder entra sozinho.
    const comPoder = TENANT_ASSIGNABLE_ROLES.filter(
      (role) => role !== "tenant_admin" && ROLE_PERMISSIONS[role].some((permission) => lista.has(permission)),
    );

    for (const esperado of ["legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_manage_users"]) {
      assert.equal(comPoder.includes(esperado as never), true, `TA-03: a lista GERADA contem ${esperado}`);
    }

    for (const roleKey of comPoder) {
      const tag = `ta03-${roleKey.replace(/[^a-z0-9]/g, "").slice(0, 12)}`;
      const org = await newOrg(h, tag, `${tag}-${Date.now()}@example.test`, "SenhaAlvoTA03!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, [roleKey]);
      const actor = await actorOf(h, org, "support", ["users.manage"]);
      const before = await snapshot(h, org.tenantId, alvo.userId);

      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, `TA-03: support x ${roleKey}`);
      assertSameSnapshot(await snapshot(h, org.tenantId, alvo.userId), before, `TA-03: ${roleKey}`);
    }
  });

  test("TA-04 senha poder pelo banco: (a) concessao no alvo, (c) role_permissions do patio e (d) papel fora do catalogo -> 403; (b) concessao revogada -> 200", async () => {
    const h = await harness();

    // (a) alvo `inventory` (degrau 5, alcançável por `finance`) com concessão individual `users.manage`.
    {
      const org = await newOrg(h, "ta04a", `ta04a-${Date.now()}@example.test`, "SenhaAlvoTA04!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, ["inventory"]);

      await concessaoNoPar(h, org.tenantId, alvo.userId, "users.manage");

      const actor = await actorOf(h, org, "finance", ["users.manage"]);
      const before = await snapshot(h, org.tenantId, alvo.userId);
      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, "TA-04(a): concessao individual users.manage no alvo");
      assertSameSnapshot(await snapshot(h, org.tenantId, alvo.userId), before, "TA-04(a)");
    }

    // (b) a MESMA concessão, revogada: a régua só lê `effect = allow` com `revoked_at` nulo.
    {
      const org = await newOrg(h, "ta04b", `ta04b-${Date.now()}@example.test`, "SenhaAlvoTA04!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, ["inventory"]);

      await concessaoNoPar(h, org.tenantId, alvo.userId, "users.manage", { revoked: true });

      const actor = await actorOf(h, org, "finance", ["users.manage"]);
      const hashAntes = await hashDaCredencial(h, org.tenantId, alvo.userId);
      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      await assertAlcanceSenha(h, "TA-04(b): concessao revogada nao conta", response, [
        { tenantId: org.tenantId, userId: alvo.userId, hashAntes },
      ]);
    }

    // (c) alvo `inventory` cujo papel NAQUELE pátio carrega `users.manage` em `role_permissions`.
    {
      const org = await newOrg(h, "ta04c", `ta04c-${Date.now()}@example.test`, "SenhaAlvoTA04!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, ["inventory"]);

      await permissaoNoPapel(h, org.tenantId, "inventory", "users.manage");

      const actor = await actorOf(h, org, "finance", ["users.manage"]);
      const before = await snapshot(h, org.tenantId, alvo.userId);
      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, "TA-04(c): role_permissions do patio do alvo");
      assertSameSnapshot(await snapshot(h, org.tenantId, alvo.userId), before, "TA-04(c)");
    }

    // (d) alvo com papel FORA do catálogo: chave desconhecida vale degrau 0 no alvo (R1), fail-closed.
    {
      const org = await newOrg(h, "ta04d", `ta04d-${Date.now()}@example.test`, "SenhaAlvoTA04!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, ["papel_inventado_ta04d"]);
      const actor = await actorOf(h, org, "finance", ["users.manage"]);
      const before = await snapshot(h, org.tenantId, alvo.userId);
      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, "TA-04(d): papel fora do catalogo");
      assertSameSnapshot(await snapshot(h, org.tenantId, alvo.userId), before, "TA-04(d)");
    }
  });

  // -----------------------------------------------------------------------------------------------
  // TA-05..TA-11 — a régua PELA FAMÍLIA (VOLTA A-01 herdada): cada par é lido no pátio dele, antes de
  // qualquer escrita da volta, e um par que falha recusa o reset INTEIRO (a transação desfaz o gravado).
  // -----------------------------------------------------------------------------------------------
  test("TA-05 senha familia: ator finance + concessao em X, alvo auditor em X e manager em Y -> 403, X e Y intactos", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "ta05", 2, { roleKey: "auditor" });
    const [home, peer] = family.orgs as [Org, Org];

    await pairRole(h, peer, "manager");
    await patioMaior(h, "ta05", peer.tenantId);

    for (const org of [home, peer]) {
      await armarPar(h, org);
    }

    const actor = await actorOf(h, home, "finance", ["users.manage"]);
    const beforeHome = await snapshot(h, home.tenantId, home.userId);
    const beforePeer = await snapshot(h, peer.tenantId, peer.userId);
    const beforeVinculos = await vinculos(h, [home.tenantId, peer.tenantId]);

    const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

    await assertRecusaHierarquia(response, "TA-05: par manager em Y");
    assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "TA-05: patio do ator");
    assertSameSnapshot(await snapshot(h, peer.tenantId, peer.userId), beforePeer, "TA-05: patio irmao");
    assert.equal(
      await hashDaCredencial(h, peer.tenantId, peer.userId),
      beforePeer.credential?.hash ?? null,
      "TA-05: o hash de Y nao mudou",
    );
    assert.deepEqual(await vinculos(h, [home.tenantId, peer.tenantId]), beforeVinculos, "TA-05: vinculos e eventos");
  });

  test("TA-06 senha contorno par plantado: finance + concessao nao da acesso (403, nada gravado); gestor de unidade cria em X o par do tenant_admin de Y e pede o reset -> 403, a senha de Y nao muda e nenhuma sessao de Y cai", async () => {
    const h = await harness();
    const suffix = `ta06-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const emailVitima = `vitima-${suffix}@example.test`;

    // Y: o administrador do pátio irmão, com a credencial e uma sessão viva.
    const y = await newOrg(h, "ta06y", emailVitima, "SenhaVitimaTA06!", { roleKey: "tenant_admin" });
    // X: o pátio do atacante (o par dele nasce do "dar acesso", com papel fixo `field_technician`).
    const x = await newOrg(h, "ta06x", `atacante-${suffix}@example.test`, "SenhaAtacanteTA06!", { roleKey: "viewer" });
    const fieldTechnician = await ensureSharedGlobalRole(h.admin, { key: "field_technician", name: "Papel field_technician", scope: "tenant" });
    if (fieldTechnician.created) {
      h.createdGlobalRoleIds.push(fieldTechnician.id);
    }

    const identity = await h.admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO auth_identities (id, created_at) VALUES (gen_random_uuid(), now()) RETURNING id::text AS id
    `;
    const identityId = identity[0]!.id;

    await h.admin.$executeRaw`
      INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
      VALUES (${identityId}::uuid, ${y.tenantId}::uuid, ${y.userId}::uuid, 'backfill')
    `;

    const group = await h.admin.economicGroup.create({ data: { name: `Grupo TA06 ${suffix}` } });

    h.groupIds.push(group.id);

    for (const tenantId of [x.tenantId, y.tenantId]) {
      await h.admin.economicGroupMember.create({
        data: { tenant_id: tenantId, group_id: group.id, valid_from: new Date("2026-01-01T00:00:00Z"), valid_to: null },
      });
    }

    await armarPar(h, y);

    // B2-SOMA (D-DONO-2212-SO-ADMIN-E-GESTOR-CRIAM-USUARIO): `finance` com concessão nem chega a plantar o par.
    const semPosicao = await actorOf(h, x, "finance", ["users.manage"]);
    const fotoDosPatios = () =>
      Promise.all(
        [x.tenantId, y.tenantId].map(async (tenantId) => ({
          usuarios: await h.admin.user.findMany({ where: { tenant_id: tenantId }, select: { id: true, updated_at: true }, orderBy: { id: "asc" } }),
          papeis: await h.admin.userRoleAssignment.findMany({ where: { tenant_id: tenantId }, select: { id: true }, orderBy: { id: "asc" } }),
          credenciais: await h.admin.localAuthCredential.count({ where: { tenant_id: tenantId } }),
          vinculos: await h.admin.authIdentityLink.count({ where: { tenant_id: tenantId } }),
          criacoes: await h.admin.userCreationLog.count({ where: { tenant_id: tenantId } }),
          auditorias: await h.admin.auditLog.count({ where: { tenant_id: tenantId, action: { startsWith: "user." } } }),
        })),
      );
    const antesDaRecusa = await fotoDosPatios();
    const recusada = await call(h, GRANT_PATH, {
      headers: semPosicao.headers,
      body: { cpf: "10000000108", name: "Par recusado", email: emailVitima },
    });

    assert.equal(recusada.status, 403, `TA-06: finance com concessao nao da acesso: ${recusada.status}: ${recusada.text}`);
    assert.equal(recusada.body.error?.reason, "role_not_assignable", "TA-06: motivo da recusa do dar acesso");
    assert.deepEqual(await fotoDosPatios(), antesDaRecusa, "TA-06: recusa do dar acesso nao grava nada em X nem em Y");

    const actor = await actorOf(h, x, "legacy_unit_manager", ["users.manage"]);
    // B-USUARIOS-POR-PATIO F2 — a criação exige alcance; `actorOf` já o grava como empresa inteira.

    // O contorno A-953-02: pela rota do "dar acesso" o atacante planta em X o par da MESMA identidade
    // do administrador de Y. A montagem é a do teste C3 da sonda `j806-cl-953-sonda-db.test.ts`, que o
    // C2 do plano nomeia como modelo; aqui ela AFIRMA, e passa pela rota real (`users.routes.ts:86`).
    const concessao = await call(h, GRANT_PATH, {
      headers: actor.headers,
      body: { cpf: "10000000108", name: "Par plantado", email: emailVitima, scopes: [{ scope_type: "ORGANIZATION" }] },
    });

    assert.equal(concessao.status, 201, `TA-06: o dar acesso cria o par em X: ${concessao.status}: ${concessao.text}`);

    const parNovo = String(concessao.body.data.user.id);

    assert.notEqual(parNovo, actor.userId, "TA-06: o par plantado nao e o proprio ator");

    const beforeY = await snapshot(h, y.tenantId, y.userId);
    const beforeX = await snapshot(h, x.tenantId, parNovo);

    const response = await call(h, routeOf(parNovo), { headers: actor.headers, body: {} });

    await assertRecusaHierarquia(response, "TA-06: par plantado do tenant_admin de Y");
    assertSameSnapshot(await snapshot(h, y.tenantId, y.userId), beforeY, "TA-06: a senha e as sessoes de Y");
    assert.equal(
      await hashDaCredencial(h, y.tenantId, y.userId),
      beforeY.credential?.hash ?? null,
      "TA-06: a senha do administrador de Y NAO foi trocada",
    );
    assert.equal(
      await h.admin.authSession.count({ where: { tenant_id: y.tenantId, user_id: y.userId, revoked_at: null } }),
      1,
      "TA-06: nenhuma sessao de Y caiu",
    );
    assert.equal(response.text.includes(y.tenantId), false, "TA-06: a recusa nao revela o id de Y");
    assert.equal(response.text.includes(y.name), false, "TA-06: a recusa nao revela o nome de Y");
    // O par plantado em X tambem nao recebe provisoria: a recusa e atomica.
    assertSameSnapshot(await snapshot(h, x.tenantId, parNovo), beforeX, "TA-06: o par plantado em X");
  });

  test("TA-07 senha tres patios: support em X, viewer em Y (permitido) e manager em W (maior) -> 403, nada muda nos tres e o corpo nao traz provisoria nem id/nome de Y e W", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "ta07", 3, { roleKey: "support" });
    const [x, y, w] = family.orgs as [Org, Org, Org];

    await pairRole(h, y, "viewer");
    await pairRole(h, w, "manager");
    await patioMaior(h, "ta07", w.tenantId);

    for (const org of [x, y, w]) {
      await armarPar(h, org);
    }

    const actor = await actorOf(h, x, "finance", ["users.manage"]);
    const beforeX = await snapshot(h, x.tenantId, x.userId);
    const beforeY = await snapshot(h, y.tenantId, y.userId);
    const beforeW = await snapshot(h, w.tenantId, w.userId);
    const beforeVinculos = await vinculos(h, [x.tenantId, y.tenantId, w.tenantId]);

    const response = await call(h, routeOf(x.userId), { headers: actor.headers, body: {} });

    await assertRecusaHierarquia(response, "TA-07: par manager em W");
    assertSameSnapshot(await snapshot(h, x.tenantId, x.userId), beforeX, "TA-07: patio do ator");
    assertSameSnapshot(await snapshot(h, y.tenantId, y.userId), beforeY, "TA-07: par permitido de Y");
    assertSameSnapshot(await snapshot(h, w.tenantId, w.userId), beforeW, "TA-07: par maior de W");
    assert.deepEqual(
      await vinculos(h, [x.tenantId, y.tenantId, w.tenantId]),
      beforeVinculos,
      "TA-07: vinculos e eventos nos tres patios",
    );
    for (const [rotulo, org] of [["Y", y], ["W", w]] as const) {
      assert.equal(response.text.includes(org.tenantId), false, `TA-07: o corpo nao traz o id de ${rotulo}`);
      assert.equal(response.text.includes(org.name), false, `TA-07: o corpo nao traz o nome de ${rotulo}`);
      assert.equal(response.headers.includes(org.tenantId), false, `TA-07: o cabecalho nao traz o id de ${rotulo}`);
    }
    assert.equal(response.body.data, undefined, "TA-07: a recusa nao tem corpo de sucesso");
  });

  test("TA-08 senha par inativo: par INATIVO manager em Y -> 403, nada muda nos dois patios", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "ta08", 2, { roleKey: "auditor" });
    const [home, peer] = family.orgs as [Org, Org];

    await pairRole(h, peer, "manager");
    await patioMaior(h, "ta08", peer.tenantId);
    // Conta INATIVA também passa pela régua: pode ser reativada, e o reset troca a senha dela.
    await h.admin.user.update({ where: { id: peer.userId }, data: { status: "inactive" } });

    for (const org of [home, peer]) {
      await armarPar(h, org);
    }

    const actor = await actorOf(h, home, "finance", ["users.manage"]);
    const beforeHome = await snapshot(h, home.tenantId, home.userId);
    const beforePeer = await snapshot(h, peer.tenantId, peer.userId);

    const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

    await assertRecusaHierarquia(response, "TA-08: par inativo manager em Y");
    assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "TA-08: patio do ator");
    assertSameSnapshot(await snapshot(h, peer.tenantId, peer.userId), beforePeer, "TA-08: patio irmao");
  });

  test("TA-09 senha ator administrador: (a) x outro tenant_admin de X e (b) x par manager em Y -> 200; (c) x par tenant_admin em Y -> 403 intacto", async () => {
    const h = await harness();

    // (a) exceção no próprio pátio (Q1 = A): `tenant_admin` de X redefine qualquer alvo sem papel de
    // plataforma, inclusive outro `tenant_admin` de X.
    {
      const org = await newOrg(h, "ta09a", `ta09a-${Date.now()}@example.test`, "SenhaAlvoTA09!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, ["tenant_admin"]);
      const actor = await actorOf(h, org, "tenant_admin", ["users.manage"]);
      const hashAntes = await hashDaCredencial(h, org.tenantId, alvo.userId);

      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      await assertAlcanceSenha(h, "TA-09(a): tenant_admin x tenant_admin no proprio patio", response, [
        { tenantId: org.tenantId, userId: alvo.userId, hashAntes },
      ]);
    }

    // (b) nos irmãos o `tenant_admin` de X alcança quem está abaixo do degrau 0.
    {
      const family = await novaFamilia(h, "ta09b", 2, { roleKey: "support" });
      const [home, peer] = family.orgs as [Org, Org];

      await pairRole(h, peer, "manager");
      await patioMaior(h, "ta09b", peer.tenantId);

      for (const org of [home, peer]) {
        await armarPar(h, org);
      }

      const actor = await actorOf(h, home, "tenant_admin", ["users.manage"]);
      const hashHome = await hashDaCredencial(h, home.tenantId, home.userId);
      const hashPeer = await hashDaCredencial(h, peer.tenantId, peer.userId);

      const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

      await assertAlcanceSenha(h, "TA-09(b): tenant_admin de X alcanca o menor no irmao", response, [
        { tenantId: home.tenantId, userId: home.userId, hashAntes: hashHome },
        { tenantId: peer.tenantId, userId: peer.userId, hashAntes: hashPeer },
      ]);
    }

    // (c) SEM exceção nos irmãos: a autoridade do `tenant_admin` vem do pátio dele, então ele compara
    // como degrau 0 e o par `tenant_admin` de Y empata -> recusa (leitura declarada do §4.4/§4.2).
    {
      const family = await novaFamilia(h, "ta09c", 2, { roleKey: "support" });
      const [home, peer] = family.orgs as [Org, Org];

      await pairRole(h, peer, "tenant_admin");
      await patioMaior(h, "ta09c", peer.tenantId);

      for (const org of [home, peer]) {
        await armarPar(h, org);
      }

      const actor = await actorOf(h, home, "tenant_admin", ["users.manage"]);
      const beforeHome = await snapshot(h, home.tenantId, home.userId);
      const beforePeer = await snapshot(h, peer.tenantId, peer.userId);

      const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, "TA-09(c): tenant_admin de X x tenant_admin de Y");
      assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "TA-09(c): patio do ator");
      assertSameSnapshot(await snapshot(h, peer.tenantId, peer.userId), beforePeer, "TA-09(c): patio irmao");
    }
  });

  test("TA-10 senha ator de plataforma: x par tenant_admin em Y -> 200; x par com papel de plataforma em Y -> 403 intacto", async () => {
    const h = await harness();

    // Plataforma passa pela régua (paridade com o passo 4b do 2º fator).
    {
      const family = await novaFamilia(h, "ta10a", 2, { roleKey: "support" });
      const [home, peer] = family.orgs as [Org, Org];

      await pairRole(h, peer, "tenant_admin");
      await patioMaior(h, "ta10a", peer.tenantId);

      for (const org of [home, peer]) {
        await armarPar(h, org);
      }

      const actor = await atorDePlataforma(h, home);
      const hashHome = await hashDaCredencial(h, home.tenantId, home.userId);
      const hashPeer = await hashDaCredencial(h, peer.tenantId, peer.userId);

      const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

      await assertAlcanceSenha(h, "TA-10(a): plataforma alcanca o tenant_admin do irmao", response, [
        { tenantId: home.tenantId, userId: home.userId, hashAntes: hashHome },
        { tenantId: peer.tenantId, userId: peer.userId, hashAntes: hashPeer },
      ]);
    }

    // Par com papel de PLATAFORMA recusa sempre, inclusive para ator de plataforma.
    {
      const family = await novaFamilia(h, "ta10b", 2, { roleKey: "support" });
      const [home, peer] = family.orgs as [Org, Org];

      const platformKey = await acrescimoDePapelDePlataforma(h, peer.tenantId, peer.userId);

      await patioMaior(h, "ta10b", peer.tenantId);

      for (const org of [home, peer]) {
        await armarPar(h, org);
      }

      const actor = await atorDePlataforma(h, home);
      const beforeHome = await snapshot(h, home.tenantId, home.userId);
      const beforePeer = await snapshot(h, peer.tenantId, peer.userId);

      const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, `TA-10(b): par com papel de plataforma (${platformKey}) em Y`);
      assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "TA-10(b): patio do ator");
      assertSameSnapshot(await snapshot(h, peer.tenantId, peer.userId), beforePeer, "TA-10(b): patio irmao");
    }
  });

  test("TA-11 senha descoberta tardia: par manager em W entra entre as voltas -> 403 e a transacao desfaz a provisoria ja escrita em X e Y", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "ta11", 2, { roleKey: "support" });
    const [home, peer] = family.orgs as [Org, Org];

    // A família COMEÇA só com pares permitidos: `viewer` em Y passa pela régua do ator `finance`.
    await pairRole(h, peer, "viewer");
    await patioMaior(h, "ta11", peer.tenantId);

    for (const org of [home, peer]) {
      await armarPar(h, org);
    }

    // Orçamento folgado: quem decide aqui é a barreira, não o prazo (molde do T-21 do 2º fator).
    const service = await h.makeService({
      maxWait: 5_000,
      timeout: 30_000,
      lockTimeoutMs: 25_000,
      statementTimeoutMs: 25_000,
    });
    const app = await h.startApp(service);
    const unlock = await holdCredentialLock(h, peer.tenantId, peer.userId);
    let released = false;
    const release = async () => {
      if (released) {
        return;
      }

      released = true;
      await unlock();
    };

    try {
      const actor = await actorOf(h, home, "finance", ["users.manage"]);
      const beforeHome = await snapshot(h, home.tenantId, home.userId);
      const beforePeer = await snapshot(h, peer.tenantId, peer.userId);
      const resetando = call(h, routeOf(home.userId), { headers: actor.headers, body: {}, baseUrl: app.baseUrl });

      await waitForBlocked(h, "local_auth_credentials");

      // ENTRE as voltas entra um vínculo do MESMO grupo em W, com papel MAIOR, para a mesma identidade.
      const tarde = await newOrg(h, "ta11-tardia", family.email, family.password, { roleKey: "manager" });

      await h.admin.$executeRaw`
        INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
        VALUES (${family.identityId}::uuid, ${tarde.tenantId}::uuid, ${tarde.userId}::uuid, 'concessao')
      `;
      await h.admin.economicGroupMember.create({
        data: {
          tenant_id: tarde.tenantId,
          group_id: family.groupId,
          valid_from: new Date("2026-01-01T00:00:00Z"),
          valid_to: null,
        },
      });
      await armarPar(h, tarde);

      const beforeTarde = await snapshot(h, tarde.tenantId, tarde.userId);

      await release();

      const response = await resetando;

      await assertRecusaHierarquia(response, "TA-11: descoberta tardia, par manager em W");
      assertSameSnapshot(
        await snapshot(h, home.tenantId, home.userId),
        beforeHome,
        "TA-11: a provisoria ja escrita em X foi desfeita",
      );
      assertSameSnapshot(
        await snapshot(h, peer.tenantId, peer.userId),
        beforePeer,
        "TA-11: o par permitido da 1a volta foi desfeito",
      );
      assertSameSnapshot(await snapshot(h, tarde.tenantId, tarde.userId), beforeTarde, "TA-11: o par descoberto na 2a volta");
    } finally {
      await release();
      await closeServer(app.server);
    }
  });

  test("TA-12 senha recusa sem auditoria de sucesso: nenhuma linha user.password_reset nem user.password_reset_by_group_patio nasce em nenhum patio", async () => {
    const h = await harness();

    const contarAuditoria = async (tenantIds: readonly string[]) => ({
      reset: await h.admin.auditLog.count({
        where: { tenant_id: { in: [...tenantIds] }, action: "user.password_reset" },
      }),
      peer: await h.admin.auditLog.count({
        where: { tenant_id: { in: [...tenantIds] }, action: "user.password_reset_by_group_patio" },
      }),
    });

    // Cenário 1 — o direto de TA-01.
    {
      const org = await newOrg(h, "ta12a", `ta12a-${Date.now()}@example.test`, "SenhaAlvoTA12!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, ["manager"]);
      const actor = await actorOf(h, org, "finance", ["users.manage"]);
      const antes = await contarAuditoria([org.tenantId]);

      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, "TA-12(1): recusa direta");
      assert.deepEqual(await contarAuditoria([org.tenantId]), antes, "TA-12(1): zero linha de auditoria nova");
      assert.equal(antes.reset, 0, "TA-12(1): o pátio não tinha auditoria de reset antes");
    }

    // Cenário 2 — a família de TA-05.
    {
      const family = await novaFamilia(h, "ta12b", 2, { roleKey: "auditor" });
      const [home, peer] = family.orgs as [Org, Org];

      await pairRole(h, peer, "manager");
      await patioMaior(h, "ta12b", peer.tenantId);

      for (const org of [home, peer]) {
        await armarPar(h, org);
      }

      const actor = await actorOf(h, home, "finance", ["users.manage"]);
      const antes = await contarAuditoria([home.tenantId, peer.tenantId]);

      const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, "TA-12(2): recusa na familia");
      assert.deepEqual(
        await contarAuditoria([home.tenantId, peer.tenantId]),
        antes,
        "TA-12(2): zero linha nova nos dois patios",
      );
    }

    // Cenário 3 — os três pátios de TA-07.
    {
      const family = await novaFamilia(h, "ta12c", 3, { roleKey: "support" });
      const [x, y, w] = family.orgs as [Org, Org, Org];

      await pairRole(h, y, "viewer");
      await pairRole(h, w, "manager");
      await patioMaior(h, "ta12c", w.tenantId);

      for (const org of [x, y, w]) {
        await armarPar(h, org);
      }

      const actor = await actorOf(h, x, "finance", ["users.manage"]);
      const antes = await contarAuditoria([x.tenantId, y.tenantId, w.tenantId]);

      const response = await call(h, routeOf(x.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, "TA-12(3): recusa nos tres patios");
      assert.deepEqual(
        await contarAuditoria([x.tenantId, y.tenantId, w.tenantId]),
        antes,
        "TA-12(3): zero linha nova nos tres patios",
      );
    }
  });
  // -----------------------------------------------------------------------------------------------
  // TA-13 (K3 do replano, CA-A9) — o degrau do ATOR que a senha herda é o MESMO do 2º fator:
  // `legacy_unit_manager` / `legacy_unit_authority_manager` valem degrau 1 como ator
  // (`LEGACY_ACTOR_ROLES_WITH_REACH`); todo OUTRO papel legado segue sem alcance (degrau 11). D3: o
  // gestor passa pelo gate `users.manage` PELO PERFIL, sem concessão individual.
  // -----------------------------------------------------------------------------------------------
  test("TA-13 senha ator gestor de unidade: (a) alcanca legacy_yard_operator; (b)..(d) e (f) 403; (e) familia com autoridade em Y 403", async () => {
    const h = await harness();

    // (a) CONTROLE do degrau 1 herdado: gestor de unidade × `legacy_yard_operator` (degrau 5) → 200.
    // É o caso que a MA-08 (apagar `legacy_unit_manager` de `LEGACY_ACTOR_ROLES_WITH_REACH`) mata.
    {
      const org = await newOrg(h, "ta13a", `ta13a-${Date.now()}@example.test`, "SenhaAlvoTA13!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, ["legacy_yard_operator"]);
      const actor = await atorComPapeis(h, org, ["legacy_unit_manager"], { peloPerfil: ["users.manage"] });
      const hashAntes = await hashDaCredencial(h, org.tenantId, alvo.userId);

      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      await assertAlcanceSenha(h, "TA-13(a): gestor de unidade alcanca legacy_yard_operator", response, [
        { tenantId: org.tenantId, userId: alvo.userId, hashAntes },
      ]);
    }

    // (b) degrau IGUAL, (c) outro gestor (poder pelo catálogo), (d) concessão individual no alvo.
    const diretos: ReadonlyArray<readonly [string, readonly string[], string, boolean]> = [
      ["ta13b", ["manager"], "(b) manager, degrau igual", false],
      ["ta13c", ["legacy_unit_manager"], "(c) outro gestor de unidade", false],
      ["ta13d", ["legacy_yard_operator"], "(d) legacy_yard_operator com concessao users.manage", true],
    ];

    for (const [tag, papeis, rotulo, comConcessao] of diretos) {
      const org = await newOrg(h, tag, `${tag}-${Date.now()}@example.test`, "SenhaAlvoTA13!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, papeis);

      if (comConcessao) await concessaoNoPar(h, org.tenantId, alvo.userId, "users.manage");

      const actor = await atorComPapeis(h, org, ["legacy_unit_manager"], { peloPerfil: ["users.manage"] });
      const before = await snapshot(h, org.tenantId, alvo.userId);

      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, `TA-13${rotulo}`);
      assertSameSnapshot(await snapshot(h, org.tenantId, alvo.userId), before, `TA-13${rotulo}`);
    }

    // (e) família: gestor em X, alvo `legacy_yard_operator` em X cujo par é Gestor de unidade
    // autoridade em Y (degrau 1 no pátio irmão, e poder de gestão de acesso pelo catálogo).
    {
      const family = await novaFamilia(h, "ta13e", 2, { roleKey: "legacy_yard_operator" });
      const [home, peer] = family.orgs as [Org, Org];

      await pairRole(h, peer, "legacy_unit_authority_manager");
      await patioMaior(h, "ta13e", peer.tenantId);

      for (const org of [home, peer]) {
        await armarPar(h, org);
      }

      const actor = await atorComPapeis(h, home, ["legacy_unit_manager"], { peloPerfil: ["users.manage"] });
      const beforeHome = await snapshot(h, home.tenantId, home.userId);
      const beforePeer = await snapshot(h, peer.tenantId, peer.userId);
      const beforeVinculos = await vinculos(h, [home.tenantId, peer.tenantId]);

      const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, "TA-13(e): par autoridade de unidade em Y");
      assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "TA-13(e): patio do ator");
      assertSameSnapshot(await snapshot(h, peer.tenantId, peer.userId), beforePeer, "TA-13(e): patio irmao");
      assert.deepEqual(
        await vinculos(h, [home.tenantId, peer.tenantId]),
        beforeVinculos,
        "TA-13(e): vinculos e eventos intactos",
      );
    }

    // (f) ator TROCADO: legado sem alcance (`legacy_yard_supervisor` + o complemento "Gestão de
    // usuários") não redefine a senha de ninguém, nem de quem está abaixo na tabela.
    {
      const org = await newOrg(h, "ta13f", `ta13f-${Date.now()}@example.test`, "SenhaAlvoTA13!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, ["legacy_yard_operator"]);
      const actor = await atorComPapeis(h, org, ["legacy_yard_supervisor", "legacy_complement_manage_users"], {
        peloPerfil: ["users.manage"],
      });
      const before = await snapshot(h, org.tenantId, alvo.userId);

      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, "TA-13(f): supervisor de patio + Gestao de usuarios nao alcancam");
      assertSameSnapshot(await snapshot(h, org.tenantId, alvo.userId), before, "TA-13(f)");
    }
  });

  // D-DONO-2212-RODADA-15 item 2 (B-HIER-SUPERIOR) — o gestor de unidade com outro perfil somado redefine a senha de quem
  // está abaixo dele; quem não é gestor de unidade segue sem alcance.
  test("TA-14 senha com perfil legado somado: o gestor de unidade alcanca quem esta abaixo; os demais, 403 e alvo intacto", async () => {
    const h = await harness();

    // `peloPerfil` grava `users.manage` em TODO perfil de quem age, naquele pátio: o alvo usa outro perfil, senão ele
    // também passaria a cuidar de acessos e valeria como administrador.
    for (const [tag, papeis, papelAlvo] of [
      ["ta14a", ["legacy_unit_manager", "legacy_yard_operator"], "legacy_yard_supervisor"],
      ["ta14b", ["operator", "legacy_complement_manage_users"], "legacy_yard_operator"],
    ] as const) {
      const org = await newOrg(h, tag, `${tag}-${Date.now()}@example.test`, "SenhaAlvoTA14!", { roleKey: "viewer" });
      const alvo = await alvoArmado(h, org, [papelAlvo]);
      const actor = await atorComPapeis(h, org, papeis, { peloPerfil: ["users.manage"] });
      const before = await snapshot(h, org.tenantId, alvo.userId);

      const response = await call(h, routeOf(alvo.userId), { headers: actor.headers, body: {} });

      if (tag === "ta14a") {
        await assertAlcanceSenha(h, `TA-14 ${papeis.join("+")}`, response, [
          { tenantId: org.tenantId, userId: alvo.userId, hashAntes: before.credential?.hash ?? null },
        ]);
        continue;
      }

      await assertRecusaHierarquia(response, `TA-14 ${papeis.join("+")}`);
      assertSameSnapshot(await snapshot(h, org.tenantId, alvo.userId), before, `TA-14 ${papeis.join("+")}`);
    }
  });
}
