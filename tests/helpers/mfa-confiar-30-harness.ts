import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { Writable } from "node:stream";

import type { PrismaClient } from "@prisma/client";

import {
  cleanupIdentityFixture,
  closeServer,
  createEphemeralRole,
  getBaseUrl,
  type EphemeralRole,
} from "./auth-identity-fixture.js";

// B-MFA-CONFIAR-30 — arnês da suíte "Confiar neste navegador por 30 dias". Os routers reais, o Prisma GLOBAL e todos os
// serviços rodam no papel efêmero NOSUPERUSER NOBYPASSRLS; `admin` só semeia, confere e desmonta. O log é o de produção
// (`createHttpLogger`), capturado em memória. Quem chama fixa CORE_SAAS_PERSISTENCE, JWT_SECRET e CORS_ORIGIN antes.

export const ORIGIN = "https://app.exemplo.test";
export const PASSWORD = "SenhaAtual123!";
export const newPassword = () => `SenhaNova!2026-Aa-${randomUUID()}`;

export type Person = {
  readonly tenantId: string;
  readonly userId: string;
  readonly email: string;
  readonly totpSecret: string;
};

export type Reply = {
  readonly status: number;
  readonly body: Record<string, any>;
  readonly text: string;
  readonly setCookie: readonly string[];
};

