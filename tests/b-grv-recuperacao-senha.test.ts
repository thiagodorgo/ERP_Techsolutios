// B-GRV-RECUPERACAO-SENHA — as cinco proteções da recuperação de senha, SEM banco: `AccountSecurityService` REAL sobre um
// repositório de memória que imita o Prisma (a troca de senha vale na família inteira e marca o instante da troca), o
// roteador de auth REAL em porta efêmera e a entrega por e-mail REAL (baldes) com remetente falso.
//   G1 · concluir a recuperação encerra as etapas de 2º fator abertas (verificação E cadastro) em toda a família.
//   G2 · concluir invalida os links pendentes das irmãs; pedido novo também os invalida.
//   G3 · o limite de pedidos vale por pessoa: barrado numa conta, não envia pela conta irmã.
//   G4 · a resposta do pedido não espera gravação nem envio (barreira), e a falha de envio continua auditada.
//   G5 · /password-recovery/complete tem limite por endereço; link vencido ou usado é recusado antes do cálculo da senha.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "b-grv-recuperacao-root-secret-with-more-than-32-chars";
process.env.JWT_EXPIRES_IN = "15m";
// Um salto confiável: o endereço real é o que o balanceador acrescenta por último ao X-Forwarded-For.
process.env.BILLING_WEBHOOK_TRUSTED_PROXY_HOPS = "1";
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://sem-conexao:sem-conexao@127.0.0.1:1/sem_conexao";

const { AccountSecurityService } = await import("../src/modules/auth/services/account-security.service.js");
const { sealActionToken, hashOpaqueValue } = await import("../src/modules/auth/services/account-security.crypto.js");
const { EmailAccountSecurityDelivery } = await import("../src/modules/auth/services/email-account-security-delivery.js");
const { EmailDeliveryError } = await import("../src/infra/email/transactional-email.js");
const { hashPassword } = await import("../src/modules/auth/services/password.service.js");

type Service = InstanceType<typeof AccountSecurityService>;
type Repo = ConstructorParameters<typeof AccountSecurityService>[0];
type Delivery = ConstructorParameters<typeof AccountSecurityService>[1];
type Pair = { readonly tenantId: string; readonly userId: string };

const ROOT_SECRET = "b-grv-recuperacao-root-secret-with-more-than-32-chars";
const EMAIL = "pessoa@example.test";
const PASSWORD = "SenhaNova!2026-Aa";
const tenantOf = (i: number): string => `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const userOf = (i: number): string => `20000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const A: Pair = { tenantId: tenantOf(1), userId: userOf(1) };
const B: Pair = { tenantId: tenantOf(2), userId: userOf(2) };
const key = (pair: Pair): string => `${pair.tenantId}:${pair.userId}`;

type Challenge = Pair & { hash: string; expiresAt: Date; used: boolean; revoked: boolean };

class World {
  now = Date.parse("2026-12-25T12:00:00.000Z");
  clock = () => new Date(this.now);
  family: readonly Pair[] = [A, B];
  passwordUpdatedAt = new Map<string, Date>();
  recovery: Challenge[] = [];
  consumeCalls = 0;
  failures: string[] = [];
  login = new Map<string, { id: string; tenantId: string; userId: string; purpose: "verify" | "enroll"; origin: "login"; expiresAt: Date }>();

  findSecurityUserByEmail = async (tenantId: string, email: string) => {
    const pair = this.family.find((item) => item.tenantId === tenantId);
    return pair && email === EMAIL
      ? { tenantId, userId: pair.userId, email, name: "Pessoa", userStatus: "active", tenantStatus: "active" }
      : null;
  };
  findSecurityUserById = async (tenantId: string) => this.findSecurityUserByEmail(tenantId, EMAIL);
  replaceInvitation = async () => undefined;
  consumeInvitationAndSetPassword = async () => null;
  replacePasswordRecovery = async (input: Pair & { tokenHash: string; expiresAt: Date }) => {
    for (const item of this.recovery) if (key(item) === key(input)) item.revoked = true;
    this.recovery.push({ tenantId: input.tenantId, userId: input.userId, hash: input.tokenHash, expiresAt: input.expiresAt, used: false, revoked: false });
  };
  consumePasswordRecoveryAndSetPassword = async (input: { tenantId: string; tokenHash: string; now: Date }) => {
    this.consumeCalls += 1;
    const found = this.recovery.find((item) =>
      item.tenantId === input.tenantId && item.hash === input.tokenHash && !item.used && !item.revoked && item.expiresAt > input.now);
    if (!found) return null;
    found.used = true;
    for (const pair of this.family) this.passwordUpdatedAt.set(key(pair), input.now);
    return { tenantId: found.tenantId, userId: found.userId, revokedSessions: 0 };
  };
  familyPairsOf = async () => this.family;
  readLoginPair = async (tenantId: string, userId: string) => ({
    user: { id: userId, tenant_id: tenantId, email: EMAIL, name: "Pessoa", status: "active" },
    tenant: { id: tenantId, name: "Organização" },
    roles: [],
    mustChangePassword: false,
    passwordUpdatedAt: this.passwordUpdatedAt.get(`${tenantId}:${userId}`) ?? null,
  });
  replaceLoginChallenge = async (input: { tenantId: string; userId: string; tokenHash: string; purpose: "verify" | "enroll"; expiresAt: Date }) => {
    this.login.set(input.tokenHash, { id: input.tokenHash.slice(0, 36), tenantId: input.tenantId, userId: input.userId, purpose: input.purpose, origin: "login", expiresAt: input.expiresAt });
  };
  findLoginChallenge = async (_tenantId: string, hash: string) => this.login.get(hash) ?? null;
  savePendingEnrollment = async () => true;
  findEnrollment = async () => null;
  activateEnrollment = async () => false;
  consumeTotpStep = async () => false;
  consumeRecoveryCode = async () => false;
  recordEmailDeliveryFailure = async (input: { failureClass: string }) => { this.failures.push(input.failureClass); };
}

