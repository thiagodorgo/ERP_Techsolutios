// B-SEG-RESET-GESTOR-GRUPO — suíte PostgreSQL da catraca do gestor do grupo nos dois resets por administrador
// (senha e 2º fator). Decisão do dono P-8 = sim (12/12): o administrador da organização deixa de redefinir a senha
// e o 2º fator do gestor do grupo e deixa de receber a senha provisória dele.
//
// O servidor chama as ROTAS REAIS (`createAuthRouter`, RBAC persistente); o serviço e os repositórios rodam sob um
// papel efêmero NOSUPERUSER NOBYPASSRLS (`createEphemeralRole`); o cliente administrador só semeia e fotografa.
// Toda recusa fotografa o par antes e depois: senha (hash, algoritmo, marca de troca, data), 2º fator (cadastro,
// códigos usados e vivos, desafios abertos), sessões vivas, vínculos e eventos e as auditorias.
//
// Vermelho-controle: medido no diário do dev ANTES do código, na main `4a5b71bdd`. Cada caso falha por exercitar
// o produto (a base responde 200 e devolve a provisória onde a catraca exige 403), nunca por `assert.fail` fixo.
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
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-SEG-RESET-GESTOR-GRUPO · banco real exige DATABASE_URL e um PostgreSQL migrado e semeado", {
    skip: "Defina DATABASE_URL, rode as migrações e o seed para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const PASSWORD_PATH = "/reset-password";
  const SECOND_FACTOR_PATH = "/reset-second-factor";
  type ResetPath = typeof PASSWORD_PATH | typeof SECOND_FACTOR_PATH;
  const routeOf = (userId: string, path: ResetPath): string => `/api/v1/auth/users/${userId}${path}`;

  const DENIED_ACTION: Record<ResetPath, string> = {
    [PASSWORD_PATH]: "user.password_reset_denied",
    [SECOND_FACTOR_PATH]: "user.second_factor_reset_denied",
  };

  // ERRATA SEG-a E5 — a allowlist EXATA das chaves de metadata da auditoria de negação: as de enriquecimento
  // padrão do EnterpriseAuditLogService e o `reason`. Nada além.
  const DENIED_METADATA_KEYS = ["actorType", "correlationId", "outcome", "reason", "resourceId", "resourceType", "severity"];

  const AUDIT_ACTIONS = [
    "user.password_reset",
    "user.password_reset_by_group_patio",
    "user.second_factor_reset",
    "user.second_factor_reset_by_group_patio",
  ] as const;

  type Responses = Array<{ status: number; text: string; headers: string }>;

  type Harness = {
    readonly admin: PrismaClient;
    readonly role: EphemeralRole;
    readonly platformTenantId: string;
    readonly tenantIds: string[];
    readonly groupIds: string[];
    readonly grantIds: string[];
    readonly baseUrl: string;
    readonly servers: Server[];
    readonly responses: Responses;
    readonly makeService: (options?: { readonly budget?: Record<string, number>; readonly withoutAudit?: boolean }) => Promise<unknown>;
    readonly startApp: (service: unknown) => Promise<{ readonly baseUrl: string; readonly server: Server }>;
  };

  // Funções puras do 2º fator, carregadas com o módulo (o teste nunca as reescreve).
  const crypto: {
    createTotpSecret: () => string;
    encryptTotpSecret: (secret: string, rootSecret: string) => { encrypted: string; iv: string; authTag: string };
    createRecoveryCode: () => string;
    formatRecoveryCode: (value: string) => string;
    hashOpaqueValue: (value: string) => string;
    rootSecret: string;
  } = {} as never;

  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> =>
    (harnessPromise ??= (async () => {
      const [
        { createPrismaClient },
        { default: express },
        { createAuthRouter, IdentityLinkService, getLocalAuthLoginService, verifyPassword },
        { PrismaCoreSaasService },
        { PrismaCoreSaasStore },
        { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository },
        { createPersistentAuthorizationResolver },
        { getAccountSecurityRootSecret },
        cryptoModule,
      ] = await Promise.all([
        import("../src/database/pg-connection.js"),
        import("express"),
        import("../src/modules/auth/index.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/core-saas/repositories/index.js"),
        import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
        import("../src/config/env.js"),
        import("../src/modules/auth/services/account-security.crypto.js"),
      ]);

      const admin = createPrismaClient(connectionString);
      const role = await createEphemeralRole(admin, connectionString);
      const client = role.client;

      Object.assign(crypto, {
        createTotpSecret: cryptoModule.createTotpSecret,
        encryptTotpSecret: cryptoModule.encryptTotpSecret,
        createRecoveryCode: cryptoModule.createRecoveryCode,
        formatRecoveryCode: cryptoModule.formatRecoveryCode,
        hashOpaqueValue: cryptoModule.hashOpaqueValue,
        rootSecret: getAccountSecurityRootSecret(),
      });

      // A marca do gestor nasce na organização `platform` (política de INSERT da marca); o teste a reusa ou cria.
      const platformTenantId = (
        await admin.tenant.upsert({
          where: { slug: "platform" },
          update: {},
          create: { name: `Platform ${randomUUID().slice(0, 8)}`, slug: "platform" },
          select: { id: true },
        })
      ).id;

      const makeService = async (options: { readonly budget?: Record<string, number>; readonly withoutAudit?: boolean } = {}) =>
        new IdentityLinkService(
          client,
          async (input) => (await getLocalAuthLoginService()).authenticateLocalCredential(input),
          options.withoutAudit ? undefined : (tx) => new AuditLogRepository(tx),
          verifyPassword,
          options.budget ? { resetBudget: options.budget as never } : undefined,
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

      const servers: Server[] = [];
      const startApp = async (service: unknown) => {
        const app = express();

        app.use(express.json());
        app.use(
          "/api/v1/auth",
          createAuthRouter({
            getCoreSaasService: async () => coreSaas,
            getIdentityLinkService: async () => service as never,
            resolvePersistentAuthorization: createPersistentAuthorizationResolver(client),
          }),
        );

        const server = app.listen(0);

        servers.push(server);

        return { baseUrl: await getBaseUrl(server), server };
      };

      const main = await startApp(await makeService());

      return {
        admin,
        role,
        platformTenantId,
        tenantIds: [],
        groupIds: [],
        grantIds: [],
        baseUrl: main.baseUrl,
        servers,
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
      for (const server of h.servers) await closeServer(server);
      if (h.grantIds.length > 0) {
        await h.admin.userPermissionGrant.deleteMany({ where: { id: { in: [...h.grantIds] } } });
      }
      if (h.groupIds.length > 0) {
        // A marca tem FK RESTRICT para o grupo e para a identidade: sai antes dos grupos e da fixture.
        await h.admin.$executeRaw`DELETE FROM economic_group_managers WHERE group_id = ANY(${h.groupIds}::uuid[])`;
        await h.admin.economicGroupMember.deleteMany({ where: { group_id: { in: [...h.groupIds] } } });
      }
      await h.admin.mfaRecoveryCode.deleteMany({ where: { tenant_id: { in: [...h.tenantIds] } } });
      await h.admin.mfaLoginChallenge.deleteMany({ where: { tenant_id: { in: [...h.tenantIds] } } });
      await h.admin.mfaEnrollment.deleteMany({ where: { tenant_id: { in: [...h.tenantIds] } } });
      await cleanupIdentityFixture(h.admin, h.tenantIds);
      if (h.groupIds.length > 0) {
        await h.admin.economicGroup.deleteMany({ where: { id: { in: [...h.groupIds] } } });
      }
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  const hashOf = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");
  const unique = (): string => `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  async function call(h: Harness, path: string, init: { readonly headers?: Record<string, string>; readonly baseUrl?: string } = {}) {
    const response = await fetch(`${init.baseUrl ?? h.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
      body: JSON.stringify({}),
    });
    const text = await response.text();
    const headers = JSON.stringify([...response.headers.entries()]);
    let body: Record<string, any> = {};

    try {
      body = (text ? JSON.parse(text) : {}) as Record<string, any>;
    } catch {
      body = {};
    }

    h.responses.push({ status: response.status, text, headers });

    return { status: response.status, text, headers, body };
  }

  type Org = Awaited<ReturnType<typeof createOrgWithUser>>;

  // Organização com o usuário da fixture (credencial local viva) no papel dado: ele é o ALVO dos casos.
  async function newOrg(h: Harness, tag: string, roleKey: string, email = `gg-${tag}-${unique()}@example.test`): Promise<Org> {
    const suffix = `${tag}-${unique()}`;
    const org = await createOrgWithUser(h.admin, {
      name: `Reset Gestor Grupo ${suffix}`,
      slug: `segreset-${suffix}`.toLowerCase().replace(/[^a-z0-9-]/g, "-"),
      email,
      password: "SenhaGestor!123",
      roleKey,
    });

    h.tenantIds.push(org.tenantId);

    return org;
  }

  async function newIdentity(h: Harness): Promise<string> {
    const rows = await h.admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO auth_identities (id, created_at) VALUES (gen_random_uuid(), now()) RETURNING id::text AS id
    `;

    return rows[0]!.id;
  }

  async function linkPair(h: Harness, identityId: string, tenantId: string, userId: string, via = "backfill"): Promise<void> {
    await h.admin.$executeRaw`
      INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
      VALUES (${identityId}::uuid, ${tenantId}::uuid, ${userId}::uuid, ${via})
    `;
  }

  async function newGroup(h: Harness, tag: string): Promise<string> {
    const group = await h.admin.economicGroup.create({ data: { name: `Grupo Gestor ${tag} ${unique()}` } });

    h.groupIds.push(group.id);

    return group.id;
  }

  async function joinGroup(
    h: Harness,
    tenantId: string,
    groupId: string,
    validFrom = "2026-01-01",
    validTo: string | null = null,
  ): Promise<void> {
    await h.admin.economicGroupMember.create({
      data: {
        tenant_id: tenantId,
        group_id: groupId,
        valid_from: new Date(`${validFrom}T00:00:00Z`),
        valid_to: validTo === null ? null : new Date(`${validTo}T00:00:00Z`),
      },
    });
  }

  // A marca de gestor do grupo (concedida pela plataforma). `tenantId` padrão = organização `platform`.
  async function markManager(
    h: Harness,
    groupId: string,
    identityId: string,
    options: { readonly revoked?: boolean; readonly tenantId?: string } = {},
  ): Promise<void> {
    await h.admin.$executeRaw`
      INSERT INTO economic_group_managers (tenant_id, group_id, identity_id, revoked_at)
      VALUES (${options.tenantId ?? h.platformTenantId}::uuid, ${groupId}::uuid, ${identityId}::uuid,
              ${options.revoked ? new Date(Date.now() - 60_000) : null}::timestamptz)
    `;
  }

  // Arma o par: sessão viva, 2º fator ativo com falhas/trava, 3 códigos vivos + 1 usado e um desafio aberto.
  async function armPair(h: Harness, tenantId: string, userId: string): Promise<{ readonly secret: string; readonly codes: readonly string[] }> {
    await h.admin.authSession.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        refresh_token_hash: hashOf(randomUUID()),
        expires_at: new Date(Date.now() + 600_000),
        second_factor_at: new Date(),
        second_factor_method: "totp",
      },
    });

    const secret = crypto.createTotpSecret();
    const encrypted = crypto.encryptTotpSecret(secret, crypto.rootSecret);
    const enrollment = await h.admin.mfaEnrollment.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        encrypted_secret: encrypted.encrypted,
        secret_iv: encrypted.iv,
        secret_auth_tag: encrypted.authTag,
        status: "active",
        verified_at: new Date(),
        failed_attempts: 2,
        locked_until: new Date(Date.now() + 60_000),
        created_by: userId,
        updated_by: userId,
      },
    });
    const codes: string[] = [];

    for (let index = 0; index < 4; index += 1) {
      const code = crypto.formatRecoveryCode(crypto.createRecoveryCode());

      await h.admin.mfaRecoveryCode.create({
        data: {
          tenant_id: tenantId,
          user_id: userId,
          enrollment_id: enrollment.id,
          code_hash: crypto.hashOpaqueValue(code),
          used_at: index === 3 ? new Date(Date.now() - 60_000) : null,
          created_by: userId,
          updated_by: userId,
        },
      });
      codes.push(code);
    }

    await h.admin.mfaLoginChallenge.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        token_hash: hashOf(randomUUID()),
        purpose: "verify",
        origin: "login",
        expires_at: new Date(Date.now() + 300_000),
      },
    });

    return { secret, codes };
  }

  // Fotografia completa do par: senha + 2º fator + sessões + vínculos/eventos + auditorias de sucesso. As
  // auditorias de NEGAÇÃO ficam fora (`deniedCount`): são a única escrita compatível com a recusa.
  async function snapshot(h: Harness, tenantId: string, userId: string) {
    const credential = await h.admin.localAuthCredential.findFirst({
      where: { tenant_id: tenantId, user_id: userId },
      select: { password_hash: true, password_algorithm: true, must_change_password: true, password_updated_at: true },
    });
    const enrollment = await h.admin.mfaEnrollment.findFirst({
      where: { tenant_id: tenantId, user_id: userId },
      select: { status: true, revoked_at: true, failed_attempts: true, locked_until: true, encrypted_secret: true },
    });
    const audits: Record<string, number> = {};

    for (const action of AUDIT_ACTIONS) {
      audits[action] = await h.admin.auditLog.count({ where: { tenant_id: tenantId, action } });
    }

    return {
      credential: credential
        ? {
            hash: credential.password_hash,
            algorithm: credential.password_algorithm,
            mustChange: credential.must_change_password,
            updatedAt: credential.password_updated_at.toISOString(),
          }
        : null,
      enrollment: enrollment
        ? {
            status: enrollment.status,
            revokedAt: enrollment.revoked_at ? enrollment.revoked_at.toISOString() : null,
            failedAttempts: enrollment.failed_attempts,
            lockedUntil: enrollment.locked_until ? enrollment.locked_until.toISOString() : null,
            encryptedSecret: enrollment.encrypted_secret,
          }
        : null,
      unusedCodes: await h.admin.mfaRecoveryCode.count({ where: { tenant_id: tenantId, user_id: userId, used_at: null } }),
      usedCodes: await h.admin.mfaRecoveryCode.count({ where: { tenant_id: tenantId, user_id: userId, used_at: { not: null } } }),
      openChallenges: await h.admin.mfaLoginChallenge.count({
        where: { tenant_id: tenantId, user_id: userId, consumed_at: null, revoked_at: null },
      }),
      liveSessions: await h.admin.authSession.count({ where: { tenant_id: tenantId, user_id: userId, revoked_at: null } }),
      links: await h.admin.authIdentityLink.findMany({
        where: { tenant_id: tenantId, user_id: userId },
        select: { identity_id: true, attached_via: true },
      }),
      linkEvents: await h.admin.authIdentityLinkEvent.count({ where: { tenant_id: tenantId, user_id: userId } }),
      audits,
    };
  }

  async function deniedCount(h: Harness, tenantId: string, path: ResetPath): Promise<number> {
    return h.admin.auditLog.count({ where: { tenant_id: tenantId, action: DENIED_ACTION[path] } });
  }

  async function papelDoPatio(h: Harness, tenantId: string, key: string) {
    return (
      (await h.admin.role.findFirst({ where: { tenant_id: tenantId, key } })) ??
      (await h.admin.role.create({ data: { tenant_id: tenantId, key, name: `Papel ${key}`, scope: "tenant" } }))
    );
  }

  async function permissaoDoCatalogo(h: Harness, key: string) {
    return h.admin.permission.upsert({ where: { key }, update: {}, create: { key, description: `Permissao ${key}` } });
  }

  async function permissaoNoPapel(h: Harness, tenantId: string, roleKey: string, permissionKey: string): Promise<void> {
    const role = await papelDoPatio(h, tenantId, roleKey);
    const permission = await permissaoDoCatalogo(h, permissionKey);

    await h.admin.rolePermission.upsert({
      where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
      update: {},
      create: { role_id: role.id, permission_id: permission.id },
    });
  }

  async function concessaoNoPar(h: Harness, tenantId: string, userId: string, permissionKey: string): Promise<void> {
    const permission = await permissaoDoCatalogo(h, permissionKey);
    const grant = await h.admin.userPermissionGrant.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        permission_id: permission.id,
        effect: "allow",
        reason: "concessao-individual-do-teste",
        expires_at: new Date(Date.now() + 3_600_000),
        created_by: userId,
        updated_by: userId,
      },
    });

    h.grantIds.push(grant.id);
  }

  // Ator com papel PERSISTIDO; `peloPerfil` põe a permissão no papel do pátio, `concessoes` cria a concessão
  // INDIVIDUAL (o caminho da Q1 = A). Os papéis do ator vêm do claim.
  async function ator(
    h: Harness,
    tenantId: string,
    roleKeys: readonly string[],
    options: { readonly peloPerfil?: readonly string[]; readonly concessoes?: readonly string[] } = {},
  ) {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const user = await h.admin.user.create({
      data: { tenant_id: tenantId, name: `Ator ${roleKeys.join("+")}`, email: `ator-gg-${unique()}@example.test`, status: "active" },
    });
    await h.admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });

    for (const key of roleKeys) {
      const role = await papelDoPatio(h, tenantId, key);

      await h.admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
    }
    for (const key of options.peloPerfil ?? []) {
      for (const roleKey of roleKeys) await permissaoNoPapel(h, tenantId, roleKey, key);
    }
    for (const key of options.concessoes ?? []) await concessaoNoPar(h, tenantId, user.id, key);

    const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: [...roleKeys] });

    return { userId: user.id, email: user.email, roles: [...roleKeys], headers: { authorization: `Bearer ${token}` } };
  }

  const adminDaOrg = (h: Harness, tenantId: string) => ator(h, tenantId, ["tenant_admin"], { peloPerfil: ["users.manage"] });

  // Ator de PLATAFORMA: papel GLOBAL (tenant_id nulo, `scope: platform`) atribuído no pátio do teste; a concessão
  // individual entrega o `users.manage` que a rota exige.
  async function atorDePlataforma(h: Harness, tenantId: string) {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const { PLATFORM_ROLES } = await import("../src/modules/core-saas/permissions/catalog.js");
    const platformKey = PLATFORM_ROLES[0]!;
    const platform = await ensureSharedGlobalRole(h.admin, { key: platformKey, name: `Papel ${platformKey}`, scope: "platform" });
    const user = await h.admin.user.create({
      data: { tenant_id: tenantId, name: `Ator ${platformKey}`, email: `ator-plat-gg-${unique()}@example.test`, status: "active" },
    });

    await h.admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: platform.id } });
    await h.admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    await concessaoNoPar(h, tenantId, user.id, "users.manage");

    const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: [platformKey] });

    return { userId: user.id, headers: { authorization: `Bearer ${token}` } };
  }

  // O cenário-base: o alvo (usuário da fixture, papel `targetRole`) é a identidade gestora do grupo VIGENTE do pátio.
  async function gestorDoGrupo(
    h: Harness,
    tag: string,
    targetRole = "manager",
    options: { readonly mark?: boolean; readonly revoked?: boolean } = {},
  ) {
    const org = await newOrg(h, tag, targetRole);
    const identityId = await newIdentity(h);

    await linkPair(h, identityId, org.tenantId, org.userId);

    const groupId = await newGroup(h, tag);

    await joinGroup(h, org.tenantId, groupId);
    if (options.mark ?? true) await markManager(h, groupId, identityId, { revoked: options.revoked ?? false });

    const armed = await armPair(h, org.tenantId, org.userId);

    return { org, identityId, groupId, armed };
  }

  async function assertRecusaGestor(
    response: { readonly status: number; readonly text: string; readonly body: Record<string, any> },
    label: string,
  ): Promise<void> {
    assert.equal(response.status, 403, `${label}: esperava 403, veio ${response.status}: ${response.text}`);
    assert.equal(response.body.error?.code, "FORBIDDEN", label);
    assert.equal(response.body.error?.reason, "target_not_manageable", label);
    assert.equal(response.body.error?.message, "This account cannot be managed by an organization administrator.", label);
    assert.equal(response.text.includes("temporary_password"), false, `${label}: a recusa NAO carrega provisoria`);
  }

  // A recusa pela rota: 403 fixo, o par intacto e exatamente UMA auditoria de negação nova.
  async function assertRecusaIntacta(h: Harness, path: ResetPath, actorHeaders: Record<string, string>, pairs: ReadonlyArray<{ readonly tenantId: string; readonly userId: string }>, label: string) {
    const [own] = pairs;
    const before = await Promise.all(pairs.map((pair) => snapshot(h, pair.tenantId, pair.userId)));
    const deniedBefore = await deniedCount(h, own!.tenantId, path);
    const response = await call(h, routeOf(own!.userId, path), { headers: actorHeaders });

    await assertRecusaGestor(response, label);

    const afterSnapshots = await Promise.all(pairs.map((pair) => snapshot(h, pair.tenantId, pair.userId)));

    assert.deepEqual(afterSnapshots, before, `${label}: senha, 2o fator, sessoes, vinculos e auditorias de sucesso intactos`);
    assert.equal(await deniedCount(h, own!.tenantId, path), deniedBefore + 1, `${label}: uma auditoria de negacao`);

    return response;
  }

  async function assertSucesso(h: Harness, path: ResetPath, actorHeaders: Record<string, string>, userId: string, label: string) {
    const response = await call(h, routeOf(userId, path), { headers: actorHeaders });

    assert.equal(response.status, 200, `${label}: esperava 200, veio ${response.status}: ${response.text}`);
    if (path === PASSWORD_PATH) {
      assert.equal(typeof response.body.data?.temporary_password, "string", `${label}: provisoria sai uma vez`);
    } else {
      assert.equal(response.body.data?.revoked_enrollments, 1, `${label}: o cadastro do 2o fator foi revogado`);
    }

    return response;
  }

  test("T-16 canário de rota: marca de outra identidade resulta em 503 sem alterar o par", async () => {
    const h = await harness();
    const { org } = await gestorDoGrupo(h, "t16", "operator", { mark: false });
    const actor = await adminDaOrg(h, org.tenantId);
    const { IdentityLinkService, verifyPassword } = await import("../src/modules/auth/index.js");
    let injected = 0;
    const client = new Proxy(h.role.client, {
      get(target, property, receiver) {
        if (property !== "$transaction") return Reflect.get(target, property, receiver);
        return (work: (tx: unknown) => Promise<unknown>, options: unknown) => target.$transaction(async (tx) => {
          const wrapped = new Proxy(tx, {
            get(inner, key, innerReceiver) {
              if (key !== "$queryRaw") return Reflect.get(inner, key, innerReceiver);
              return (query: TemplateStringsArray, ...values: unknown[]) => {
                if (query.join("?").includes("FROM economic_group_managers gm")) {
                  injected += 1;
                  return Promise.resolve([{ identityId: randomUUID() }]);
                }
                return (inner.$queryRaw as any)(query, ...values);
              };
            },
          });
          return work(wrapped);
        }, options as never);
      },
    });
    const service = new IdentityLinkService(client as never, async () => null as never, undefined, verifyPassword);
    const { baseUrl } = await h.startApp(service);
    for (const path of [PASSWORD_PATH, SECOND_FACTOR_PATH]) {
      const before = await snapshot(h, org.tenantId, org.userId);
      const response = await call(h, routeOf(org.userId, path), { headers: actor.headers, baseUrl });
      assert.equal(response.status, 503, response.text);
      assert.equal(response.body.error?.reason, "reset_unavailable");
      assert.deepEqual(await snapshot(h, org.tenantId, org.userId), before);
    }
    assert.equal(injected, 2);
  });

  test("T-01 senha: tenant_admin recebe 403 para gestor vivo e nenhum estado de segurança muda", async () => {
    const h = await harness();
    const { org } = await gestorDoGrupo(h, "t01");
    const actor = await adminDaOrg(h, org.tenantId);

    await assertRecusaIntacta(h, PASSWORD_PATH, actor.headers, [org], "T-01");
  });

  test("T-02 senha: users.manage individual também não alcança gestor de papel local inferior", async () => {
    const h = await harness();
    const { org } = await gestorDoGrupo(h, "t02", "support");
    const actor = await ator(h, org.tenantId, ["finance"], { concessoes: ["users.manage"] });

    await assertRecusaIntacta(h, PASSWORD_PATH, actor.headers, [org], "T-02");
  });

  test("T-03 senha: papel de plataforma continua autorizado e recebe a provisória uma vez", async () => {
    const h = await harness();
    const { org } = await gestorDoGrupo(h, "t03");
    const actor = await atorDePlataforma(h, org.tenantId);
    const before = await snapshot(h, org.tenantId, org.userId);
    const response = await assertSucesso(h, PASSWORD_PATH, actor.headers, org.userId, "T-03");
    const afterSnapshot = await snapshot(h, org.tenantId, org.userId);

    assert.equal(response.text.split("temporary_password").length - 1, 1, "T-03: a provisoria aparece uma vez");
    assert.notEqual(afterSnapshot.credential?.hash, before.credential?.hash, "T-03: a provisoria foi gravada");
    assert.equal(afterSnapshot.credential?.mustChange, true, "T-03: marca de troca ligada");
    assert.equal(afterSnapshot.liveSessions, 0, "T-03: sessoes do alvo caem");
    assert.equal(await deniedCount(h, org.tenantId, PASSWORD_PATH), 0, "T-03: nenhuma negacao");
  });

  test("T-04 senha: marca revogada não protege e a régua atual decide", async () => {
    const h = await harness();
    const { org } = await gestorDoGrupo(h, "t04", "manager", { revoked: true });
    const actor = await adminDaOrg(h, org.tenantId);

    await assertSucesso(h, PASSWORD_PATH, actor.headers, org.userId, "T-04 tenant_admin x marca revogada");

    // A régua atual continua decidindo: gestor de papel IGUAL ao do ator com concessão individual segue 403
    // pela hierarquia (sem auditoria de negação da catraca).
    const outro = await gestorDoGrupo(h, "t04b", "finance", { revoked: true });
    const finance = await ator(h, outro.org.tenantId, ["finance"], { concessoes: ["users.manage"] });
    const recusa = await call(h, routeOf(outro.org.userId, PASSWORD_PATH), { headers: finance.headers });

    await assertRecusaGestor(recusa, "T-04 regua atual");
    assert.equal(await deniedCount(h, outro.org.tenantId, PASSWORD_PATH), 0, "T-04: a recusa e da regua, nao da catraca");
  });

  test("T-05 senha: marca de outro grupo e vínculo fora de vigência não protegem", async () => {
    const h = await harness();

    // (a) marca VIVA do alvo, mas em OUTRO grupo (o pátio está no grupo G; a marca é do grupo H).
    const a = await gestorDoGrupo(h, "t05a", "manager", { mark: false });
    const otherGroup = await newGroup(h, "t05a-h");

    await markManager(h, otherGroup, a.identityId);
    await assertSucesso(h, PASSWORD_PATH, (await adminDaOrg(h, a.org.tenantId)).headers, a.org.userId, "T-05a outro grupo");

    // (b) vínculo ENCERRADO ([from, to) com `to` no passado) e marca viva do mesmo grupo.
    const bOrg = await newOrg(h, "t05b", "manager");
    const bIdentity = await newIdentity(h);

    await linkPair(h, bIdentity, bOrg.tenantId, bOrg.userId);

    const bGroup = await newGroup(h, "t05b");

    await joinGroup(h, bOrg.tenantId, bGroup, "2026-01-01", "2026-02-01");
    await markManager(h, bGroup, bIdentity);
    await armPair(h, bOrg.tenantId, bOrg.userId);
    await assertSucesso(h, PASSWORD_PATH, (await adminDaOrg(h, bOrg.tenantId)).headers, bOrg.userId, "T-05b vinculo encerrado");

    // (c) vínculo FUTURO e marca viva do mesmo grupo.
    const cOrg = await newOrg(h, "t05c", "manager");
    const cIdentity = await newIdentity(h);

    await linkPair(h, cIdentity, cOrg.tenantId, cOrg.userId);

    const cGroup = await newGroup(h, "t05c");

    await joinGroup(h, cOrg.tenantId, cGroup, "2099-01-01");
    await markManager(h, cGroup, cIdentity);
    await armPair(h, cOrg.tenantId, cOrg.userId);
    await assertSucesso(h, PASSWORD_PATH, (await adminDaOrg(h, cOrg.tenantId)).headers, cOrg.userId, "T-05c vinculo futuro");
  });

  test("T-06 segundo fator: tenant_admin recebe 403 e enrollment códigos desafios sessões ficam intactos", async () => {
    const h = await harness();
    const { org } = await gestorDoGrupo(h, "t06");
    const actor = await adminDaOrg(h, org.tenantId);

    await assertRecusaIntacta(h, SECOND_FACTOR_PATH, actor.headers, [org], "T-06");
  });

  test("T-07 segundo fator: users.manage individual também não alcança gestor de papel local inferior", async () => {
    const h = await harness();
    const { org } = await gestorDoGrupo(h, "t07", "support");
    const actor = await ator(h, org.tenantId, ["finance"], { concessoes: ["users.manage"] });

    await assertRecusaIntacta(h, SECOND_FACTOR_PATH, actor.headers, [org], "T-07");
  });

  test("T-08 família: recusa em um pátio deixa senha e segundo fator intactos em todos os pares", async () => {
    const h = await harness();
    const email = `gg-fam-${unique()}@example.test`;
    const x = await newOrg(h, "t08x", "support", email);
    const y = await newOrg(h, "t08y", "support", email);
    const identityId = await newIdentity(h);

    await linkPair(h, identityId, x.tenantId, x.userId, "backfill");
    await linkPair(h, identityId, y.tenantId, y.userId, "concessao");
    await h.admin.userCreationLog.create({
      data: { tenant_id: y.tenantId, user_id: y.userId, origin_tenant_id: x.tenantId, state: "concessao", email_key: hashOf(email) },
    });

    const groupId = await newGroup(h, "t08");

    await joinGroup(h, x.tenantId, groupId);
    await joinGroup(h, y.tenantId, groupId);
    await markManager(h, groupId, identityId);
    await armPair(h, x.tenantId, x.userId);
    await armPair(h, y.tenantId, y.userId);

    const actor = await adminDaOrg(h, x.tenantId);

    await assertRecusaIntacta(h, PASSWORD_PATH, actor.headers, [x, y], "T-08 senha");
    await assertRecusaIntacta(h, SECOND_FACTOR_PATH, actor.headers, [x, y], "T-08 segundo fator");
  });

  test("T-09 segundo fator: papel de plataforma continua autorizado", async () => {
    const h = await harness();
    const { org } = await gestorDoGrupo(h, "t09");
    const actor = await atorDePlataforma(h, org.tenantId);

    await assertSucesso(h, SECOND_FACTOR_PATH, actor.headers, org.userId, "T-09");

    const afterSnapshot = await snapshot(h, org.tenantId, org.userId);

    assert.equal(afterSnapshot.enrollment?.status, "revoked", "T-09: cadastro revogado");
    assert.equal(afterSnapshot.unusedCodes, 0, "T-09: codigos vivos invalidados");
    assert.equal(afterSnapshot.liveSessions, 0, "T-09: sessoes caem");
    assert.equal(await deniedCount(h, org.tenantId, SECOND_FACTOR_PATH), 0, "T-09: nenhuma negacao");
  });

  test("T-10 marca: outra identidade no mesmo grupo não protege o alvo", async () => {
    const h = await harness();
    // O alvo NÃO é gestor; duas outras identidades do mesmo grupo são. Uma delas tem a marca semeada na
    // organização do PRÓPRIO pátio (o braço de organização da política a expõe — é o caso do pátio que é a
    // própria organização da marca): só a identidade do alvo pode decidir.
    const { org, groupId } = await gestorDoGrupo(h, "t10", "manager", { mark: false });
    const other = await h.admin.user.create({
      data: { tenant_id: org.tenantId, name: "Gestor de verdade", email: `gg-outro-${unique()}@example.test`, status: "active" },
    });
    const otherIdentity = await newIdentity(h);
    const thirdUser = await h.admin.user.create({
      data: { tenant_id: org.tenantId, name: "Gestor terceiro", email: `gg-terceiro-${unique()}@example.test`, status: "active" },
    });
    const thirdIdentity = await newIdentity(h);

    await linkPair(h, otherIdentity, org.tenantId, other.id);
    await linkPair(h, thirdIdentity, org.tenantId, thirdUser.id);
    await markManager(h, groupId, otherIdentity);
    await markManager(h, groupId, thirdIdentity, { tenantId: org.tenantId });

    const actor = await adminDaOrg(h, org.tenantId);

    await assertSucesso(h, PASSWORD_PATH, actor.headers, org.userId, "T-10 senha");
    await assertSucesso(h, SECOND_FACTOR_PATH, actor.headers, org.userId, "T-10 segundo fator");
    assert.equal(await deniedCount(h, org.tenantId, PASSWORD_PATH), 0, "T-10: nenhuma negacao");
  });

  test("T-11 RLS: papel NOBYPASSRLS lê só a identidade alvo e restaura tenant e identidade anteriores", async () => {
    const h = await harness();
    const rls = (await import("../src/database/rls.js")) as Record<string, any>;
    const { org, identityId, groupId } = await gestorDoGrupo(h, "t11");
    const y = await newOrg(h, "t11y", "support");
    // O ATOR do contexto anterior tem identidade própria (o GUC que precisa voltar).
    const actorUser = await h.admin.user.create({
      data: { tenant_id: org.tenantId, name: "Ator T-11", email: `gg-t11-${unique()}@example.test`, status: "active" },
    });
    const actorIdentity = await newIdentity(h);

    await linkPair(h, actorIdentity, org.tenantId, actorUser.id);
    // Marca de OUTRA identidade, visível só pelo braço de organização da organização `platform`.
    const stranger = await newIdentity(h);

    await markManager(h, groupId, stranger);

    const actor = { userId: actorUser.id, tenantId: org.tenantId, email: actorUser.email, roles: ["tenant_admin"], authType: "jwt" as const };

    const roleAttrs = await h.role.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;

    assert.deepEqual(roleAttrs, [{ rolsuper: false, rolbypassrls: false }], "T-11: o servico roda sob papel NOSUPERUSER NOBYPASSRLS");

    const result = await h.role.client.$transaction(async (tx) => {
      const previousIdentity = await rls.setIdentityRlsContext(tx, actor);

      assert.equal(previousIdentity, actorIdentity, "T-11: o GUC anterior e o do proprio ator");
      // O tenant anterior é OUTRO pátio: a restauração tem de devolver exatamente ele.
      await rls.setTenantRlsContext(tx, y.tenantId);

      const inside = await rls.withTargetIdentityRlsContext(tx, actor, org.userId, async (resolved: string | null) => {
        const gucs = await tx.$queryRaw<Array<{ tenantId: string; identityId: string }>>`
          SELECT current_setting('app.current_tenant_id', true) AS "tenantId",
                 current_setting('app.current_identity_id', true) AS "identityId"
        `;
        const marks = await tx.$queryRaw<Array<{ identityId: string }>>`
          SELECT identity_id::text AS "identityId" FROM economic_group_managers WHERE group_id = ${groupId}::uuid
        `;

        return { resolved, gucs: gucs[0], marks: marks.map((row) => row.identityId) };
      });
      const afterGucs = await tx.$queryRaw<Array<{ tenantId: string; identityId: string }>>`
        SELECT current_setting('app.current_tenant_id', true) AS "tenantId",
               current_setting('app.current_identity_id', true) AS "identityId"
      `;

      return { inside, after: afterGucs[0] };
    });

    assert.equal(result.inside.resolved, identityId, "T-11: resolve a identidade do ALVO no pátio do ator");
    assert.deepEqual(result.inside.gucs, { tenantId: org.tenantId, identityId }, "T-11: GUC do tenant do ator e da identidade do alvo");
    assert.deepEqual(result.inside.marks, [identityId], "T-11: sob RLS so a marca da identidade alvo e visivel");
    assert.deepEqual(result.after, { tenantId: y.tenantId, identityId: actorIdentity }, "T-11: restaura tenant e identidade anteriores");

    // Restauração do contexto VAZIO: sem GUC de identidade antes, volta vazio (nunca o do alvo).
    const emptyAfter = await h.role.client.$transaction(async (tx) => {
      await rls.setTenantRlsContext(tx, org.tenantId);
      await rls.withTargetIdentityRlsContext(tx, actor, org.userId, async () => undefined);

      const gucs = await tx.$queryRaw<Array<{ identityId: string | null }>>`
        SELECT current_setting('app.current_identity_id', true) AS "identityId"
      `;

      return gucs[0]?.identityId ?? "";
    });

    assert.equal(emptyAfter, "", "T-11: GUC de identidade vazio antes volta vazio");

    // Canário puro: linha de outra identidade lança erro de integridade com código fixo.
    assert.throws(
      () => rls.assertRowsBelongToIdentity([{ identityId }, { identityId: stranger }], identityId, "economic_group_managers"),
      (error: any) => error?.code === "rows_from_another_identity",
      "T-11: o canario recusa linha de outra identidade",
    );
    assert.doesNotThrow(() => rls.assertRowsBelongToIdentity([{ identityId }], identityId, "economic_group_managers"));
  });

  test("T-12 auditoria e resposta: allowlist exata nas duas recusas e zero segredo em corpo cabeçalho e metadata", async () => {
    const h = await harness();
    const { org, identityId, groupId, armed } = await gestorDoGrupo(h, "t12");
    const actor = await adminDaOrg(h, org.tenantId);
    const credential = await h.admin.localAuthCredential.findFirstOrThrow({
      where: { tenant_id: org.tenantId, user_id: org.userId },
      select: { password_hash: true },
    });
    const enrollment = await h.admin.mfaEnrollment.findFirstOrThrow({
      where: { tenant_id: org.tenantId, user_id: org.userId },
      select: { encrypted_secret: true },
    });
    const forbidden = [
      identityId,
      groupId,
      h.platformTenantId,
      credential.password_hash,
      enrollment.encrypted_secret,
      armed.secret,
      ...armed.codes,
      "temporary_password",
      "password_hash",
      "otpauth",
    ];

    for (const path of [PASSWORD_PATH, SECOND_FACTOR_PATH] as const) {
      const response = await assertRecusaIntacta(h, path, actor.headers, [org], `T-12 ${path}`);
      const rows = await h.admin.auditLog.findMany({ where: { tenant_id: org.tenantId, action: DENIED_ACTION[path] } });

      assert.equal(rows.length, 1, `T-12 ${path}: uma auditoria de negacao`);

      const row = rows[0]!;
      const metadata = row.metadata as Record<string, unknown>;

      assert.equal(row.actor_user_id, actor.userId, `T-12 ${path}: ator`);
      assert.equal(row.entity, "user", `T-12 ${path}: recurso`);
      assert.equal(row.entity_id, org.userId, `T-12 ${path}: alvo`);
      assert.deepEqual(Object.keys(metadata).sort(), DENIED_METADATA_KEYS, `T-12 ${path}: allowlist exata (E5)`);
      assert.equal(metadata.reason, "target_not_manageable", `T-12 ${path}: reason`);
      assert.equal(metadata.outcome, "denied", `T-12 ${path}: outcome`);
      assert.equal(metadata.severity, "warning", `T-12 ${path}: severity`);
      assert.equal(metadata.actorType, "user", `T-12 ${path}: actorType`);
      assert.equal(metadata.resourceType, "user", `T-12 ${path}: resourceType`);
      assert.equal(metadata.resourceId, org.userId, `T-12 ${path}: resourceId`);

      const serialized = JSON.stringify(row) + response.text + response.headers;

      for (const value of forbidden) {
        assert.equal(serialized.includes(value), false, `T-12 ${path}: nada de segredo/identidade/grupo/organizacao externa (${value.slice(0, 12)})`);
      }
    }

    // E6 — sem repositório de auditoria, a negação falha FECHADA: 503 fixo, nada muda, nenhuma trilha.
    const semAuditoria = await h.startApp(await h.makeService({ withoutAudit: true }));

    for (const path of [PASSWORD_PATH, SECOND_FACTOR_PATH] as const) {
      const before = await snapshot(h, org.tenantId, org.userId);
      const deniedBefore = await deniedCount(h, org.tenantId, path);
      const response = await call(h, routeOf(org.userId, path), { headers: actor.headers, baseUrl: semAuditoria.baseUrl });

      assert.equal(response.status, 503, `T-12 E6 ${path}: ${response.text}`);
      assert.equal(response.body.error?.reason, "reset_unavailable", `T-12 E6 ${path}`);
      assert.equal(response.text.includes("temporary_password"), false, `T-12 E6 ${path}`);
      assert.deepEqual(await snapshot(h, org.tenantId, org.userId), before, `T-12 E6 ${path}: nada muda`);
      assert.equal(await deniedCount(h, org.tenantId, path), deniedBefore, `T-12 E6 ${path}: sem trilha`);
    }
  });

  test("T-13 regressão: self inativo outra organização e identidade incompatível mantêm os quatro reasons atuais", async () => {
    const h = await harness();

    for (const path of [PASSWORD_PATH, SECOND_FACTOR_PATH] as const) {
      // self: o ator é o próprio gestor marcado → 409 cannot_reset_self.
      const self = await gestorDoGrupo(h, `t13s${path.length}`, "tenant_admin");
      await permissaoNoPapel(h, self.org.tenantId, "tenant_admin", "users.manage");
      const { signAccessToken } = await import("../src/modules/auth/index.js");
      const selfToken = await signAccessToken({ user_id: self.org.userId, tenant_id: self.org.tenantId, email: self.org.email, roles: ["tenant_admin"] });
      const selfResponse = await call(h, routeOf(self.org.userId, path), { headers: { authorization: `Bearer ${selfToken}` } });

      assert.equal(selfResponse.status, 409, `T-13 self ${path}: ${selfResponse.text}`);
      assert.equal(selfResponse.body.error?.reason, "cannot_reset_self", `T-13 self ${path}`);

      // inativo: gestor marcado e INATIVO → 409 user_inactive (antes da catraca).
      const inactive = await gestorDoGrupo(h, `t13i${path.length}`);
      await h.admin.user.update({ where: { id: inactive.org.userId }, data: { status: "inactive" } });
      const inactiveActor = await adminDaOrg(h, inactive.org.tenantId);
      const inactiveResponse = await call(h, routeOf(inactive.org.userId, path), { headers: inactiveActor.headers });

      assert.equal(inactiveResponse.status, 409, `T-13 inativo ${path}: ${inactiveResponse.text}`);
      assert.equal(inactiveResponse.body.error?.reason, "user_inactive", `T-13 inativo ${path}`);

      // outra organização: gestor marcado de OUTRO pátio → 404 user_not_found (o contrato uniforme).
      const foreign = await gestorDoGrupo(h, `t13f${path.length}`);
      const foreignActor = await adminDaOrg(h, inactive.org.tenantId);
      const foreignResponse = await call(h, routeOf(foreign.org.userId, path), { headers: foreignActor.headers });

      assert.equal(foreignResponse.status, 404, `T-13 outra org ${path}: ${foreignResponse.text}`);
      assert.equal(foreignResponse.body.error?.reason, "user_not_found", `T-13 outra org ${path}`);

      // identidade incompatível: alvo NÃO marcado, ativo também num pátio FORA do grupo → 409.
      const email = `gg-fora-${unique()}@example.test`;
      const x = await newOrg(h, `t13x${path.length}`, "support", email);
      const fora = await newOrg(h, `t13o${path.length}`, "support", email);
      const identityId = await newIdentity(h);

      await linkPair(h, identityId, x.tenantId, x.userId, "backfill");
      await linkPair(h, identityId, fora.tenantId, fora.userId, "concessao");

      const groupId = await newGroup(h, `t13x${path.length}`);

      await joinGroup(h, x.tenantId, groupId);
      await armPair(h, x.tenantId, x.userId);

      const before = await snapshot(h, x.tenantId, x.userId);
      const xActor = await adminDaOrg(h, x.tenantId);
      const elsewhere = await call(h, routeOf(x.userId, path), { headers: xActor.headers });

      assert.equal(elsewhere.status, 409, `T-13 incompativel ${path}: ${elsewhere.text}`);
      assert.equal(elsewhere.body.error?.reason, "identity_linked_elsewhere", `T-13 incompativel ${path}`);
      assert.deepEqual(await snapshot(h, x.tenantId, x.userId), before, `T-13 incompativel ${path}: nada muda`);
    }
  });

  test("T-14 grupo removido não ativa a proteção da marca", async () => {
    const h = await harness();
    const { org, groupId } = await gestorDoGrupo(h, "t14");

    await h.admin.economicGroup.update({ where: { id: groupId }, data: { deleted_at: new Date(Date.now() - 60_000) } });

    const actor = await adminDaOrg(h, org.tenantId);

    await assertSucesso(h, PASSWORD_PATH, actor.headers, org.userId, "T-14 senha");
    assert.equal(await deniedCount(h, org.tenantId, PASSWORD_PATH), 0, "T-14: nenhuma negacao");
  });

  // Barreira determinística: espera a transação do papel efêmero ficar BLOQUEADA numa trava cujo texto contenha
  // `fragment`. Espera com teto e falha declarada — não é retry de asserção (molde da suíte do 2º fator).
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

  test("T-15 corrida: religação confirmada entre a catraca e a trava recusa sem mudar senha segundo fator sessões nem auditoria de sucesso", async () => {
    const h = await harness();
    // Orçamento largo: quem decide a espera é a barreira, não o `lock_timeout` do reset.
    const raceApp = await h.startApp(
      await h.makeService({ budget: { maxWait: 10_000, timeout: 60_000, lockTimeoutMs: 30_000, statementTimeoutMs: 60_000 } }),
    );

    for (const path of [PASSWORD_PATH, SECOND_FACTOR_PATH] as const) {
      // O alvo NÃO é gestor na hora da catraca; a identidade M (gestora do grupo vigente) recebe o vínculo dele
      // por uma religação que confirma DEPOIS de a catraca resolver a identidade e ANTES das travas do reset.
      const { org, groupId } = await gestorDoGrupo(h, `t15${path.length}`, "manager", { mark: false });
      const managerIdentity = await newIdentity(h);

      await markManager(h, groupId, managerIdentity);

      const actor = await adminDaOrg(h, org.tenantId);
      const before = await snapshot(h, org.tenantId, org.userId);
      let release!: () => void;
      let markReady!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        markReady = resolve;
      });
      // Segura a leitura da marca: a catraca já resolveu a identidade do alvo e fica parada na consulta da marca.
      const holder = h.admin
        .$transaction(
          async (tx) => {
            await tx.$executeRaw`LOCK TABLE economic_group_managers IN ACCESS EXCLUSIVE MODE`;
            markReady();
            await gate;
          },
          { maxWait: 10_000, timeout: 60_000 },
        )
        .catch(() => undefined);

      await ready;

      const pending = call(h, routeOf(org.userId, path), { headers: actor.headers, baseUrl: raceApp.baseUrl });

      try {
        await waitForBlocked(h, "economic_group_managers");
        // A religação confirma com a catraca parada: o vínculo do par passa à identidade gestora.
        await h.admin.$executeRaw`
          UPDATE auth_identity_links SET identity_id = ${managerIdentity}::uuid, attached_via = 'religacao'
          WHERE tenant_id = ${org.tenantId}::uuid AND user_id = ${org.userId}::uuid
        `;
      } finally {
        release();
        await holder;
      }

      const response = await pending;

      assert.equal(response.status, 503, `T-15 ${path}: esperava 503, veio ${response.status}: ${response.text}`);
      assert.equal(response.body.error?.reason, "reset_unavailable", `T-15 ${path}`);
      assert.equal(response.text.includes("temporary_password"), false, `T-15 ${path}: sem provisoria`);

      const afterSnapshot = await snapshot(h, org.tenantId, org.userId);

      assert.deepEqual(
        { ...afterSnapshot, links: undefined },
        { ...before, links: undefined },
        `T-15 ${path}: senha, 2o fator, sessoes e auditorias de sucesso intactos`,
      );
      assert.equal(await deniedCount(h, org.tenantId, path), 0, `T-15 ${path}: nenhuma auditoria`);
    }
  });
}