export async function bootTrustedBrowserHarness(connectionString: string) {
  const { createPrismaClient } = await import("../../src/database/pg-connection.js");
  const admin = createPrismaClient(connectionString);
  const role: EphemeralRole = await createEphemeralRole(admin, connectionString);
  (globalThis as { prisma?: unknown }).prisma = role.client;

  const [
    { default: express },
    { createAuthRouter },
    { PrismaCoreSaasService },
    { IdentityLinkService, getLocalAuthLoginService },
    { AuditLogRepository },
    { PrismaAccountSecurityRepository },
    { AccountSecurityService },
    { getAccountSecurityRootSecret },
    { createHttpLogger },
    { hashPassword },
    crypto,
  ] = await Promise.all([
    import("express"),
    import("../../src/modules/auth/routes/auth.routes.js"),
    import("../../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../../src/modules/auth/index.js"),
    import("../../src/modules/core-saas/repositories/index.js"),
    import("../../src/modules/auth/repositories/account-security.repository.js"),
    import("../../src/modules/auth/services/account-security.service.js"),
    import("../../src/config/env.js"),
    import("../../src/infra/logging/logger.js"),
    import("../../src/modules/auth/services/password.service.js"),
    import("../../src/modules/auth/services/account-security.crypto.js"),
  ]);

  const logs: string[] = [];
  const sent: string[] = [];
  const clock: { now: (() => Date) | undefined } = { now: undefined };
  const rootSecret = getAccountSecurityRootSecret();
  const identityLinksOn = (client: PrismaClient) =>
    new IdentityLinkService(
      client,
      async (input) => (await getLocalAuthLoginService()).authenticateLocalCredential(input),
      (tx) => new AuditLogRepository(tx),
    );
  const securityOn = (client: PrismaClient) =>
    new AccountSecurityService(
      new PrismaAccountSecurityRepository(client),
      {
        isAvailable: () => true,
        deliverInvitation: async ({ token }) => void sent.push(token),
        deliverPasswordRecovery: async ({ token }) => void sent.push(token),
      },
      rootSecret,
      () => clock.now?.() ?? new Date(),
    );
  const security = securityOn(role.client);
  const identityLinks = identityLinksOn(role.client);
  const core = new PrismaCoreSaasService();

  const app = express();
  app.use(express.json());
  app.use(
    createHttpLogger(
      {},
      {
        level: "info",
        destination: new Writable({
          write(chunk, _encoding, done) {
            logs.push(String(chunk));
            done();
          },
        }),
      },
    ),
  );
  app.use("/api/v1/auth", createAuthRouter({
    getCoreSaasService: async () => core,
    getIdentityLinkService: async () => identityLinks,
    getAccountSecurityService: async () => security,
    loginIpRateLimit: { config: { capacity: 100_000, refillTokens: 100_000, refillIntervalMs: 60_000 } },
  }));
  const server: Server = app.listen(0);
  const baseUrl = await getBaseUrl(server);
  const tenantIds: string[] = [];
  const sharedHash = await hashPassword(PASSWORD);

  async function call(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      text,
      body: text ? (JSON.parse(text) as Record<string, any>) : {},
      setCookie: response.headers.getSetCookie(),
    };
  }

  async function newTenant(tag: string): Promise<string> {
    const suffix = `${tag}-${randomUUID()}`;
    const tenant = await admin.tenant.create({ data: { name: `Confiar ${suffix}`, slug: `confiar-${suffix}` } });
    tenantIds.push(tenant.id);
    return tenant.id;
  }

  async function giveRole(tenantId: string, userId: string, key: string): Promise<void> {
    const found =
      (await admin.role.findFirst({ where: { tenant_id: tenantId, key }, select: { id: true } })) ??
      (await admin.role.create({ data: { tenant_id: tenantId, key, name: key, scope: "tenant" }, select: { id: true } }));
    await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: found.id } });
  }

  // Tudo da pessoa nasce um minuto antes: a confiança criada agora é sempre posterior ao cadastro e à senha.
  async function newPerson(
    tenantId: string,
    options: { roleKey?: string; email?: string; enrolled?: boolean } = {},
  ): Promise<Person> {
    const before = new Date(Date.now() - 60_000);
    const email = options.email ?? `p-${randomUUID()}@example.test`;
    const user = await admin.user.create({
      data: { tenant_id: tenantId, name: "Pessoa Confiar", email, status: "active" },
      select: { id: true },
    });
    await giveRole(tenantId, user.id, options.roleKey ?? "viewer");
    await admin.localAuthCredential.create({
      data: {
        tenant_id: tenantId,
        user_id: user.id,
        email,
        password_hash: sharedHash.password_hash,
        password_algorithm: sharedHash.password_algorithm,
        password_updated_at: before,
      },
    });
    const totpSecret = crypto.createTotpSecret();
    if (options.enrolled !== false) {
      const encrypted = crypto.encryptTotpSecret(totpSecret, rootSecret);
      await admin.mfaEnrollment.create({
        data: {
          tenant_id: tenantId,
          user_id: user.id,
          encrypted_secret: encrypted.encrypted,
          secret_iv: encrypted.iv,
          secret_auth_tag: encrypted.authTag,
          status: "active",
          verified_at: before,
          created_by: user.id,
          updated_by: user.id,
        },
      });
    }
    return { tenantId, userId: user.id, email, totpSecret };
  }

  async function linkPeople(...people: readonly Person[]): Promise<void> {
    const identity = await admin.authIdentity.create({ data: { id: randomUUID() } });
    for (const person of people) {
      await admin.authIdentityLink.create({
        data: { identity_id: identity.id, tenant_id: person.tenantId, user_id: person.userId, attached_via: "backfill" },
      });
    }
  }

  const login = (person: Person, options: { cookie?: string; password?: string; headers?: Record<string, string> } = {}) =>
    call(
      "/login",
      { tenantId: person.tenantId, email: person.email, password: options.password ?? PASSWORD },
      { ...(options.cookie ? { cookie: options.cookie } : {}), ...options.headers },
    );

  // O mesmo código não vale duas vezes: o teste esquece o último passo usado em vez de esperar 30 segundos.
  async function freshCode(person: Person): Promise<string> {
    await admin.mfaEnrollment.updateMany({
      where: { tenant_id: person.tenantId, user_id: person.userId },
      data: { last_totp_step: null },
    });
    return crypto.generateTotp(person.totpSecret, clock.now?.() ?? new Date()).code;
  }

  async function challenge(person: Person): Promise<string> {
    const reply = await login(person);
    assertAsksCode(reply);
    return reply.body.error.challenge_token as string;
  }

  const verify = (challengeToken: string, code: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    call("/mfa/verify", { challengeToken, code, ...body }, headers);

  async function trust(person: Person, previousCookie?: string): Promise<{ cookie: string; reply: Reply }> {
    const token = await challenge(person);
    const reply = await verify(token, await freshCode(person), { trustBrowser: true }, previousCookie ? { cookie: previousCookie } : {});
    assert.equal(reply.status, 200, reply.text);
    return { cookie: cookieOf(reply), reply };
  }

  const trustedRows = (person: Pick<Person, "tenantId" | "userId">) =>
    admin.trustedBrowser.findMany({
      where: { tenant_id: person.tenantId, user_id: person.userId },
      orderBy: { created_at: "asc" },
    });

  const liveSessions = (person: Pick<Person, "tenantId" | "userId">) =>
    admin.authSession.findMany({ where: { tenant_id: person.tenantId, user_id: person.userId, revoked_at: null } });

  const endAllSessions = (person: Person) =>
    admin.authSession.updateMany({
      where: { tenant_id: person.tenantId, user_id: person.userId, revoked_at: null },
      data: { revoked_at: new Date() },
    });

  const seedSession = async (person: Person, revoked = false) =>
    (
      await admin.authSession.create({
        data: {
          tenant_id: person.tenantId,
          user_id: person.userId,
          refresh_token_hash: `hash-${randomUUID()}`,
          expires_at: new Date(Date.now() + 3_600_000),
          revoked_at: revoked ? new Date() : null,
        },
        select: { id: true },
      })
    ).id;

  return {
    admin,
    role,
    client: role.client,
    core,
    security,
    securityOn,
    identityLinks,
    identityLinksOn,
    rootSecret,
    crypto,
    clock,
    logs,
    sent,
    tenantIds,
    call,
    newTenant,
    giveRole,
    newPerson,
    linkPeople,
    login,
    challenge,
    freshCode,
    verify,
    trust,
    trustedRows,
    liveSessions,
    endAllSessions,
    seedSession,
    async close() {
      try {
        await closeServer(server);
        await admin.trustedBrowser.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.userEmailChange.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await cleanupIdentityFixture(admin, tenantIds);
      } finally {
        await role.drop();
        await admin.$disconnect();
      }
    },
  };
}

