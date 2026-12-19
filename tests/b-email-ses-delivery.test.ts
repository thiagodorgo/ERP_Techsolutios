// B-EMAIL-SES — a entrega de conta por e-mail, ponta a ponta SEM banco e SEM AWS: o serviço de segurança de conta REAL,
// a `EmailAccountSecurityDelivery` REAL, o `SesEmailSender` REAL sobre um cliente DUBLÊ (nenhuma credencial, nenhuma
// chamada à AWS) e o roteador de auth REAL em porta efêmera.
//   T-02 · CA-02 — desligado por padrão: convite 503 sem gravar, recuperação 202 sem envio, 0 chamada ao SES.
//   T-05 · CA-05 — assuntos e textos exatos, link com o token no fragmento `#t=` codificado, validade das constantes,
//                  HTML escapado, nada de organização nem id no corpo.
//   T-06 · CA-06 — token, link e a mensagem crua do SES (sentinela) nunca no log, na auditoria, na resposta nem no erro.
//   T-07 · CA-07 — falha do envio: convite 503, recuperação 202, auditoria `critical` com a allowlist EXATA
//                  `{purpose, failureClass, provider}`; falha ao gravar a auditoria não troca a resposta.
//   T-08 · CA-08 — limite por usuário (3/h) e por organização (30/h convite, 100/h recuperação), 429 no convite ANTES de
//                  gravar, 202 uniforme na recuperação, organizações independentes, reposição em 1 h, chave sem id.
// Vermelho-controle: M-02, M-05, M-06, M-07b, M-08a, M-08b.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import test from "node:test";

import type { SendEmailCommand } from "@aws-sdk/client-sesv2";

import type { TransactionalEmail } from "../src/infra/email/transactional-email.js";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "b-email-ses-test-root-secret-with-more-than-32-chars";
process.env.JWT_EXPIRES_IN = "15m";
// O repositório Prisma importa o cliente compartilhado, que exige a variável; nenhuma conexão é aberta neste arquivo.
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://sem-conexao:sem-conexao@127.0.0.1:1/sem_conexao";

const { envSchema } = await import("../src/config/env.js");
const { createLogger } = await import("../src/infra/logging/logger.js");
const { SesEmailSender } = await import("../src/infra/email/ses-email-sender.js");
const { DisabledEmailSender, EmailDeliveryError } = await import("../src/infra/email/transactional-email.js");
const {
  AccountSecurityError,
  AccountSecurityService,
  INVITATION_TTL_MS,
  PASSWORD_RECOVERY_TTL_MS,
} = await import("../src/modules/auth/services/account-security.service.js");
const { EmailAccountSecurityDelivery, emailBucketKey } = await import("../src/modules/auth/services/email-account-security-delivery.js");
const { buildAccountActionLink, buildInvitationEmail, buildPasswordRecoveryEmail } = await import(
  "../src/modules/auth/services/account-email.templates.js"
);
const { PrismaAccountSecurityRepository } = await import("../src/modules/auth/repositories/account-security.repository.js");

type Service = InstanceType<typeof AccountSecurityService>;
type Repo = ConstructorParameters<typeof AccountSecurityService>[0];
type SecurityUser = NonNullable<Awaited<ReturnType<Repo["findSecurityUserById"]>>>;
type FailureRecord = Parameters<NonNullable<Repo["recordEmailDeliveryFailure"]>>[0];

const TENANT = "10000000-0000-4000-8000-0000000000a1";
const OTHER_TENANT = "10000000-0000-4000-8000-0000000000b2";
const USER = "20000000-0000-4000-8000-0000000000a1";
const ACTOR = "20000000-0000-4000-8000-0000000000a2";
const ROOT_SECRET = "b-email-ses-root-secret-with-more-than-32-characters";
const BASE = "https://erp.exemplo.com.br";
const SENTINEL = "SEGREDO-SES-NAO-VAZA";
const T0 = Date.parse("2026-12-18T12:00:00.000Z");