type Sent = { tenantId: string; userId: string; token: string };

function harness(options: { delivery?: Delivery; hasher?: typeof hashPassword } = {}) {
  const world = new World();
  const sent: Sent[] = [];
  const delivery = options.delivery ?? ({
    isAvailable: () => true,
    deliverInvitation: async () => undefined,
    deliverPasswordRecovery: async (input: Sent) => { sent.push(input); },
  } as unknown as Delivery);
  const service = new AccountSecurityService(world as unknown as Repo, delivery, ROOT_SECRET, world.clock, undefined, options.hasher);
  return { world, service, sent };
}

const listCandidates = async (): Promise<Pair[]> => [A, B];
const invalidChallenge = (error: unknown) => (error as { reason?: string }).reason === "invalid_or_expired_challenge";
const invalidLink = (error: unknown) => (error as { reason?: string }).reason === "invalid_or_expired_token";

test("G1: concluir a recuperação encerra as etapas de 2º fator abertas em toda a família", async () => {
  const h = harness();
  const verify = await h.service.issueLoginChallenge({ ...B, purpose: "verify", origin: "login" });
  const enroll = await h.service.issueLoginChallenge({ ...A, purpose: "enroll", origin: "login" });
  await h.service.inspectLoginChallenge(verify.challengeToken, "verify");
  await h.service.inspectLoginChallenge(enroll.challengeToken, "enroll");

  h.world.now += 1_000;
  await h.service.requestPasswordRecovery(A.tenantId, EMAIL);
  h.world.now += 1_000;
  await h.service.completePasswordRecovery(h.sent[0]!.token, PASSWORD);

  await assert.rejects(() => h.service.inspectLoginChallenge(verify.challengeToken, "verify"), invalidChallenge);
  await assert.rejects(() => h.service.inspectLoginChallenge(enroll.challengeToken, "enroll"), invalidChallenge);
  await assert.rejects(() => h.service.startChallengeEnrollment(enroll.challengeToken), invalidChallenge);

  // Etapa aberta DEPOIS da troca continua valendo.
  h.world.now += 1_000;
  const later = await h.service.issueLoginChallenge({ ...B, purpose: "verify", origin: "login" });
  await h.service.inspectLoginChallenge(later.challengeToken, "verify");
});

test("G2: pedido novo invalida os links pendentes das contas irmãs", async () => {
  const h = harness();
  await h.service.requestPasswordRecovery(A.tenantId, EMAIL);
  h.world.now += 1_000;
  await h.service.requestPasswordRecovery(B.tenantId, EMAIL);
  assert.equal(h.sent.length, 2);
  h.world.now += 1_000;

  await assert.rejects(() => h.service.completePasswordRecovery(h.sent[0]!.token, PASSWORD), invalidLink);
  await h.service.completePasswordRecovery(h.sent[1]!.token, PASSWORD);
});

test("G2: concluir invalida o link pendente de uma conta irmã", async () => {
  const h = harness();
  await h.service.requestPasswordRecovery(A.tenantId, EMAIL);
  // Link da irmã ainda vivo (nascido antes desta proteção, ou de um pedido simultâneo).
  const sibling = sealActionToken(B.tenantId, EMAIL, ROOT_SECRET, h.world.now);
  h.world.recovery.push({ ...B, hash: hashOpaqueValue(sibling), expiresAt: new Date(h.world.now + 60_000), used: false, revoked: false });
  h.world.now += 1_000;

  await h.service.completePasswordRecovery(h.sent[0]!.token, PASSWORD);
  h.world.now += 1_000;
  const consumed = h.world.consumeCalls;
  await assert.rejects(() => h.service.completePasswordRecovery(sibling, "OutraSenha!2026-Bb"), invalidLink);
  assert.equal(h.world.consumeCalls, consumed, "o link da irmã nem chega ao consumo");
});

