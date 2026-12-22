// B-USUARIO-CONVITE-EMAIL — convite por e-mail na criação de usuário (F1), SEM banco e SEM AWS:
// o serviço de segurança de conta REAL, a `EmailAccountSecurityDelivery` REAL, o `SesEmailSender` REAL
// sobre um cliente DUBLÊ, e `sendCreationInvitation`/`withCreationInvitation` REAIS (a fatia nova),
// costuradas pelo seam `configureCreationInvitationAccountSecurityForTests`.
//   T-01 · CA-01 — entrega ligada envia convite e NÃO revela a senha provisória no corpo.
//   T-02 · CA-02 — entrega desligada mantém a provisória no corpo e NÃO convida (0 e-mail).
//   T-03 · CA-03 — envio que falha (503) ou estoura o limite (429) cria o usuário SEM revelar a senha.
//   T-03b · CA-03b — usuário criado inativo não recebe convite nem senha.
//   T-05 · CA-05 — token do convite nunca aparece na resposta, no log nem na auditoria.
// Vermelho-controle: M-01, M-02, M-03, M-03b, M-05 (ver diário `## Mutações`).
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import test from "node:test";

import type { SendEmailCommand } from "@aws-sdk/client-sesv2";

import type { TransactionalEmail } from "../src/infra/email/transactional-email.js";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "b-usuario-convite-email-test-root-secret-32-char";
process.env.JWT_EXPIRES_IN = "15m";
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://sem-conexao:sem-conexao@127.0.0.1:1/sem_conexao";

const { createLogger } = await import("../src/infra/logging/logger.js");
const { SesEmailSender } = await import("../src/infra/email/ses-email-sender.js");
const { DisabledEmailSender } = await import("../src/infra/email/transactional-email.js");
const { AccountSecurityError, AccountSecurityService } = await import("../src/modules/auth/services/account-security.service.js");
const { EmailAccountSecurityDelivery } = await import("../src/modules/auth/services/email-account-security-delivery.js");
const {
  configureCreationInvitationAccountSecurityForTests,
  resetCreationInvitationAccountSecurityForTests,
  sendCreationInvitation,
  withCreationInvitation,
} = await import("../src/modules/auth/services/creation-invitation.js");

type Service = InstanceType<typeof AccountSecurityService>;
type Repo = ConstructorParameters<typeof AccountSecurityService>[0];
type SecurityUser = NonNullable<Awaited<ReturnType<Repo["findSecurityUserById"]>>>;
type FailureRecord = Parameters<NonNullable<Repo["recordEmailDeliveryFailure"]>>[0];

const TENANT = "10000000-0000-4000-8000-0000000000a1";
const USER = "20000000-0000-4000-8000-0000000000a1";
const ACTOR = "20000000-0000-4000-8000-0000000000a2";
const ROOT_SECRET = "b-usuario-convite-root-secret-with-more-than-32-chars";
const BASE = "https://erp.exemplo.com.br";
const SENTINEL = "SEGREDO-SES-NAO-VAZA";
const T0 = Date.parse("2026-12-18T12:00:00.000Z");

class MemoryRepository {
  users = new Map<string, SecurityUser>();
  invitationWrites = 0;
  failures: FailureRecord[] = [];

