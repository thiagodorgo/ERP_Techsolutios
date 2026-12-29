import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import * as jobs from "../src/modules/subscription-billing/outbox/channel.jobs.js";
import * as handlers from "../src/modules/subscription-billing/subscription-billing.jobs.js";
import { createImpoundSettlementAdapter } from "../src/modules/impound-payments/impound-payment.provider-event.js";
import { BillingHttpClient } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import type { PaymentMethod } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";

import { env } from "../src/config/env.js";
import { runPatioChargeDispatch } from "../src/modules/impound-payments/patio-charge.dispatch.js";
import { InMemoryPatioChargeRepository } from "../src/modules/impound-payments/patio-charge.repository.js";
import * as runtime from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/index.js";
import {
  createDefaultVaultRuntime,
  getMemoryVaultForTests,
  resetVaultRuntimeForTests,
  setVaultKeysForTests,
} from "../src/modules/subscription-billing/vault/vault.factory.js";
import { EnvVaultKeyProvider } from "../src/modules/subscription-billing/vault/vault-keys.js";

const flags = env as { BILLING_PROVIDERS_ENABLED: boolean; CORE_SAAS_PERSISTENCE: string };

test("T-N8-01 Stripe do pátio exige flag, cofre e configuração, separado da assinatura", async (t) => {
  const previous = { BILLING_PROVIDERS_ENABLED: flags.BILLING_PROVIDERS_ENABLED, CORE_SAAS_PERSISTENCE: flags.CORE_SAAS_PERSISTENCE };
  t.after(() => {
    Object.assign(flags, previous);
    resetVaultRuntimeForTests();
  });
  flags.CORE_SAAS_PERSISTENCE = "memory";
  resetVaultRuntimeForTests();
  const keys = () => new EnvVaultKeyProvider({ BILLING_VAULT_KEY: randomBytes(32).toString("base64"), BILLING_VAULT_KEY_VERSION: "1" });
  setVaultKeysForTests(keys());
  const vault = await createDefaultVaultRuntime();
  const { configs } = getMemoryVaultForTests();
  await configs.upsert({ provider: "stripe", kind: "payment", environment: "sandbox", settings: {} }, new Date());
  flags.BILLING_PROVIDERS_ENABLED = true;
  assert.deepEqual(await runtime.enabledPatioPaymentPorts(vault), {});
  configs.setEnabledForTests("stripe", true);
  const ports = await runtime.enabledPatioPaymentPorts(vault);
  assert.deepEqual(Object.keys(ports), ["stripe"]);
  assert.ok(ports.stripe instanceof StripePaymentAdapter);
  await t.test("T-REISSUE-RUNTIME · só consulta e cancela o Checkout Stripe da intenção persistida", async (t) => {
    const intent = { id: "intent_test", provider: "stripe", externalChargeId: "cs_test" };
    let reference = "patio:intent_other";
    const get = t.mock.method(StripePaymentAdapter.prototype, "getCharge", async (id: string) => ({
      status: "pending" as const, raw: { id, externalReference: reference },
    }));
    const cancel = t.mock.method(StripePaymentAdapter.prototype, "cancelCharge", async (id: string) => ({
      status: "cancelled" as const, chargeId: id,
    }));
    assert.equal(await runtime.resolvePatioReissueCancellation({ ...intent, provider: "legacy" }), undefined);
    assert.equal(await runtime.resolvePatioReissueCancellation({ ...intent, externalChargeId: "pi_test" }), undefined);
    const port = await runtime.resolvePatioReissueCancellation(intent);
    assert.ok(port);
    await assert.rejects(port.getCharge("cs_other"));
    assert.equal(get.mock.callCount(), 0);
    await assert.rejects(port.getCharge("cs_test"));
    reference = "patio:intent_test";
    assert.equal((await port.getCharge("cs_test")).status, "pending");
    await assert.rejects(port.cancelCharge("cs_other"));
    assert.equal(cancel.mock.callCount(), 0);
    assert.deepEqual(await port.cancelCharge("cs_test"), { status: "cancelled", chargeId: "cs_test" });
    flags.BILLING_PROVIDERS_ENABLED = false;
    try {
      assert.equal(await runtime.resolvePatioReissueCancellation(intent), undefined);
    } finally {
      flags.BILLING_PROVIDERS_ENABLED = true;
    }
  });
  assert.deepEqual(await runtime.enabledPaymentPorts(vault), {});
  assert.equal((await runtime.createChannelRuntime()).patioDispatch, undefined);
  flags.BILLING_PROVIDERS_ENABLED = false;
  assert.deepEqual(await runtime.enabledPatioPaymentPorts(vault), {});
  flags.BILLING_PROVIDERS_ENABLED = true;
  setVaultKeysForTests(new EnvVaultKeyProvider({}));
  assert.deepEqual(await runtime.enabledPatioPaymentPorts(await createDefaultVaultRuntime()), {});
})

