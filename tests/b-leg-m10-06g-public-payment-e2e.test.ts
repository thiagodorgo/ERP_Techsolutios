// B-LEG-M10-06g · T-06G-01 — ensaio integrado da jornada pública de pagamento com CARTÃO À VISTA
// (D-DONO-3012-CARTAO-A-VISTA): projeção → intenção → handoff → checkout (Stripe dublado e desligado)
// → webhook por conexão → consumidor financeiro (recibo global do vínculo persistido) → reconciliação
// (reconsulta → baixa única → distribuição) → retorno no portal com o recibo da baixa. Jornada e
// recibos correlacionados: o recibo carrega patio:<intenção> e o recurso persistido; a baixa aplica
// exatamente o devido do serviço; a leitura pública final mostra settled com pago/quando.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createOwnerPortalRouter } from "../src/modules/owner-portal/owner-portal.routes.js";
import { InMemoryPortalAccessLogRepository, signOwnerSession } from "../src/modules/portal-shared/index.js";
import { localDateStr } from "../src/utils/local-calendar.js";
import { createMemorySettlementUnitRunner } from "../src/modules/charging/charge.repository.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { ImpoundPaymentService } from "../src/modules/impound-payments/impound-payment.service.js";
import type { ImpoundLedgerInputsPort } from "../src/modules/impound-payments/impound-payment.types.js";
import { createProviderWebhookFinancialConsumer } from "../src/modules/provider-connections/provider-webhook.financial.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { composePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import type { PaymentProviderPort } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import type { ProviderTariff } from "../src/modules/subscription-billing/providers/provider-tariff.repository.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { reconcileWebhookEvent } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";
import type { Prisma } from "@prisma/client";

const now = new Date("2027-02-13T15:00:00Z");
const paidAt = new Date("2027-02-13T14:59:00Z");

