import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { M03_POWER_PERMISSIONS, M03_SCREEN_PERMISSIONS } from "../src/modules/charging/m03-access.contract.js";
import { createMemorySettlementUnitRunner } from "../src/modules/charging/charge.repository.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import type { SettlementUnitRunner } from "../src/modules/charging/charge.types.js";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundPaymentLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { PrismaOnlinePaymentStore } from "../src/modules/impound-payments/impound-payment.online-store.prisma.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { createImpoundPaymentRouter } from "../src/modules/impound-payments/impound-payment.routes.js";
import { ImpoundPaymentService } from "../src/modules/impound-payments/impound-payment.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { composePatioRequery, composePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import type { PaymentProviderPort, PatioPaymentObservation } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { InMemoryProviderReconciliationRepository } from "../src/modules/subscription-billing/providers/provider-reconciliation.repository.js";
import { ProviderReconciliationService } from "../src/modules/subscription-billing/providers/provider-reconciliation.service.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { reconcileWebhookEvent } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";

const paidAt = new Date("2027-02-13T15:00:00Z");
const now = new Date("2027-02-14T15:00:00Z");
const permissions = [M03_POWER_PERMISSIONS.requeryPayment, M03_SCREEN_PERMISSIONS.onlinePayment];

async function world(publicPrincipalId?: string) {
  const tenantId = randomUUID();
  const userId = randomUUID();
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
  const open = (yardId: string) => impound.openFromRemovalAtomic({
    tenantId, yardId, serviceOrderId: randomUUID(), profileId: randomUUID(),
    originAuthority: "Autoridade", unidentifiedReason: "Vistoria pendente", completedAt: paidAt, actorId: userId,
  });
  const process = await open(yard.id);
  const otherYard = await open(randomUUID());
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY" });
  await charges.createManualCharge({
    tenantId, actorId: userId, processId: process.id, kind: "ADDITIONAL", quantity: "1.00",
    totalAmount: "10.00", unitAmount: "10.00", currency: "BRL", occurredAt: paidAt,
  });
  const intents = new InMemoryImpoundPaymentRepository({
    async processState(tenant, processId) {
      const row = await impound.findProcessById(tenant, processId);
      return row && { processStatus: row.status, yardId: row.yardId };
    },
    async settleableDue() { return { dueCents: 1000, overAccruedUnreconciled: false, currency: "BRL" }; },
    async findYardAccount() { return undefined; },
    async findPublicPayer() {
      return publicPrincipalId ? { id: publicPrincipalId, name: "Pagador", document: "11144477735" } : undefined;
    },
  });
  const connection = { scope: "organization", connectionId: randomUUID() } as const;
  const resourceId = "pi_patio";
  const intent = await intents.withProcessLock(tenantId, process.id, async scope => {
    const created = await scope.insertIntent({
      tenantId, processId: process.id, amountCents: 1100, currency: "BRL", methods: ["pix"], payerName: "Pagador",
      payerDocument: "00000000000", provider: "stripe", account: connection,
      ...(publicPrincipalId ? { publicPrincipalId, clientActionId: "pay" } : { actorId: userId }),
      occurredAt: paidAt, expiresAt: now,
    });
    await scope.insertRef({ intentId: created.id, tenantId, provider: "stripe", account: connection, watch: "open", externalChargeId: resourceId });
    const ledger = {
      id: randomUUID(), tenantId, yardId: yard.id, intentId: created.id, operation: "charge:pix", provider: "stripe",
      externalReference: "pcl_" + created.id, currency: "BRL", amountCents: 1100, serviceDueCents: 1000,
      providerFeeCents: 100, platformMarginCents: 0,
    } as ImpoundPaymentLedgerSnapshot;
    await scope.enqueue({ tenantId, intentId: created.id, kind: "patio_charge_create", reference: "patio:" + created.id, ledgers: [ledger] });
    return created;
  });
  assert.ok(intent);
  const runner = createMemorySettlementUnitRunner(charges, impound,
    async () => ({ examined: false, accrued: 0, errors: 0 }), undefined, yards, undefined, undefined, intents);
  return { tenantId, userId, impound, process, otherYard, yard, intents, intent, runner, resourceId };
}

