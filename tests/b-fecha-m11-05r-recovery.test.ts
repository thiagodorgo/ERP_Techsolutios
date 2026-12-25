// B-FECHA-M11-05R (F1) — "esqueci a senha" só com o e-mail, SEM banco: o roteador de auth REAL em porta efêmera, o
// `AccountSecurityService` REAL sobre um repositório e uma entrega de memória, e a fonte de candidatos do core-saas
// trocada por um dublê (a entrada única da consulta por e-mail, `listLoginCandidates`).
//   T-01 · CA-01 — pedido só com o e-mail: 202, 1 desafio e 1 envio com o link `#t=`.
//   T-02 · CA-02 — e-mail inexistente, conta inativa, 4 candidatos (sentinela), fonte com erro e entrega desligada
//                  respondem 202 com o MESMO corpo do T-01 e 0 envio.
//   T-02b         — com 4 candidatos elegíveis só os 3 primeiros recebem (L2); o 4º não.
//   T-02c         — `tenantId` presente e inválido, ou e-mail inválido: 400 como antes; com `tenantId`: o caminho de antes.
//   T-03m         — família de 2 pares recebe 1 link (o dublê da família), e 2 identidades recebem 2.
// Vermelho-controle: sem o bloco a rota responde 400 `invalid_request` ao corpo `{ email }`. Mutações: M-01 (T-01),
// M-02 (T-02), M-03 (T-03m e o T-03 do `-db`).
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "b-fecha-m11-05r-root-secret-with-more-than-32-chars";
process.env.JWT_EXPIRES_IN = "15m";
// O repositório Prisma é importado pelo roteador; nenhuma conexão é aberta neste arquivo.
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://sem-conexao:sem-conexao@127.0.0.1:1/sem_conexao";

const { AccountSecurityService } = await import("../src/modules/auth/services/account-security.service.js");

type Service = InstanceType<typeof AccountSecurityService>;
type Repo = ConstructorParameters<typeof AccountSecurityService>[0];
type Delivery = ConstructorParameters<typeof AccountSecurityService>[1];
type SecurityUser = NonNullable<Awaited<ReturnType<Repo["findSecurityUserById"]>>>;
type Pair = { readonly tenantId: string; readonly userId: string };

const ROOT_SECRET = "b-fecha-m11-05r-root-secret-with-more-than-32-chars";
const NOW = new Date("2026-12-21T12:00:00.000Z");
const EMAIL = "tecnico@exemplo.com.br";
const tenantOf = (index: number): string => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const userOf = (index: number): string => `20000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const pairOf = (index: number): Pair => ({ tenantId: tenantOf(index), userId: userOf(index) });
const keyOf = (pair: Pair): string => `${pair.tenantId}:${pair.userId}`;

class MemoryRepository {
  users = new Map<string, SecurityUser>();
  families = new Map<string, readonly Pair[]>();
  recoveryWrites: Pair[] = [];

  addUser(pair: Pair, options: { status?: string; tenantStatus?: string; email?: string } = {}): void {
    this.users.set(keyOf(pair), {
      tenantId: pair.tenantId,
      userId: pair.userId,
      email: options.email ?? EMAIL,
      name: "Técnico de Teste",
      userStatus: options.status ?? "active",
      tenantStatus: options.tenantStatus ?? "active",
    });
  }

  findSecurityUserByEmail = async (tenantId: string, email: string) =>
    [...this.users.values()].find((user) => user.tenantId === tenantId && user.email === email) ?? null;
  findSecurityUserById = async (tenantId: string, userId: string) => this.users.get(`${tenantId}:${userId}`) ?? null;
  replaceInvitation = async () => undefined;
  consumeInvitationAndSetPassword = async () => null;
  replacePasswordRecovery = async (input: { tenantId: string; userId: string }) => {
    this.recoveryWrites.push({ tenantId: input.tenantId, userId: input.userId });
  };
  consumePasswordRecoveryAndSetPassword = async () => null;
  familyPairsOf = async (tenantId: string, userId: string): Promise<readonly Pair[]> =>
    this.families.get(`${tenantId}:${userId}`) ?? [{ tenantId, userId }];
  savePendingEnrollment = async () => false;
  findEnrollment = async () => null;
  activateEnrollment = async () => false;
  consumeTotpStep = async () => false;
  consumeRecoveryCode = async () => false;
}

class MemoryDelivery {
  available = true;
  recoveries: Array<{ email: string; token: string; tenantId: string; userId: string }> = [];
  isAvailable = () => this.available;
  deliverInvitation = async () => undefined;
  deliverPasswordRecovery = async (input: { email: string; token: string; tenantId: string; userId: string }) => {
    this.recoveries.push({ email: input.email, token: `#t=${encodeURIComponent(input.token)}`, tenantId: input.tenantId, userId: input.userId });
  };
}