test("T-06G-01 · jornada pública de cartão à vista com baixa única e recibos correlacionados", async (t) => {
  // ——— Mundo financeiro em memória (mesmo desenho do ensaio de reconsulta M03-06c) ———
  const tenantId = randomUUID();
  const connectionId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const charges = getMemoryChargeRepositoryForTests();
  const yards = getMemoryYardRepositoryForTests();
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta", kind: "cash", currency: "BRL", openingBalance: 0, status: "active",
  });
  const yard = await yards.createYard({
    tenantId, name: "Pátio", address: "Rua", branchId: randomUUID(), timezone: "America/Sao_Paulo",
  });
  await yards.updateYard({ tenantId, yardId: yard.id, financialAccountId: account.id });
  const process = await impound.openFromRemovalAtomic({
    tenantId, yardId: yard.id, serviceOrderId: randomUUID(), profileId: randomUUID(),
    ownerName: "Pessoa proprietaria", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintetico", vehicleColor: "Prata", originAuthority: "Autoridade", unidentifiedReason: "Vistoria pendente", completedAt: paidAt, actorId: randomUUID(),
  });
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY" });
  await charges.createManualCharge({
    tenantId, actorId: randomUUID(), processId: process.id, kind: "ADDITIONAL", quantity: "1.00",
    totalAmount: "100.00", unitAmount: "100.00", currency: "BRL", occurredAt: paidAt,
  });

  const payer = { id: randomUUID(), name: "Pagador de teste", document: "11144477735" };
  const intents = new InMemoryImpoundPaymentRepository({
    async processState(tenant, processId) {
      const row = await impound.findProcessById(tenant, processId);
      // A jornada pública exige o processo em liberação; a linha do pátio segue ACTIVE_CUSTODY
      // para o liquidante (mesmo desenho das fixtures de M03-06c/M03-07).
      return row && { processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD", yardId: row.yardId };
    },
    async settleableDue() { return { dueCents: 10_000, overAccruedUnreconciled: false, currency: "BRL" }; },
    async findYardAccount() { return { status: "active", isActive: true, currency: "BRL" }; },
    async findPublicPayer() { return payer; },
  });
  // Fonte das três quantias: cartão À VISTA (doméstico, 1 parcela) com tarifa de R$ 4,99 — valor do servidor.
  const ledgerInputs: ImpoundLedgerInputsPort = {
    async resolve(input) {
      return { ok: true, value: {
        yardId: yard.id, serviceDueCents: input.serviceDueCents, platformMarginPercentage: "2.5",
        yardAmountCents: input.serviceDueCents, managerAmountCents: 0,
        yardRecipientRef: "yard:server", managerRecipientRef: "manager:server", platformRecipientRef: "PLATFORM_MARGIN",
        tariff: {
          id: randomUUID(), provider: "stripe", currency: "BRL",
          paymentMethod: input.method as ProviderTariff["paymentMethod"],
          cardRegion: input.method === "credit_card" ? "domestic" : "not_applicable",
          installmentCount: input.method === "credit_card" ? 1 : 0,
          fixedFeeCents: 499, percentageRateMicros: 0,
          calculationRule: "gross_up_minimum_net_v1", effectiveFrom: now, createdBy: null, createdAt: now,
        },
        chargeBusinessAt: input.at,
      } };
    },
  };
  const service = new ImpoundPaymentService(intents, {
    resolve: async () => ({ ok: true, provider: "stripe", methods: ["pix", "credit_card"],
      account: { scope: "organization", connectionId, ownerTenantId: tenantId } }),
  }, { isEnabled: async () => true }, () => now,
  { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
  { get: async () => ({}) }, ledgerInputs);

  // ——— Portal público real (HTTP, 127.0.0.1) com provedor externo desligado ———
  const secret = "sessao-sintetica-de-teste";
  const clock = { now: now.getTime() };
  const app = express();
  app.use(express.json());
  app.use("/portal/v1/owner", createOwnerPortalRouter(async () => { throw new Error("Serviço não financeiro chamado"); }, {
    tenantId, sessionSecret: secret, logSecret: "auditoria-sintetica-de-teste", supportsPublicPix: true,
    resolvePayments: async () => ({
      projectPublicPayment: service.projectPublicPayment.bind(service),
      readPublicPayment: service.readPublicPayment.bind(service),
      createOrReplayPublicView: service.createOrReplayPublicView.bind(service),
      readPublicCheckout: service.readPublicCheckout.bind(service),
    }),
    resolveAudit: async () => new InMemoryPortalAccessLogRepository(),
    resolveCharges: async () => ({
      getPublicItemizedSummary: async () => ({ currency: "BRL", totalDueCents: 10_000, capReached: false,
        items: [{ kind: "REMOVAL", subtotalCents: 10_000, count: 1 }] }),
    }),
    now: () => clock.now,
  }));
  const rawFetch = globalThis.fetch;
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { globalThis.fetch = rawFetch; server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())); });
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = await signOwnerSession({ processId: process.id }, { secret });
  globalThis.fetch = () => { throw new Error("Um provedor externo foi chamado no teste"); };
  const request = (path: string, options?: RequestInit) => rawFetch(`${origin}/portal/v1/owner${path}`, {
    ...options,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...options?.headers },
    redirect: "manual",
  });

  // 1) Projeção: o cartão à vista aparece com o total do servidor (devido + tarifa; margem fora da cobrança).
  const asOf = localDateStr(now, "America/Sao_Paulo");
  const projectionResponse = await request(`/payment-projection?asOf=${asOf}`);
  const projection = await projectionResponse.json();
  assert.equal(projectionResponse.status, 200, JSON.stringify(projection));
  assert.ok(projection.data.methods.credit_card, "o cartão à vista é oferecido");
  assert.equal(projection.data.methods.credit_card.totalPayableLabel, "R$ 104,99");
  assert.equal(projection.data.methods.credit_card.providerFeeLabel, "R$ 4,99");

  // 2) Intenção de cartão criada pela rota pública (corpo não manda valor/tenant).
  const created = await request("/payment-intent", {
    method: "POST", body: JSON.stringify({ method: "credit_card", client_action_id: randomUUID() }),
  });
  assert.equal(created.status, 200);
  const view = await created.json();
  assert.equal(view.data.status, "pending");
  assert.equal(view.data.totalPayableLabel, "R$ 104,99");
  assert.equal(view.data.checkoutAvailable, false);
  const intent = intents.allIntentsForTests().at(-1)!;
  assert.equal(intent.methods.length, 1);
  assert.equal(intent.methods[0], "credit_card");
  assert.equal(intent.publicPrincipalId, payer.id);

  // 3) Checkout Stripe DUBLADO (provedor desligado): a sessão emitida alimenta payUrl e o recurso persistido.
  const sessionId = `cs_e2e${randomUUID().replaceAll("-", "")}`;
  const payUrl = `https://checkout.stripe.com/c/pay/e2e-${randomUUID().slice(0, 8)}`;
  intents.seedIntentForTests({ ...intent, payUrl, externalChargeId: sessionId });
  assert.equal((await (await request("/payment-intent")).json()).data.checkoutAvailable, true);

  // 4) Handoff + resgate da passagem individual → 303 para o checkout (sem URL na projeção pública).
  const handoff = await request("/payment-intent/checkout-handoff", { method: "POST", body: "{}" });
  assert.equal(handoff.status, 204);
  const passage = handoff.headers.get("x-owner-checkout-passage");
  assert.ok(passage);
  const cookie = (handoff.headers.get("set-cookie") ?? "").split("; ")[0];
  const redeem = await request("/payment-intent/checkout", {
    method: "POST", headers: { authorization: "", "content-type": "application/x-www-form-urlencoded", cookie },
    body: new URLSearchParams({ passage, session: token }),
  });
  assert.equal(redeem.status, 303);
  assert.equal(redeem.headers.get("location"), payUrl);
  assert.equal(redeem.headers.get("referrer-policy"), "no-referrer");

  // 5) Webhook por conexão → consumidor financeiro real: o recibo global nasce do vínculo persistido.
  const events = new InMemoryWebhookEventRepository();
  const enqueued: { provider: string; externalEventId: string }[] = [];
  const consumer = createProviderWebhookFinancialConsumer({
    enqueueReconcile: async (input) => { enqueued.push(input); },
    now: () => now,
  });
  const eventId = "evt_e2eCaptura";
  const receipts: unknown[] = [];
  const fakeTx = {
    impoundPaymentIntent: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const row = intents.allIntentsForTests().find((candidate) => candidate.id === where.id &&
          candidate.tenantId === where.tenant_id && candidate.provider === where.provider &&
          (candidate.account.scope === "organization" ? candidate.account.connectionId : undefined) === where.payment_connection_id);
        return row && { id: row.id, external_charge_id: row.externalChargeId ?? null };
      },
    },
    impoundPaymentRef: {
      findUnique: async ({ where }: { where: { intent_id: string } }) => {
        const row = intents.allRefsForTests().find((candidate) => candidate.intentId === where.intent_id);
        return row && { tenant_id: row.tenantId, provider: row.provider,
          payment_connection_id: row.account.scope === "organization" ? row.account.connectionId : undefined,
          external_charge_id: row.externalChargeId ?? null };
      },
    },
    billingWebhookEvent: {
      createMany: async (input: { data: Record<string, unknown>[]; skipDuplicates?: boolean }) => {
        const row = input.data[0]!;
        receipts.push(row);
        const { created } = await events.insertIfAbsent({
          provider: String(row.provider), externalEventId: String(row.external_event_id),
          externalReference: row.external_reference == null ? null : String(row.external_reference),
          externalResourceId: row.external_resource_id == null ? null : String(row.external_resource_id),
          bodyDigest: String(row.body_digest), provenance: "webhook", signatureOk: Boolean(row.signature_ok),
        }, row.received_at as Date);
        return { count: created ? 1 : 0 };
      },
    },
  } as unknown as Prisma.TransactionClient;
  await consumer.deliver({ tenantId, connectionId, intentId: intent.id, providerEventId: eventId }, fakeTx);
  // Replay do mesmo aviso: nenhum segundo efeito.
  await consumer.deliver({ tenantId, connectionId, intentId: intent.id, providerEventId: eventId }, fakeTx);
  assert.equal(receipts.length, 2, "o envelope tenta, o recibo global deduplica");
  assert.deepEqual(enqueued, [{ provider: "stripe", externalEventId: eventId }]);
  const receipt = await events.find("stripe", eventId);
  assert.ok(receipt);
  assert.equal(receipt.externalReference, `patio:${intent.id}`); // jornada ↔ recibo
  assert.equal(receipt.externalResourceId, sessionId);            // vínculo persistido, nunca o corpo
  assert.equal(receipt.status, "received");

  // 6) Reconciliação (trabalhador real): reconsulta dublada → baixa única → distribuição.
  const providerIntentId = "pi_e2ePatio";
  const providerChargeId = `ch_${randomUUID().replaceAll("-", "")}`;
  const ledgerLine = intents.outboxForTests().at(-1)!;
  const charge = {
    status: "paid" as const, paidCents: 10_499, paidAt: paidAt.toISOString(),
    raw: {
      id: sessionId, externalReference: `patio:${intent.id}`, providerIntentId, providerChargeId,
      providerSessionId: sessionId, method: "card", ledgerReference: ledgerLine.ledgers[0]!.externalReference,
      adjustmentPending: false,
    },
  };
  const port = {
    async getCharge(resource: string) {
      assert.equal(resource, sessionId);
      return charge;
    },
  } satisfies Pick<PaymentProviderPort, "getCharge">;
  const runner = createMemorySettlementUnitRunner(charges, impound,
    async () => ({ examined: false, accrued: 0, errors: 0 }), undefined, yards, undefined, undefined, intents);
  const resolveReference = intents.resolveImpoundPaymentReference.bind(intents);
  const statements = new InMemoryStatementRepository(() => now);
  const statementService = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const reconcileDeps = {
    events, refs: new InMemoryStatementRefRepository(), ports: {},
    patioPorts: { stripe: port as unknown as PaymentProviderPort },
    settlement: new StatementSettlementService(statements, statementService),
    resolveImpoundPaymentReference: resolveReference,
    impoundPayments: composePatioSettlement({
      runner, resolveReference, findIntent: intents.findById.bind(intents), now: () => now,
      projectConfirmedStripe05bFee: async () => {}, payoutAllocation: "outside_provider",
    }),
  };
  assert.equal(await reconcileWebhookEvent(reconcileDeps, { provider: "stripe", externalEventId: eventId }), "settled");

  // Baixa única: uma intenção liquidada, um ato de liquidação, nenhuma duplicação em novo reconcile.
  const settled = await intents.findById(tenantId, intent.id);
  assert.equal(settled?.status, "settled");
  assert.equal(settled?.appliedCents, 10_000); // o pátio recebe o devido inteiro
  assert.equal((await runner.listSettlementsByProcess(tenantId, process.id)).length, 1);
  assert.equal((await events.find("stripe", eventId))?.status, "processed");
  assert.equal(await reconcileWebhookEvent(reconcileDeps, { provider: "stripe", externalEventId: eventId }), "no_op");

  // 7) Retorno/recibo da baixa no portal: settled com o pago, o quando e as três quantias correlatas.
  const after = await (await request("/payment-intent")).json();
  assert.equal(after.data.status, "settled");
  assert.equal(after.data.paidAmountLabel, "R$ 104,99");
  assert.equal(after.data.yardAmountLabel, "R$ 100,00");
  assert.equal(after.data.providerFeeLabel, "R$ 4,99");
  assert.equal("payUrl" in after.data, false);
});
