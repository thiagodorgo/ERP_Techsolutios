
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express from "express";
import { env } from "../src/config/env.js";
import { createOwnerPortalRouter } from "../src/modules/owner-portal/owner-portal.routes.js";
import { localDateStr } from "../src/utils/local-calendar.js";
import {
  InMemoryPortalAccessLogRepository, OWNER_ANTI_ABUSE_DEFAULTS, signOwnerPaymentLink, signOwnerSession,
} from "../src/modules/portal-shared/index.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { decideOnlineSettlement } from "../src/modules/impound-payments/impound-payment.online-settlement.js";
import { ImpoundPaymentService } from "../src/modules/impound-payments/impound-payment.service.js";
import type { ImpoundLedgerInputsPort } from "../src/modules/impound-payments/impound-payment.types.js";
import type { ProviderTariff } from "../src/modules/subscription-billing/providers/provider-tariff.repository.js";

test("07a: rotas desligadas são inexistentes e não resolvem serviços", async () => {
  let calls = 0;
  const forbidden = async (): Promise<never> => {
    calls++;
    throw new Error("Nenhum serviço deve ser resolvido");
  };
  const app = express();
  app.use("/off", createOwnerPortalRouter(forbidden));
  app.use("/on", createOwnerPortalRouter(forbidden, {
    tenantId: "tenant-de-teste",
    sessionSecret: "segredo-sintetico",
    logSecret: "segredo-sintetico-de-log",
    resolvePayments: forbidden,
    resolveAudit: forbidden,
  }));
  app.use((_request, response) => response.sendStatus(404));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}`;
    for (const [method, path] of [
      ["GET", "/payment-projection"], ["GET", "/payment-intent"], ["POST", "/payment-intent"],
      ["POST", "/payment-intent/requery"], ["POST", "/payment-intent/checkout-handoff"],
      ["GET", "/payment-intent/checkout"], ["POST", "/payment-intent/checkout"], ["POST", "/qr-session"],
    ]) {
      const absent = await fetch(`${url}/off/does-not-exist`, { method });
      const result = await fetch(`${url}/off${path}`, { method });
      assert.equal(result.status, 404);
      assert.equal(await result.text(), await absent.text());
    }
    assert.equal((await fetch(`${url}/on/payment-intent`)).status, 401);
    assert.equal(calls, 0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("G1 · a confirmação mostra o total cobrado, com o valor do serviço e a tarifa separados", async () => {
  const settledAt = new Date("2026-12-28T15:00:00Z");
  const tenantId = randomUUID();
  const processId = randomUUID();
  const amounts = { yardAmountCents: 10_000, platformFeeCents: 0, providerFeeCents: 100, totalPayableCents: 10_100, currency: "BRL" };
  const confirmation = async (grossCents: number) => {
    // A regra real de aplicação decide o que fica gravado na intenção: só o valor do serviço.
    const decision = decideOnlineSettlement({
      ledger: { amountCents: amounts.totalPayableCents, serviceDueCents: amounts.yardAmountCents },
      grossCents, dueCents: amounts.yardAmountCents, occurredAt: settledAt,
      resolved: { kind: "open", postingDate: "2026-12-28", competencia: "2026-12" },
      status: "pending", yardAccountAvailable: true, settlementAllowed: true,
      otherBalances: { paidCents: 0, appliedCents: 0, heldCents: 0, refundedCents: 0 },
    });
    assert.equal(decision.status, "settled");
    const intent = {
      id: randomUUID(), publicPrincipalId: "pagador", methods: ["pix"], status: decision.status, paidCents: decision.paidCents,
      appliedCents: decision.appliedCents, currency: "BRL", settledAt, expiresAt: new Date("2026-12-28T16:00:00Z"),
    };
    const repository = {
      withProcessLock: async (_tenant: string, _process: string, work: (scope: unknown) => Promise<unknown>) => work({
        findPublicPayer: async () => ({ id: "pagador" }), listByProcess: async () => [intent], readPublicAmounts: async () => amounts,
      }),
    };
    const payments = new ImpoundPaymentService(repository as never, undefined, { isEnabled: async () => true }, () => settledAt);
    const sessionSecret = randomUUID();
    const app = express();
    app.use(createOwnerPortalRouter(async () => { throw new Error("Rota inesperada"); }, {
      tenantId, sessionSecret, logSecret: randomUUID(), supportsPublicPix: true,
      resolvePayments: async () => payments, resolveAudit: async () => new InMemoryPortalAccessLogRepository(),
    }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise<void>(resolve => server.once("listening", resolve));
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const response = await fetch(`http://127.0.0.1:${address.port}/payment-intent`, {
        headers: { authorization: `Bearer ${await signOwnerSession({ processId }, { secret: sessionSecret })}` },
      });
      assert.equal(response.status, 200);
      const { data } = await response.json();
      return [data.status, data.paidAmountLabel, data.yardAmountLabel, data.providerFeeLabel].map(value => String(value).replace(/\s/g, " "));
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };
  assert.deepEqual(await confirmation(10_100), ["settled", "R$ 101,00", "R$ 100,00", "R$ 1,00"]);
  assert.deepEqual(await confirmation(10_600), ["settled", "R$ 106,00", "R$ 100,00", "R$ 1,00"], "pago a mais também aparece inteiro");
});