type Source = (email: string) => Promise<readonly Pair[]>;

function harness() {
  const repository = new MemoryRepository();
  const delivery = new MemoryDelivery();
  const logged: string[] = [];
  const service = new AccountSecurityService(repository as unknown as Repo, delivery as unknown as Delivery, ROOT_SECRET, () => NOW, {
    error: (message: string) => { logged.push(message); },
  });
  return { repository, delivery, service, logged };
}

async function startApp(service: Service, source: Source | null): Promise<{ baseUrl: string; server: Server; sourceCalls: string[] }> {
  const [{ default: express }, { createAuthRouter }] = await Promise.all([
    import("express"),
    import("../src/modules/auth/routes/auth.routes.js"),
  ]);
  const sourceCalls: string[] = [];
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getAccountSecurityService: async () => service,
    ...(source
      ? {
          getCoreSaasService: async () => ({
            listLoginCandidates: async (email: string) => {
              sourceCalls.push(email);
              return source(email);
            },
          }) as never,
        }
      : {}),
  }));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server, sourceCalls };
}

const closeServer = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

async function request(baseUrl: string, body: unknown): Promise<{ status: number; text: string }> {
  const response = await fetch(`${baseUrl}/api/v1/auth/password-recovery/request`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

// Cada caso sobe um app próprio: o balde por IP (5 pedidos) vive por roteador.
async function once(service: Service, source: Source | null, body: unknown) {
  const app = await startApp(service, source);
  try {
    const response = await request(app.baseUrl, body);
    return { ...response, sourceCalls: app.sourceCalls };
  } finally {
    await closeServer(app.server);
  }
}

const UNIFORM_BODY = JSON.stringify({
  data: {
    accepted: true,
    delivery_enabled: true,
    message: "If the account is eligible, recovery instructions will be sent.",
  },
});

const UNIFORM_BODY_DELIVERY_OFF = JSON.stringify({
  data: {
    accepted: true,
    delivery_enabled: false,
    message: "If the account is eligible, recovery instructions will be sent.",
  },
});

test("T-01 · CA-01: pedido só com o e-mail manda 1 link", async () => {
  const h = harness();
  h.repository.addUser(pairOf(1));
  const response = await once(h.service, async () => [pairOf(1)], { email: EMAIL });

  assert.equal(response.status, 202, "T-01: o pedido só com o e-mail é aceito");
  assert.equal(response.text, UNIFORM_BODY, "T-01: o corpo é o de sempre");
  assert.deepEqual(response.sourceCalls, [EMAIL], "T-01: a fonte única de candidatos é consultada uma vez, com o e-mail normalizado");
  assert.deepEqual(h.repository.recoveryWrites, [pairOf(1)], "T-01: 1 desafio, no par do candidato");
  assert.equal(h.delivery.recoveries.length, 1, "T-01: 1 envio");
  assert.equal(h.delivery.recoveries[0]!.email, EMAIL);
  assert.match(h.delivery.recoveries[0]!.token, /^#t=./, "T-01: o envio leva o link com #t=");
});

test("T-01 · CA-01: e-mail com maiúsculas e espaços e `tenantId` vazio seguem o caminho só do e-mail", async () => {
  const h = harness();
  h.repository.addUser(pairOf(1));
  const response = await once(h.service, async () => [pairOf(1)], { email: `  ${EMAIL.toUpperCase()} `, tenantId: "" });

  assert.equal(response.status, 202);
  assert.equal(response.text, UNIFORM_BODY);
  assert.deepEqual(response.sourceCalls, [EMAIL]);
  assert.equal(h.delivery.recoveries.length, 1);
});

test("T-02 · CA-02: inexistente, inativo, sentinela, fonte com erro e desligado respondem igual", async () => {
  // e-mail inexistente: a fonte não devolve ninguém.
  const ausente = harness();
  const r1 = await once(ausente.service, async () => [], { email: "ninguem@exemplo.com.br" });

  // conta inativa: a fonte devolve o par, mas a conta não é elegível (usuário inativo) — e organização inativa.
  const inativo = harness();
  inativo.repository.addUser(pairOf(1), { status: "inactive" });
  inativo.repository.addUser(pairOf(2), { tenantStatus: "suspended" });
  const r2 = await once(inativo.service, async () => [pairOf(1), pairOf(2)], { email: EMAIL });

  // 4 candidatos (o 4º é a sentinela do teto), nenhum com conta elegível no repositório.
  const sentinela = harness();
  const r3 = await once(sentinela.service, async () => [pairOf(1), pairOf(2), pairOf(3), pairOf(4)], { email: EMAIL });

  // a fonte de candidatos lança erro: log sem dado, resposta igual.
  const fonte = harness();
  fonte.repository.addUser(pairOf(1));
  const r4 = await once(fonte.service, async () => { throw new Error(`falha da fonte ${EMAIL}`); }, { email: EMAIL });

  // entrega desligada: nem a fonte é consultada.
  const desligado = harness();
  desligado.repository.addUser(pairOf(1));
  desligado.delivery.available = false;
  const r5 = await once(desligado.service, async () => [pairOf(1)], { email: EMAIL });

  for (const [name, response] of [["inexistente", r1], ["inativo", r2], ["sentinela", r3], ["fonte com erro", r4]] as const) {
    assert.equal(response.status, 202, `T-02: ${name} responde 202`);
    assert.equal(response.text, UNIFORM_BODY, `T-02: ${name} responde o MESMO corpo do T-01`);
  }
  assert.equal(r5.status, 202, "T-02: desligado responde 202");
  assert.equal(r5.text, UNIFORM_BODY_DELIVERY_OFF, "T-02: desligado responde o corpo com a entrega desligada declarada");
  for (const [name, h] of [["inexistente", ausente], ["inativo", inativo], ["sentinela", sentinela], ["fonte com erro", fonte], ["desligado", desligado]] as const) {
    assert.equal(h.delivery.recoveries.length, 0, `T-02: ${name} não envia nada`);
    assert.equal(h.repository.recoveryWrites.length, 0, `T-02: ${name} não grava desafio`);
  }
  assert.deepEqual(fonte.logged, ["password_recovery_candidates_unavailable"], "T-02: a falha da fonte vira uma linha de log sem dado");
  assert.ok(!fonte.logged.join(" ").includes(EMAIL), "T-02: o log não leva o e-mail");
  assert.deepEqual(r5.sourceCalls, [], "T-02: com a entrega desligada a fonte nem é consultada");
});

test("T-02 · CA-02: sem core-saas configurado, o pedido só com o e-mail responde 202 sem envio", async () => {
  const h = harness();
  h.repository.addUser(pairOf(1));
  const response = await once(h.service, null, { email: EMAIL });

  assert.equal(response.status, 202);
  assert.equal(response.text, UNIFORM_BODY);
  assert.equal(h.delivery.recoveries.length, 0);
});

test("T-02b · L2: com 4 candidatos elegíveis só os 3 primeiros recebem; o 4º (sentinela) não", async () => {
  const h = harness();
  for (const index of [1, 2, 3, 4]) h.repository.addUser(pairOf(index));
  const response = await once(h.service, async () => [pairOf(1), pairOf(2), pairOf(3), pairOf(4)], { email: EMAIL });

  assert.equal(response.status, 202);
  assert.equal(response.text, UNIFORM_BODY);
  assert.deepEqual(h.repository.recoveryWrites, [pairOf(1), pairOf(2), pairOf(3)], "T-02b: em série, na ordem da fonte, até 3");
  assert.equal(h.delivery.recoveries.length, 3);
});

test("T-02c: `tenantId` inválido ou e-mail inválido dão 400; com `tenantId` válido segue o caminho de antes", async () => {
  const h = harness();
  h.repository.addUser(pairOf(1));
  const invalidTenant = await once(h.service, async () => [pairOf(1)], { email: EMAIL, tenantId: "nao-e-uuid" });
  const invalidEmail = await once(h.service, async () => [pairOf(1)], { email: "sem-arroba" });
  // Tipo errado (número, null) não pode virar "ausente" e abrir o caminho só do e-mail: 400.
  const wrongTypeNumber = await once(h.service, async () => [pairOf(1)], { email: EMAIL, tenantId: 123 });
  const wrongTypeNull = await once(h.service, async () => [pairOf(1)], { email: EMAIL, tenantId: null });

  for (const response of [invalidTenant, invalidEmail, wrongTypeNumber, wrongTypeNull]) {
    assert.equal(response.status, 400);
    assert.equal(JSON.parse(response.text).error.reason, "invalid_request");
    assert.deepEqual(response.sourceCalls, []);
  }
  assert.equal(h.delivery.recoveries.length, 0);

  const withTenant = await once(h.service, async () => [pairOf(1)], { email: EMAIL, tenantId: tenantOf(1) });
  assert.equal(withTenant.status, 202);
  assert.equal(withTenant.text, UNIFORM_BODY);
  assert.deepEqual(withTenant.sourceCalls, [], "T-02c: com `tenantId` a fonte de candidatos não é usada");
  assert.deepEqual(h.repository.recoveryWrites, [pairOf(1)]);
});

test("T-02d: montagem sem `isDeliveryAvailable` responde entrega indisponível, nunca disponível", async () => {
  // O resolvedor de produção que devolve um serviço SEM o método `isDeliveryAvailable` não pode levar o servidor a
  // declarar a entrega disponível: sem como conferir, a resposta é fail-closed (indisponível). Vermelho-controle do
  // ajuste devusu1b: com `: true` este caso responde `delivery_enabled: true` e o corpo UNIFORM_BODY.
  const semMetodo = {} as unknown as Service;
  const response = await once(semMetodo, null, { email: EMAIL });

  assert.equal(response.status, 202);
  assert.equal(response.text, UNIFORM_BODY_DELIVERY_OFF, "T-02d: entrega indisponível quando o método não existe");
});

test("T-03m · CA-03: família de 2 pares recebe 1 link; 2 identidades com o mesmo e-mail recebem 2", async () => {
  const familia = harness();
  familia.repository.addUser(pairOf(1));
  familia.repository.addUser(pairOf(2));
  familia.repository.families.set(keyOf(pairOf(1)), [pairOf(1), pairOf(2)]);
  familia.repository.families.set(keyOf(pairOf(2)), [pairOf(1), pairOf(2)]);
  await once(familia.service, async () => [pairOf(1), pairOf(2)], { email: EMAIL });

  assert.equal(familia.delivery.recoveries.length, 1, "T-03m: um link por família");
  // B-GRV-RECUPERACAO-SENHA — a irmã recebe só a revogação dos pendentes (desafio de segredo descartado); o link é um.
  assert.deepEqual(familia.repository.recoveryWrites, [pairOf(2), pairOf(1)]);

  const duas = harness();
  duas.repository.addUser(pairOf(1));
  duas.repository.addUser(pairOf(2));
  await once(duas.service, async () => [pairOf(1), pairOf(2)], { email: EMAIL });

  assert.equal(duas.delivery.recoveries.length, 2, "T-03m: identidades diferentes recebem um link cada");
});

test("T-03m · CA-03: par inelegível não tira o link do irmão elegível da família", async () => {
  const h = harness();
  h.repository.addUser(pairOf(1), { status: "inactive" });
  h.repository.addUser(pairOf(2));
  h.repository.families.set(keyOf(pairOf(1)), [pairOf(1), pairOf(2)]);
  h.repository.families.set(keyOf(pairOf(2)), [pairOf(1), pairOf(2)]);
  await once(h.service, async () => [pairOf(1), pairOf(2)], { email: EMAIL });

  assert.deepEqual(h.repository.recoveryWrites, [pairOf(1), pairOf(2)]);
  assert.equal(h.delivery.recoveries.length, 1);
  assert.equal(h.delivery.recoveries[0]!.userId, pairOf(2).userId);
});