const userIdOf = (index: number): string => `30000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const emailOf = (index: number): string => `usuario${index}@exemplo.com.br`;

class MemoryRepository {
  users = new Map<string, SecurityUser>();
  invitationWrites = 0;
  recoveryWrites = 0;
  failures: FailureRecord[] = [];
  failAudit = false;

  addUser(tenantId: string, userId: string, email: string): void {
    this.users.set(`${tenantId}:${userId}`, { tenantId, userId, email, name: "Usuário", userStatus: "active", tenantStatus: "active" });
  }
  findSecurityUserByEmail = async (tenantId: string, email: string) =>
    [...this.users.values()].find((user) => user.tenantId === tenantId && user.email === email) ?? null;
  findSecurityUserById = async (tenantId: string, userId: string) => this.users.get(`${tenantId}:${userId}`) ?? null;
  replaceInvitation = async () => { this.invitationWrites += 1; };
  replacePasswordRecovery = async () => { this.recoveryWrites += 1; };
  recordEmailDeliveryFailure = async (input: FailureRecord) => {
    if (this.failAudit) throw new Error(`auditoria caiu ${SENTINEL}`);
    this.failures.push(input);
  };
  consumeInvitationAndSetPassword = async () => null;
  consumePasswordRecoveryAndSetPassword = async () => null;
  savePendingEnrollment = async () => false;
  findEnrollment = async () => null;
  activateEnrollment = async () => false;
  consumeTotpStep = async () => false;
  consumeRecoveryCode = async () => false;
}

class SpySesClient {
  commands: SendEmailCommand[] = [];
  constructor(private readonly failName: string | null = null) {}
  async send(command: SendEmailCommand) {
    this.commands.push(command);
    if (this.failName) throw Object.assign(new Error(`${SENTINEL} ${command.input.Destination?.ToAddresses?.[0]}`), { name: this.failName });
    return { MessageId: "mensagem-1" };
  }
}

class SpyDisabledSender extends DisabledEmailSender {
  sends = 0;
  override async send(message: TransactionalEmail): Promise<void> {
    this.sends += 1;
    return super.send(message);
  }
}

function captureLogger() {
  const chunks: string[] = [];
  const destination = new Writable({ write(chunk, _encoding, callback) { chunks.push(String(chunk)); callback(); } });
  return { logger: createLogger({ level: "debug", destination }), output: () => chunks.join("") };
}

type Store = { get(key: string): { tokens: number; lastRefillMs: number } | undefined; set(key: string, value: { tokens: number; lastRefillMs: number }): void; clear(): void };
function recordingStore(): Store & { keys: Set<string> } {
  const map = new Map<string, { tokens: number; lastRefillMs: number }>();
  const keys = new Set<string>();
  return { keys, get: (key) => map.get(key), set: (key, value) => { keys.add(key); map.set(key, value); }, clear: () => map.clear() };
}

function harness(options: { failName?: string | null; disabled?: boolean } = {}) {
  let now = T0;
  const repository = new MemoryRepository();
  repository.addUser(TENANT, USER, "usuario@exemplo.com.br");
  const client = new SpySesClient(options.failName ?? null);
  const disabledSender = new SpyDisabledSender();
  const sender = options.disabled
    ? disabledSender
    : new SesEmailSender({ region: "sa-east-1", fromAddress: "nao-responda@exemplo.com.br", timeoutMs: 5000 }, client);
  const { logger, output } = captureLogger();
  const store = recordingStore();
  const delivery = new EmailAccountSecurityDelivery({ sender, linkBaseUrl: BASE, bucketSecret: ROOT_SECRET, logger, clock: () => now, bucketStore: store });
  const service = new AccountSecurityService(repository as unknown as Repo, delivery, ROOT_SECRET, () => new Date(now), logger);
  return { repository, client, disabledSender, delivery, service, output, store, advance: (ms: number) => { now += ms; } };
}

async function startApp(service: Service): Promise<{ baseUrl: string; server: Server }> {
  const [{ default: express }, { createAuthRouter }] = await Promise.all([
    import("express"),
    import("../src/modules/auth/routes/auth.routes.js"),
  ]);
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getAccountSecurityService: async () => service,
    resolvePersistentAuthorization: async () => ({ roles: ["tenant_admin"], permissions: ["users.manage"], source: "persistent_rbac" }) as never,
  }));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

const closeServer = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

async function bearer(): Promise<string> {
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  return signAccessToken({ user_id: ACTOR, tenant_id: TENANT, email: "administrador@exemplo.com.br", roles: ["tenant_admin"] });
}

async function invite(baseUrl: string, userId: string) {
  const response = await fetch(`${baseUrl}/api/v1/auth/users/${userId}/invite`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${await bearer()}` },
    body: "{}",
  });
  return { status: response.status, text: await response.text() };
}