const now = new Date("2026-12-26T12:00:00Z");
const payUrl = "https://checkout.stripe.com/test";
const failure = Object.assign(new Error("dado privado"), { code: "ECONNRESET" });

async function fixture(t: TestContext, method: PaymentMethod = "pix") {
  runtime.resetChannelRuntimeForTests();
  const channel = await runtime.createChannelRuntime();
  const repo = new InMemoryPatioChargeRepository();
  const intentId = randomUUID();
  const tenantId = randomUUID();
  const row = repo.add({
    tenantId, intentId, ledgerId: randomUUID(), provider: "stripe", method,
    amountCents: 10350, dueDate: "2026-12-28", externalReference: "pcl_test",
    payerName: "Pagador de teste", payerDocument: "00000000000",
  }, now);
  const client = new BillingHttpClient({ provider: "stripe", environment: "sandbox", channelEnabled: false, allowLocalHosts: false, nodeEnv: "test" });
  const stripe = new StripePaymentAdapter(client, async () => null);
  const customer = t.mock.method(stripe, "ensureCustomer", async () => ({ customerId: "cus_test" }));
  const charge = t.mock.method(stripe, "createCharge", async () => ({ chargeId: "cs_test", status: "pending" as const, payUrl }));
  const deps = { ...channel, patioDispatch: { repo, ports: { stripe }, now: () => now } };
  return { deps, repo, row, customer, charge, stripe, intentId, tenantId };
}

function dispatchJob(deps: jobs.ChannelDeps) {
  const ticks: string[] = [];
  const handler = handlers.createBillingDispatchOutboxJobHandler({
    enabled: () => true,
    load: async () => ({ deps, jobs }),
    enqueue: async (name) => ticks.push(name),
  });
  return { handler, ticks };
}

test("T-N8-02 job grava o link uma vez mesmo com repetição", async (t) => {
  const { deps, repo, row, customer, charge } = await fixture(t);
  const { handler, ticks } = dispatchJob(deps);
  await handler({}, {} as never);
  await handler({}, {} as never);
  assert.equal(charge.mock.callCount(), 1);
  assert.equal(customer.mock.callCount(), 1);
  assert.equal(repo.get(row.id)?.status, "DONE");
  assert.equal(repo.done[0]?.done.payUrl, payUrl);
  assert.deepEqual(ticks, ["billing.dispatch-outbox", "billing.dispatch-outbox"]);
});

test("T-N8-03 sem Stripe o job preserva PENDING sem claim", async (t) => {
  const { deps, repo, row, customer, charge } = await fixture(t);
  const patioDispatch = { ...deps.patioDispatch, ports: {} };
  const { handler } = dispatchJob({ ...deps, patioDispatch });
  assert.equal((await runPatioChargeDispatch(patioDispatch)).processed, 0);
  await handler({}, {} as never);
  assert.equal(repo.claimedLedgerIds.length, 0);
  assert.deepEqual(repo.get(row.id), row);
  assert.equal(customer.mock.callCount(), 0);
  assert.equal(charge.mock.callCount(), 0);
});