test("GATE-01: em producao flag sozinha ou com aceite invalido nao monta rotas", async () => {
  const previousMode = env.NODE_ENV;
  const previousFlag = process.env.OWNER_PORTAL_PAYMENT_ENABLED;
  const previousApproval = process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE;
  const forbidden = async (): Promise<never> => { throw new Error("Servico nao deve ser resolvido"); };
  const routes = [
    ["GET", "/payment-projection"], ["GET", "/payment-intent"], ["POST", "/payment-intent"],
    ["POST", "/payment-intent/requery"],
    ["POST", "/payment-intent/checkout-handoff"], ["POST", "/payment-intent/checkout"], ["POST", "/qr-session"],
  ];
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  try {
    env.NODE_ENV = "production";
    process.env.OWNER_PORTAL_PAYMENT_ENABLED = "true";
    delete process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE;
    app.use("/missing", createOwnerPortalRouter(forbidden));
    process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE = "malformado";
    app.use("/malformed", createOwnerPortalRouter(forbidden));
    const acceptance = { block: "B-O6R-10", status: "approved", githubRunId: "100", githubConclusion: "success", ownerDecision: "D-PUBLICACAO-EXEMPLO" };
    process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE = "B-O6R-10:APPROVED:ci-100-decisao-200";
    app.use("/reference-only", createOwnerPortalRouter(forbidden));
    process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE = JSON.stringify({ ...acceptance, githubRunId: undefined });
    app.use("/no-run", createOwnerPortalRouter(forbidden));
    process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE = JSON.stringify({ ...acceptance, githubConclusion: "failure" });
    app.use("/failed-run", createOwnerPortalRouter(forbidden));
    process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE = JSON.stringify({ ...acceptance, ownerDecision: undefined });
    app.use("/no-decision", createOwnerPortalRouter(forbidden));
    process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE = JSON.stringify(acceptance);
    app.use("/approved", createOwnerPortalRouter(forbidden));
    delete process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE;
    env.NODE_ENV = "test";
    app.use("/test", createOwnerPortalRouter(forbidden));
    app.use((_request, response) => response.sendStatus(404));
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}`;
    for (const scenario of ["missing", "malformed", "reference-only", "no-run", "failed-run", "no-decision"]) {
      for (const [method, path] of routes) {
        const response = await fetch(`${url}/${scenario}${path}`, { method });
        assert.equal(response.status, 404, `${scenario} ${method} ${path}`);
        assert.equal(await response.text(), "Not Found");
      }
    }
    for (const scenario of ["approved", "test"]) {
      assert.equal((await fetch(`${url}/${scenario}/payment-intent`)).status, 401);
    }
  } finally {
    env.NODE_ENV = previousMode;
    if (previousFlag === undefined) delete process.env.OWNER_PORTAL_PAYMENT_ENABLED;
    else process.env.OWNER_PORTAL_PAYMENT_ENABLED = previousFlag;
    if (previousApproval === undefined) delete process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE;
    else process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE = previousApproval;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

function fixture(tariffSource: { paymentMethod: unknown; fixedFeeCents?: number } = { paymentMethod: "pix" }, tenantId = randomUUID()) {
  const processId = randomUUID();
  const yardId = randomUUID();
  const payer = { id: randomUUID(), name: "Pagador de teste", document: "11144477735" };
  let now = new Date("2026-12-28T15:00:00Z");
  let currentPayer: typeof payer | undefined = payer;
  let dueCents = 10_000;
  const repository = new InMemoryImpoundPaymentRepository({
    findYardAccount: async () => ({ status: "active", isActive: true, currency: "BRL" }),
    processState: async () => ({ processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD", yardId }),
    settleableDue: async () => ({ dueCents, overAccruedUnreconciled: false, currency: "BRL" }),
    findPublicPayer: async () => currentPayer,
  });
  const ledgerInputs: ImpoundLedgerInputsPort = {
    async resolve(input) {
      return { ok: true, value: {
        yardId, serviceDueCents: input.serviceDueCents, platformMarginPercentage: "2.5",
        yardAmountCents: input.serviceDueCents, managerAmountCents: 0,
        yardRecipientRef: "yard:server", managerRecipientRef: "manager:server", platformRecipientRef: "PLATFORM_MARGIN",
        tariff: {
          id: randomUUID(), provider: "stripe", currency: "BRL",
          paymentMethod: tariffSource.paymentMethod as ProviderTariff["paymentMethod"],
          cardRegion: tariffSource.paymentMethod === "credit_card" ? "domestic" : "not_applicable",
          installmentCount: tariffSource.paymentMethod === "credit_card" ? 1 : 0,
          fixedFeeCents: tariffSource.fixedFeeCents ?? 100, percentageRateMicros: 0,
          calculationRule: "gross_up_minimum_net_v1", effectiveFrom: now, createdBy: null, createdAt: now,
        },
        chargeBusinessAt: input.at,
      } };
    },
  };
  const service = new ImpoundPaymentService(repository, {
    resolve: async () => ({ ok: true, provider: "stripe", methods: ["pix", "credit_card"],
      account: { scope: "organization", connectionId: randomUUID(), ownerTenantId: tenantId } }),
  }, { isEnabled: async () => true }, () => now,
  { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
  { get: async () => ({}) }, ledgerInputs);
  return { service, repository, payer, session: { tenantId, processId },
    changePayer: (next: typeof payer | undefined) => { currentPayer = next; },
    changeDue: (next: number) => { dueCents = next; },
    moveClock: (next: Date) => { now = next; },
  };
}

async function withPaymentHttp(
  fixtureData: ReturnType<typeof fixture>,
  work: (context: {
    request: (path: string, options?: RequestInit) => Promise<Response>;
    audit: InMemoryPortalAccessLogRepository;
    secret: string;
    clock: { now: number };
    token: string;
  }) => Promise<void>,
  second?: ReturnType<typeof fixture>,
) {
  const { session, service } = fixtureData;
  const secret = "sessao-sintetica-de-teste";
  const clock = { now: Date.parse("2026-12-28T15:00:00Z") };
  const app = express();
  const audit = new InMemoryPortalAccessLogRepository();
  app.use(express.json());
  app.use("/portal/v1/owner", createOwnerPortalRouter(async () => { throw new Error("Serviço não financeiro chamado"); }, {
    tenantId: session.tenantId,
    sessionSecret: secret,
    logSecret: "auditoria-sintetica-de-teste",
    supportsPublicPix: true,
    resolvePayments: async () => ({
      projectPublicPayment: service.projectPublicPayment.bind(service),
      readPublicPayment: service.readPublicPayment.bind(service),
      requeryPublicPayment: service.requeryPublicPayment.bind(service),
      createOrReplayPublicView: service.createOrReplayPublicView.bind(service),
      readPublicCheckout: (ownerSession, intentId) => {
        const ownerService = second && ownerSession.processId === second.session.processId ? second.service : service;
        return ownerService.readPublicCheckout(ownerSession, intentId);
      },
    }),
    resolveAudit: async () => audit,
    resolveCharges: async () => ({
      getPublicItemizedSummary: async () => ({ currency: "BRL", totalDueCents: 10_000, capReached: false,
        items: [{ kind: "REMOVAL", subtotalCents: 10_000, count: 1 }] }),
    }),
    now: () => clock.now,
  }));
  const rawFetch = globalThis.fetch;
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    const token = await signOwnerSession({ processId: session.processId }, { secret });
    globalThis.fetch = () => { throw new Error("Um provedor externo foi chamado no teste"); };
    await work({ audit, secret, clock, token, request(path, options) {
      return rawFetch(`${origin}/portal/v1/owner${path}`, {
        ...options,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...options?.headers },
        redirect: "manual",
      });
    } });
  } finally {
    globalThis.fetch = rawFetch;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("T-R1-02/05/06 e T-R2-04: cotação e replay pela rota, pagador persistido e saída fechada", async () => {
  const f = fixture({ paymentMethod: "pix", fixedFeeCents: 143 });
  await withPaymentHttp(f, async ({ request, clock }) => {
    const asOf = localDateStr(new Date(clock.now), "America/Sao_Paulo");
    const response = await request(`/payment-projection?asOf=${asOf}`);
    assert.equal(response.status, 200);
    const amounts = { yardAmountLabel: "R$ 100,00", platformFeeLabel: "R$ 0,00", providerFeeLabel: "R$ 1,43", totalPayableLabel: "R$ 101,43" };
    assert.deepEqual((await response.json()).data, {
      asOf, yardAmountLabel: amounts.yardAmountLabel,
      items: [{ label: "Remoção", quantity: 1, subtotalLabel: amounts.yardAmountLabel }],
      methods: { pix: { method: "pix", ...amounts }, credit_card: null },
    });
    assert.equal(f.repository.outboxForTests().length, 0);
    const start = (body: object) => request("/payment-intent", { method: "POST", body: JSON.stringify(body) });
    const action = { method: "pix", client_action_id: randomUUID() };
    assert.equal((await start({ ...action, payer: "Pessoa no corpo", amount: 1 })).status, 400);
    assert.equal(f.repository.allIntentsForTests().length, 0);
    const [first, replay] = await Promise.all([start(action), start(action)]);
    assert.equal(first.status, 200);
    assert.equal(replay.status, 200);
    const [intent] = f.repository.allIntentsForTests();
    const firstView = await first.json();
    assert.deepEqual(await replay.json(), firstView);
    assert.deepEqual(firstView.data, { method: "pix", status: "pending", expiresAt: intent.expiresAt.toISOString(), ...amounts, checkoutAvailable: false });
    assert.equal(intent.publicPrincipalId, f.payer.id);
    assert.equal(f.repository.outboxForTests().length, 1);
    assert.equal((await start({ ...action, method: "credit_card" })).status, 409);
  });
});

test("CA-AVISTA: cartão público recusa parcelamento com motivo claro e sem criar intenção", async () => {
  const f = fixture({ paymentMethod: "credit_card" });
  await withPaymentHttp(f, async ({ request }) => {
    const response = await request("/payment-intent", {
      method: "POST", body: JSON.stringify({ method: "credit_card", client_action_id: randomUUID(), installments: 2 }),
    });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: {
      code: "CARD_INSTALLMENTS_NOT_ALLOWED", message: "O pagamento com cartão está disponível somente à vista, em uma parcela.",
    } });
    assert.equal(f.repository.allIntentsForTests().length, 0);
    assert.equal(f.repository.allRefsForTests().length, 0);
    assert.equal(f.repository.outboxForTests().length, 0);
  });
});

test("CA-AVISTA: a porta do domínio também recusa parcelas antes de qualquer escrita", async () => {
  const f = fixture({ paymentMethod: "credit_card" });
  const action = { method: "credit_card" as const, clientActionId: randomUUID(), installments: 3 };
  await assert.rejects(f.service.createOrReplayPublic(f.session, action), {
    statusCode: 422, reason: "card_installments_not_allowed",
  });
  assert.equal(f.repository.allIntentsForTests().length, 0);
  assert.equal(f.repository.allRefsForTests().length, 0);
  assert.equal(f.repository.outboxForTests().length, 0);
});

test("T-R1-REQUERY: rota consulta o domínio e devolve somente a visão financeira persistida", async t => {
  const f = fixture();
  await f.service.createOrReplayPublic(f.session, { method: "pix", clientActionId: randomUUID() });
  let queries = 0;
  t.mock.method(f.service, "requeryPublicPayment", async session => {
    assert.deepEqual(session, f.session);
    queries++;
    return { status: "confirmed" as const };
  });
  await withPaymentHttp(f, async ({ request, audit }) => {
    const requestRequery = (body: unknown = {}) => request("/payment-intent/requery", { method: "POST", body: JSON.stringify(body) });
    const invalid = await requestRequery({ amount: 1 });
    assert.equal(invalid.status, 400);
    assert.equal(queries, 0);
    const response = await requestRequery();
    assert.equal(response.status, 200);
    const read = await request("/payment-intent");
    assert.deepEqual(await response.json(), await read.json(), "o resultado da consulta externa não fabrica a quitação");
    assert.equal(queries, 1);
    assert.equal(f.repository.allIntentsForTests().length, 1);
    assert.equal(f.repository.outboxForTests().length, 1);
    assert.equal(audit.readForTests().filter(row => row.action === "PAYMENT_REQUERY_REQUESTED").length, 1);
  });
});

test("T-R1-REQUERY: reconsulta sem porta configurada devolve indisponibilidade e preserva o pagamento", async () => {
  const f = fixture();
  await f.service.createOrReplayPublic(f.session, { method: "pix", clientActionId: randomUUID() });
  const before = structuredClone(f.repository.allIntentsForTests());
  await withPaymentHttp(f, async ({ request }) => {
    const response = await request("/payment-intent/requery", { method: "POST", body: "{}" });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: {
      code: "PAYMENT_UNAVAILABLE", message: "Não foi possível consultar o pagamento agora.",
    } });
    assert.deepEqual(f.repository.allIntentsForTests(), before);
  });
});

test("T-R1-REQUERY-QR: sessão do link conserva a intenção e a forma ao atualizar a situação", async t => {
  const f = fixture();
  const intent = await f.service.createOrReplayPublic(f.session, { method: "pix", clientActionId: randomUUID() });
  let queries = 0;
  t.mock.method(f.service, "requeryPublicPayment", async (session, binding) => {
    assert.deepEqual(session, f.session);
    assert.equal(binding.intentId, intent.id);
    assert.equal(binding.method, "pix");
    queries++;
    return { status: "pending_reconciliation" as const };
  });
  await withPaymentHttp(f, async ({ request, secret }) => {
    const code = await signOwnerPaymentLink({ ...f.session, intentId: intent.id, method: "pix", jti: randomUUID() }, { secret, ttlSeconds: 60 });
    const exchange = await request("/qr-session", { method: "POST", body: JSON.stringify({ code }) });
    assert.equal(exchange.status, 200);
    const { data: { session } } = await exchange.json();
    const response = await request("/payment-intent/requery", { method: "POST", body: "{}", headers: { authorization: `Bearer ${session}` } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.status, "pending");
    assert.equal(queries, 1);
  });
});

test("T-R1-REQUERY-BINDING: uma jornada antiga não atualiza a intenção que a substituiu", async () => {
  const f = fixture();
  const intent = await f.service.createOrReplayPublic(f.session, { method: "pix", clientActionId: randomUUID() });
  let queries = 0;
  const service = new ImpoundPaymentService(f.repository, undefined, { isEnabled: async () => true },
    undefined, undefined, undefined, undefined, undefined, async () => {
      queries++;
      return { status: "pending_reconciliation" };
    });
  await assert.rejects(service.requeryPublicPayment(f.session, { intentId: randomUUID(), method: "pix" }), { statusCode: 404 });
  assert.equal(queries, 0);
  assert.deepEqual(await service.requeryPublicPayment(f.session, { intentId: intent.id, method: "pix" }), { status: "pending_reconciliation" });
  assert.equal(queries, 1);
});

const HANDOFF_PATH = "/payment-intent/checkout-handoff";
const CHECKOUT_PATH = "/payment-intent/checkout";

async function readyCheckout(f: ReturnType<typeof fixture>, label: string) {
  const intent = await f.service.createOrReplayPublic(f.session, { clientActionId: randomUUID(), method: "credit_card" });
  const checkout = `https://checkout.stripe.com/c/pay/${label}`;
  f.repository.seedIntentForTests({ ...intent, payUrl: checkout });
  return checkout;
}

type PortalRequest = (path: string, options?: RequestInit) => Promise<Response>;

async function issueCheckout(request: PortalRequest, session: string) {
  const response = await request(HANDOFF_PATH, {
    method: "POST", body: "{}", headers: { authorization: `Bearer ${session}` },
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("location"), null);
  assert.equal(await response.text(), "");
  const passage = response.headers.get("x-owner-checkout-passage");
  assert.ok(passage, "Handoff deve fornecer uma passagem individual");
  const [cookie, ...attributes] = (response.headers.get("set-cookie") ?? "").split("; ");
  assert.ok(cookie.startsWith(`owner_checkout_${passage}=`));
  for (const attribute of ["HttpOnly", "Secure", "SameSite=Strict", "Max-Age=60", "Path=/portal/v1/owner/payment-intent/checkout"]) {
    assert.ok(attributes.includes(attribute), attribute);
  }
  return { passage, cookie };
}

function redeemCheckout(request: PortalRequest, passage: string, session: string, cookie: string) {
  return request(CHECKOUT_PATH, {
    method: "POST", headers: { authorization: "", "content-type": "application/x-www-form-urlencoded", cookie },
    body: new URLSearchParams({ passage, session }),
  });
}

for (const first of ["A", "B"] as const) {
  test(`T-R1-03-ABAS: duas abas e dois veiculos, primeiro ${first}`, async () => {
    const a = fixture({ paymentMethod: "credit_card" });
    const b = fixture({ paymentMethod: "credit_card" }, a.session.tenantId);
    const urls = { A: await readyCheckout(a, "veiculo-a"), B: await readyCheckout(b, "veiculo-b") };
    await withPaymentHttp(a, async ({ request, token, secret }) => {
      const sessions = { A: token, B: await signOwnerSession({ processId: b.session.processId }, { secret }) };
      const passages = { A: await issueCheckout(request, sessions.A), B: await issueCheckout(request, sessions.B) };
      assert.notEqual(passages.A.passage, passages.B.passage);
      const browserCookies = [passages.A.cookie, passages.B.cookie].join("; ");
      const second = first === "A" ? "B" : "A";
      const refused = await redeemCheckout(request, passages[first].passage, sessions[second], browserCookies);
      assert.equal(refused.status, 404);
      assert.equal(refused.headers.get("location"), null);
      assert.equal(refused.headers.get("set-cookie"), null);
      assert.equal((await redeemCheckout(request, passages[first].passage, sessions[first], passages[second].cookie)).status, 404);
      for (const tab of [first, second]) {
        const response = await redeemCheckout(request, passages[tab].passage, sessions[tab], browserCookies);
        assert.equal(response.status, 303);
        assert.equal(response.headers.get("location"), urls[tab]);
        assert.equal(response.headers.get("referrer-policy"), "no-referrer");
        assert.ok(response.headers.get("set-cookie")?.startsWith(`owner_checkout_${passages[tab].passage}=;`));
        assert.equal(await response.text(), "");
      }
    }, b);
  });
}

test("T-R1-03-REPETICAO: passagem abre o checkout uma vez", async () => {
  const f = fixture({ paymentMethod: "credit_card" });
  await readyCheckout(f, "uso-unico");
  await withPaymentHttp(f, async ({ request, token }) => {
    const { passage, cookie } = await issueCheckout(request, token);
    const attempts = await Promise.all([
      redeemCheckout(request, passage, token, cookie), redeemCheckout(request, passage, token, cookie),
    ]);
    assert.deepEqual(attempts.map(response => response.status).sort(), [303, 404]);
    assert.equal(attempts.find(response => response.status === 404)?.headers.get("location"), null);
  });
});

test("T-R1-03-VALIDADE: passagem vence em 60 segundos", async () => {
  const f = fixture({ paymentMethod: "credit_card" });
  await readyCheckout(f, "validade");
  await withPaymentHttp(f, async ({ request, token, clock }) => {
    const expired = await issueCheckout(request, token);
    const valid = await issueCheckout(request, token);
    clock.now += 59_999;
    assert.equal((await redeemCheckout(request, valid.passage, token, valid.cookie)).status, 303);
    clock.now += 1;
    const response = await redeemCheckout(request, expired.passage, token, expired.cookie);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("location"), null);
  });
});

test("T-R1-08: QR retoma a mesma intenção e sessão restrita ao pagamento", async () => {
  const f = fixture();
  const intent = await f.service.createOrReplayPublic(f.session, { clientActionId: randomUUID(), method: "pix" });
  await withPaymentHttp(f, async ({ request, secret }) => {
    const staleLink = await signOwnerPaymentLink({
      ...f.session, intentId: intent.id, method: "credit_card", jti: randomUUID(),
    }, { secret, ttlSeconds: 60 });
    const stale = await request("/qr-session", { method: "POST", body: JSON.stringify({ code: staleLink }) });
    assert.equal(stale.status, 404);
    const link = await signOwnerPaymentLink({ ...f.session, intentId: intent.id, method: "pix", jti: randomUUID() }, { secret, ttlSeconds: 60 });
    for (let attempt = 0; attempt < 2; attempt++) {
      const exchange = await request("/qr-session", { method: "POST", body: JSON.stringify({ code: link }) });
      assert.equal(exchange.status, 200);
      const { data } = await exchange.json();
      assert.deepEqual(Object.keys(data), ["session"]);
      const headers = { authorization: `Bearer ${data.session}` };
      const payment = await request("/payment-intent", { headers });
      assert.equal(payment.status, 200);
      assert.equal((await payment.json()).data.method, "pix");
      assert.equal((await request("/payment-intent", { headers, method: "POST", body: "{}" })).status, 401);
    }
    assert.equal(f.repository.outboxForTests().length, 1);
  });
});

test("T-R2-09: esgotar leituras da intenção preserva o balde da cotação", async () => {
  const f = fixture();
  await withPaymentHttp(f, async ({ request, clock }) => {
    const limit = OWNER_ANTI_ABUSE_DEFAULTS.readBucket!;
    for (let attempt = 0; attempt < limit.capacity; attempt++) {
      assert.equal((await request("/payment-intent")).status, 404);
    }
    assert.equal((await request("/payment-intent")).status, 429);
    const asOf = localDateStr(new Date(clock.now), "America/Sao_Paulo");
    assert.equal((await request(`/payment-projection?asOf=${asOf}`)).status, 200);
    clock.now += limit.refillIntervalMs;
    assert.equal((await request("/payment-intent")).status, 404);
  });
});

test("G1: internal single-method creation also refuses a different tariff without writes", async () => {
  const { service, repository, payer, session } = fixture();
  const [result] = await Promise.allSettled([service.create({
    tenantId: session.tenantId, userId: randomUUID(), roles: ["manager"], permissions: [],
  }, session.processId, {
    payerName: payer.name, payerDocument: payer.document, methods: ["credit_card"],
  })]);
  assert.deepEqual({
    outcome: result.status === "rejected"
      ? { statusCode: result.reason.statusCode, reason: result.reason.reason }
      : result.value,
    intents: repository.allIntentsForTests().length,
    refs: repository.allRefsForTests().length,
    queue: repository.outboxForTests().length,
  }, {
    outcome: { statusCode: 422, reason: "provider_tariff_not_configured" },
    intents: 0,
    refs: 0,
    queue: 0,
  });
});

for (const { method, paymentMethod } of [
  { method: "credit_card", paymentMethod: "pix" },
  { method: "pix", paymentMethod: "credit_card" },
  { method: "pix", paymentMethod: undefined },
  { method: "pix", paymentMethod: "unknown" },
] as const) {
  test(`G1: ${method} refuses tariff method ${paymentMethod} in projection and creation without writes`, async () => {
    const { service, repository, session } = fixture({ paymentMethod });
    const results = await Promise.allSettled([
      service.projectPublicPayment(session, method),
      service.createOrReplayPublic(session, { method, clientActionId: randomUUID() }),
    ]);
    assert.deepEqual({
      outcomes: results.map(result => result.status === "rejected"
        ? { statusCode: result.reason.statusCode, reason: result.reason.reason }
        : result.value),
      intents: repository.allIntentsForTests().length,
      refs: repository.allRefsForTests().length,
      queue: repository.outboxForTests().length,
    }, {
      outcomes: Array.from({ length: 2 }, () => ({ statusCode: 422, reason: "provider_tariff_not_configured" })),
      intents: 0,
      refs: 0,
      queue: 0,
    });
  });
}

test("CA-012/022: o servidor devolve total e tarifa da forma cotada, sem criar cobrança", async () => {
  for (const [method, providerFeeCents, totalPayableCents] of [
    ["pix", 143, 10_143],
    ["credit_card", 719, 10_719],
  ] as const) {
    const { service, repository, session } = fixture({ paymentMethod: method, fixedFeeCents: providerFeeCents });
    assert.deepEqual(await service.projectPublicPayment(session, method), {
      yardAmountCents: 10_000,
      platformFeeCents: 0,
      providerFeeCents,
      totalPayableCents,
      currency: "BRL",
    });
    assert.equal(repository.allIntentsForTests().length, 0);
    assert.equal(repository.allRefsForTests().length, 0);
    assert.equal(repository.outboxForTests().length, 0);
  }
});

test("T-R1-02: adaptador público preserva a cotação exata da forma e a validade da intenção", async () => {
  const { createOwnerPortalPayment } = await import("../src/modules/owner-portal/owner-portal.payment.js");
  const { service, repository, session } = fixture({ paymentMethod: "pix", fixedFeeCents: 143 });
  const adapter = createOwnerPortalPayment(service);
  const amounts = {
    yardAmountLabel: "R$ 100,00",
    platformFeeLabel: "R$ 0,00",
    providerFeeLabel: "R$ 1,43",
    totalPayableLabel: "R$ 101,43",
  };
  assert.deepEqual(await adapter.project(session, "pix"), { method: "pix", ...amounts });
  assert.equal(repository.allIntentsForTests().length, 0);
  const intent = await service.createOrReplayPublic(session, { method: "pix", clientActionId: randomUUID() });
  repository.seedIntentForTests({ ...intent, pixCopyPaste: "pix-fixture", payUrl: "https://checkout.stripe.com/test" });
  assert.deepEqual(await adapter.getCurrent(session), {
    method: "pix", status: "pending", expiresAt: intent.expiresAt.toISOString(),
    checkoutAvailable: false, pixCopyPaste: "pix-fixture", ...amounts,
  });
  const card = fixture({ paymentMethod: "credit_card", fixedFeeCents: 719 });
  assert.deepEqual(await createOwnerPortalPayment(card.service).project(card.session, "credit_card"), {
    ...amounts, method: "credit_card", providerFeeLabel: "R$ 7,19", totalPayableLabel: "R$ 107,19",
  });
  assert.equal(card.repository.outboxForTests().length, 0);
});

test("T-R2-04: concurrent replay has one intent, reference and outbox; a different method conflicts", async () => {
  const { service, repository, payer, session, changePayer, changeDue } = fixture();
  const input = { clientActionId: randomUUID(), method: "pix" as const };
  assert.deepEqual(await service.projectPublicPayment(session, "pix"), {
    yardAmountCents: 10_000, platformFeeCents: 0, providerFeeCents: 100, totalPayableCents: 10_100, currency: "BRL",
  });
  assert.equal(repository.allIntentsForTests().length, 0);
  assert.equal(repository.allRefsForTests().length, 0);
  assert.equal(repository.outboxForTests().length, 0);
  const [first, second] = await Promise.all([
    service.createOrReplayPublic(session, input),
    service.createOrReplayPublic({ ...session }, input),
  ]);
  assert.equal(second.id, first.id);
  assert.equal(first.publicPrincipalId, payer.id);
  assert.equal(first.createdBy, undefined);
  assert.equal(first.payerDocument, payer.document);
  assert.equal(first.amountCents, 10_000);
  assert.equal(repository.allIntentsForTests().length, 1);
  assert.equal(repository.allRefsForTests().length, 1);
  const [line, ...duplicates] = repository.outboxForTests();
  assert.equal(duplicates.length, 0);
  assert.equal(line.ledgers[0].tariff.paymentMethod, "pix");
  assert.equal(line.ledgers[0].amountCents, 10_100);
  changeDue(20_000);
  assert.equal((await service.createOrReplayPublic(session, input)).id, first.id);
  await assert.rejects(service.createOrReplayPublic(session, { ...input, method: "credit_card" }),
    { statusCode: 409, reason: "duplicate_action" });
  changePayer(undefined);
  await assert.rejects(service.createOrReplayPublic(session, input), { statusCode: 404 });
});

test("T-F4 · a leitura pública só entrega Pix válido da intenção vigente", async () => {
  const { service, repository, session, changePayer } = fixture();
  const intent = await service.createOrReplayPublic(session, { clientActionId: randomUUID(), method: "pix" });
  const pix = { ...intent, pixCopyPaste: "pix-fixture", payUrl: "https://checkout.stripe.com/test" };
  repository.seedIntentForTests(pix);
  assert.deepEqual(await service.readPublicPayment(session), {
    method: "pix", status: "pending", expiresAt: intent.expiresAt.toISOString(),
    yardAmountCents: 10_000, platformFeeCents: 0, providerFeeCents: 100, // sem divisão no Stripe, a margem não entra na cobrança
    totalPayableCents: 10_100, currency: "BRL", checkoutAvailable: false, pixCopyPaste: "pix-fixture",
  });
  repository.seedIntentForTests({ ...pix, expiresAt: intent.createdAt });
  assert.equal("pixCopyPaste" in await service.readPublicPayment(session), false);
  repository.seedIntentForTests({ ...pix, status: "cancelled" });
  assert.equal("pixCopyPaste" in await service.readPublicPayment(session), false);
  repository.seedIntentForTests(pix);
  changePayer(undefined);
  await assert.rejects(service.readPublicPayment(session), { statusCode: 404 });

  const card = fixture({ paymentMethod: "credit_card" });
  const credit = await card.service.createOrReplayPublic(card.session, { clientActionId: randomUUID(), method: "credit_card" });
  card.repository.seedIntentForTests({ ...credit, pixCopyPaste: pix.pixCopyPaste, payUrl: pix.payUrl });
  const view = await card.service.readPublicPayment(card.session);
  assert.equal(view.checkoutAvailable, true);
  assert.equal("pixCopyPaste" in view, false);
  assert.equal("payUrl" in view, false);
});

test("T-06F · checkout usa a intenção vigente do pagador e só entrega o endereço Stripe", async () => {
  const { service, repository, session, changePayer } = fixture({ paymentMethod: "credit_card" });
  const intent = await service.createOrReplayPublic(session, { clientActionId: randomUUID(), method: "credit_card" });
  const payUrl = "https://checkout.stripe.com/c/pay/checkout-fixture";
  const checkout = { ...intent, payUrl };
  repository.seedIntentForTests(checkout);
  const before = repository.allIntentsForTests();
  const outbox = repository.outboxForTests();
  assert.deepEqual(await service.readPublicCheckout(session, intent.id), { intentId: intent.id, url: payUrl });
  assert.deepEqual(repository.allIntentsForTests(), before);
  assert.deepEqual(repository.outboxForTests(), outbox);
  await assert.rejects(service.readPublicCheckout(session, randomUUID()), { statusCode: 404 });

  for (const unavailable of [
    { ...checkout, expiresAt: intent.createdAt },
    { ...checkout, status: "cancelled" as const },
    { ...checkout, payUrl: "https://example.invalid/checkout" },
  ]) {
    repository.seedIntentForTests(unavailable);
    assert.equal((await service.readPublicPayment(session)).checkoutAvailable, false);
    await assert.rejects(service.readPublicCheckout(session, intent.id), { statusCode: 404 });
  }

  repository.seedIntentForTests(checkout);
  changePayer(undefined);
  await assert.rejects(service.readPublicCheckout(session, intent.id), { statusCode: 404 });
});

test("T-R1-F2: a validade da intenção pública termina no vencimento sem mudar o livro", async () => {
  for (const method of ["pix", "credit_card"] as const) {
    const { service, repository, session, moveClock } = fixture({ paymentMethod: method });
    const intent = await service.createOrReplayPublic(session, { method, clientActionId: randomUUID() });
    const payableIntent = {
      ...intent,
      ...(method === "pix" ? { pixCopyPaste: "pix-fixture" } : { payUrl: "https://checkout.stripe.com/test" }),
    };
    repository.seedIntentForTests(payableIntent);
    assert.equal((await service.readPublicPayment(session)).status, "pending");

    const ledgerBeforeExpiry = structuredClone(repository.outboxForTests());
    const refsBeforeExpiry = structuredClone(repository.allRefsForTests());
    moveClock(intent.expiresAt);
    assert.deepEqual(await service.readPublicPayment(session), {
      method, status: "expired", expiresAt: intent.expiresAt.toISOString(),
      yardAmountCents: 10_000, platformFeeCents: 0, providerFeeCents: 100,
      totalPayableCents: 10_100, currency: "BRL", checkoutAvailable: false,
    });
    assert.deepEqual(repository.allIntentsForTests(), [payableIntent]);
    assert.deepEqual(repository.outboxForTests(), ledgerBeforeExpiry);
    assert.deepEqual(repository.allRefsForTests(), refsBeforeExpiry);
  }
});
test("CA-4: portal status reads the frozen ledger after the current debt changes", async () => {
  const { service, repository, session, changeDue, changePayer } = fixture();
  await service.createOrReplayPublic(session, { clientActionId: randomUUID(), method: "pix" });
  changeDue(20_000);
  assert.deepEqual(await service.readPublicPayment(session), {
    method: "pix", status: "pending", expiresAt: "2026-12-29T15:00:00.000Z",
    yardAmountCents: 10_000, platformFeeCents: 0, providerFeeCents: 100,
    totalPayableCents: 10_100, currency: "BRL", checkoutAvailable: false,
  });
  assert.equal(repository.outboxForTests().length, 1);
  changePayer(undefined);
  await assert.rejects(service.readPublicPayment(session), { statusCode: 404 });
});


test("CA-3 / CA-4: the default channel blocks public payment even with a pending intent", async () => {
  const { service, repository, session } = fixture();
  const action = { clientActionId: randomUUID(), method: "pix" } as const;
  const pending = await service.createOrReplayPublic(session, action);

  let requeryCalls = 0;
  const closed = new ImpoundPaymentService(
    repository, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    async () => {
      requeryCalls++;
      return { status: "confirmed" };
    },
  );

  await assert.rejects(closed.projectPublicPayment(session, action.method),
    { statusCode: 422, reason: "channel_disabled" });
  await assert.rejects(closed.createOrReplayPublic(session, action),
    { statusCode: 422, reason: "channel_disabled" });
  await assert.rejects(closed.readPublicPayment(session),
    { statusCode: 503, reason: "requery_unavailable" });
  await assert.rejects(closed.requeryPublicPayment(session),
    { statusCode: 503, reason: "requery_unavailable" });

  assert.equal(requeryCalls, 0);
  assert.deepEqual(repository.allIntentsForTests().map(intent => [intent.id, intent.status]), [[pending.id, "pending"]]);
  assert.equal(repository.allRefsForTests().length, 1);
  assert.equal(repository.outboxForTests().length, 1);
});