async function recover(baseUrl: string, email: string) {
  const response = await fetch(`${baseUrl}/api/v1/auth/password-recovery/request`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tenantId: TENANT, email }),
  });
  return { status: response.status, text: await response.text() };
}

function sentText(client: SpySesClient, index = 0): string {
  return client.commands[index]?.input.Content?.Simple?.Body?.Text?.Data ?? "";
}
function tokenFrom(text: string): string {
  const match = /#t=([^\s]+)/.exec(text);
  assert.ok(match, "o link com #t= está no texto");
  return decodeURIComponent(match[1]!);
}

// ── T-02 · CA-02 ──────────────────────────────────────────────────────────────────────────────────────────────────

test("T-02 · CA-02: sem a variável o provedor é disabled", () => {
  assert.equal(envSchema.parse({}).EMAIL_DELIVERY_PROVIDER, "disabled");
});

test("T-02 · CA-02: desligado — convite 503 sem gravar, recuperação 202 sem envio, 0 chamada ao SES", async () => {
  const h = harness({ disabled: true });
  assert.equal(h.delivery.isAvailable(), false);
  await assert.rejects(() => h.service.issueInvitation(TENANT, USER, ACTOR), (error: unknown) =>
    error instanceof AccountSecurityError && error.reason === "delivery_unavailable" && error.statusCode === 503);
  assert.equal(h.repository.invitationWrites, 0);

  const app = await startApp(h.service);
  try {
    const invited = await invite(app.baseUrl, USER);
    assert.equal(invited.status, 503);
    assert.match(invited.text, /"reason":"delivery_unavailable"/);
    const recovered = await recover(app.baseUrl, "usuario@exemplo.com.br");
    assert.equal(recovered.status, 202);
  } finally {
    await closeServer(app.server);
  }
  assert.equal(h.repository.invitationWrites, 0);
  assert.equal(h.repository.recoveryWrites, 0);
  assert.equal(h.disabledSender.sends, 0);
  assert.equal(h.client.commands.length, 0);
  assert.equal(h.repository.failures.length, 0);
});

// ── T-05 · CA-05 ──────────────────────────────────────────────────────────────────────────────────────────────────

test("T-05 · CA-05: link no fragmento, codificado, a partir da base", () => {
  assert.equal(buildAccountActionLink(BASE, "/accept-invitation", "a+b/c=d"), `${BASE}/accept-invitation#t=${encodeURIComponent("a+b/c=d")}`);
  assert.equal(buildAccountActionLink(BASE, "/reset-password", "x.y_z"), `${BASE}/reset-password#t=x.y_z`);
});

test("T-05 · CA-05: convite — assunto, texto exato, validade da constante e o mesmo link no texto e no HTML", async () => {
  const h = harness();
  await h.service.issueInvitation(TENANT, USER, ACTOR);
  const input = h.client.commands[0]!.input;
  const text = sentText(h.client);
  const html = input.Content?.Simple?.Body?.Html?.Data ?? "";
  const token = tokenFrom(text);
  const link = `${BASE}/accept-invitation#t=${encodeURIComponent(token)}`;
  assert.equal(INVITATION_TTL_MS, 24 * 60 * 60 * 1000);
  assert.equal(input.Content?.Simple?.Subject?.Data, "Seu acesso ao sistema");
  assert.equal(
    text,
    [
      "Você recebeu um convite para acessar o sistema. Para criar a sua senha, abra o link abaixo. Ele vale por 24 horas e só pode ser usado uma vez.",
      "",
      link,
      "",
      "Se você não esperava este convite, ignore este e-mail.",
    ].join("\n"),
  );
  assert.ok(html.includes(`href="${link}"`));
  assert.deepEqual(input.Destination?.ToAddresses, ["usuario@exemplo.com.br"]);
  for (const body of [text, html]) {
    assert.equal(body.includes(TENANT), false);
    assert.equal(body.includes(USER), false);
    assert.equal(body.includes("?t="), false);
  }
});

