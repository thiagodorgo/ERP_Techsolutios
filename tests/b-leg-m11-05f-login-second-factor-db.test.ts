import "dotenv/config";

import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before, describe, it } from "node:test";

import type { Prisma } from "@prisma/client";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M11-05F banco real exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  // B-LEG-M11-05F (E4-4): a regra do 2º fator na renovação vale no modo prisma. O job `backend` export
  // CORE_SAAS_PERSISTENCE=memory, e o import ESTÁTICO congelaria o env antes desta linha — por isso os
  // módulos de src entram por import DINÂMICO, como nos irmãos -db.
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";
  process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "dev-only-refresh-change-me";
  process.env.JWT_REFRESH_EXPIRES_IN = "7d";

  const [{ createPrismaClient }, { withTenantRls }, { AuthSessionService }, { env }] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/database/rls.js"),
    import("../src/modules/auth/services/auth-session.service.js"),
    import("../src/config/env.js"),
  ]);

  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "a suíte roda em prisma, nunca em memória");

  const db = createPrismaClient(connectionString);
  after(async () => db.$disconnect());

  test("T-D3 tabela do passe tem RLS habilitada e forçada", async () => {
    const [row] = await db.$queryRaw<Array<{ enabled: boolean; forced: boolean }>>`
      SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
      FROM pg_class WHERE oid = 'mfa_login_challenges'::regclass
    `;
    assert.deepEqual(row, { enabled: true, forced: true });
    const policies = await db.$queryRaw<Array<{ name: string }>>`
      SELECT polname AS name FROM pg_policy WHERE polrelid = 'mfa_login_challenges'::regclass
    `;
    assert.deepEqual(policies.map((value) => value.name), ["mfa_login_challenges_tenant_isolation"]);
  });

  test("T-D2 colunas da sessão e do bloqueio existem com os tipos contratados", async () => {
    const columns = await db.$queryRaw<Array<{ table_name: string; column_name: string; data_type: string }>>`
      SELECT table_name, column_name, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND (
        (table_name = 'auth_sessions' AND column_name IN ('second_factor_at', 'second_factor_method')) OR
        (table_name = 'mfa_enrollments' AND column_name IN ('failed_attempts', 'locked_until'))
      ) ORDER BY table_name, column_name
    `;
    assert.equal(columns.length, 4);
    assert.deepEqual(columns.map((value) => `${value.table_name}.${value.column_name}`), [
      "auth_sessions.second_factor_at",
      "auth_sessions.second_factor_method",
      "mfa_enrollments.failed_attempts",
      "mfa_enrollments.locked_until",
    ]);
  });

  test("T-S1 e T-D6 refresh revoga sessão sem marca e conserva sessão marcada", async () => {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const roleId = randomUUID();
    await db.tenant.create({ data: { id: tenantId, name: `MFA ${tenantId}`, slug: `mfa-${tenantId}` } });
    await db.user.create({ data: { id: userId, tenant_id: tenantId, name: "Usuário MFA", email: `mfa-${userId}@example.test` } });
    await db.role.create({ data: { id: roleId, tenant_id: tenantId, key: "operator", name: "Operador", scope: "tenant" } });
    await db.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleId } });
    const runWithTenantContext = async <T>(
      scopedTenantId: string,
      work: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => withTenantRls(db, scopedTenantId, work);
    const sessions = new AuthSessionService(
      runWithTenantContext,
      undefined,
      { resolveSecondFactorRequirement: async () => "verify" },
    );
    try {
      const unmarked = await sessions.createSession({ tenant_id: tenantId, user_id: userId });
      const unmarkedRow = await db.authSession.findUniqueOrThrow({ where: { id: unmarked.sessionId } });
      assert.equal(unmarkedRow.second_factor_at, null);
      assert.equal(unmarkedRow.second_factor_method, null);
      const refused = await sessions.refreshSession(unmarked.refreshToken);
      assert.deepEqual(refused, { ok: false, reason: "second_factor_required" });
      const revoked = await db.authSession.findUniqueOrThrow({ where: { id: unmarked.sessionId } });
      assert.ok(revoked.revoked_at instanceof Date);

      const marked = await sessions.createSession({ tenant_id: tenantId, user_id: userId, second_factor_method: "totp" });
      const markedRow = await db.authSession.findUniqueOrThrow({ where: { id: marked.sessionId } });
      assert.ok(markedRow.second_factor_at instanceof Date);
      assert.equal(markedRow.second_factor_method, "totp");
      const renewed = await sessions.refreshSession(marked.refreshToken);
      assert.equal(renewed.ok, true);
    } finally {
      await db.authSession.deleteMany({ where: { tenant_id: tenantId } });
      await db.auditLog.deleteMany({ where: { tenant_id: tenantId } });
      await db.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
      await db.role.deleteMany({ where: { tenant_id: tenantId } });
      await db.user.deleteMany({ where: { tenant_id: tenantId } });
      await db.tenant.delete({ where: { id: tenantId } });
    }
  });

