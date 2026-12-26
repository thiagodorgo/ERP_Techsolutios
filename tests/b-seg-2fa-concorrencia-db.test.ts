import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import {
  cleanupIdentityFixture,
  closeServer,
  createEphemeralRole,
  createOrgWithUser,
  getBaseUrl,
  requestJson,
  type EphemeralRole,
  type OrgFixture,
} from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-SEG-2FA-PASSE — entradas simultâneas, segundo fator e travas, no banco real. A BARREIRA é sempre uma trava
// do próprio banco: o teste a segura, dispara os pedidos, espera (olhando `pg_stat_activity`) que todos estejam
// parados nela ou atrás de quem está, e só então solta. O relógio não decide nada; ele só aborta um arnês preso.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-SEG-2FA-PASSE · concorrência exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const PASSWORD = "SenhaAtual123!";
  const WRONG = "SenhaErrada000!";
  const SHARE_CREDENTIALS = "LOCK TABLE local_auth_credentials IN SHARE MODE";
  const SHARE_CHALLENGES = "LOCK TABLE mfa_login_challenges IN SHARE MODE";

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
    // Os routers reais, montados direto: `createApp` não repassa o serviço de segurança nem o limite por IP.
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

  async function newOrg(h: Harness, tag: string, email = uniqueEmail(tag), roleKey?: string): Promise<OrgFixture> {
    const suffix = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const org = await createOrgWithUser(h.admin, { name: `Seg 2FA ${suffix}`, slug: `seg-2fa-${suffix}`, email, password: PASSWORD, roleKey });
    h.tenantIds.push(org.tenantId);
    return org;
  }

  // Duas organizações da MESMA família de senha (uma identidade, o mesmo hash), em ordem de organização.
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
    const identity = await h.admin.authIdentity.create({ data: { id: crypto.randomUUID() } });
    for (const org of [first, second]) {
      await h.admin.authIdentityLink.create({
        data: { identity_id: identity.id, tenant_id: org.tenantId, user_id: org.userId, attached_via: "backfill" },
      });
    }
    return [first, second];
  }

  const credentialOf = (h: Harness, org: OrgFixture) =>
    h.admin.localAuthCredential.findFirstOrThrow({ where: { tenant_id: org.tenantId, user_id: org.userId } });

  async function waitForBlocked(h: Harness, count: number): Promise<void> {
    const abortAt = Date.now() + 4_000;
    for (;;) {
      const [row] = await h.admin.$queryRaw<Array<{ total: number }>>`
        SELECT count(*)::int AS total FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
      `;
      if (row!.total >= count) return;
      assert.ok(Date.now() < abortAt, `arnês: só ${row!.total} de ${count} pedidos chegaram à barreira`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  async function behindBarrier<T>(
    h: Harness,
    lockSql: string,
    blocked: number,
    fire: () => Promise<T>[],
    whileBlocked?: (gate: Prisma.TransactionClient) => Promise<void>,
  ): Promise<T[]> {
    let pending: Promise<T[]> | undefined;
    await (h.admin as PrismaClient).$transaction(
      async (gate) => {
        await gate.$executeRawUnsafe(lockSql);
        pending = Promise.all(fire());
        pending.catch(() => undefined);
        await waitForBlocked(h, blocked);
        await whileBlocked?.(gate);
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
    return pending!;
  }

  const advisory = (key: string) => `SELECT pg_advisory_xact_lock(hashtext('${key}'))`;
  const mfaKey = (org: OrgFixture) => `account_security:${org.tenantId}:${org.userId}:mfa`;

  const login = (h: Harness, org: OrgFixture, password: string) =>
    requestJson(h.baseUrl, "/api/v1/auth/login", { method: "POST", body: { tenantId: org.tenantId, email: org.email, password } });

  const statuses = (responses: readonly { status: number }[]) => responses.map((response) => response.status).sort();

  test("F1 — duas entradas certas, uma em cada organização da família: 200 e 200", async () => {
    const h = await harness();
    const [a, b] = await newFamily(h, "f1");
    const responses = await behindBarrier(h, SHARE_CREDENTIALS, 2, () => [login(h, a, PASSWORD), login(h, b, PASSWORD)]);
    assert.deepEqual(statuses(responses), [200, 200]);
  });

  test("F2 — duas entradas erradas, uma em cada organização: 401 e 401, e as DUAS falhas contadas nos dois pares", async () => {
    const h = await harness();
    const [a, b] = await newFamily(h, "f2");
    const responses = await behindBarrier(h, SHARE_CREDENTIALS, 2, () => [login(h, a, WRONG), login(h, b, WRONG)]);
    assert.deepEqual(statuses(responses), [401, 401]);
    assert.equal((await credentialOf(h, a)).failed_attempts, 2);
    assert.equal((await credentialOf(h, b)).failed_attempts, 2);
  });

  test("F3 — com 4 falhas, das duas tentativas simultâneas só a próxima é conferida (401 e 423)", async () => {
    const h = await harness();
    const [a, b] = await newFamily(h, "f3");
    await h.admin.localAuthCredential.updateMany({ where: { tenant_id: { in: [a.tenantId, b.tenantId] } }, data: { failed_attempts: 4 } });
    const responses = await behindBarrier(h, SHARE_CREDENTIALS, 2, () => [login(h, a, WRONG), login(h, b, WRONG)]);
    assert.deepEqual(statuses(responses), [401, 423]);
    assert.equal((await credentialOf(h, a)).failed_attempts, 5);
    assert.equal((await credentialOf(h, b)).failed_attempts, 5);
  });

  test("A1 — entrada sem organização: 8 senhas erradas em paralelo, nunca mais de 5 conferidas", async () => {
    const h = await harness();
    const org = await newOrg(h, "a1");
    const responses = await behindBarrier(h, SHARE_CREDENTIALS, 8, () =>
      Array.from({ length: 8 }, () =>
        requestJson(h.baseUrl, "/api/v1/auth/login", { method: "POST", body: { email: org.email, password: WRONG } }),
      ),
    );
    assert.deepEqual(statuses(responses), Array(8).fill(401));
    assert.equal((await credentialOf(h, org)).failed_attempts, 5, "cada conferência contada; a 6ª em diante nem confere");
  });

  test("A2 — entrada sem organização certa em paralelo com a entrada da mesma família: as duas entram", async () => {
    const h = await harness();
    const [a, b] = await newFamily(h, "a2");
    const responses = await behindBarrier(h, SHARE_CREDENTIALS, 2, () => [
      requestJson(h.baseUrl, "/api/v1/auth/login", { method: "POST", body: { email: a.email, password: PASSWORD } }),
      login(h, b, PASSWORD),
    ]);
    assert.deepEqual(statuses(responses), [200, 200]);
  });

  test("P1 — senha atual no cadastro do 2º fator (verifyPasswordForPair): 8 erradas em paralelo, só 5 conferidas", async () => {
    const h = await harness();
    const org = await newOrg(h, "p1");
    const issued = await h.security.issueLoginChallenge({ tenantId: org.tenantId, userId: org.userId, purpose: "enroll", origin: "tenant_switch" });
    const responses = await behindBarrier(h, SHARE_CREDENTIALS, 8, () =>
      Array.from({ length: 8 }, () =>
        requestJson(h.baseUrl, "/api/v1/auth/mfa/challenge/enroll", {
          method: "POST",
          body: { challengeToken: issued.challengeToken, password: WRONG },
        }),
      ),
    );
    assert.deepEqual(statuses(responses), [401, 401, 401, 401, 401, 423, 423, 423]);
    assert.equal((await credentialOf(h, org)).failed_attempts, 5);
  });

  async function enrollmentFor(h: Harness, org: OrgFixture, status: "active" | "pending") {
    const secret = h.crypto.createTotpSecret();
    const encrypted = h.crypto.encryptTotpSecret(secret, h.rootSecret);
    const enrollment = await h.admin.mfaEnrollment.create({
      data: {
        tenant_id: org.tenantId,
        user_id: org.userId,
        encrypted_secret: encrypted.encrypted,
        secret_iv: encrypted.iv,
        secret_auth_tag: encrypted.authTag,
        status,
        verified_at: status === "active" ? new Date() : null,
        created_by: org.userId,
        updated_by: org.userId,
      },
    });
    return { id: enrollment.id, secret };
  }

  const newRecoveryCode = () => randomBytes(10).toString("hex").toUpperCase();

  async function mfaPair(h: Harness, tag: string) {
    const org = await newOrg(h, tag);
    const { id } = await enrollmentFor(h, org, "active");
    const recovery = newRecoveryCode();
    await h.admin.mfaRecoveryCode.create({
      data: {
        tenant_id: org.tenantId,
        user_id: org.userId,
        enrollment_id: id,
        code_hash: h.crypto.hashOpaqueValue(h.crypto.formatRecoveryCode(recovery)),
        created_by: org.userId,
        updated_by: org.userId,
      },
    });
    const issued = await h.security.issueLoginChallenge({ tenantId: org.tenantId, userId: org.userId, purpose: "verify", origin: "login" });
    return { org, token: issued.challengeToken, recovery };
  }

  const verify = (h: Harness, challengeToken: string, code: string) =>
    requestJson(h.baseUrl, "/api/v1/auth/mfa/verify", { method: "POST", body: { challengeToken, code } });

  const codeUsedAt = async (h: Harness, org: OrgFixture) =>
    (await h.admin.mfaRecoveryCode.findFirstOrThrow({ where: { tenant_id: org.tenantId, user_id: org.userId } })).used_at;

  const enrollmentOf = (h: Harness, org: OrgFixture) =>
    h.admin.mfaEnrollment.findFirstOrThrow({ where: { tenant_id: org.tenantId, user_id: org.userId } });

  for (const [name, wrongCode] of [["código certo", null], ["código errado", "FFFFF00000FFFFF00000"]] as const) {
    test(`M1 — passe fechado enquanto o pedido esperava (${name}): 401, nada gasto e nenhuma falha contada`, async () => {
      const h = await harness();
      const { org, token, recovery } = await mfaPair(h, "m1");
      const [response] = await behindBarrier(h, advisory(mfaKey(org)), 1, () => [verify(h, token, wrongCode ?? recovery)], async (gate) => {
        await gate.mfaLoginChallenge.updateMany({ where: { tenant_id: org.tenantId, user_id: org.userId }, data: { revoked_at: new Date() } });
      });
      assert.equal(response!.status, 401);
      assert.equal(await codeUsedAt(h, org), null, "passe fechado não gasta código");
      assert.equal((await enrollmentOf(h, org)).failed_attempts, 0, "passe fechado não conta falha");
    });
  }

  test("M2 — gastar o código, consumir o passe e zerar as falhas valem juntos", async () => {
    const h = await harness();
    const { org, token, recovery } = await mfaPair(h, "m2");
    await h.admin.mfaEnrollment.updateMany({ where: { tenant_id: org.tenantId }, data: { failed_attempts: 3 } });
    const [response] = await behindBarrier(h, SHARE_CHALLENGES, 1, () => [verify(h, token, recovery)], async () => {
      assert.equal(await codeUsedAt(h, org), null, "o código não se gasta antes de o passe ser consumido");
      assert.equal((await enrollmentOf(h, org)).failed_attempts, 3);
    });
    assert.equal(response!.status, 200);
    assert.ok((await codeUsedAt(h, org)) instanceof Date);
    assert.equal((await enrollmentOf(h, org)).failed_attempts, 0);
  });

  test("M3 — cadastro do 2º fator: passe fechado no meio responde 401 e NADA fica ativo", async () => {
    const h = await harness();
    const org = await newOrg(h, "m3");
    const { secret } = await enrollmentFor(h, org, "pending");
    const issued = await h.security.issueLoginChallenge({ tenantId: org.tenantId, userId: org.userId, purpose: "enroll", origin: "login" });
    const { createHmac } = await import("node:crypto");
    const code = totp(createHmac, secret, new Date());
    const [response] = await behindBarrier(
      h,
      SHARE_CHALLENGES,
      1,
      () => [requestJson(h.baseUrl, "/api/v1/auth/mfa/challenge/confirm", { method: "POST", body: { challengeToken: issued.challengeToken, code } })],
      async (gate) => {
        await gate.mfaLoginChallenge.updateMany({ where: { tenant_id: org.tenantId, user_id: org.userId }, data: { revoked_at: new Date() } });
      },
    );
    assert.equal(response!.status, 401);
    assert.equal((await enrollmentOf(h, org)).status, "pending");
    assert.equal(await h.admin.mfaRecoveryCode.count({ where: { tenant_id: org.tenantId, user_id: org.userId } }), 0);
  });

  async function familyWithOpenPasses(h: Harness, tag: string) {
    const family = await newFamily(h, tag);
    const tokens: string[] = [];
    for (const org of family) {
      await enrollmentFor(h, org, "active");
      const issued = await h.security.issueLoginChallenge({ tenantId: org.tenantId, userId: org.userId, purpose: "verify", origin: "login" });
      tokens.push(issued.challengeToken);
    }
    return { family, tokens };
  }

  async function assertPassesClosed(h: Harness, orgs: readonly OrgFixture[], tokens: readonly string[]) {
    for (const [index, org] of orgs.entries()) {
      const challenge = await h.admin.mfaLoginChallenge.findFirstOrThrow({ where: { tenant_id: org.tenantId, user_id: org.userId } });
      assert.ok(challenge.revoked_at instanceof Date, `passe aberto na organização ${index + 1}`);
      const closed = await verify(h, tokens[index]!, "123456");
      assert.equal(closed.status, 401, JSON.stringify(closed.body));
    }
  }

  async function recoveryToken(h: Harness, org: OrgFixture): Promise<string> {
    await h.security.requestPasswordRecovery(org.tenantId, org.email);
    return h.sent.at(-1)!;
  }

  test("R0 — recuperação de senha trava o 2º fator da família numa ORDEM ÚNICA (a da menor organização primeiro)", async () => {
    const h = await harness();
    const [a, b] = await newFamily(h, "r0");
    const token = await recoveryToken(h, b);
    await behindBarrier(h, advisory(mfaKey(a)), 1, () => [h.security.completePasswordRecovery(token, "SenhaNova456!")], async () => {
      const free = await h.admin.$transaction(async (tx) => {
        const [row] = await tx.$queryRawUnsafe<Array<{ free: boolean }>>(`SELECT pg_try_advisory_xact_lock(hashtext('${mfaKey(b)}')) AS free`);
        return row!.free;
      });
      assert.equal(free, true, "esperando a trava do primeiro par, a do par do link ainda não foi tomada");
    });
  });

  test("R1 — recuperação fecha o passe aberto nas duas organizações da família", async () => {
    const h = await harness();
    const { family, tokens } = await familyWithOpenPasses(h, "r1");
    await h.security.completePasswordRecovery(await recoveryToken(h, family[1]), "SenhaNova456!");
    await assertPassesClosed(h, family, tokens);
  });

  test("R2 — troca da própria senha fecha o passe aberto nas duas organizações da família", async () => {
    const h = await harness();
    const { family, tokens } = await familyWithOpenPasses(h, "r2");
    await h.identityLinks.changeOwnPassword(
      { tenantId: family[0].tenantId, userId: family[0].userId } as never,
      { currentPassword: PASSWORD, newPassword: "SenhaNova456!" },
    );
    await assertPassesClosed(h, family, tokens);
  });

  test("R3 — aceitar o convite fecha o passe aberto", async () => {
    const h = await harness();
    const { org, token } = await mfaPair(h, "r3");
    // O convite só conclui enquanto a senha é provisória.
    await h.admin.localAuthCredential.updateMany({ where: { tenant_id: org.tenantId, user_id: org.userId }, data: { must_change_password: true } });
    await h.security.issueInvitation(org.tenantId, org.userId, org.userId);
    await h.security.acceptInvitation(h.sent.at(-1)!, "SenhaNova456!");
    await assertPassesClosed(h, [org], [token]);
  });

  test("R4 — redefinição pelo administrador fecha o passe aberto", async () => {
    const h = await harness();
    const admin = await newOrg(h, "r4", undefined, "tenant_admin");
    const email = uniqueEmail("r4-alvo");
    const target = await h.admin.user.create({ data: { tenant_id: admin.tenantId, name: "Alvo", email, status: "active" } });
    const org: OrgFixture = { ...admin, userId: target.id, email };
    await enrollmentFor(h, org, "active");
    const issued = await h.security.issueLoginChallenge({ tenantId: org.tenantId, userId: org.userId, purpose: "verify", origin: "login" });
    await h.identityLinks.resetPasswordByAdmin({ tenantId: admin.tenantId, userId: admin.userId, roles: ["tenant_admin"] } as never, target.id);
    await assertPassesClosed(h, [org], [issued.challengeToken]);
  });
}

// RFC 6238 (SHA-1, 30 s, 6 dígitos), escrito à parte do código sob teste.
function totp(createHmac: typeof import("node:crypto").createHmac, secret: string, at: Date): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/=+$/g, "").toUpperCase()].map((char) => alphabet.indexOf(char).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at.getTime() / 30_000)));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