test("T-05 · CA-05: recuperação — assunto, texto exato e 30 minutos", async () => {
  const h = harness();
  await h.service.requestPasswordRecovery(TENANT, "usuario@exemplo.com.br");
  const input = h.client.commands[0]!.input;
  const text = sentText(h.client);
  const link = `${BASE}/reset-password#t=${encodeURIComponent(tokenFrom(text))}`;
  assert.equal(PASSWORD_RECOVERY_TTL_MS, 30 * 60 * 1000);
  assert.equal(input.Content?.Simple?.Subject?.Data, "Redefinição de senha");
  assert.equal(
    text,
    [
      "Recebemos um pedido para redefinir a sua senha. Abra o link abaixo para criar uma senha nova. Ele vale por 30 minutos e só pode ser usado uma vez.",
      "",
      link,
      "",
      "Se você não pediu, ignore este e-mail; a sua senha continua a mesma.",
    ].join("\n"),
  );
  assert.equal(text.includes(TENANT) || text.includes(USER), false);
});

test("T-05 · CA-05: o HTML escapa <, & e aspas; sem imagem nem script", () => {
  const hostile = `${BASE}/accept-invitation#t=a&b"<c>`;
  for (const message of [buildInvitationEmail({ to: "x@exemplo.com.br", link: hostile }), buildPasswordRecoveryEmail({ to: "x@exemplo.com.br", link: hostile })]) {
    assert.ok(message.html.includes("a&amp;b&quot;&lt;c&gt;"));
    assert.equal(message.html.includes("a&b\"<c>"), false);
    assert.equal(/<img|<script/i.test(message.html), false);
  }
});

// ── T-06 · CA-06 e T-07 · CA-07 ─────────────────────────────────────────────────────────────────────────────────

const FAILURES: Array<[string, string]> = [
  ["TooManyRequestsException", "throttled"],
  ["MessageRejected", "rejected"],
  ["SendingPausedException", "account_blocked"],
  ["TimeoutError", "timeout"],
  ["CredentialsProviderError", "config"],
  ["ExcecaoInventada", "unknown"],
];

function assertNoLeak(haystacks: readonly string[], token: string): void {
  for (const haystack of haystacks) {
    assert.equal(haystack.includes(token), false, "token vazou");
    assert.equal(haystack.includes(encodeURIComponent(token)), false, "token codificado vazou");
    assert.equal(haystack.includes("#t="), false, "link vazou");
    assert.equal(haystack.includes(SENTINEL), false, "mensagem crua do SES vazou");
    assert.equal(haystack.includes("usuario@exemplo.com.br"), false, "e-mail vazou");
  }
}

test("T-06 · CA-06: sucesso — nada de token, link nem e-mail no log nem na resposta", async () => {
  const h = harness();
  const app = await startApp(h.service);
  try {
    const invited = await invite(app.baseUrl, USER);
    assert.equal(invited.status, 202);
    const recovered = await recover(app.baseUrl, "usuario@exemplo.com.br");
    assert.equal(recovered.status, 202);
    assert.equal(h.client.commands.length, 2);
    for (const index of [0, 1]) assertNoLeak([h.output(), invited.text, recovered.text], tokenFrom(sentText(h.client, index)));
  } finally {
    await closeServer(app.server);
  }
});