describe("B-LEG-M11-05F Emenda 6 — contador, bloqueio, status e SAVEPOINT do 2º fator (banco real)", () => {
  const FIXED_NOW = new Date("2030-01-01T00:00:00.000Z");
  const LOCKOUT_MS = 15 * 60 * 1000;

  function decodeBase32(secret: string): Buffer {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const normalized = secret.trim().replace(/=+$/g, "").toUpperCase();
    let bits = "";
    for (const character of normalized) {
      const index = alphabet.indexOf(character);
      if (index < 0) throw new Error("Invalid base32 TOTP secret.");
      bits += index.toString(2).padStart(5, "0");
    }
    const bytes: number[] = [];
    for (let index = 0; index + 8 <= bits.length; index += 8) {
      bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
    }
    return Buffer.from(bytes);
  }

  // RFC 6238 (HMAC-SHA1, passo de 30 s, 6 dígitos), escrita na mão e independente de
  // account-security.crypto.ts — a propriedade sob teste é o FLUXO, não o algoritmo TOTP.
  function generateTotpCode(secret: string, at: Date): string {
    const step = Math.floor(at.getTime() / 1000 / 30);
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = createHmac("sha1", decodeBase32(secret)).update(counter).digest();
    const offset = digest[digest.length - 1]! & 0x0f;
    const binary =
      ((digest[offset]! & 0x7f) << 24) |
      ((digest[offset + 1]! & 0xff) << 16) |
      ((digest[offset + 2]! & 0xff) << 8) |
      (digest[offset + 3]! & 0xff);
    return String(binary % 1_000_000).padStart(6, "0");
  }

  function wrongCode(secret: string, at: Date): string {
    const code = generateTotpCode(secret, at);
    return code === "000000" ? "000001" : "000000";
  }

  type Http = { status: number; body: any };
  type Pair = { org: any; secret: string };

  let admin: any;
  let role: any;
  let repository: any;
  let security: any;
  let sessions: any;
  let login: any;
  let server: any;
  let baseUrl: string;
  let AccountSecurityError: any;
  let createTotpSecret: any;
  let encryptTotpSecret: any;
  let getAccountSecurityRootSecret: any;
  let createOrgWithUser: any;
  let cleanupIdentityFixture: any;
  let closeServer: any;
  let createEphemeralRole: any;
  let withRoleCatalogLock: any;
  let getBaseUrl: any;
  const tenantIds: string[] = [];

  // Porta do arnês para o T-D4d (SOMENTE teste/arnês, nada em src/). O UPDATE do contador é
  // atômico (uma sentença `failed_attempts = failed_attempts + 1`); a corrida que o CI viu
  // (9 !== 10) não é perda de update SQL — é 1 das 10 requisições batendo na checagem de
  // bloqueio do topo de verifyLoginChallenge (`enrollment.lockedUntil > clock()`) depois de a
  // 5ª falha commitar `locked_until`, e caindo em `second_factor_locked` SEM incrementar.
  // Cada requisição errada faz exatamente 2 chamadas a `findEnrollment` (a do topo e a de
  // verifyLoginSecondFactor) antes de `registerMfaFailure`. Amarrar o incremento atrás das
  // 2×10 leituras garante que as 10 requisições passem pelo topo com `locked_until` nulo e
  // cheguem todas ao incremento, sem reduzir a concorrência nem a asserção `=== 10`.
  let mfaGateArmed = false;
  let mfaGateReads = 0;
  let mfaGateThreshold = 0;
  let mfaGateRelease: (() => void) | null = null;
  let mfaGate: Promise<void> = Promise.resolve();

  function armMfaCounterGate(threshold: number): void {
    mfaGateArmed = true;
    mfaGateReads = 0;
    mfaGateThreshold = threshold;
    mfaGate = new Promise<void>((resolve) => {
      mfaGateRelease = resolve;
    });
  }

  function disarmMfaCounterGate(): void {
    mfaGateArmed = false;
    mfaGateRelease = null;
    mfaGate = Promise.resolve();
  }

  function gateRepository(base: any): any {
    return new Proxy(base, {
      get(target: any, prop: PropertyKey, receiver: any) {
        if (!mfaGateArmed) {
          return Reflect.get(target, prop, receiver);
        }
        if (prop === "findEnrollment") {
          const original = Reflect.get(target, prop, receiver);
          return async (...args: unknown[]) => {
            const result = await original.apply(target, args);
            mfaGateReads += 1;
            if (mfaGateReads >= mfaGateThreshold && mfaGateRelease) {
              mfaGateRelease();
              mfaGateRelease = null;
            }
            return result;
          };
        }
        if (prop === "registerMfaFailure") {
          const original = Reflect.get(target, prop, receiver);
          return async (...args: unknown[]) => {
            await mfaGate;
            return original.apply(target, args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }

  async function freshPair(tag: string): Promise<Pair> {
    const suffix = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const org = await createOrgWithUser(admin, {
      name: `MFA E6 ${suffix}`,
      slug: `mfa-e6-${suffix.replace(/[^a-z0-9-]/g, "-")}`,
      email: `mfa-e6-${suffix}@example.test`,
      password: "SenhaMfa123!",
      roleKey: "tenant_admin",
    });
    tenantIds.push(org.tenantId);
    const secret = createTotpSecret();
    const encrypted = encryptTotpSecret(secret, getAccountSecurityRootSecret());
    await admin.mfaEnrollment.create({
      data: {
        tenant_id: org.tenantId,
        user_id: org.userId,
        encrypted_secret: encrypted.encrypted,
        secret_iv: encrypted.iv,
        secret_auth_tag: encrypted.authTag,
        status: "active",
        verified_at: FIXED_NOW,
        created_by: org.userId,
        updated_by: org.userId,
      },
    });
    return { org, secret };
  }

  const issue = (pair: Pair) =>
    security.issueLoginChallenge({
      tenantId: pair.org.tenantId,
      userId: pair.org.userId,
      purpose: "verify",
      origin: "login",
    });

  const post = async (path: string, body?: unknown): Promise<Http> => {
    const response = await fetch(baseUrl + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: response.status, body: json };
  };

  const enrollmentOf = (pair: Pair) =>
    admin.mfaEnrollment.findUniqueOrThrow({
      where: {
        tenant_id_user_id: { tenant_id: pair.org.tenantId, user_id: pair.org.userId },
      },
    });

  before(async () => {
    const [
      envModule,
      cryptoModule,
      repoModule,
      serviceModule,
      loginServiceModule,
      credentialRepoModule,
      coreRepos,
      policyModule,
      runtimeModule,
      expressModule,
      routerModule,
      fixtureModule,
    ] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/modules/auth/services/account-security.crypto.js"),
      import("../src/modules/auth/repositories/account-security.repository.js"),
      import("../src/modules/auth/services/account-security.service.js"),
      import("../src/modules/auth/services/local-auth-login.service.js"),
      import("../src/modules/auth/repositories/local-auth-credential.repository.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/services/second-factor-policy.js"),
      import("../src/modules/auth/auth-runtime.js"),
      import("express"),
      import("../src/modules/auth/routes/auth.routes.js"),
      import("./helpers/auth-identity-fixture.js"),
    ]);
    getAccountSecurityRootSecret = envModule.getAccountSecurityRootSecret;
    createTotpSecret = cryptoModule.createTotpSecret;
    encryptTotpSecret = cryptoModule.encryptTotpSecret;
    AccountSecurityError = serviceModule.AccountSecurityError;
    createEphemeralRole = fixtureModule.createEphemeralRole;
    withRoleCatalogLock = fixtureModule.withRoleCatalogLock;
    createOrgWithUser = fixtureModule.createOrgWithUser;
    cleanupIdentityFixture = fixtureModule.cleanupIdentityFixture;
    closeServer = fixtureModule.closeServer;
    getBaseUrl = fixtureModule.getBaseUrl;
    const { PrismaAccountSecurityRepository } = repoModule;
    const { AccountSecurityService } = serviceModule;
    const { LocalAuthLoginService } = loginServiceModule;
    const { LocalAuthCredentialRepository } = credentialRepoModule;
    const { TenantRepository, UserRepository, UserRoleRepository, AuditLogRepository } = coreRepos;
    const { resolveSecondFactorRequirement: policyResolve } = policyModule;
    const { resolveKnownRolePermissions } = runtimeModule;
    const { default: express } = expressModule;
    const { createAuthRouter } = routerModule;

    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);

    const papel = await role.client.$queryRawUnsafe(
      "SELECT r.rolsuper AS s, r.rolbypassrls AS b FROM pg_roles r WHERE r.rolname = current_user",
    );
    assert.equal(papel[0].s, false, "o papel do fluxo sob julgamento não pode ser superusuário");
    assert.equal(papel[0].b, false, "o papel do fluxo sob julgamento não pode ter BYPASSRLS");

    const rootSecret = getAccountSecurityRootSecret();
    repository = gateRepository(new PrismaAccountSecurityRepository(role.client));
    security = new AccountSecurityService(
      repository,
      { isAvailable: () => false, deliverInvitation: async () => {}, deliverPasswordRecovery: async () => {} },
      rootSecret,
      () => FIXED_NOW,
    );

    sessions = new AuthSessionService(
      (tenantId: string, work: (tx: never) => Promise<unknown>) => withTenantRls(role.client, tenantId, work as never),
      (tx: never) => new AuditLogRepository(tx),
      {
        resolveSecondFactorRequirement: async (
          tx: any,
          input: { tenantId: string; userId: string; roleKeys: readonly string[] },
        ) => {
          const [enrollment, grants] = await Promise.all([
            tx.mfaEnrollment.findUnique({
              where: {
                tenant_id_user_id: { tenant_id: input.tenantId, user_id: input.userId },
              },
              select: { status: true },
            }),
            tx.userPermissionGrant.findMany({
              where: {
                tenant_id: input.tenantId,
                user_id: input.userId,
                effect: "allow",
                revoked_at: null,
                starts_at: { lte: new Date() },
                OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }],
              },
              select: { permission: { select: { key: true } } },
            }),
          ]);
          return policyResolve({
            roles: input.roleKeys,
            permissions: [
              ...resolveKnownRolePermissions(input.roleKeys),
              ...grants.map((grant: { permission: { key: string } }) => grant.permission.key),
            ],
            enrollmentStatus:
              enrollment?.status === "active" || enrollment?.status === "pending" || enrollment?.status === "revoked"
                ? enrollment.status
                : null,
          });
        },
      },
    );

    login = {
      authenticateLocalCredential: (input: { tenant_id: string }) =>
        withTenantRls(role.client, input.tenant_id, (tx: any) =>
          new LocalAuthLoginService(
            new LocalAuthCredentialRepository(tx),
            new TenantRepository(tx),
            new UserRepository(tx),
            new UserRoleRepository(tx),
            new AuditLogRepository(tx),
          ).authenticateLocalCredential(input),
        ),
    };

    const app = express();
    app.use(express.json());
    app.use(
      "/api/v1/auth",
      createAuthRouter({
        getLoginService: async () => login,
        getAccountSecurityService: async () => security,
        getSessionService: async () => sessions,
        loginIpRateLimit: { resolveClientIp: () => "127.0.0.1" },
      }),
    );
    server = app.listen(0);
    baseUrl = await getBaseUrl(server);

  });

  after(async () => {
    if (server) await closeServer(server);
    if (admin) await cleanupIdentityFixture(admin, tenantIds);
    if (role) await role.drop();
    if (admin) await admin.$disconnect();
  });

  it("T-D4a cinco erros travam no quinto com 423 e gravam locked_until por valor", async () => {
    const pair = await freshPair("a");
    const issued = await issue(pair);
    const wrong = wrongCode(pair.secret, FIXED_NOW);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await assert.rejects(
        security.verifyLoginChallenge(issued.challengeToken, wrong),
        (error: unknown) =>
          error instanceof AccountSecurityError &&
          error.reason === (attempt < 5 ? "invalid_mfa_code" : "second_factor_locked") &&
          error.statusCode === (attempt < 5 ? 401 : 423),
        `tentativa ${attempt}`,
      );
    }
    const row = await enrollmentOf(pair);
    assert.equal(row.failed_attempts, 5);
    assert.ok(row.locked_until instanceof Date, "locked_until precisa ter valor");
    assert.ok(
      Math.abs(row.locked_until.getTime() - (FIXED_NOW.getTime() + LOCKOUT_MS)) < 2000,
      "locked_until precisa valer ~now+15min do relógio injetado",
    );
  });

  it("T-D4b bloqueado não confere nem o código certo", async () => {
    const pair = await freshPair("b");
    await admin.mfaEnrollment.updateMany({
      where: { tenant_id: pair.org.tenantId, user_id: pair.org.userId },
      data: { failed_attempts: 5, locked_until: new Date(FIXED_NOW.getTime() + LOCKOUT_MS) },
    });
    const issued = await issue(pair);
    const code = generateTotpCode(pair.secret, FIXED_NOW);
    await assert.rejects(
      security.verifyLoginChallenge(issued.challengeToken, code),
      (error: unknown) =>
        error instanceof AccountSecurityError &&
        error.reason === "second_factor_locked" &&
        error.statusCode === 423,
    );
    const count = await admin.authSession.count({
      where: { tenant_id: pair.org.tenantId, user_id: pair.org.userId },
    });
    assert.equal(count, 0);
  });

  it("T-D4c acerto zera o contador e a trava", async () => {
    const pair = await freshPair("c");
    await admin.mfaEnrollment.updateMany({
      where: { tenant_id: pair.org.tenantId, user_id: pair.org.userId },
      data: { failed_attempts: 3, locked_until: null },
    });
    const issued = await issue(pair);
    const code = generateTotpCode(pair.secret, FIXED_NOW);
    const result = await security.verifyLoginChallenge(issued.challengeToken, code);
    assert.equal(result.method, "totp");
    const row = await enrollmentOf(pair);
    assert.equal(row.failed_attempts, 0);
    assert.equal(row.locked_until, null);
  });

  it("T-D4d dez erros concorrentes: só cinco conferem, o sexto em diante é recusado sem conferir", async () => {
    const pair = await freshPair("d");
    const issued = await issue(pair);
    const wrong = wrongCode(pair.secret, FIXED_NOW);
    // B-SEG-2FA-PASSE (F3) — o novo contrato: a conferência roda sob a trava por par. Das 10 tentativas
    // paralelas, as 4 primeiras conferem e erram (401), a 5ª arma a trava (423) e as 5 restantes são
    // recusadas em 423 SEM conferir o código — o contador fica em 5, nunca em 10.
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        security.verifyLoginChallenge(issued.challengeToken, wrong).then(
          () => "ok" as const,
          (error: unknown) => error,
        ),
      ),
    );
    for (const result of results) {
      assert.ok(result instanceof AccountSecurityError, "nenhum erro errado pode passar");
    }
    const lockedCount = results.filter(
      (result) => result instanceof AccountSecurityError && result.reason === "second_factor_locked",
    ).length;
    const invalidCount = results.filter(
      (result) => result instanceof AccountSecurityError && result.reason === "invalid_mfa_code",
    ).length;
    assert.equal(invalidCount, 4, "apenas as 4 primeiras conferem e erram");
    assert.equal(lockedCount, 6, "a 5ª arma a trava e as demais são recusadas sem conferir");
    const row = await enrollmentOf(pair);
    assert.equal(row.failed_attempts, 5, "a trava limita em 5: nenhum incremento além do quinto");
    assert.ok(row.locked_until instanceof Date);
    assert.ok(Math.abs(row.locked_until.getTime() - (FIXED_NOW.getTime() + LOCKOUT_MS)) < 2000);
  });

  it("T-D4e dois acertos concorrentes com o mesmo passe criam exatamente uma sessão", async () => {
    const pair = await freshPair("e");
    const issued = await issue(pair);
    const code = generateTotpCode(pair.secret, FIXED_NOW);
    const [a, b] = await Promise.all([
      post("/api/v1/auth/mfa/verify", { challengeToken: issued.challengeToken, code }),
      post("/api/v1/auth/mfa/verify", { challengeToken: issued.challengeToken, code }),
    ]);
    assert.deepEqual([a.status, b.status].sort((x, y) => x - y), [200, 401]);
    const loser = a.status === 200 ? b : a;
    // A corrida morre na guarda de replay do TOTP (consumeTotpStep), não no consumo do passe:
    // o perdedor recebe invalid_mfa_code, e o vencedor cria a ÚNICA sessão.
    assert.equal(loser.body.error.code, "invalid_mfa_code");
    const rows = await admin.authSession.findMany({
      where: { tenant_id: pair.org.tenantId, user_id: pair.org.userId },
      orderBy: { created_at: "asc" },
    });
    assert.equal(rows.length, 1);
    assert.ok(rows[0].second_factor_at instanceof Date, "a sessão nasce marcada");
    assert.equal(rows[0].second_factor_method, "totp");
  });

  it("T-D4f chamada com tenant de B e usuário de A afeta zero linhas e não muda o contador de A", async () => {
    const a = await freshPair("fa");
    const b = await freshPair("fb");
    await admin.mfaEnrollment.updateMany({
      where: { tenant_id: a.org.tenantId, user_id: a.org.userId },
      data: { failed_attempts: 2 },
    });
    const papel = await role.client.$queryRawUnsafe(
      "SELECT r.rolsuper AS s, r.rolbypassrls AS b FROM pg_roles r WHERE r.rolname = current_user",
    );
    assert.equal(papel[0].s, false);
    assert.equal(papel[0].b, false);
    const failure = await repository.registerMfaFailure(b.org.tenantId, a.org.userId, FIXED_NOW);
    assert.equal(failure.failedAttempts, 0);
    assert.equal(failure.lockedUntil, null);
    const row = await enrollmentOf(a);
    assert.equal(row.failed_attempts, 2, "o contador de A não muda sob o tenant errado");
  });

  it("T-D1 login devolve 401 MFA_REQUIRED sem sessão e verify cria uma sessão marcada", async () => {
    const pair = await freshPair("1");
    const beforeCount = await admin.authSession.count({
      where: { tenant_id: pair.org.tenantId, user_id: pair.org.userId },
    });
    const loginResponse = await post("/api/v1/auth/login", {
      tenantId: pair.org.tenantId,
      email: pair.org.email,
      password: pair.org.password,
    });
    assert.equal(loginResponse.status, 401);
    assert.equal(loginResponse.body.error.code, "MFA_REQUIRED");
    const token = loginResponse.body.error.challenge_token as string;
    assert.ok(token, "o 401 carrega o passe");
    const betweenCount = await admin.authSession.count({
      where: { tenant_id: pair.org.tenantId, user_id: pair.org.userId },
    });
    assert.equal(betweenCount, beforeCount, "a senha certa não cria sessão antes do código");

    const verifyResponse = await post("/api/v1/auth/mfa/verify", {
      challengeToken: token,
      code: generateTotpCode(pair.secret, FIXED_NOW),
    });
    assert.equal(verifyResponse.status, 200);
    const rows = await admin.authSession.findMany({
      where: { tenant_id: pair.org.tenantId, user_id: pair.org.userId },
      orderBy: { created_at: "asc" },
    });
    assert.equal(rows.length, 1);
    assert.ok(rows[0].second_factor_at instanceof Date);
    assert.equal(rows[0].second_factor_method, "totp");
  });

  it("T-D1b código errado responde 401 invalid_mfa_code e o quinto 423 ACCOUNT_LOCKED", async () => {
    const pair = await freshPair("1b");
    const loginResponse = await post("/api/v1/auth/login", {
      tenantId: pair.org.tenantId,
      email: pair.org.email,
      password: pair.org.password,
    });
    assert.equal(loginResponse.status, 401);
    assert.equal(loginResponse.body.error.code, "MFA_REQUIRED");
    const token = loginResponse.body.error.challenge_token as string;
    const wrong = wrongCode(pair.secret, FIXED_NOW);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const response = await post("/api/v1/auth/mfa/verify", { challengeToken: token, code: wrong });
      assert.equal(response.status, 401, `tentativa ${attempt}`);
      assert.equal(response.body.error.code, "invalid_mfa_code", `tentativa ${attempt}`);
    }
    const fifth = await post("/api/v1/auth/mfa/verify", { challengeToken: token, code: wrong });
    assert.equal(fifth.status, 423);
    assert.equal(fifth.body.error.code, "ACCOUNT_LOCKED");
    assert.equal(fifth.body.error.reason, "second_factor_locked");
  });

  it("T-D7 refresh com avaliação quebrada revoga e responde 401 second_factor_required", async () => {
    const pair = await freshPair("7");
    const session = await sessions.createSession({
      tenant_id: pair.org.tenantId,
      user_id: pair.org.userId,
    });
    // A ACL de mfa_enrollments (pg_class.relacl) é a mesma tupla que createEphemeralRole de outras
    // suítes escreve: a retirada e a devolução do privilégio entram no lock de catálogo do arnês,
    // cada uma na sua transação (a retirada precisa estar commitada para a conexão do papel vê-la).
    await withRoleCatalogLock(admin, async (tx: Prisma.TransactionClient) => {
      await tx.$executeRawUnsafe(
        `REVOKE SELECT, UPDATE ON mfa_enrollments FROM "${role.roleName}"`,
      );
    });
    try {
      const response = await post("/api/v1/auth/refresh", { refreshToken: session.refreshToken });
      assert.equal(response.status, 401);
      assert.equal(response.body.error.code, "INVALID_REFRESH_TOKEN");
      assert.equal(response.body.error.reason, "second_factor_required");
      assert.equal("access_token" in (response.body.data ?? {}), false, "a recusa não entrega token");
      const row = await admin.authSession.findUniqueOrThrow({ where: { id: session.sessionId } });
      assert.ok(row.revoked_at instanceof Date, "a sessão fica revogada");
    } finally {
      await withRoleCatalogLock(admin, async (tx: Prisma.TransactionClient) => {
        await tx.$executeRawUnsafe(
          `GRANT SELECT, UPDATE ON mfa_enrollments TO "${role.roleName}"`,
        );
      });
    }
  });
});
}