function emailDelivery(clock: () => number) {
  const sends: string[] = [];
  const delivery = new EmailAccountSecurityDelivery({
    sender: { enabled: true, send: async (mail: { to: string }) => { sends.push(mail.to); } } as never,
    linkBaseUrl: "https://erp.example.test",
    bucketSecret: ROOT_SECRET,
    logger: { warn: () => undefined },
    clock,
  });
  return { delivery, sends };
}

test("G3: o limite vale por pessoa — barrado numa conta, não envia pela conta irmã", async () => {
  let time = 0;
  const email = emailDelivery(() => time);
  const h = harness({ delivery: email.delivery });
  for (let i = 0; i < 4; i += 1) {
    time += 1_000;
    await h.service.requestPasswordRecoveryByEmail(EMAIL, listCandidates);
  }
  assert.equal(email.sends.length, 3, "o 4º pedido não sai pela conta irmã");
  await h.service.requestPasswordRecovery(B.tenantId, EMAIL);
  assert.equal(email.sends.length, 3, "nem pelo pedido com a organização da irmã");
});

async function startApp(service: Service, source: (() => Promise<Pair[]>) | null) {
  const [{ default: express }, { createAuthRouter }] = await Promise.all([
    import("express"),
    import("../src/modules/auth/routes/auth.routes.js"),
  ]);
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getAccountSecurityService: async () => service,
    ...(source ? { getCoreSaasService: async () => ({ listLoginCandidates: source }) as never } : {}),
  }));
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auth`;
  return {
    post: async (path: string, body: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      return { status: response.status, body: await response.json() as Record<string, any> };
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const until = async (ready: () => boolean): Promise<void> => {
  for (let i = 0; i < 500 && !ready(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(ready(), "o trabalho em segundo plano terminou");
};

test("G4: a resposta sai antes da consulta, da gravação e do envio; a falha de envio é auditada", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let delivered = 0;
  const delivery = {
    isAvailable: () => true,
    deliverInvitation: async () => undefined,
    deliverPasswordRecovery: async () => { delivered += 1; throw new EmailDeliveryError("unknown"); },
  } as unknown as Delivery;
  const h = harness({ delivery });
  const app = await startApp(h.service, async () => { await gate; return [A, B]; });
  try {
    const response = await app.post("/password-recovery/request", { email: EMAIL });
    assert.equal(response.status, 202);
    assert.equal(h.world.recovery.length, 0, "nada gravado quando a resposta chegou");
    assert.equal(delivered, 0, "nada enviado quando a resposta chegou");
    release();
    await until(() => h.world.failures.length === 1);
    assert.deepEqual(h.world.failures, ["unknown"]);
  } finally {
    release();
    await app.close();
  }
});

test("G5: link vencido ou usado é recusado antes do cálculo da senha e do consumo", async () => {
  let hashes = 0;
  const h = harness({ hasher: async (password: string) => { hashes += 1; return hashPassword(password); } });
  await h.service.requestPasswordRecovery(A.tenantId, EMAIL);
  const expired = h.sent[0]!.token;
  h.world.now += 31 * 60 * 1000;
  await assert.rejects(() => h.service.completePasswordRecovery(expired, PASSWORD), invalidLink);
  assert.deepEqual([hashes, h.world.consumeCalls], [0, 0], "vencido: nem cálculo nem consumo");

  await h.service.requestPasswordRecovery(A.tenantId, EMAIL);
  h.world.now += 1_000;
  const used = h.sent[1]!.token;
  await h.service.completePasswordRecovery(used, PASSWORD);
  h.world.now += 1_000;
  await assert.rejects(() => h.service.completePasswordRecovery(used, PASSWORD), invalidLink);
  assert.deepEqual([hashes, h.world.consumeCalls], [1, 1], "usado: nem cálculo nem consumo de novo");
});

test("G5: /password-recovery/complete limita tentativas por endereço real, ignorando o que o cliente escreve", async () => {
  const h = harness();
  const app = await startApp(h.service, null);
  try {
    const attempt = (forwarded: string) =>
      app.post("/password-recovery/complete", { token: "a.b.c", password: PASSWORD }, { "x-forwarded-for": forwarded });
    const statuses: number[] = [];
    // O cliente troca a parte que ele controla a cada pedido; o balanceador acrescenta sempre o mesmo endereço.
    for (let i = 0; i < 21; i += 1) statuses.push((await attempt(`203.0.113.${i}, 198.51.100.7`)).status);
    assert.deepEqual(statuses, [...Array<number>(20).fill(400), 429]);
    assert.equal((await attempt("198.51.100.8")).status, 400, "outro endereço real tem o seu próprio balde");
  } finally {
    await app.close();
  }
});
