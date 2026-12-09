// B-GRAVE-M11-2FA-RESET — suíte PostgreSQL da redefinição do 2º fator por administrador.
//
// Arnês no molde de `tests/users-acesso-seg-reset-db.test.ts`: o serviço de identidade roda ligado ao
// papel EFÊMERO NOSUPERUSER NOBYPASSRLS (atributos conferidos no T-09); o `DATABASE_URL` é o
// administrador do cluster e só monta, mede e desmonta a fixture.
//
// O que este arquivo prova:
//   T-03 — caso feliz: enrollment `active` → `revoked` (com `revoked_at`, `failed_attempts` 0 e
//          `locked_until` null), códigos não usados invalidados (os já usados ficam como histórico),
//          desafios abertos revogados, sessões do alvo revogadas, auditoria `user.second_factor_reset`
//          com metadata na allowlist e nenhum segredo;
//   T-04 — o defeito fecha de ponta a ponta: depois do reset o obrigado cai em `enroll`, conclui o
//          cadastro com 10 códigos, o código de recuperação velho é recusado e o novo entra;
//   T-05 — as recusas fixas (self 409, outra organização 404, inativo 409, plataforma 403, religação
//          409) não mudam nada no banco;
//   T-06 — família no mesmo grupo econômico: revoga nos pares, `affected_patios` correto, auditoria
//          peer só com `origin_patio_name`; vínculo fora do grupo → 409 e nada muda;
//   T-07 — corrida reset × enroll com barreira determinística: nenhum enrollment `active` sobrevive;
//   T-08 — orçamento vencido com a trava segurada → 503 `reset_unavailable`, nada muda;
//   T-09 — papel efêmero NOSUPERUSER NOBYPASSRLS: alvo de outra organização → 404 sem ler nem escrever
//          linha alheia;
//   T-12..T-15 — régua de hierarquia ator × alvo (E-850, D-DONO-0712-2FA-HIERARQUIA-A, Q1 = A): papel
//          MAIOR OU IGUAL bloqueia, `tenant_admin` é exceção, MENOR é permitido; a recusa deixa o banco
//          INTACTO (atomicidade medida pela ROTA).
//
// Vermelho-controle: na ref sem o bloco (origin/main f4eac8332) a rota não existe — o POST devolve 404 e
// `resetSecondFactorByAdmin` não existe; cada caso falha por exercitar o produto, nunca por assert.fixo.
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

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-GRAVE-M11-2FA-RESET · banco real exige DATABASE_URL e um PostgreSQL migrado e semeado", {
    skip: "Defina DATABASE_URL, rode as migrações e o seed para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const RESET_PATH = "/reset-second-factor";
  const routeOf = (userId: string): string => `/api/v1/auth/users/${userId}${RESET_PATH}`;

  // Allowlist das chaves de metadata da auditoria: as padrão do gravador + as do bloco (§3.2 passo 9).
  const AUDIT_METADATA_ALLOWLIST = new Set([
    "actorType",
    "actorEmail",
    "outcome",
    "severity",
    "correlationId",
    "requestId",
    "ipAddress",
    "userAgent",
    "resourceType",
    "resourceId",
    "revoked_enrollments",
    "revoked_sessions",
    "affected_patios",
    "invalidated_recovery_codes",
    "origin_patio_name",
  ]);

  type Responses = Array<{ status: number; text: string; headers: string }>;

  // O ciclo do 2º fator que o bloco REAPROVEITA (§2.3 do plano) — usado no T-04.
  type SecurityService = {
    resolveLoginSecondFactor(input: {
      tenantId: string;
      userId: string;
      roleKeys: readonly string[];
      rolePermissions: readonly string[];
    }): Promise<"none" | "verify" | "enroll">;
    startMfaEnrollment(input: { tenantId: string; userId: string; email: string }): Promise<{ secret: string }>;
    confirmMfaEnrollment(input: {
      tenantId: string;
      userId: string;
      code: string;
    }): Promise<{ recoveryCodes: readonly string[] }>;
    verifyLoginSecondFactor(input: {
      tenantId: string;
      userId: string;
      permissions: readonly string[];
      code?: string;
    }): Promise<string | null>;
  };

  type Harness = {
    readonly admin: PrismaClient;
    readonly role: EphemeralRole;
    readonly tenantIds: string[];
    readonly groupIds: string[];
    readonly grantIds: string[];
    readonly baseUrl: string;
    readonly server: Server;
    readonly responses: Responses;
    readonly makeService: (budget?: Record<string, number>) => Promise<unknown>;
    readonly startApp: (service: unknown) => Promise<{ readonly baseUrl: string; readonly server: Server }>;
    readonly security: SecurityService;
  };

  // Funções puras do 2º fator, carregadas com o módulo (o teste nunca as reescreve).
  const crypto: {
    createTotpSecret: () => string;
    encryptTotpSecret: (secret: string, rootSecret: string) => { encrypted: string; iv: string; authTag: string };
    createRecoveryCode: () => string;
    formatRecoveryCode: (value: string) => string;
    hashOpaqueValue: (value: string) => string;
    generateTotp: (secret: string, at?: Date) => { code: string; step: bigint };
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
        { PrismaAccountSecurityRepository },
        { AccountSecurityService },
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
        import("../src/modules/auth/repositories/account-security.repository.js"),
        import("../src/modules/auth/services/account-security.service.js"),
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
        generateTotp: cryptoModule.generateTotp,
        rootSecret: getAccountSecurityRootSecret(),
      });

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

      const security: SecurityService = new AccountSecurityService(
        new PrismaAccountSecurityRepository(client),
        { isAvailable: () => false, deliverInvitation: async () => {}, deliverPasswordRecovery: async () => {} },
        crypto.rootSecret,
        () => new Date(),
      );

      const startApp = async (service: unknown) => {
        const app = express();

        app.use(express.json());
        app.use(
          "/api/v1/auth",
          createAuthRouter({
            getCoreSaasService: async () => coreSaas,
            getIdentityLinkService: async () => service as never,
            // O RBAC persistente da rota lê papéis, permissões e as concessões INDIVIDUAIS pelo papel efêmero.
            resolvePersistentAuthorization: createPersistentAuthorizationResolver(client),
          }),
        );

        const server = app.listen(0);

        return { baseUrl: await getBaseUrl(server), server };
      };

      const main = await startApp(await makeService());

      return {
        admin,
        role,
        tenantIds: [],
        groupIds: [],
        grantIds: [],
        baseUrl: main.baseUrl,
        server: main.server,
        responses: [],
        makeService,
        startApp,
        security,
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
      if (h.groupIds.length > 0) {
        await h.admin.economicGroupMember.deleteMany({ where: { group_id: { in: [...h.groupIds] } } });
        await h.admin.economicGroup.deleteMany({ where: { id: { in: [...h.groupIds] } } });
      }
      await cleanupIdentityFixture(h.admin, h.tenantIds);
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

    // Guarda corpo e cabeçalhos para a varredura de não vazamento (molde S1·g).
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
    const name = `Reset 2FA ${suffix}`;
    const org = await createOrgWithUser(h.admin, {
      name,
      slug: `reset2fa-${suffix.replace(/[^a-z0-9-]/g, "-")}`,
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
  // o caminho do achado F-01 que a régua de hierarquia fecha.
  async function actorOf(h: Harness, org: Org, roleKey: string, grantedPermissions: readonly string[] = []) {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const role =
      (await h.admin.role.findFirst({ where: { tenant_id: org.tenantId, key: roleKey } })) ??
      (await h.admin.role.create({
        data: { tenant_id: org.tenantId, key: roleKey, name: `Papel ${roleKey}`, scope: "tenant" },
      }));
    const user = await h.admin.user.create({
      data: {
        tenant_id: org.tenantId,
        name: `Ator ${roleKey}`,
        email: `ator-${roleKey}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`,
        status: "active",
      },
    });

    await h.admin.userRoleAssignment.create({ data: { tenant_id: org.tenantId, user_id: user.id, role_id: role.id } });

    for (const key of grantedPermissions) {
      const permission = await h.admin.permission.upsert({
        where: { key },
        update: {},
        create: { key, description: `Permissao ${key}` },
      });
      const grant = await h.admin.userPermissionGrant.create({
        data: {
          tenant_id: org.tenantId,
          user_id: user.id,
          permission_id: permission.id,
          effect: "allow",
          reason: "concessao-individual-do-teste",
          expires_at: new Date(Date.now() + 3_600_000),
          created_by: user.id,
          updated_by: user.id,
        },
      });

      h.grantIds.push(grant.id);
    }

    const token = await signAccessToken({
      user_id: user.id,
      tenant_id: org.tenantId,
      email: user.email,
      roles: [roleKey],
    });

    return { userId: user.id, headers: { authorization: `Bearer ${token}` } };
  }

  // Alvo com papel próprio: a régua de hierarquia lê o papel MAIS ALTO do alvo nesta organização.
  async function targetOf(h: Harness, org: Org, roleKey: string, options: { readonly status?: string } = {}) {
    const role =
      (await h.admin.role.findFirst({ where: { tenant_id: org.tenantId, key: roleKey } })) ??
      (await h.admin.role.create({
        data: { tenant_id: org.tenantId, key: roleKey, name: `Papel ${roleKey}`, scope: "tenant" },
      }));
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

  // Enrollment real, com os contadores SUJOS de propósito: o reset tem de zerar `failed_attempts` e
  // derrubar `locked_until` (§3.3 do plano).
  async function seedEnrollment(h: Harness, tenantId: string, userId: string, status = "active") {
    const secret = crypto.createTotpSecret();
    const encrypted = crypto.encryptTotpSecret(secret, crypto.rootSecret);
    const enrollment = await h.admin.mfaEnrollment.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        encrypted_secret: encrypted.encrypted,
        secret_iv: encrypted.iv,
        secret_auth_tag: encrypted.authTag,
        status,
        verified_at: status === "active" ? new Date() : null,
        failed_attempts: 2,
        locked_until: new Date(Date.now() + 60_000),
        created_by: userId,
        updated_by: userId,
      },
    });

    return { enrollmentId: enrollment.id, secret };
  }

  // `unused` códigos vivos + `used` códigos já consumidos (histórico que o reset NÃO apaga).
  async function seedRecoveryCodes(
    h: Harness,
    tenantId: string,
    userId: string,
    enrollmentId: string,
    counts: { readonly unused: number; readonly used: number },
  ) {
    const unused: string[] = [];
    const used: string[] = [];

    for (let index = 0; index < counts.unused + counts.used; index += 1) {
      const code = crypto.formatRecoveryCode(crypto.createRecoveryCode());
      const consumed = index >= counts.unused;

      await h.admin.mfaRecoveryCode.create({
        data: {
          tenant_id: tenantId,
          user_id: userId,
          enrollment_id: enrollmentId,
          code_hash: crypto.hashOpaqueValue(code),
          used_at: consumed ? new Date(Date.now() - 60_000) : null,
          created_by: userId,
          updated_by: userId,
        },
      });

      (consumed ? used : unused).push(code);
    }

    return { unused, used };
  }

  async function seedOpenChallenge(h: Harness, tenantId: string, userId: string) {
    return h.admin.mfaLoginChallenge.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        token_hash: hashOf(randomUUID()),
        purpose: "verify",
        origin: "login",
        expires_at: new Date(Date.now() + 300_000),
      },
    });
  }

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
    readonly enrollment: {
      readonly status: string;
      readonly revokedAt: string | null;
      readonly failedAttempts: number;
      readonly lockedUntil: string | null;
      readonly encryptedSecret: string;
    } | null;
    readonly unusedCodes: number;
    readonly usedCodes: number;
    readonly openChallenges: number;
    readonly liveSessions: number;
    readonly resetAudits: number;
    readonly peerAudits: number;
  };

  // Fotografia completa do 2º fator do par: é o "nada muda" de todas as recusas.
  async function snapshot(h: Harness, tenantId: string, userId: string): Promise<Snapshot> {
    const row = await h.admin.mfaEnrollment.findFirst({
      where: { tenant_id: tenantId, user_id: userId },
      select: {
        status: true,
        revoked_at: true,
        failed_attempts: true,
        locked_until: true,
        encrypted_secret: true,
      },
    });

    return {
      enrollment: row
        ? {
            status: row.status,
            revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
            failedAttempts: row.failed_attempts,
            lockedUntil: row.locked_until ? row.locked_until.toISOString() : null,
            encryptedSecret: row.encrypted_secret,
          }
        : null,
      unusedCodes: await h.admin.mfaRecoveryCode.count({
        where: { tenant_id: tenantId, user_id: userId, used_at: null },
      }),
      usedCodes: await h.admin.mfaRecoveryCode.count({
        where: { tenant_id: tenantId, user_id: userId, used_at: { not: null } },
      }),
      openChallenges: await h.admin.mfaLoginChallenge.count({
        where: { tenant_id: tenantId, user_id: userId, consumed_at: null, revoked_at: null },
      }),
      liveSessions: await h.admin.authSession.count({
        where: { tenant_id: tenantId, user_id: userId, revoked_at: null },
      }),
      resetAudits: await h.admin.auditLog.count({
        where: { tenant_id: tenantId, action: "user.second_factor_reset" },
      }),
      peerAudits: await h.admin.auditLog.count({
        where: { tenant_id: tenantId, action: "user.second_factor_reset_by_group_patio" },
      }),
    };
  }

  function assertSameSnapshot(actual: Snapshot, expected: Snapshot, label: string): void {
    assert.deepEqual(actual, expected, `nada podia mudar no 2o fator (${label})`);
  }

  // Família: vínculos de identidade NÃO-religação + grupo econômico (molde `novaFamilia` de
  // tests/bapporg2s_familia-helper.ts).
  async function novaFamilia(
    h: Harness,
    tag: string,
    pairs: number,
    options: { readonly inGroup?: readonly boolean[]; readonly roleKey?: string } = {},
  ) {
    const suffix = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const email = `fam2fa-${suffix}@example.test`;
    const password = "SenhaFamilia!123";
    const orgs: Org[] = [];

    for (let index = 0; index < pairs; index += 1) {
      const name = `Familia 2FA ${String.fromCharCode(88 + index)} ${suffix}`;
      const base = await createOrgWithUser(h.admin, {
        name,
        slug: `fam2fa-${index}-${suffix}`,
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

      // O par `concessao` carrega o registro de criação com a origem, como a concessão real grava.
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

    const group = await h.admin.economicGroup.create({ data: { name: `Grupo 2FA ${suffix}` } });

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

  // Segura o vínculo da outra organização com FOR UPDATE (molde `holdOtherLink` da S1·e/S1·f).
  async function holdOtherLink(h: Harness, other: Org, options: { readonly autoReleaseMs?: number } = {}) {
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
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM auth_identity_links
            WHERE tenant_id = ${other.tenantId}::uuid AND user_id = ${other.userId}::uuid
            FOR UPDATE
          `;

          markReady();
          await gate;
        },
        { maxWait: 10_000, timeout: 30_000 },
      )
      .catch(() => undefined);

    await ready;

    const timer = options.autoReleaseMs === undefined ? undefined : setTimeout(() => release(), options.autoReleaseMs);

    return async () => {
      if (timer) {
        clearTimeout(timer);
      }

      release();
      await done;
    };
  }

  // Segura a trava NOMEADA do fluxo `mfa` do par — a MESMA chave de `lockUserSecurityFlow`.
  async function holdMfaFlowLock(h: Harness, tenantId: string, userId: string) {
    const key = `account_security:${tenantId}:${userId}:mfa`;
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
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;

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
  test("T-03 db reset feliz: enrollment revoked, codigos nao usados invalidados, desafios revogados, sessoes revogadas, auditoria user.second_factor_reset allowlist", async () => {
    const h = await harness();
    const org = await newOrg(h, "t03", `t03-${Date.now()}@example.test`, "SenhaAlvoT03!", {
      roleKey: "tenant_admin",
    });
    const { enrollmentId, secret } = await seedEnrollment(h, org.tenantId, org.userId, "active");
    const codes = await seedRecoveryCodes(h, org.tenantId, org.userId, enrollmentId, { unused: 3, used: 2 });
    const challenge = await seedOpenChallenge(h, org.tenantId, org.userId);
    const session = await seedSession(h, org.tenantId, org.userId);
    const admin = await actorOf(h, org, "tenant_admin", ["users.manage"]);

    const response = await call(h, routeOf(org.userId), { headers: admin.headers, body: {} });

    assert.equal(response.status, 200, `esperava 200, veio ${response.status}: ${response.text}`);
    assert.deepEqual(Object.keys(response.body.data).sort(), [
      "affected_patios",
      "revoked_enrollments",
      "revoked_sessions",
      "user_id",
    ]);
    assert.equal(response.body.data.user_id, org.userId);
    assert.equal(response.body.data.revoked_enrollments, 1);
    assert.equal(response.body.data.revoked_sessions, 1);
    assert.equal(response.body.data.affected_patios, 1);
    assert.equal(response.text.includes(secret), false, "o segredo do TOTP nunca sai na resposta");
    for (const code of [...codes.unused, ...codes.used]) {
      assert.equal(response.text.includes(code), false, "nenhum codigo de recuperacao sai na resposta");
    }

    const enrollment = await h.admin.mfaEnrollment.findUniqueOrThrow({
      where: { tenant_id_user_id: { tenant_id: org.tenantId, user_id: org.userId } },
    });

    assert.equal(enrollment.status, "revoked", "o enrollment foi revogado");
    assert.ok(enrollment.revoked_at instanceof Date, "revoked_at foi gravado");
    assert.equal(enrollment.failed_attempts, 0, "o contador de tentativas zera");
    assert.equal(enrollment.locked_until, null, "o bloqueio cai");
    assert.equal(enrollment.id, enrollmentId, "e a MESMA linha, revogada (sem enrollment novo)");
    assert.equal(enrollment.encrypted_secret.length > 0, true, "o segredo cifrado nao e apagado nem exposto");

    assert.equal(
      await h.admin.mfaRecoveryCode.count({
        where: { tenant_id: org.tenantId, enrollment_id: enrollmentId, used_at: null },
      }),
      0,
      "nenhum codigo vivo sobrevive",
    );
    assert.equal(
      await h.admin.mfaRecoveryCode.count({
        where: { tenant_id: org.tenantId, enrollment_id: enrollmentId, used_at: { not: null } },
      }),
      5,
      "os 3 vivos foram invalidados e os 2 ja usados seguem como historico",
    );

    const challengeAfter = await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: challenge.id } });

    assert.ok(challengeAfter.revoked_at instanceof Date, "o desafio aberto foi revogado");
    assert.equal(challengeAfter.consumed_at, null, "revogado nao e consumido");

    const sessionAfter = await h.admin.authSession.findUniqueOrThrow({ where: { id: session.id } });

    assert.ok(sessionAfter.revoked_at instanceof Date, "a sessao do alvo caiu");
    assert.equal(
      await h.admin.authSession.count({ where: { tenant_id: org.tenantId, user_id: org.userId, revoked_at: null } }),
      0,
      "nenhuma sessao viva do alvo",
    );

    const audit = await h.admin.auditLog.findFirst({
      where: { tenant_id: org.tenantId, action: "user.second_factor_reset", entity_id: org.userId },
    });

    assert.ok(audit, "o reset fica auditado na organizacao do ator");
    assert.equal(audit?.actor_user_id, admin.userId, "ator = o administrador que redefiniu");
    assert.equal(audit?.entity, "user");

    const metadata = (audit?.metadata ?? {}) as Record<string, unknown>;

    // `audit_logs` não tem coluna de ator/desfecho/severidade: o gravador os carrega na metadata.
    assert.equal(metadata.actorType, "user");
    assert.equal(metadata.outcome, "success");
    assert.equal(metadata.severity, "warning");

    assert.equal(metadata.revoked_enrollments, 1);
    assert.equal(metadata.revoked_sessions, 1);
    assert.equal(metadata.affected_patios, 1);
    assert.equal(metadata.invalidated_recovery_codes, 3, "so os codigos vivos entram na contagem");
    for (const key of Object.keys(metadata)) {
      assert.equal(AUDIT_METADATA_ALLOWLIST.has(key), true, `chave de metadata fora da allowlist: ${key}`);
    }

    const serialized = JSON.stringify(audit);

    assert.equal(serialized.includes(secret), false, "o segredo do TOTP nao vai para a auditoria");
    assert.equal(serialized.includes(enrollment.encrypted_secret), false, "nem o segredo cifrado");
    assert.equal(serialized.includes(enrollment.secret_iv), false, "nem o IV");
    assert.equal(serialized.includes(enrollment.secret_auth_tag), false, "nem o auth tag");
    for (const code of [...codes.unused, ...codes.used]) {
      assert.equal(serialized.includes(code), false, "nenhum codigo de recuperacao vai para a auditoria");
    }
    assert.equal(/code_hash|password|token/i.test(serialized), false, "nenhum hash nem segredo na auditoria");
  });

  test("T-04 db pos-reset: obrigado cai em enroll e conclui cadastro com 10 codigos; codigo de recuperacao velho recusado", async () => {
    const h = await harness();
    const org = await newOrg(h, "t04", `t04-${Date.now()}@example.test`, "SenhaAlvoT04!", {
      roleKey: "tenant_admin",
    });
    const { enrollmentId } = await seedEnrollment(h, org.tenantId, org.userId, "active");
    const codes = await seedRecoveryCodes(h, org.tenantId, org.userId, enrollmentId, { unused: 2, used: 0 });
    const admin = await actorOf(h, org, "tenant_admin", ["users.manage"]);

    // Antes do reset o obrigado esta em `verify` (o aparelho existe).
    assert.equal(
      await h.security.resolveLoginSecondFactor({
        tenantId: org.tenantId,
        userId: org.userId,
        roleKeys: ["tenant_admin"],
        rolePermissions: [],
      }),
      "verify",
      "com enrollment ativo a politica pede verify",
    );

    const response = await call(h, routeOf(org.userId), { headers: admin.headers, body: {} });

    assert.equal(response.status, 200, `esperava 200, veio ${response.status}: ${response.text}`);
    assert.equal(response.body.data.revoked_enrollments, 1);

    // Depois do reset o obrigado cai em `enroll`: e o cadastro forcado do 05F que destranca a pessoa.
    assert.equal(
      await h.security.resolveLoginSecondFactor({
        tenantId: org.tenantId,
        userId: org.userId,
        roleKeys: ["tenant_admin"],
        rolePermissions: [],
      }),
      "enroll",
      "depois do reset a politica pede enroll",
    );

    // O cadastro forçado conclui: enrollment novo ativo + 10 códigos.
    const started = await h.security.startMfaEnrollment({
      tenantId: org.tenantId,
      userId: org.userId,
      email: org.email,
    });

    assert.ok(started.secret.length > 0, "o novo segredo foi emitido");

    const confirmed = await h.security.confirmMfaEnrollment({
      tenantId: org.tenantId,
      userId: org.userId,
      code: crypto.generateTotp(started.secret).code,
    });

    assert.equal(confirmed.recoveryCodes.length, 10, "o re-enroll entrega 10 codigos novos");

    const enrollment = await h.admin.mfaEnrollment.findUniqueOrThrow({
      where: { tenant_id_user_id: { tenant_id: org.tenantId, user_id: org.userId } },
    });

    assert.equal(enrollment.status, "active", "o novo enrollment esta ativo");
    assert.equal(enrollment.revoked_at, null, "a revogacao anterior foi limpa pelo re-enroll");
    assert.equal(
      await h.admin.mfaRecoveryCode.count({
        where: { tenant_id: org.tenantId, enrollment_id: enrollment.id, used_at: null },
      }),
      10,
      "os 10 codigos novos estao vivos",
    );
    // O re-enroll faz UPSERT na mesma linha (@@unique tenant_id+user_id): os códigos VELHOS somem.
    assert.equal(
      await h.admin.mfaRecoveryCode.count({
        where: {
          tenant_id: org.tenantId,
          enrollment_id: enrollmentId,
          code_hash: { in: codes.unused.map((code) => crypto.hashOpaqueValue(code)) },
        },
      }),
      0,
      "os codigos anteriores ao reset foram apagados pelo re-enroll",
    );

    // O código de recuperação VELHO é recusado pelo produto; um NOVO entra (controle positivo).
    await assert.rejects(
      h.security.verifyLoginSecondFactor({
        tenantId: org.tenantId,
        userId: org.userId,
        permissions: [],
        code: codes.unused[0]!,
      }),
      (error: any) => error.reason === "invalid_mfa_code",
      "o codigo anterior ao reset nao entra mais",
    );
    assert.equal(
      await h.security.verifyLoginSecondFactor({
        tenantId: org.tenantId,
        userId: org.userId,
        permissions: [],
        code: confirmed.recoveryCodes[0]!,
      }),
      "recovery_code",
      "o codigo novo entra",
    );
  });
  test("T-05 db recusas fixas: self 409, outra org 404, inativo 409, plataforma 403, religacao 409 — nada muda", async () => {
    const h = await harness();

    // (a) self — o próprio administrador não redefine o seu próprio 2º fator.
    {
      const org = await newOrg(h, "t05-self", `t05a-${Date.now()}@example.test`, "SenhaSelfT05!");
      const admin = await actorOf(h, org, "tenant_admin", ["users.manage"]);
      const { enrollmentId } = await seedEnrollment(h, org.tenantId, admin.userId, "active");
      await seedRecoveryCodes(h, org.tenantId, admin.userId, enrollmentId, { unused: 1, used: 0 });
      await seedSession(h, org.tenantId, admin.userId);
      const before = await snapshot(h, org.tenantId, admin.userId);

      const response = await call(h, routeOf(admin.userId), { headers: admin.headers, body: {} });

      assert.equal(response.status, 409, `self deve dar 409, veio ${response.status}: ${response.text}`);
      assert.equal(response.body.error.reason, "cannot_reset_self");
      assert.equal(response.body.error.code, "CONFLICT");
      assertSameSnapshot(await snapshot(h, org.tenantId, admin.userId), before, "self");
    }

    // (b) alvo de outra organização — 404, sem vazar existência.
    {
      const home = await newOrg(h, "t05-casa", `t05b1-${Date.now()}@example.test`, "SenhaCasaT05!");
      const other = await newOrg(h, "t05-outra", `t05b2-${Date.now()}@example.test`, "SenhaOutraT05!");
      const { enrollmentId } = await seedEnrollment(h, other.tenantId, other.userId, "active");
      await seedRecoveryCodes(h, other.tenantId, other.userId, enrollmentId, { unused: 1, used: 0 });
      await seedSession(h, other.tenantId, other.userId);
      const admin = await actorOf(h, home, "tenant_admin", ["users.manage"]);
      const before = await snapshot(h, other.tenantId, other.userId);

      const response = await call(h, routeOf(other.userId), { headers: admin.headers, body: {} });

      assert.equal(response.status, 404, `outra organizacao deve dar 404, veio ${response.status}: ${response.text}`);
      assert.equal(response.body.error.reason, "user_not_found");
      assert.equal(
        `${response.text}\n${response.headers}`.includes(other.tenantId),
        false,
        "a recusa nao carrega o id da outra organizacao",
      );
      assert.equal(
        `${response.text}\n${response.headers}`.includes(other.name),
        false,
        "a recusa nao carrega o nome da outra organizacao",
      );
      assertSameSnapshot(await snapshot(h, other.tenantId, other.userId), before, "outra organizacao");
    }

    // (c) alvo inativo — 409.
    {
      const org = await newOrg(h, "t05-inativo", `t05c-${Date.now()}@example.test`, "SenhaInativoT05!");
      const inactive = await targetOf(h, org, "field_technician", { status: "inactive" });
      const { enrollmentId } = await seedEnrollment(h, org.tenantId, inactive.userId, "active");
      await seedSession(h, org.tenantId, inactive.userId);
      const admin = await actorOf(h, org, "tenant_admin", ["users.manage"]);
      const before = await snapshot(h, org.tenantId, inactive.userId);

      const response = await call(h, routeOf(inactive.userId), { headers: admin.headers, body: {} });

      assert.equal(response.status, 409, `inativo deve dar 409, veio ${response.status}: ${response.text}`);
      assert.equal(response.body.error.reason, "user_inactive");
      assert.equal(response.body.error.code, "CONFLICT");
      assertSameSnapshot(await snapshot(h, org.tenantId, inactive.userId), before, "inativo");
    }

    // (d) alvo com papel de PLATAFORMA — 403 target_not_manageable (paridade com o reset de senha).
    {
      const { PLATFORM_ROLES } = await import("../src/modules/core-saas/permissions/catalog.js");
      const org = await newOrg(h, "t05-plataforma", `t05d-${Date.now()}@example.test`, "SenhaPlataformaT05!");
      const admin = await actorOf(h, org, "tenant_admin", ["users.manage"]);

      for (const platformRole of PLATFORM_ROLES) {
        const target = await targetOf(h, org, "field_technician");
        const existingPlatformRole = await h.admin.role.findFirst({ where: { tenant_id: null, key: platformRole } });
        const platform =
          existingPlatformRole ??
          (await h.admin.role.create({
            data: { tenant_id: null, key: platformRole, name: `Papel ${platformRole}`, scope: "platform" },
          }));

        try {
          await h.admin.userRoleAssignment.create({
            data: { tenant_id: org.tenantId, user_id: target.userId, role_id: platform.id },
          });

          const { enrollmentId } = await seedEnrollment(h, org.tenantId, target.userId, "active");
          await seedSession(h, org.tenantId, target.userId);
          const before = await snapshot(h, org.tenantId, target.userId);

          const response = await call(h, routeOf(target.userId), { headers: admin.headers, body: {} });

          assert.equal(response.status, 403, `${platformRole} deve dar 403, veio ${response.status}: ${response.text}`);
          assert.equal(response.body.error.reason, "target_not_manageable", platformRole);
          assert.equal(
            response.body.error.message,
            "This account cannot be managed by an organization administrator.",
            platformRole,
          );
          assert.equal(
            `${response.text}\n${response.headers}`.includes(platform.id),
            false,
            `a recusa nao carrega o id do papel ${platformRole}`,
          );
          assertSameSnapshot(await snapshot(h, org.tenantId, target.userId), before, `plataforma ${platformRole}`);
        } finally {
          // Não deixar estado GLOBAL para trás: o job backend-postgres roda todas as suítes -db contra o
          // MESMO banco (scripts/run-postgres-tests.mjs), e uma linha global de `platform_admin`
          // sobrevivente quebra as suítes de paridade/grants — ele é pseudo-papel (só claims do JWT) e
          // o seed o exclui de propósito.
          await h.admin.userRoleAssignment.deleteMany({
            where: { tenant_id: org.tenantId, user_id: target.userId, role_id: platform.id },
          });
          if (existingPlatformRole === null) {
            await h.admin.role.delete({ where: { id: platform.id } });
          }
        }
      }
    }

    // (e) vínculo por RELIGAÇÃO na mesma identidade — 409 identity_linked_elsewhere.
    {
      const family = await novaFamilia(h, "t05-religacao", 2);
      const [home, other] = family.orgs as [Org, Org];

      await h.admin.$executeRaw`
        UPDATE auth_identity_links SET attached_via = 'religacao'
        WHERE tenant_id = ${other.tenantId}::uuid AND user_id = ${other.userId}::uuid
      `;

      const { enrollmentId } = await seedEnrollment(h, home.tenantId, home.userId, "active");
      await seedEnrollment(h, other.tenantId, other.userId, "active");
      await seedSession(h, home.tenantId, home.userId);
      const admin = await actorOf(h, home, "tenant_admin", ["users.manage"]);
      const beforeHome = await snapshot(h, home.tenantId, home.userId);
      const beforeOther = await snapshot(h, other.tenantId, other.userId);

      const response = await call(h, routeOf(home.userId), { headers: admin.headers, body: {} });

      assert.equal(response.status, 409, `religacao deve dar 409, veio ${response.status}: ${response.text}`);
      assert.equal(response.body.error.reason, "identity_linked_elsewhere");
      assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "religacao: casa");
      assertSameSnapshot(await snapshot(h, other.tenantId, other.userId), beforeOther, "religacao: outra");
    }
  });
  test("T-06 db familia no grupo: revoga nos pares, affected_patios correto, auditoria peer so origin_patio_name; fora do grupo 409", async () => {
    const h = await harness();

    // (a) família de 3 pátios no MESMO grupo econômico: o reset alcança os três pares.
    {
      const family = await novaFamilia(h, "t06-dentro", 3);
      const [home, peerB, peerC] = family.orgs as [Org, Org, Org];

      for (const org of [home, peerB, peerC]) {
        const { enrollmentId } = await seedEnrollment(h, org.tenantId, org.userId, "active");

        await seedRecoveryCodes(h, org.tenantId, org.userId, enrollmentId, { unused: 1, used: 0 });
        await seedSession(h, org.tenantId, org.userId);
      }

      const admin = await actorOf(h, home, "tenant_admin", ["users.manage"]);
      const response = await call(h, routeOf(home.userId), { headers: admin.headers, body: {} });

      assert.equal(response.status, 200, `esperava 200, veio ${response.status}: ${response.text}`);
      assert.equal(response.body.data.affected_patios, 3, "os tres patios do grupo foram alcancados");
      assert.equal(response.body.data.revoked_enrollments, 3, "um enrollment revogado por par");
      assert.equal(response.body.data.revoked_sessions, 3, "as sessoes caem em todos os pares");

      for (const org of [home, peerB, peerC]) {
        const enrollment = await h.admin.mfaEnrollment.findUniqueOrThrow({
          where: { tenant_id_user_id: { tenant_id: org.tenantId, user_id: org.userId } },
        });

        assert.equal(enrollment.status, "revoked", `o par ${org.name} teve o enrollment revogado`);
        assert.equal(
          await h.admin.mfaRecoveryCode.count({
            where: { tenant_id: org.tenantId, user_id: org.userId, used_at: null },
          }),
          0,
          `nenhum codigo vivo no par ${org.name}`,
        );
        assert.equal(
          await h.admin.authSession.count({
            where: { tenant_id: org.tenantId, user_id: org.userId, revoked_at: null },
          }),
          0,
          `nenhuma sessao viva no par ${org.name}`,
        );
      }

      const ownAudit = await h.admin.auditLog.findFirst({
        where: { tenant_id: home.tenantId, action: "user.second_factor_reset", entity_id: home.userId },
      });

      assert.ok(ownAudit, "a organizacao do ator tem a auditoria do reset");
      assert.equal(((ownAudit?.metadata ?? {}) as Record<string, unknown>).affected_patios, 3);

      // Auditoria peer: uma por par alcançado, ator de SISTEMA, só o NOME do pátio de origem.
      for (const org of [peerB, peerC]) {
        const peerAudit = await h.admin.auditLog.findFirst({
          where: {
            tenant_id: org.tenantId,
            action: "user.second_factor_reset_by_group_patio",
            entity_id: org.userId,
          },
        });

        assert.ok(peerAudit, `o par ${org.name} tem a auditoria peer`);
        assert.equal(peerAudit?.actor_user_id, null, "a auditoria peer e de sistema, sem o ator de fora");

        const metadata = (peerAudit?.metadata ?? {}) as Record<string, unknown>;

        assert.equal(metadata.actorType, "system", "a auditoria peer e de sistema");

        assert.equal(metadata.origin_patio_name, home.name, "so o nome do patio que gerou");
        for (const key of Object.keys(metadata)) {
          assert.equal(AUDIT_METADATA_ALLOWLIST.has(key), true, `chave peer fora da allowlist: ${key}`);
        }

        const serialized = JSON.stringify(peerAudit);

        assert.equal(
          serialized.includes(home.tenantId),
          false,
          "a auditoria peer nao carrega o id do patio de origem",
        );
        assert.equal(serialized.includes(admin.userId), false, "a auditoria peer nao carrega o ator de fora");
        for (const sibling of [peerB, peerC].filter((candidate) => candidate.tenantId !== org.tenantId)) {
          assert.equal(serialized.includes(sibling.tenantId), false, "nenhum id de patio irmao");
          assert.equal(serialized.includes(sibling.name), false, "nenhum nome de patio irmao");
        }
      }

      // A resposta (corpo e cabeçalhos) não carrega id nem nome de outra organização.
      const swept = h.responses[h.responses.length - 1]!;

      assert.equal(swept.status, 200);
      for (const org of [peerB, peerC]) {
        assert.equal(
          `${swept.text}\n${swept.headers}`.includes(org.tenantId),
          false,
          "a resposta nao carrega o id do par",
        );
        assert.equal(
          `${swept.text}\n${swept.headers}`.includes(org.name),
          false,
          "a resposta nao carrega o nome do par",
        );
      }
    }

    // (b) vínculo FORA do grupo vigente com usuário ativo: 409 e nada muda nos dois lados.
    {
      const family = await novaFamilia(h, "t06-fora", 2, { inGroup: [true, false] });
      const [home, outside] = family.orgs as [Org, Org];
      const { enrollmentId } = await seedEnrollment(h, home.tenantId, home.userId, "active");

      await seedRecoveryCodes(h, home.tenantId, home.userId, enrollmentId, { unused: 1, used: 0 });
      await seedEnrollment(h, outside.tenantId, outside.userId, "active");
      await seedSession(h, home.tenantId, home.userId);

      const admin = await actorOf(h, home, "tenant_admin", ["users.manage"]);
      const beforeHome = await snapshot(h, home.tenantId, home.userId);
      const beforeOutside = await snapshot(h, outside.tenantId, outside.userId);

      const response = await call(h, routeOf(home.userId), { headers: admin.headers, body: {} });

      assert.equal(response.status, 409, `fora do grupo deve dar 409, veio ${response.status}: ${response.text}`);
      assert.equal(response.body.error.reason, "identity_linked_elsewhere");
      assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "fora do grupo: casa");
      assertSameSnapshot(await snapshot(h, outside.tenantId, outside.userId), beforeOutside, "fora do grupo: outra");
    }
  });
  test("T-07 db corrida reset x enroll com barreira: estado final consistente, sem janela active sobrevivente", async () => {
    const h = await harness();
    const org = await newOrg(h, "t07", `t07-${Date.now()}@example.test`, "SenhaCorridaT07!", {
      roleKey: "tenant_admin",
    });
    const admin = await actorOf(h, org, "tenant_admin", ["users.manage"]);

    // Orçamento folgado: quem decide aqui é a barreira, não o prazo (lock_timeout alto de propósito).
    const service = await h.makeService({
      maxWait: 5_000,
      timeout: 30_000,
      lockTimeoutMs: 25_000,
      statementTimeoutMs: 25_000,
    });
    const app = await h.startApp(service);
    const unlock = await holdMfaFlowLock(h, org.tenantId, org.userId);
    let released = false;
    const release = async () => {
      if (released) {
        return;
      }

      released = true;
      await unlock();
    };

    try {
      const resetting = call(h, routeOf(org.userId), { headers: admin.headers, body: {}, baseUrl: app.baseUrl });

      await waitForBlocked(h, "pg_advisory_xact_lock");

      // Um enrollment ATIVO é criado enquanto o reset espera na trava: ele NÃO pode sobreviver.
      const { enrollmentId } = await seedEnrollment(h, org.tenantId, org.userId, "active");

      await release();

      const response = await resetting;

      assert.equal(response.status, 200, `esperava 200, veio ${response.status}: ${response.text}`);
      assert.equal(
        response.body.data.revoked_enrollments,
        1,
        "o enrollment criado durante a espera foi revogado pelo reset",
      );

      const enrollment = await h.admin.mfaEnrollment.findUniqueOrThrow({
        where: { tenant_id_user_id: { tenant_id: org.tenantId, user_id: org.userId } },
      });

      assert.equal(enrollment.id, enrollmentId, "e a mesma linha criada durante a espera");
      assert.equal(enrollment.status, "revoked", "nenhum enrollment active sobrevive ao reset");
      assert.ok(enrollment.revoked_at instanceof Date, "revoked_at foi gravado");
    } finally {
      await release();
      await closeServer(app.server);
    }
  });

  test("T-08 db orcamento expira com trava segurada: 503 reset_unavailable, nada muda", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "t08", 2);
    const [home, other] = family.orgs as [Org, Org];

    await seedEnrollment(h, home.tenantId, home.userId, "active");
    await seedEnrollment(h, other.tenantId, other.userId, "active");
    await seedSession(h, home.tenantId, home.userId);

    const admin = await actorOf(h, home, "tenant_admin", ["users.manage"]);
    const beforeHome = await snapshot(h, home.tenantId, home.userId);
    const beforeOther = await snapshot(h, other.tenantId, other.userId);

    // O prazo da transação (600 ms) vence ANTES da trava soltar (1,5 s); lock_timeout e
    // statement_timeout ficam ALTOS de propósito: quem corta aqui é o prazo (molde S1·f).
    const service = await h.makeService({
      maxWait: 5_000,
      timeout: 600,
      lockTimeoutMs: 10_000,
      statementTimeoutMs: 10_000,
    });
    const app = await h.startApp(service);
    const unlock = await holdOtherLink(h, other, { autoReleaseMs: 1_500 });

    try {
      const response = await call(h, routeOf(home.userId), {
        headers: admin.headers,
        body: {},
        baseUrl: app.baseUrl,
      });

      assert.equal(response.status, 503, `esperava 503, veio ${response.status}: ${response.text}`);
      assert.equal(response.body.error.reason, "reset_unavailable");
      assert.equal(response.body.error.code, "SERVICE_UNAVAILABLE");
    } finally {
      await unlock();
      await closeServer(app.server);
    }

    assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "prazo vencido: casa");
    assertSameSnapshot(await snapshot(h, other.tenantId, other.userId), beforeOther, "prazo vencido: outra");
  });

  test("T-09 db papel efemero NOBYPASSRLS: alvo de outra org 404, sem ler/escrever linha alheia", async () => {
    const h = await harness();

    const roles = await h.admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${h.role.roleName}
    `;

    assert.deepEqual(roles, [{ rolsuper: false, rolbypassrls: false }], "o codigo sob teste roda sem BYPASSRLS");

    const home = await newOrg(h, "t09-casa", `t09a-${Date.now()}@example.test`, "SenhaCasaT09!");
    const other = await newOrg(h, "t09-outra", `t09b-${Date.now()}@example.test`, "SenhaOutraT09!");
    const { enrollmentId, secret } = await seedEnrollment(h, other.tenantId, other.userId, "active");

    await seedRecoveryCodes(h, other.tenantId, other.userId, enrollmentId, { unused: 1, used: 0 });
    await seedSession(h, other.tenantId, other.userId);

    const admin = await actorOf(h, home, "tenant_admin", ["users.manage"]);
    const before = await snapshot(h, other.tenantId, other.userId);

    const response = await call(h, routeOf(other.userId), { headers: admin.headers, body: {} });

    assert.equal(response.status, 404, `alvo de outra org deve dar 404, veio ${response.status}: ${response.text}`);
    assert.equal(response.body.error.reason, "user_not_found");
    assert.equal(response.text.includes(secret), false, "nenhum segredo da outra organizacao vaza");
    assertSameSnapshot(
      await snapshot(h, other.tenantId, other.userId),
      before,
      "RLS: nada foi lido nem escrito na outra organizacao",
    );
    assert.equal(
      await h.admin.auditLog.count({ where: { tenant_id: other.tenantId, action: "user.second_factor_reset" } }),
      0,
      "nenhuma auditoria na organizacao alheia",
    );
    assert.equal(
      await h.admin.auditLog.count({ where: { tenant_id: home.tenantId, action: "user.second_factor_reset" } }),
      0,
      "nenhuma auditoria de sucesso na organizacao do ator",
    );
  });
  // -----------------------------------------------------------------------------------------------
  // Régua de hierarquia ator × alvo (E-850 + D-DONO-0712-2FA-HIERARQUIA-A, Q1 = opção A): ator com
  // `users.manage` por CONCESSÃO INDIVIDUAL só redefine o 2º fator de alvo com papel MENOR;
  // `tenant_admin` e papel de plataforma são exceção. A recusa deixa o banco INTACTO — atomicidade
  // medida pela ROTA (resposta de erro → nada mudou), como exige a lição "regra que mora no banco".
  // -----------------------------------------------------------------------------------------------
  async function hierarchyCase(
    h: Harness,
    tag: string,
    actorRole: string,
    targetRole: string,
    expected: { readonly status: number; readonly reason?: string },
  ) {
    const org = await newOrg(h, tag, `${tag}-${Date.now()}@example.test`, "SenhaHierarquia!1", {
      roleKey: targetRole,
    });
    const target = await targetOf(h, org, targetRole);
    const { enrollmentId, secret } = await seedEnrollment(h, org.tenantId, target.userId, "active");
    const codes = await seedRecoveryCodes(h, org.tenantId, target.userId, enrollmentId, { unused: 2, used: 1 });
    const challenge = await seedOpenChallenge(h, org.tenantId, target.userId);
    const session = await seedSession(h, org.tenantId, target.userId);
    const admin = await actorOf(h, org, actorRole, ["users.manage"]);
    const before = await snapshot(h, org.tenantId, target.userId);

    const response = await call(h, routeOf(target.userId), { headers: admin.headers, body: {} });

    assert.equal(
      response.status,
      expected.status,
      `ator ${actorRole} x alvo ${targetRole}: esperava ${expected.status}, veio ${response.status}: ${response.text}`,
    );

    if (expected.status === 200) {
      assert.equal(response.body.data.revoked_enrollments, 1);
      assert.equal(response.body.data.affected_patios, 1);

      const enrollment = await h.admin.mfaEnrollment.findUniqueOrThrow({
        where: { tenant_id_user_id: { tenant_id: org.tenantId, user_id: target.userId } },
      });

      assert.equal(enrollment.status, "revoked", "o 2o fator do alvo foi redefinido");

      return { org, target, admin, response };
    }

    assert.equal(response.body.error.reason, expected.reason);
    assert.equal(response.body.error.code, "FORBIDDEN");
    assert.equal(
      response.body.error.message,
      "This account cannot be managed by an organization administrator.",
      "a recusa reusa a mensagem fixa do reason",
    );
    assert.equal(response.text.includes(secret), false, "a recusa nao carrega o segredo do alvo");
    for (const code of [...codes.unused, ...codes.used]) {
      assert.equal(response.text.includes(code), false, "a recusa nao carrega codigo de recuperacao");
    }

    // Atomicidade pela rota: a resposta de erro não deixou NADA gravado.
    assertSameSnapshot(
      await snapshot(h, org.tenantId, target.userId),
      before,
      `hierarquia ${actorRole} x ${targetRole}`,
    );

    const enrollment = await h.admin.mfaEnrollment.findUniqueOrThrow({
      where: { tenant_id_user_id: { tenant_id: org.tenantId, user_id: target.userId } },
    });

    assert.equal(enrollment.failed_attempts, 2, "os contadores do enrollment nao foram tocados");
    assert.ok(enrollment.locked_until instanceof Date, "o bloqueio anterior segue gravado");
    assert.equal(
      await h.admin.mfaRecoveryCode.count({
        where: { tenant_id: org.tenantId, enrollment_id: enrollmentId, used_at: null },
      }),
      codes.unused.length,
      "os codigos vivos seguem vivos",
    );
    assert.equal(
      await h.admin.mfaLoginChallenge.count({ where: { id: challenge.id, revoked_at: null } }),
      1,
      "o desafio aberto segue aberto",
    );
    assert.equal(
      await h.admin.authSession.count({ where: { id: session.id, revoked_at: null } }),
      1,
      "a sessao do alvo segue viva",
    );

    return { org, target, admin, response };
  }

  test("T-12 db hierarquia bloqueia MAIOR: ator finance (concessao individual users.manage) x alvo tenant_admin -> 403 target_not_manageable, banco intacto", async () => {
    const h = await harness();

    await hierarchyCase(h, "t12", "finance", "tenant_admin", { status: 403, reason: "target_not_manageable" });
  });

  test("T-13 db hierarquia bloqueia IGUAL: ator finance + users.manage x alvo finance -> 403 target_not_manageable, banco intacto", async () => {
    const h = await harness();

    await hierarchyCase(h, "t13", "finance", "finance", { status: 403, reason: "target_not_manageable" });
  });

  test("T-14 db hierarquia EXCECAO adm da org: ator tenant_admin x alvo manager -> 200", async () => {
    const h = await harness();
    const { response } = await hierarchyCase(h, "t14", "tenant_admin", "manager", { status: 200 });

    assert.equal(
      response.body.data.revoked_enrollments,
      1,
      "o administrador da organizacao redefine o 2o fator do gestor",
    );
    assert.equal(response.body.data.revoked_sessions, 1, "a sessao do alvo cai");
  });

  test("T-15 db hierarquia permite MENOR: ator finance + users.manage x alvo support -> 200", async () => {
    const h = await harness();
    const { response } = await hierarchyCase(h, "t15", "finance", "support", { status: 200 });

    assert.equal(response.body.data.revoked_enrollments, 1, "papel menor e alcancavel por quem tem users.manage");
    assert.equal(response.body.data.revoked_sessions, 1, "a sessao do alvo cai");
  });

  // ---------------------------------------------------------------------------------------------
  // VOLTA A-01 (em-2fa-volta-cl-0912 + replano verif-volta-2fa-bk) — a régua de hierarquia do passo
  // 4b passa a valer em CADA pátio da família, com o papel do par lido NO pátio do par. Um par que
  // falha recusa o reset INTEIRO com 403 `target_not_manageable` e a transação desfaz o que a volta
  // anterior já tinha gravado. T-16..T-19 e T-21..T-22 provam a atomicidade pela ROTA (fotografia
  // completa antes/depois em TODOS os pátios envolvidos, S-06); T-20 é o controle do "não bloqueia
  // demais". Vermelho-controle no head 796080d83: T-16..T-19, T-21 e T-22 dão 200.
  // ---------------------------------------------------------------------------------------------

  // Troca o papel do par de UM pátio da família: a régua da VOLTA A-01 lê o papel MAIS ALTO do par
  // no pátio DELE, e `novaFamilia` dá o mesmo papel a todos os pátios (um `roleKey` só).
  async function pairRole(h: Harness, org: Org, roleKey: string): Promise<void> {
    const role =
      (await h.admin.role.findFirst({ where: { tenant_id: org.tenantId, key: roleKey } })) ??
      (await h.admin.role.create({
        data: { tenant_id: org.tenantId, key: roleKey, name: `Papel ${roleKey}`, scope: "tenant" },
      }));
    const assignment = await h.admin.userRoleAssignment.findFirstOrThrow({
      where: { tenant_id: org.tenantId, user_id: org.userId },
    });

    await h.admin.userRoleAssignment.update({ where: { id: assignment.id }, data: { role_id: role.id } });
  }

  // S-01 do replano — pátio Z sem usuário nem vínculo, com id ESCOLHIDO maior que o de referência.
  // `resolveResetFamily` percorre os pátios em ordem CRESCENTE de id e deixa o GUC no ÚLTIMO sondado;
  // com Z no fim, o GUC residual nunca é o pátio do par, e a M17 (remover o `setTenantRlsContext` do
  // método novo) mata o teste por CONSTRUÇÃO — a leitura no pátio do par volta vazia — em vez de
  // depender de o id do par ser ou não o maior do banco naquele instante.
  async function patioMaior(h: Harness, tag: string, referencia: string): Promise<string> {
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const id = `ffffffff-ffff-ffff-ffff-${randomUUID().replace(/-/g, "").slice(0, 12)}`;

    assert.ok(id > referencia, `o patio Z de ${tag} precisa ter id MAIOR que a referencia (${id} > ${referencia})`);

    const criado = await h.admin.tenant.create({
      data: { id, name: `Patio Z 2FA ${tag} ${suffix}`, slug: `z2fa-${tag}-${suffix}`.toLowerCase() },
    });

    assert.equal(criado.id, id, "o id escolhido foi gravado");
    h.tenantIds.push(criado.id);

    return criado.id;
  }

  // Os dois pares armados: enrollment ativo com contadores sujos, códigos vivos e usados, desafio
  // aberto e sessão viva. É o estado que a recusa tem de deixar INTACTO nos dois pátios.
  async function armarPar(h: Harness, org: Org): Promise<void> {
    const { enrollmentId } = await seedEnrollment(h, org.tenantId, org.userId, "active");

    await seedRecoveryCodes(h, org.tenantId, org.userId, enrollmentId, { unused: 2, used: 1 });
    await seedOpenChallenge(h, org.tenantId, org.userId);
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
  }
  test("T-16 db hierarquia na familia: ator finance + users.manage em X x par tenant_admin em Y -> 403 target_not_manageable, nada muda em X nem em Y", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "t16", 2, { roleKey: "support" });
    const [home, peer] = family.orgs as [Org, Org];

    // O alvo é `support` em X (alcançável por `finance`), mas a MESMA identidade é `tenant_admin` em Y.
    await pairRole(h, peer, "tenant_admin");
    const patioZ = await patioMaior(h, "t16", peer.tenantId);

    for (const org of [home, peer]) {
      await armarPar(h, org);
    }

    const actor = await actorOf(h, home, "finance", ["users.manage"]);
    const beforeHome = await snapshot(h, home.tenantId, home.userId);
    const beforePeer = await snapshot(h, peer.tenantId, peer.userId);

    const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });
    const enrollmentY = await h.admin.mfaEnrollment.findUniqueOrThrow({
      where: { tenant_id_user_id: { tenant_id: peer.tenantId, user_id: peer.userId } },
    });

    assert.equal(
      response.status,
      403,
      `familia: esperava 403, veio ${response.status}: ${response.text} | enrollment de Y = ${enrollmentY.status}`,
    );
    await assertRecusaHierarquia(response, "familia: par tenant_admin em Y");
    assert.equal(response.text.includes(peer.tenantId), false, "a recusa nao carrega o id do patio irmao");
    assert.equal(response.text.includes(peer.name), false, "a recusa nao carrega o nome do patio irmao");
    assert.equal(response.text.includes(patioZ), false, "a recusa nao carrega o id do patio Z");

    // Atomicidade pela rota: a resposta de erro não deixou NADA gravado em nenhum dos dois pátios.
    assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "familia: patio do ator");
    assertSameSnapshot(await snapshot(h, peer.tenantId, peer.userId), beforePeer, "familia: patio irmao");

    assert.equal(enrollmentY.status, "active", "o 2o fator do tenant_admin de Y segue ATIVO");
    assert.equal(
      await h.admin.authSession.count({
        where: { tenant_id: peer.tenantId, user_id: peer.userId, revoked_at: null },
      }),
      1,
      "a sessao de Y segue viva",
    );
    assert.equal(
      await h.admin.mfaRecoveryCode.count({
        where: { tenant_id: peer.tenantId, user_id: peer.userId, used_at: null },
      }),
      2,
      "os codigos vivos de Y seguem vivos",
    );
    assert.equal(
      await h.admin.auditLog.count({
        where: { tenant_id: peer.tenantId, action: { startsWith: "user.second_factor_reset" } },
      }),
      0,
      "nenhuma auditoria de reset no patio irmao",
    );
    assert.equal(
      await h.admin.auditLog.count({
        where: { tenant_id: home.tenantId, action: { startsWith: "user.second_factor_reset" } },
      }),
      0,
      "nenhuma auditoria de reset no patio do ator",
    );
  });

  test("T-17 db cadeia senha + 2o fator: o reset do 2o fator da 403 e o tenant_admin de Y continua em verify", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "t17", 2, { roleKey: "support" });
    const [home, peer] = family.orgs as [Org, Org];

    await pairRole(h, peer, "tenant_admin");
    await patioMaior(h, "t17", peer.tenantId);
    await armarPar(h, peer);

    const { resolvePermissionsForRoles } = await import("../src/modules/core-saas/permissions/catalog.js");
    const loginDoPar = {
      tenantId: peer.tenantId,
      userId: peer.userId,
      roleKeys: ["tenant_admin"],
      rolePermissions: resolvePermissionsForRoles(["tenant_admin"] as never),
    };

    assert.equal(
      await h.security.resolveLoginSecondFactor(loginDoPar),
      "verify",
      "antes: o 2o fator do tenant_admin de Y e exigido no login",
    );

    const actor = await actorOf(h, home, "finance", ["users.manage"]);
    const senha = await call(h, `/api/v1/auth/users/${home.userId}/reset-password`, {
      headers: actor.headers,
      body: {},
    });

    assert.equal(
      senha.status,
      200,
      `o reset de SENHA (pre-existente, sem regua) segue 200: ${senha.status}: ${senha.text}`,
    );

    const beforeHome = await snapshot(h, home.tenantId, home.userId);
    const beforePeer = await snapshot(h, peer.tenantId, peer.userId);
    const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });
    const segundoFatorDepois = await h.security.resolveLoginSecondFactor(loginDoPar);

    assert.equal(
      response.status,
      403,
      `cadeia: esperava 403, veio ${response.status}: ${response.text} | 2o fator do tenant_admin de Y depois = ${segundoFatorDepois}`,
    );
    assert.equal(
      segundoFatorDepois,
      "verify",
      "depois: o 2o fator do tenant_admin de Y NAO foi revogado (nao caiu para enroll)",
    );
    await assertRecusaHierarquia(response, "cadeia: reset do 2o fator depois do de senha");
    assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "cadeia: patio do ator");
    assertSameSnapshot(await snapshot(h, peer.tenantId, peer.userId), beforePeer, "cadeia: patio irmao");
  });

  test("T-18 db hierarquia na familia SEM excecao: ator tenant_admin em X x par tenant_admin em Y -> 403, nada muda nos dois patios", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "t18", 2, { roleKey: "support" });
    const [home, peer] = family.orgs as [Org, Org];

    await pairRole(h, peer, "tenant_admin");
    await patioMaior(h, "t18", peer.tenantId);

    for (const org of [home, peer]) {
      await armarPar(h, org);
    }

    // Leitura declarada do planejador (§A6): no pátio do ator o `tenant_admin` está fora da régua
    // (Q1 = A); nos pátios irmãos ele compara como degrau 0, porque a autoridade dele vem de X.
    const actor = await actorOf(h, home, "tenant_admin", ["users.manage"]);
    const beforeHome = await snapshot(h, home.tenantId, home.userId);
    const beforePeer = await snapshot(h, peer.tenantId, peer.userId);

    const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

    await assertRecusaHierarquia(response, "familia: tenant_admin de X x tenant_admin de Y");
    assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "sem excecao: patio do ator");
    assertSameSnapshot(await snapshot(h, peer.tenantId, peer.userId), beforePeer, "sem excecao: patio irmao");
  });
  test("T-19 db par com papel de PLATAFORMA em Y: ator tenant_admin em X -> 403, nada muda nos dois patios", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "t19", 2, { roleKey: "support" });
    const [home, peer] = family.orgs as [Org, Org];

    await patioMaior(h, "t19", peer.tenantId);

    const { PLATFORM_ROLES } = await import("../src/modules/core-saas/permissions/catalog.js");
    const platformKey = PLATFORM_ROLES[0]!;
    const existingPlatformRole = await h.admin.role.findFirst({ where: { tenant_id: null, key: platformKey } });
    const platform =
      existingPlatformRole ??
      (await h.admin.role.create({
        data: { tenant_id: null, key: platformKey, name: `Papel ${platformKey}`, scope: "platform" },
      }));

    try {
      // O par de Y acumula `support` (do próprio pátio) e o papel de PLATAFORMA: a recusa vem do papel
      // de plataforma, não da régua (o ator é `tenant_admin`, exceção no pátio dele).
      await h.admin.userRoleAssignment.create({
        data: { tenant_id: peer.tenantId, user_id: peer.userId, role_id: platform.id },
      });

      for (const org of [home, peer]) {
        await armarPar(h, org);
      }

      const actor = await actorOf(h, home, "tenant_admin", ["users.manage"]);
      const beforeHome = await snapshot(h, home.tenantId, home.userId);
      const beforePeer = await snapshot(h, peer.tenantId, peer.userId);

      const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

      await assertRecusaHierarquia(response, "par de plataforma em Y");
      assert.equal(response.text.includes(platform.id), false, "a recusa nao carrega o id do papel de plataforma");
      assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "plataforma em Y: patio do ator");
      assertSameSnapshot(await snapshot(h, peer.tenantId, peer.userId), beforePeer, "plataforma em Y: patio irmao");
    } finally {
      // Não deixar estado GLOBAL para trás: o job backend-postgres roda todas as suítes -db contra o
      // MESMO banco, e uma linha global de papel de plataforma sobrevivente quebra as outras suítes.
      await h.admin.userRoleAssignment.deleteMany({
        where: { tenant_id: peer.tenantId, user_id: peer.userId, role_id: platform.id },
      });
      if (existingPlatformRole === null) {
        await h.admin.role.delete({ where: { id: platform.id } });
      }
    }
  });

  test("T-20 db controle nao bloqueia demais: ator finance + users.manage em X x par viewer em Y -> 200, affected_patios 2, Y revogado", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "t20", 2, { roleKey: "support" });
    const [home, peer] = family.orgs as [Org, Org];

    await pairRole(h, peer, "viewer");
    await patioMaior(h, "t20", peer.tenantId);

    for (const org of [home, peer]) {
      await armarPar(h, org);
    }

    const actor = await actorOf(h, home, "finance", ["users.manage"]);
    const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

    assert.equal(response.status, 200, `esperava 200, veio ${response.status}: ${response.text}`);
    assert.equal(response.body.data.affected_patios, 2, "os dois patios do grupo foram alcancados");
    assert.equal(response.body.data.revoked_enrollments, 2, "um enrollment revogado por par");
    assert.equal(response.body.data.revoked_sessions, 2, "as sessoes caem nos dois pares");

    for (const org of [home, peer]) {
      const enrollment = await h.admin.mfaEnrollment.findUniqueOrThrow({
        where: { tenant_id_user_id: { tenant_id: org.tenantId, user_id: org.userId } },
      });

      assert.equal(enrollment.status, "revoked", `o par ${org.name} teve o enrollment revogado`);
      assert.equal(
        await h.admin.mfaRecoveryCode.count({
          where: { tenant_id: org.tenantId, user_id: org.userId, used_at: null },
        }),
        0,
        `nenhum codigo vivo no par ${org.name}`,
      );
    }
  });
  test("T-21 db descoberta tardia: par tenant_admin em W entra entre as voltas -> 403 e a transacao desfaz X e Y", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "t21", 2, { roleKey: "support" });
    const [home, peer] = family.orgs as [Org, Org];

    // A família COMEÇA só com pares permitidos: `viewer` em Y passa pela régua do ator `finance`.
    await pairRole(h, peer, "viewer");
    await patioMaior(h, "t21", peer.tenantId);

    for (const org of [home, peer]) {
      await armarPar(h, org);
    }

    // Orçamento folgado: quem decide aqui é a barreira, não o prazo (molde do T-07).
    const service = await h.makeService({
      maxWait: 5_000,
      timeout: 30_000,
      lockTimeoutMs: 25_000,
      statementTimeoutMs: 25_000,
    });
    const app = await h.startApp(service);
    const unlock = await holdMfaFlowLock(h, peer.tenantId, peer.userId);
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

      await waitForBlocked(h, "pg_advisory_xact_lock");

      // ENTRE a primeira e a segunda volta entra um vínculo do MESMO grupo em W, com papel MAIOR, para
      // a mesma identidade: é a descoberta tardia que a régua por par tem de pegar na volta seguinte.
      const tarde = await newOrg(h, "t21-tardia", family.email, family.password, { roleKey: "tenant_admin" });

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

      await assertRecusaHierarquia(response, "descoberta tardia: par tenant_admin em W");
      // A primeira volta JÁ tinha revogado X e Y; a recusa da segunda volta desfaz tudo (atomicidade).
      assertSameSnapshot(
        await snapshot(h, home.tenantId, home.userId),
        beforeHome,
        "descoberta tardia: patio do ator desfeito",
      );
      assertSameSnapshot(
        await snapshot(h, peer.tenantId, peer.userId),
        beforePeer,
        "descoberta tardia: par permitido da 1a volta desfeito",
      );
      assertSameSnapshot(
        await snapshot(h, tarde.tenantId, tarde.userId),
        beforeTarde,
        "descoberta tardia: par maior descoberto na 2a volta",
      );
    } finally {
      await release();
      await closeServer(app.server);
    }
  });  test("T-22 db par INATIVO com papel maior em Y: ator finance + users.manage em X -> 403, nada muda nos dois patios", async () => {
    const h = await harness();
    const family = await novaFamilia(h, "t22", 2, { roleKey: "support" });
    const [home, peer] = family.orgs as [Org, Org];

    await pairRole(h, peer, "tenant_admin");
    await patioMaior(h, "t22", peer.tenantId);
    // Conta INATIVA também passa pela régua: pode ser reativada, e o reset revoga o 2º fator dela.
    await h.admin.user.update({ where: { id: peer.userId }, data: { status: "inactive" } });

    for (const org of [home, peer]) {
      await armarPar(h, org);
    }

    const actor = await actorOf(h, home, "finance", ["users.manage"]);
    const beforeHome = await snapshot(h, home.tenantId, home.userId);
    const beforePeer = await snapshot(h, peer.tenantId, peer.userId);

    const response = await call(h, routeOf(home.userId), { headers: actor.headers, body: {} });

    await assertRecusaHierarquia(response, "par inativo tenant_admin em Y");
    assertSameSnapshot(await snapshot(h, home.tenantId, home.userId), beforeHome, "par inativo: patio do ator");
    assertSameSnapshot(await snapshot(h, peer.tenantId, peer.userId), beforePeer, "par inativo: patio irmao");
  });
}