test("G1 despacho de débito Stripe já enfileirado termina sem chamar o provedor", async (t) => {
  const { deps, repo, row, customer, charge } = await fixture(t, "debit_card");
  const result = await runPatioChargeDispatch(deps.patioDispatch);
  assert.equal(result.outcomes.failed, 1);
  assert.equal(repo.get(row.id)?.lastErrorCode, "provider_validation");
  assert.equal(customer.mock.callCount(), 0);
  assert.equal(charge.mock.callCount(), 0);
});

test("T-N8-04 erro da assinatura não impede o pátio", async (t) => {
  const { deps, charge } = await fixture(t);
  t.mock.method(deps.outbox, "claimNext", async () => { throw failure; });
  const result = await handlers.runBillingDispatchRound({ deps, jobs });
  assert.deepEqual(result.subscription, { code: "ECONNRESET" });
  assert.ok(result.patio && "processed" in result.patio);
  assert.equal(result.patio.processed, 1);
  assert.equal(charge.mock.callCount(), 1);
});

test("T-N8-05 erro do pátio não impede a assinatura", async (t) => {
  const { deps, repo } = await fixture(t);
  t.mock.method(repo, "claimNext", async () => { throw failure; });
  const claim = t.mock.method(deps.outbox, "claimNext");
  const result = await handlers.runBillingDispatchRound({ deps, jobs });
  assert.deepEqual(result.patio, { code: "ECONNRESET" });
  assert.ok("processed" in result.subscription);
  assert.equal(result.subscription.processed, 0);
  assert.equal(claim.mock.callCount(), 1);
});

test("T-N8-06 webhook e poll reconsultam só a porta do pátio e mantêm o recibo retomável", async (t) => {
  const { deps, stripe, intentId, tenantId } = await fixture(t);
  const lookup = t.mock.method(stripe, "getCharge", async () => ({ status: "paid" as const, paidCents: 10350, providerFeeCents: 100, raw: {} }));
  const resolveReference = async () => ({ intentId, tenantId });
  const channel = {
    ...deps, resolveImpoundPaymentReference: resolveReference,
    impoundPayments: createImpoundSettlementAdapter({ resolveReference }),
    now: () => new Date(now.getTime() + jobs.POLL_PENDING_STALE_MS + 1),
  };
  const event = { provider: "stripe", externalEventId: "evt_test" };
  await deps.events.insertIfAbsent({
    ...event, bodyDigest: "digest", signatureOk: true, externalResourceId: "cs_test", externalReference: "patio:" + intentId,
  }, now);
  assert.equal(await jobs.runBillingReconcileEvent(channel, event), "pending_reconciliation");
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal((await jobs.runBillingPollPending(channel)).outcomes.pending_reconciliation, 1);
  assert.equal(lookup.mock.callCount(), 2);
  assert.equal((await deps.events.find(event.provider, event.externalEventId))?.status, "received");
  const off = { ...channel, patioDispatch: { ...channel.patioDispatch, ports: {} } };
  assert.equal(await jobs.runBillingReconcileEvent(off, event), "no_op");
  assert.equal(lookup.mock.callCount(), 2);
});

test("T-N8-07 a oitava posse só falha ao vencer, sem nona tentativa", async (t) => {
  const { repo, row } = await fixture(t);
  for (let attempt = 1; attempt <= 8; attempt++) {
    assert.equal((await repo.claimNext(new Date(now.getTime() + attempt * 1000), 1000))?.attempts, attempt);
  }
  assert.equal(await repo.claimNext(new Date(now.getTime() + 8999), 1000), null);
  assert.equal(repo.get(row.id)?.status, "LEASED");
  assert.equal(await repo.claimNext(new Date(now.getTime() + 9000), 1000), null);
  assert.deepEqual(repo.get(row.id), { ...row, status: "FAILED", attempts: 8, leaseUntil: null, lastErrorCode: "lease_expired" });
  assert.equal(repo.claimedLedgerIds.length, 8);
})