for (const [name, failureClass] of FAILURES) {
  test(`T-06/T-07 · CA-06/CA-07: convite com ${name} → 503, auditoria ${failureClass}, nada vaza`, async () => {
    const h = harness({ failName: name });
    const app = await startApp(h.service);
    try {
      const invited = await invite(app.baseUrl, USER);
      assert.equal(invited.status, 503);
      assert.match(invited.text, /"reason":"delivery_unavailable"/);
      assert.equal(h.repository.failures.length, 1);
      assert.deepEqual(h.repository.failures[0], {
        tenantId: TENANT, userId: USER, actorUserId: ACTOR, purpose: "invitation", failureClass,
      });
      const log = h.output();
      assert.ok(log.includes("email_delivery_failed"));
      assert.ok(log.includes(`"failureClass":"${failureClass}"`));
      assertNoLeak([log, invited.text, JSON.stringify(h.repository.failures)], tokenFrom(sentText(h.client)));
    } finally {
      await closeServer(app.server);
    }
  });

  test(`T-06/T-07 · CA-06/CA-07: recuperação com ${name} → 202 uniforme, auditoria sem ator, nada vaza`, async () => {
    const h = harness({ failName: name });
    const app = await startApp(h.service);
    try {
      const recovered = await recover(app.baseUrl, "usuario@exemplo.com.br");
      assert.equal(recovered.status, 202);
      const absent = await recover(app.baseUrl, "ausente@exemplo.com.br");
      assert.equal(absent.status, 202);
      assert.equal(absent.text, recovered.text);
      assert.deepEqual(h.repository.failures, [{ tenantId: TENANT, userId: USER, actorUserId: null, purpose: "password_recovery", failureClass }]);
      assertNoLeak([h.output(), recovered.text, JSON.stringify(h.repository.failures)], tokenFrom(sentText(h.client)));
    } finally {
      await closeServer(app.server);
    }
  });
}

test("T-06 · CA-06: o erro lançado pela entrega tem mensagem fixa, sem token nem texto do SES", async () => {
  const h = harness({ failName: "MessageRejected" });
  await assert.rejects(
    () => h.delivery.deliverInvitation({ email: "usuario@exemplo.com.br", token: "TOKEN-SENTINELA", expiresAt: new Date(T0), tenantId: TENANT, userId: USER }),
    (error: unknown) => {
      assert.ok(error instanceof EmailDeliveryError);
      assert.equal(error.message, "email_delivery_failed");
      assert.equal(String(error.stack).includes("TOKEN-SENTINELA"), false);
      assert.equal(String(error.stack).includes(SENTINEL), false);
      return true;
    },
  );
  assert.equal(h.output().includes("TOKEN-SENTINELA"), false);
});

test("T-07 · CA-07: auditoria que lança não troca a resposta (convite 503, recuperação 202) e não vaza", async () => {
  const h = harness({ failName: "MessageRejected" });
  h.repository.failAudit = true;
  await assert.rejects(() => h.service.issueInvitation(TENANT, USER, ACTOR), (error: unknown) =>
    error instanceof AccountSecurityError && error.reason === "delivery_unavailable");
  await h.service.requestPasswordRecovery(TENANT, "usuario@exemplo.com.br");
  const log = h.output();
  assert.ok(log.includes("email_delivery_audit_failed"));
  assert.equal(log.includes(SENTINEL), false);
});

test("T-07 · CA-07: o repositório grava auth.email.delivery_failed critical com a metadata de domínio EXATA", async () => {
  const created: Array<Record<string, any>> = [];
  const tx = {
    $executeRaw: async () => 0,
    auditLog: { create: async ({ data }: { data: Record<string, any> }) => { created.push(data); return { ...data, id: "a1", created_at: new Date(T0) }; } },
  };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) };
  const repository = new PrismaAccountSecurityRepository(client as never);
  await repository.recordEmailDeliveryFailure({ tenantId: TENANT, userId: USER, actorUserId: ACTOR, purpose: "invitation", failureClass: "throttled" });
  assert.equal(created.length, 1);
  const row = created[0]!;
  assert.equal(row.tenant_id, TENANT);
  assert.equal(row.actor_user_id, ACTOR);
  assert.equal(row.action, "auth.email.delivery_failed");
  assert.equal(row.entity, "user");
  assert.equal(row.entity_id, USER);
  assert.equal(row.metadata.severity, "critical");
  assert.equal(row.metadata.outcome, "failure");
  // Chaves padrão do gravador + as três de domínio, e nada mais.
  const standard = new Set(["actorType", "outcome", "severity", "correlationId", "resourceType", "resourceId"]);
  const domain = Object.keys(row.metadata).filter((key) => !standard.has(key)).sort();
  assert.deepEqual(domain, ["failureClass", "provider", "purpose"]);
  assert.deepEqual({ purpose: row.metadata.purpose, failureClass: row.metadata.failureClass, provider: row.metadata.provider }, {
    purpose: "invitation", failureClass: "throttled", provider: "ses",
  });
});