test("T-09 / T-2 · POST usa a baixa real e o worker reaplica o mesmo evt_ sem novo efeito", async () => {
  const w = await world();
  const event = {
    eventId: "evt_captura", kind: "payment_intent.succeeded", occurredAt: paidAt.toISOString(),
    externalReference: "patio:" + w.intent.id, chargeId: w.resourceId,
    providerIntentId: w.resourceId, providerChargeId: "ch_patio",
  };
  const charge = {
    status: "paid" as const, paidCents: 1100, paidAt: event.occurredAt, raw: {
      id: event.chargeId, externalReference: event.externalReference, providerIntentId: event.providerIntentId,
      providerChargeId: event.providerChargeId, method: "pix", ledgerReference: "pcl_" + w.intent.id, adjustmentPending: false,
    },
  };
  let lookups = 0;
  let proved = true;
  const port = {
    async listPatioEvents() { lookups++; return { events: [event] }; },
    async observePatioPayment(target, id): Promise<PatioPaymentObservation> {
      assert.deepEqual(target, { resourceId: w.resourceId, externalReference: event.externalReference });
      assert.equal(id, event.eventId);
      return proved ? { status: "confirmed", event, charge } : { status: "pending" };
    },
    async getCharge() { return charge; },
  } satisfies Pick<PaymentProviderPort, "listPatioEvents" | "observePatioPayment" | "getCharge">;
  const events = new InMemoryWebhookEventRepository();
  const statements = new InMemoryStatementRepository(() => now);
  const statementService = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const resolveReference = w.intents.resolveImpoundPaymentReference.bind(w.intents);
  const settlementDeps = {
    runner: w.runner, resolveReference, findIntent: w.intents.findById.bind(w.intents), now: () => now,
  };
  const deps = {
    events, refs: new InMemoryStatementRefRepository(), ports: {}, patioPorts: { stripe: port as PaymentProviderPort },
    settlement: new StatementSettlementService(statements, statementService), resolveImpoundPaymentReference: resolveReference,
  };
  const scopeReader = { listByUserForTenant: async () => [{ scope_type: "YARD" as const, yard_id: w.yard.id }] };
  const processes = new ImpoundService(w.impound, undefined, scopeReader);
  let portEnabled = false;
  const requery = composePatioRequery({
    ...deps, ...settlementDeps, resolvePort: async () => portEnabled ? port as PaymentProviderPort : undefined,
  });
  const service = new ImpoundPaymentService(
    w.intents, undefined, undefined, () => now, scopeReader, processes, undefined, w.runner, requery,
  );
  let granted: readonly Permission[] = permissions;
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createImpoundPaymentRouter(async () => service,
    async () => ({ source: "persistent_rbac", roles: ["manager"], permissions: granted })));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const call = async (processId = w.process.id, tenantId = w.tenantId, body?: object) => {
      const token = await signAccessToken({ tenant_id: tenantId, user_id: w.userId, email: "user@example.invalid", roles: ["manager"] });
      const response = await fetch(base + "/api/v1/impound-processes/" + processId + "/online-payment/requery", {
        method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: response.headers.get("content-type")?.includes("json") ? await response.json() : await response.text() };
    };
    assert.equal((await call()).status, 503);
    for (const permission of permissions) {
      granted = [permission];
      assert.equal((await call()).status, 403);
    }
    granted = permissions;
    portEnabled = true;
    const missing = await call(randomUUID());
    assert.equal(missing.status, 404);
    assert.deepEqual(await call(w.otherYard.id), missing);
    assert.deepEqual(await call(w.process.id, randomUUID()), missing);
    assert.equal((await call(w.process.id, w.tenantId, { intentId: w.intent.id })).status, 400);
    assert.equal(lookups, 0);

    const acts = () => w.runner.listSettlementsByProcess(w.tenantId, w.process.id);
    const entries = () => getMemoryFinancialEntryRepositoryForTests().findByCompetencia(w.tenantId, "2027-02");
    proved = false;
    assert.deepEqual(await call(), { status: 200, body: { data: { status: "pending_reconciliation" } } });
    assert.equal((await acts()).length, 0);
    assert.equal(await events.find("stripe", event.eventId), undefined);

    proved = true;
    assert.deepEqual(await call(), { status: 200, body: { data: { status: "confirmed" } } });
    const after = { acts: await acts(), entries: await entries(), intent: await w.intents.findById(w.tenantId, w.intent.id) };
    assert.equal(after.acts.length, 1);
    assert.equal(after.entries.length, 1);
    assert.equal(after.intent?.appliedCents, 1000);
    assert.equal((await events.find("stripe", event.eventId))?.provenance, "stripe_api");
    assert.equal(await reconcileWebhookEvent({ ...deps, impoundPayments: composePatioSettlement(settlementDeps) },
      { provider: "stripe", externalEventId: event.eventId }), "no_op");
    assert.deepEqual({ acts: await acts(), entries: await entries(), intent: await w.intents.findById(w.tenantId, w.intent.id) }, after);
    assert.equal((await events.listByProvider("stripe")).length, 1);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("CA-X1 / CA-4: authenticated public process reuses the provider applicator and authors the settlement", async () => {
  const publicPrincipalId = randomUUID();
  const w = await world(publicPrincipalId);
  const ref = "patio:" + w.intent.id;
  const event = {
    eventId: "evt_public_capture", kind: "payment_intent.succeeded", occurredAt: paidAt.toISOString(),
    externalReference: ref, chargeId: w.resourceId, providerIntentId: w.resourceId, providerChargeId: "ch_public",
  };
  const charge = {
    status: "paid" as const, paidCents: 1100, paidAt: event.occurredAt,
    raw: { id: event.chargeId, externalReference: ref, providerIntentId: w.resourceId,
      providerChargeId: "ch_public", method: "pix", ledgerReference: "pcl_" + w.intent.id, adjustmentPending: false },
  };
  const port = {
    async listPatioEvents() { return { events: [event] }; },
    async observePatioPayment(): Promise<PatioPaymentObservation> { return { status: "confirmed", event, charge }; },
    async getCharge() { return charge; },
  };
  const statements = new InMemoryStatementRepository(() => now);
  const statementService = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const events = new InMemoryWebhookEventRepository();
  const projectedPrincipals: Array<string | undefined> = [];
  const auditWrites: Prisma.AuditLogCreateArgs["data"][] = [];
  const auditStore = new PrismaOnlinePaymentStore({
    auditLog: { async create({ data }: Prisma.AuditLogCreateArgs) { auditWrites.push(data); } },
  } as unknown as Prisma.TransactionClient, w.tenantId);
  const runner: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => w.runner.run(tenantId, unit => work({
      ...unit,
      onlinePayments: {
        ...unit.onlinePayments,
        async appendTrail(trail) {
          await unit.onlinePayments.appendTrail(trail);
          await auditStore.appendTrail(trail);
        },
      },
    })),
  };
  const reconciliations = new InMemoryProviderReconciliationRepository();
  const feeService = new ProviderReconciliationService(reconciliations, () => now);
  const requery = composePatioRequery({
    events, refs: new InMemoryStatementRefRepository(),
    settlement: new StatementSettlementService(statements, statementService),
    runner, resolveReference: w.intents.resolveImpoundPaymentReference.bind(w.intents),
    findIntent: w.intents.findById.bind(w.intents), now: () => now,
    resolvePort: async () => port as unknown as PaymentProviderPort,
    async projectConfirmedStripe05bFee(confirmed) {
      projectedPrincipals.push(confirmed.publicPrincipalId);
      if (projectedPrincipals.length === 1) throw new Error("Reprojection necessary");
      await feeService.projectFee(confirmed);
    },
  });
  const service = new ImpoundPaymentService(w.intents, undefined, { isEnabled: async () => true },
    () => now, undefined, undefined, undefined, w.runner, requery);
  const session = { tenantId: w.tenantId, processId: w.process.id };
  assert.deepEqual(await service.requeryPublicPayment(session), { status: "confirmed" });
  assert.deepEqual(await service.requeryPublicPayment(session), { status: "confirmed" });
  assert.deepEqual(projectedPrincipals, [publicPrincipalId, publicPrincipalId]);
  const [settlement, ...duplicates] = await w.runner.listSettlementsByProcess(w.tenantId, w.process.id);
  assert.equal(duplicates.length, 0);
  assert.ok(settlement);
  const stored = await w.runner.findSettlementById(w.tenantId, settlement.id);
  assert.equal(stored?.publicPrincipalId, publicPrincipalId);
  assert.equal(stored?.actorUserId, undefined);
  assert.deepEqual(auditWrites, [{
    tenant_id: w.tenantId, actor_user_id: null, action: "impound_payment.applied",
    entity: "impound_payment_intent", entity_id: w.intent.id,
    metadata: {
      origin: "owner_portal", publicPrincipalId, providerChargeId: event.providerChargeId,
      providerPaidAt: event.occurredAt, appliedCents: 1000, heldCents: 0, reason: null,
    },
  }]);
  const [fee, ...extraFees] = await reconciliations.list({ tenantId: w.tenantId });
  assert.equal(extraFees.length, 0);
  assert.ok(fee?.feeBasis);
  assert.equal(fee.feeBasis.settlementId, settlement.id);
  assert.equal(fee.feeBasis.providerChargeId, event.providerChargeId);
  assert.equal(fee.feeBasis.publicPrincipalId, publicPrincipalId);
  assert.equal((await w.intents.findById(w.tenantId, w.intent.id))?.appliedCents, 1000);
  assert.equal((await events.listByProvider("stripe")).length, 1);
});