export type TrustedBrowserHarness = Awaited<ReturnType<typeof bootTrustedBrowserHarness>>;

export function cookieOf(reply: Reply): string {
  assert.equal(reply.setCookie.length, 1, "uma confiança nova, um cookie");
  return reply.setCookie[0]!.split(";")[0]!;
}

export const secretOf = (cookie: string) => decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1));

export function assertAsksCode(reply: Reply, message = "a entrada tem de pedir o código"): void {
  assert.equal(reply.status, 401, `${message}: ${reply.status} ${reply.body.error?.reason ?? ""}`);
  assert.equal(reply.body.error?.reason, "second_factor_required", message);
}

export function assertEntered(reply: Reply, message = "a entrada tem de dispensar o código"): void {
  assert.equal(reply.status, 200, `${message}: ${reply.status} ${reply.body.error?.reason ?? ""}`);
}

export async function settle<T>(work: Promise<T>): Promise<PromiseSettledResult<T>> {
  return (await Promise.allSettled([work]))[0]!;
}

// A barreira: uma parada que o teste arma e solta. O relógio só aborta um arnês preso.
export function barrier() {
  let arrived!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => (arrived = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  return {
    reached,
    release,
    async hold() {
      arrived();
      await gate;
    },
  };
}

// O cliente do revogador: a transação que tocou em `trusted_browsers` para depois da última escrita e ANTES de confirmar.
export function pausedBeforeCommit(client: PrismaClient, stop: ReturnType<typeof barrier>): PrismaClient {
  return new Proxy(client, {
    get(target, property) {
      if (property === "$transaction") {
        return (work: unknown, options?: Record<string, unknown>) => {
          if (typeof work !== "function") return (target.$transaction as (w: unknown, o?: unknown) => unknown)(work, options);
          return target.$transaction(
            async (tx) => {
              const result = await (work as (client: typeof tx) => Promise<unknown>)(tx);
              const [row] = await tx.$queryRaw<Array<{ touched: boolean }>>`
                SELECT EXISTS (
                  SELECT 1 FROM pg_locks
                  WHERE pid = pg_backend_pid() AND locktype = 'relation' AND relation = 'trusted_browsers'::regclass
                ) AS touched`;
              if (row!.touched) await stop.hold();
              return result;
            },
            { ...options, maxWait: 10_000, timeout: 30_000 },
          );
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as PrismaClient;
}

// `holder` para na barreira; `other` parte e tem de esperar por ele no banco (ou terminar sem esperar: aí vale o estado
// final). A espera é lida em `pg_blocking_pids`, só entre conexões do papel desta suíte.
export async function race<A, B>(
  h: TrustedBrowserHarness,
  stop: ReturnType<typeof barrier>,
  holder: () => Promise<A>,
  other: () => Promise<B>,
): Promise<{ held: PromiseSettledResult<A>; second: PromiseSettledResult<B>; waited: boolean }> {
  const held = settle(holder());
  let waited = false;
  let finished = false;
  try {
    await Promise.race([
      stop.reached,
      held.then((result) => {
        const why = result.status === "rejected" ? String(result.reason) : "resolvida";
        throw new Error(`arnês: a operação terminou antes da barreira (${why})`);
      }),
    ]);
    const second = settle(other());
    void second.then(() => (finished = true));
    const abortAt = Date.now() + 15_000;
    while (!finished && !waited) {
      const [row] = await h.admin.$queryRaw<Array<{ blocked: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE usename = ${h.role.roleName} AND cardinality(pg_blocking_pids(pid)) > 0
        ) AS blocked`;
      waited = row!.blocked;
      assert.ok(Date.now() < abortAt, "arnês: o outro lado não esperou nem terminou");
    }
    stop.release();
    return { held: await held, second: await second, waited };
  } finally {
    stop.release();
    await held;
  }
}