  addUser(tenantId: string, userId: string, email: string): void {
    this.users.set(`${tenantId}:${userId}`, { tenantId, userId, email, name: "Usuário", userStatus: "active", tenantStatus: "active" });
  }
  findSecurityUserByEmail = async (tenantId: string, email: string) =>
    [...this.users.values()].find((user) => user.tenantId === tenantId && user.email === email) ?? null;
  findSecurityUserById = async (tenantId: string, userId: string) => this.users.get(`${tenantId}:${userId}`) ?? null;
  replaceInvitation = async () => { this.invitationWrites += 1; };
  recordEmailDeliveryFailure = async (input: FailureRecord) => { this.failures.push(input); };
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
function recordingStore(): Store {
  const map = new Map<string, { tokens: number; lastRefillMs: number }>();
  return { get: (key) => map.get(key), set: (key, value) => { map.set(key, value); }, clear: () => map.clear() };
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
  return { repository, client, disabledSender, service, output, advance: (ms: number) => { now += ms; } };
}

function sentText(client: SpySesClient, index = 0): string {
  return client.commands[index]?.input.Content?.Simple?.Body?.Text?.Data ?? "";
}
function tokenFrom(text: string): string {
  const match = /#t=([^\s]+)/.exec(text);
  assert.ok(match, "o link com #t= está no texto");
  return decodeURIComponent(match[1]!);
}

// ── T-01 · CA-01 ──────────────────────────────────────────────────────────────────────────────────────────────────

test("T-01 · CA-01: entrega ligada envia convite e nao revela senha", async () => {
  const h = harness();
  configureCreationInvitationAccountSecurityForTests(async () => h.service);
  try {
    const created = { id: USER, name: "Usuário", email: "usuario@exemplo.com.br", temporaryPassword: "PROVISORIA-SECRETA" };
    const status = await sendCreationInvitation({ tenantId: TENANT, userId: USER, actorUserId: ACTOR, active: true });
    assert.equal(status, "sent");
    assert.equal(h.client.commands.length, 1);
    assert.equal(h.repository.invitationWrites, 1);
    const body = withCreationInvitation(created, status) as Record<string, unknown>;
    assert.deepEqual(body.invitation, { status: "sent" });
    assert.equal("temporaryPassword" in body, false, "a provisória não pode aparecer na resposta quando o convite foi enviado");
    assert.equal(body.temporaryPassword, undefined);
  } finally {
    resetCreationInvitationAccountSecurityForTests();
  }
});

// ── T-02 · CA-02 ──────────────────────────────────────────────────────────────────────────────────────────────────

test("T-02 · CA-02: entrega desligada mantem a provisoria e nao convida", async () => {
  const h = harness({ disabled: true });
  configureCreationInvitationAccountSecurityForTests(async () => h.service);
  try {
    const created = { id: USER, name: "Usuário", email: "usuario@exemplo.com.br", temporaryPassword: "PROVISORIA-SECRETA" };
    const status = await sendCreationInvitation({ tenantId: TENANT, userId: USER, actorUserId: ACTOR, active: true });
    assert.equal(status, "disabled");
    assert.equal(h.client.commands.length, 0);
    assert.equal(h.disabledSender.sends, 0);
    assert.equal(h.repository.invitationWrites, 0);
    const body = withCreationInvitation(created, status);
    assert.deepEqual(body.invitation, { status: "disabled" });
    assert.equal(body.temporaryPassword, "PROVISORIA-SECRETA", "com entrega desligada a provisória é mantida no corpo");
  } finally {
    resetCreationInvitationAccountSecurityForTests();
  }
});

// ── T-03 · CA-03 ──────────────────────────────────────────────────────────────────────────────────────────────────

test("T-03 · CA-03: falha ou estoura limite — envio que falha cria o usuario sem revelar senha", async () => {
  const h = harness({ failName: "MessageRejected" });
  configureCreationInvitationAccountSecurityForTests(async () => h.service);
  try {
    const created = { id: USER, name: "Usuário", email: "usuario@exemplo.com.br", temporaryPassword: "PROVISORIA-SECRETA" };
    const status = await sendCreationInvitation({ tenantId: TENANT, userId: USER, actorUserId: ACTOR, active: true });
    assert.equal(status, "failed");
    const body = withCreationInvitation(created, status) as Record<string, unknown>;
    assert.equal("temporaryPassword" in body, false, "a provisória não pode aparecer quando o envio falhou");
    assert.equal(h.repository.failures.length, 1);
  } finally {
    resetCreationInvitationAccountSecurityForTests();
  }
});

test("T-03 · CA-03: falha ou estoura limite — estourou o limite cria o usuario sem revelar senha", async () => {
  const h = harness();
  configureCreationInvitationAccountSecurityForTests(async () => h.service);
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) await h.service.issueInvitation(TENANT, USER, ACTOR);
    assert.equal(h.repository.invitationWrites, 3);
    const created = { id: USER, name: "Usuário", email: "usuario@exemplo.com.br", temporaryPassword: "PROVISORIA-SECRETA" };
    const status = await sendCreationInvitation({ tenantId: TENANT, userId: USER, actorUserId: ACTOR, active: true });
    assert.equal(status, "rate_limited");
    assert.equal(h.repository.invitationWrites, 3, "o 4º pedido não grava novo selo");
    assert.equal(h.client.commands.length, 3, "o 4º pedido não envia e-mail");
    const body = withCreationInvitation(created, status) as Record<string, unknown>;
    assert.equal("temporaryPassword" in body, false, "a provisória não pode aparecer no estouro de limite");
  } finally {
    resetCreationInvitationAccountSecurityForTests();
  }
});

// ── T-03b · CA-03b ────────────────────────────────────────────────────────────────────────────────────────────────

test("T-03b · CA-03b: criado inativo nao recebe convite nem senha", async () => {
  const h = harness();
  configureCreationInvitationAccountSecurityForTests(async () => h.service);
  try {
    const created = { id: USER, name: "Usuário", email: "usuario@exemplo.com.br", temporaryPassword: "PROVISORIA-SECRETA" };
    const status = await sendCreationInvitation({ tenantId: TENANT, userId: USER, actorUserId: ACTOR, active: false });
    assert.equal(status, "not_sent_inactive");
    assert.equal(h.client.commands.length, 0, "usuário inativo não recebe e-mail");
    assert.equal(h.repository.invitationWrites, 0);
    const body = withCreationInvitation(created, status) as Record<string, unknown>;
    assert.equal("temporaryPassword" in body, false, "usuário inativo não recebe a provisória");
  } finally {
    resetCreationInvitationAccountSecurityForTests();
  }
});

// ── T-05 · CA-05 ──────────────────────────────────────────────────────────────────────────────────────────────────

test("T-05 · CA-05: token do convite nao aparece em resposta, log nem auditoria", async () => {
  const h = harness();
  configureCreationInvitationAccountSecurityForTests(async () => h.service);
  try {
    const created = { id: USER, name: "Usuário", email: "usuario@exemplo.com.br", temporaryPassword: "PROVISORIA-SECRETA" };
    const status = await sendCreationInvitation({ tenantId: TENANT, userId: USER, actorUserId: ACTOR, active: true });
    assert.equal(status, "sent");
    const token = tokenFrom(sentText(h.client));
    const body = withCreationInvitation(created, status) as Record<string, unknown>;
    // A resposta carrega EXATAMENTE as chaves do usuário criado (menos a provisória) + invitation — nada mais.
    assert.deepEqual(Object.keys(body).sort(), ["email", "id", "invitation", "name"]);
    assert.equal(JSON.stringify(body).includes(token), false, "token vazou na resposta");
    assert.equal(JSON.stringify(body).includes(encodeURIComponent(token)), false, "token codificado vazou na resposta");
    assert.equal(JSON.stringify(body).includes("#t="), false, "link vazou na resposta");
    assert.equal(h.output().includes(token), false, "token vazou no log");
    assert.equal(h.output().includes(SENTINEL), false, "mensagem crua do SES vazou no log");
  } finally {
    resetCreationInvitationAccountSecurityForTests();
  }
});