// ── T-08 · CA-08 ──────────────────────────────────────────────────────────────────────────────────────────────────

test("T-08 · CA-08: 4º convite do mesmo usuário na hora → 429 RATE_LIMITED, sem gravar e sem envio; repõe em 1 h", async () => {
  const h = harness();
  const app = await startApp(h.service);
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) assert.equal((await invite(app.baseUrl, USER)).status, 202);
    assert.equal(h.repository.invitationWrites, 3);
    const fourth = await invite(app.baseUrl, USER);
    assert.equal(fourth.status, 429);
    const body = JSON.parse(fourth.text) as { error: { code: string; reason: string; message: string } };
    assert.deepEqual(body.error, { code: "RATE_LIMITED", reason: "delivery_rate_limited", message: "Too many invitations for now. Try again later." });
    assert.equal(h.repository.invitationWrites, 3);
    assert.equal(h.client.commands.length, 3);
    assert.equal(h.repository.failures.length, 0);
    h.advance(60 * 60 * 1000);
    assert.equal((await invite(app.baseUrl, USER)).status, 202);
    assert.equal(h.repository.invitationWrites, 4);
  } finally {
    await closeServer(app.server);
  }
});

test("T-08 · CA-08: 31º convite da organização (usuários distintos) → 429; outra organização segue passando", async () => {
  const h = harness();
  for (let index = 1; index <= 31; index += 1) h.repository.addUser(TENANT, userIdOf(index), emailOf(index));
  h.repository.addUser(OTHER_TENANT, userIdOf(99), emailOf(99));
  for (let index = 1; index <= 30; index += 1) await h.service.issueInvitation(TENANT, userIdOf(index), ACTOR);
  assert.equal(h.repository.invitationWrites, 30);
  await assert.rejects(() => h.service.issueInvitation(TENANT, userIdOf(31), ACTOR), (error: unknown) =>
    error instanceof AccountSecurityError && error.reason === "delivery_rate_limited" && error.statusCode === 429);
  assert.equal(h.repository.invitationWrites, 30);
  assert.equal(h.client.commands.length, 30);
  await h.service.issueInvitation(OTHER_TENANT, userIdOf(99), ACTOR);
  assert.equal(h.client.commands.length, 31);
  assert.ok(h.output().includes("\"limit\":\"organization\""));
});

test("T-08 · CA-08: 4ª recuperação do mesmo usuário → 202 sem envio, igual à de conta inexistente", async () => {
  const h = harness();
  const app = await startApp(h.service);
  try {
    const statuses: number[] = [];
    const texts: string[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await recover(app.baseUrl, "usuario@exemplo.com.br");
      statuses.push(response.status);
      texts.push(response.text);
    }
    assert.deepEqual(statuses, [202, 202, 202, 202]);
    assert.equal(h.client.commands.length, 3);
    assert.equal(h.repository.recoveryWrites, 3);
    const absent = await recover(app.baseUrl, "ausente@exemplo.com.br");
    assert.equal(absent.status, 202);
    assert.equal(new Set([...texts, absent.text]).size, 1);
    assert.equal(h.repository.failures.length, 0);
  } finally {
    await closeServer(app.server);
  }
});

test("T-08 · CA-08: a chave do balde é HMAC — sem userId, tenantId nem e-mail em claro", async () => {
  const h = harness();
  await h.service.issueInvitation(TENANT, USER, ACTOR);
  await h.service.requestPasswordRecovery(TENANT, "usuario@exemplo.com.br");
  assert.ok(h.store.keys.size >= 4);
  for (const key of h.store.keys) {
    assert.match(key, /^[0-9a-f]{64}$/);
    for (const plain of [USER, TENANT, "usuario@exemplo.com.br", USER.replaceAll("-", ""), TENANT.replaceAll("-", "")]) {
      assert.equal(key.includes(plain), false);
    }
  }
  assert.notEqual(emailBucketKey(ROOT_SECRET, "invitation", "user", USER), emailBucketKey(ROOT_SECRET, "password_recovery", "user", USER));
  assert.notEqual(emailBucketKey(ROOT_SECRET, "invitation", "user", USER), emailBucketKey(ROOT_SECRET, "invitation", "organization", USER));
});
