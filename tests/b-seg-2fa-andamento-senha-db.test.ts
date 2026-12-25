import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import {
  cleanupIdentityFixture,
  closeServer,
  createEphemeralRole,
  createOrgWithUser,
  getBaseUrl,
  requestJson,
  type OrgFixture,
} from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// P-VOTOS-2512-38 (jrecsenha P-C) — o segundo fator em andamento não pode abrir sessão depois que a
// senha (ou o próprio segundo fator) foi redefinida. A BARREIRA é a trava real do banco: a etapa do
// 2º fator já conferiu o passe e fica parada ANTES de gravar (interceptamos o método do repositório
// que roda dentro da unidade travada), a redefinição roda no meio, e a etapa é solta. O relógio só
// aborta um arnês preso.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-SEG-2FA-ANDAMENTO-SENHA · exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const PASSWORD = "SenhaAtual123!";
  const novaSenha = () => `SenhaNova!2026-Aa-${Date.now()}-${Math.random().toString(16).slice(2)}`;

  async function boot() {
    const [
      { createPrismaClient },
      { default: express },
      { createAuthRouter },
      { createIdentityLinkRouter },
      { PrismaCoreSaasService },
      { IdentityLinkService, getLocalAuthLoginService },
      { AuditLogRepository },
      { PrismaAccountSecurityRepository },
      { AccountSecurityService },
      { getAccountSecurityRootSecret },
      crypto,
    ] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("express"),
      import("../src/modules/auth/routes/auth.routes.js"),
      import("../src/modules/auth/routes/identity-links.routes.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/repositories/account-security.repository.js"),
      import("../src/modules/auth/services/account-security.service.js"),
      import("../src/config/env.js"),
      import("../src/modules/auth/services/account-security.crypto.js"),
    ]);
    const admin = createPrismaClient(connectionString!);
    const role = await createEphemeralRole(admin, connectionString!);
    const identityLinks = new IdentityLinkService(
      role.client,
      async (input) => (await getLocalAuthLoginService()).authenticateLocalCredential(input),
      (tx) => new AuditLogRepository(tx),
    );
    const sent: string[] = [];
    const rootSecret = getAccountSecurityRootSecret();
    const security = new AccountSecurityService(
      new PrismaAccountSecurityRepository(role.client),
      {
        isAvailable: () => true,
        deliverInvitation: async ({ token }) => void sent.push(token),
        deliverPasswordRecovery: async ({ token }) => void sent.push(token),
      },
      rootSecret,
    );
    const core = new PrismaCoreSaasService();
    const app = express();
    app.use(express.json());
    app.use("/api/v1/auth", createIdentityLinkRouter(async () => identityLinks));
    app.use("/api/v1/auth", createAuthRouter({
      getCoreSaasService: async () => core,
      getIdentityLinkService: async () => identityLinks,
      getAccountSecurityService: async () => security,
      loginIpRateLimit: { config: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 } },
    }));
    const server: Server = app.listen(0);

    return {
      admin,
      role,
      identityLinks,
      security,
      sent,
      rootSecret,
      crypto,
      server,
      baseUrl: await getBaseUrl(server),
      tenantIds: [] as string[],
    };
  }

  let harnessPromise: ReturnType<typeof boot> | undefined;
  const harness = () => (harnessPromise ??= boot());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      await closeServer(h.server);
      await cleanupIdentityFixture(h.admin, h.tenantIds);
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  type Harness = Awaited<ReturnType<typeof boot>>;

  const uniqueEmail = (tag: string) => `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function newOrg(h: Harness, tag: string, email = uniqueEmail(tag), roleKey?: string): Promise<OrgFixture> {
    const suffix = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const org = await createOrgWithUser(h.admin, { name: `2FA ${suffix}`, slug: `mfa-senha-${suffix}`, email, password: PASSWORD, roleKey });
    h.tenantIds.push(org.tenantId);
    return org;
  }

  // Duas organizações da MESMA família de senha (uma identidade, o mesmo hash).
  async function newFamily(h: Harness, tag: string): Promise<readonly [OrgFixture, OrgFixture]> {
    const email = uniqueEmail(tag);
    const orgs = [await newOrg(h, `${tag}-1`, email), await newOrg(h, `${tag}-2`, email)];
    orgs.sort((a, b) => (a.tenantId < b.tenantId ? -1 : 1));
    const [first, second] = orgs as [OrgFixture, OrgFixture];
    const origin = await h.admin.localAuthCredential.findFirstOrThrow({ where: { tenant_id: first.tenantId, user_id: first.userId } });
    await h.admin.localAuthCredential.updateMany({
      where: { tenant_id: second.tenantId, user_id: second.userId },
      data: { password_hash: origin.password_hash },
    });
    const identity = await h.admin.authIdentity.create({ data: { id: randomUUID() } });
    for (const org of [first, second]) {
      await h.admin.authIdentityLink.create({
        data: { identity_id: identity.id, tenant_id: org.tenantId, user_id: org.userId, attached_via: "backfill" },
      });
    }
    return [first, second];
  }

  async function enrollActive(h: Harness, org: OrgFixture): Promise<string> {
    const { secret } = await h.security.startMfaEnrollment({ tenantId: org.tenantId, userId: org.userId, email: org.email });
    await h.security.confirmMfaEnrollment({ tenantId: org.tenantId, userId: org.userId, code: h.crypto.generateTotp(secret).code });
    return secret;
  }

  const usableSessions = (h: Harness, org: OrgFixture) =>
    h.admin.authSession.count({ where: { tenant_id: org.tenantId, user_id: org.userId, revoked_at: null } });

  const enrollmentStatus = (h: Harness, org: OrgFixture) =>
    h.admin.mfaEnrollment.findFirst({ where: { tenant_id: org.tenantId, user_id: org.userId }, select: { status: true } });

  type Method = "findEnrollment" | "activateEnrollment" | "consumeLoginChallenge";

  // Segura o método do repositório que roda DENTRO da unidade travada do 2º fator (depois de o passe ter sido
  // conferido e antes de gravar/abrir a sessão): a etapa fica parada enquanto o `reset` roda no meio.
  async function raca(
    h: Harness,
    method: Method,
    fire: () => Promise<{ status: number; body: Record<string, unknown> }>,
    reset: () => Promise<unknown>,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const repoModule = await import("../src/modules/auth/repositories/account-security.repository.js");
    const proto = repoModule.PrismaAccountSecurityRepository.prototype as Record<string, (...args: never[]) => unknown> & {
      [k: string]: unknown;
    };
    const orig = proto[method] as (...args: never[]) => unknown;
    let reached!: () => void;
    let release!: () => void;
    const atGate = new Promise<void>((r) => (reached = r));
    const gate = new Promise<void>((r) => (release = r));
    let armed = true;
    (proto as Record<string, (...args: unknown[]) => unknown>)[method] = async function (this: unknown, ...args: unknown[]) {
      if (armed) {
        armed = false;
        reached();
        await gate;
      }
      return orig.apply(this, args);
    };

    const fired = fire();
    await atGate;
    const resetted = reset();
    await Promise.race([resetted.catch(() => undefined), sleep(4000)]);
    release();
    const [firedResult, resetResult] = await Promise.allSettled([fired, resetted]);
    (proto as Record<string, (...args: unknown[]) => unknown>)[method] = orig;
    assert.equal(resetResult.status, "fulfilled", `redefinição falhou: ${String((resetResult as PromiseRejectedResult).reason)}`);
    assert.equal(firedResult.status, "fulfilled", `2º fator falhou: ${String((firedResult as PromiseRejectedResult).reason)}`);
    return (firedResult as PromiseFulfilledResult<{ status: number; body: Record<string, unknown> }>).value;
  }

  async function resetPorLink(h: Harness, recoveryOrg: OrgFixture): Promise<void> {
    await h.security.requestPasswordRecovery(recoveryOrg.tenantId, recoveryOrg.email);
    await h.security.completePasswordRecovery(h.sent.at(-1)!, novaSenha());
  }

  function firedVerify(h: Harness, org: OrgFixture, secret: string) {
    const issued = h.security.issueLoginChallenge({ tenantId: org.tenantId, userId: org.userId, purpose: "verify", origin: "login" });
    return async () => {
      const challenge = await issued;
      const code = h.crypto.generateTotp(secret).code;
      return requestJson(h.baseUrl, "/api/v1/auth/mfa/verify", { method: "POST", body: { challengeToken: challenge.challengeToken, code } });
    };
  }

  test("corrida — verificar: senha redefinida por link no meio responde 401 uniforme e não deixa sessão (10 voltas)", async () => {
    const h = await harness();
    const statuses: number[] = [];
    let usable = 0;
    for (let n = 0; n < 10; n += 1) {
      const [a, b] = await newFamily(h, `vlink${n}`);
      const secret = await enrollActive(h, b);
      const response = await raca(h, "findEnrollment", await firedVerify(h, b, secret), async () => resetPorLink(h, a));
      statuses.push(response.status);
      if (await usableSessions(h, b)) usable += 1;
    }
    assert.deepEqual([...new Set(statuses)].sort(), [401], `respostas: ${JSON.stringify(statuses)}`);
    assert.equal(usable, 0, "nenhuma sessão utilizável depois da redefinição");
  });

  test("corrida — cadastrar: senha redefinida por link no meio responde 401 uniforme, sem sessão e sem fator ativo (10 voltas)", async () => {
    const h = await harness();
    const statuses: number[] = [];
    let usable = 0;
    let active = 0;
    for (let n = 0; n < 10; n += 1) {
      const [a, b] = await newFamily(h, `elink${n}`);
      const issued = await h.security.issueLoginChallenge({ tenantId: b.tenantId, userId: b.userId, purpose: "enroll", origin: "login" });
      const started = await requestJson(h.baseUrl, "/api/v1/auth/mfa/challenge/enroll", { method: "POST", body: { challengeToken: issued.challengeToken } });
      const secret = (started.body as { data?: { secret?: string } })?.data?.secret;
      assert.ok(secret, JSON.stringify(started.body));
      const code = h.crypto.generateTotp(secret).code;
      const fire = () => requestJson(h.baseUrl, "/api/v1/auth/mfa/challenge/confirm", { method: "POST", body: { challengeToken: issued.challengeToken, code } });
      const response = await raca(h, "activateEnrollment", fire, async () => resetPorLink(h, a));
      statuses.push(response.status);
      if (await usableSessions(h, b)) usable += 1;
      if ((await enrollmentStatus(h, b))?.status === "active") active += 1;
    }
    assert.deepEqual([...new Set(statuses)].sort(), [401], `respostas: ${JSON.stringify(statuses)}`);
    assert.equal(usable, 0, "nenhuma sessão utilizável depois da redefinição");
    assert.equal(active, 0, "nenhum fator deixado ativo depois da redefinição");
  });

  async function targetNoAdmin(h: Harness, tag: string): Promise<{ admin: OrgFixture; target: OrgFixture; secret: string }> {
    const admin = await newOrg(h, `${tag}-adm`, uniqueEmail(`${tag}-adm`), "tenant_admin");
    const email = uniqueEmail(`${tag}-alvo`);
    const targetUser = await h.admin.user.create({ data: { tenant_id: admin.tenantId, name: "Alvo 2FA", email, status: "active" } });
    await h.admin.localAuthCredential.create({
      data: {
        tenant_id: admin.tenantId,
        user_id: targetUser.id,
        email: email.trim().toLowerCase(),
        password_hash: "x-resetara",
        password_algorithm: "scrypt-v1",
        must_change_password: false,
        failed_attempts: 0,
        locked_until: null,
        password_updated_at: new Date(),
      },
    });
    const target: OrgFixture = { ...admin, userId: targetUser.id, email };
    const secret = await enrollActive(h, target);
    return { admin, target, secret };
  }

  test("corrida — verificar: senha redefinida por administrador no meio responde 401 uniforme e não deixa sessão (10 voltas)", async () => {
    const h = await harness();
    const statuses: number[] = [];
    let usable = 0;
    for (let n = 0; n < 10; n += 1) {
      const { admin, target, secret } = await targetNoAdmin(h, `vadm${n}`);
      const response = await raca(h, "findEnrollment", await firedVerify(h, target, secret), async () => {
        await h.identityLinks.resetPasswordByAdmin({ tenantId: admin.tenantId, userId: admin.userId, roles: ["tenant_admin"] } as never, target.userId);
      });
      statuses.push(response.status);
      if (await usableSessions(h, target)) usable += 1;
    }
    assert.deepEqual([...new Set(statuses)].sort(), [401], `respostas: ${JSON.stringify(statuses)}`);
    assert.equal(usable, 0, "nenhuma sessão utilizável depois da redefinição");
  });

  test("corrida — verificar: segundo fator redefinido por administrador no meio não deixa a sessão sobreviver (10 voltas)", async () => {
    const h = await harness();
    const statuses: number[] = [];
    let usable = 0;
    let enrollmentRevoked = 0;
    for (let n = 0; n < 10; n += 1) {
      const { admin, target, secret } = await targetNoAdmin(h, `v2fa${n}`);
      const response = await raca(h, "findEnrollment", await firedVerify(h, target, secret), async () => {
        await h.identityLinks.resetSecondFactorByAdmin({ tenantId: admin.tenantId, userId: admin.userId, roles: ["tenant_admin"] } as never, target.userId);
      });
      statuses.push(response.status);
      if (await usableSessions(h, target)) usable += 1;
      if ((await enrollmentStatus(h, target))?.status !== "revoked") enrollmentRevoked += 1;
    }
    assert.equal(usable, 0, "nenhuma sessão utilizável sobrevive à redefinição do segundo fator");
    assert.equal(enrollmentRevoked, 0, `o fator fica revogado em todas as voltas (status: ${JSON.stringify(statuses)})`);
  });
}