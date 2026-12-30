import assert from "node:assert/strict";
import test from "node:test";

import {
  dispatchVehicleDirectCharge,
  prepareVehicleDirectAttempt,
  type VehicleDirectChargeProvider,
  type VehicleDirectDispatchOutcome,
  type VehicleDirectDispatchStore,
} from "../src/modules/impound-payments/vehicle-direct-charge.service.js";
import type { VehicleConnectMethod } from "../src/modules/impound-payments/vehicle-connect.service.js";

const scope = { tenantId: "empresa", environment: "test" } as const;
const now = new Date("2027-01-01T12:00:00Z");
const expiresAt = new Date("2027-01-01T13:00:00Z");
const methods = ["pix", "boleto", "credit", "debit"] as const;
const settings = {
  ...scope,
  guide: { intentId: "guia", yardId: "patio", serviceCents: 10000, expiresAt, issuedAt: now },
  binding: {
    ...scope, version: 5, accountId: "acct_Exemplo", status: "confirmed", enabled: true,
    credentialVersion: "revisao", capableMethods: methods, enabledMethods: methods,
  },
  quote: {
    id: "cotacao", amountCents: 10350, feeCents: 100, currency: "BRL",
    expiresAt, processingPaidBy: "connected_account",
  },
  rate: { id: "taxa", version: 6, percent: "2.500000" },
  release: { credentialVersion: "revisao", homologatedMethods: methods },
  version: 1,
  now,
} as const;

function harness(method: VehicleConnectMethod) {
  const attempt = prepareVehicleDirectAttempt({ ...settings, method });
  let state: VehicleDirectDispatchOutcome["state"] | "ready" | "dispatching" = "ready";
  const store: VehicleDirectDispatchStore = {
    async claim() {
      if (state === "ready") {
        state = "dispatching";
        return { action: "create", attempt };
      }
      if (state === "dispatching" || state === "uncertain") return { action: "find", attempt };
      return null;
    },
    async finish(_attempt, outcome) { state = outcome.state; },
  };
  return { attempt, store };
}

const confirmed = {
  status: "found", providerIntentId: "pi_Exemplo", accountId: settings.binding.accountId,
  currency: "brl", amountCents: 10350, applicationFeeCents: 250,
} as const;

test("T-8 · quatro meios cobram 10350 uma vez na conta da empresa, com margem 250", async () => {
  for (const method of methods) {
    const { attempt, store } = harness(method);
    const requests: Parameters<VehicleDirectChargeProvider["create"]>[0][] = [];
    const port: VehicleDirectChargeProvider = {
      async create(request) {
        requests.push(request);
        return { ...confirmed, attemptId: attempt.id };
      },
      async find() { throw new Error("consulta inesperada"); },
    };
    assert.equal(await dispatchVehicleDirectCharge(store, port, scope, attempt.id, now, settings.release), "sent");
    assert.equal(await dispatchVehicleDirectCharge(store, port, scope, attempt.id, now, settings.release), "idle");
    assert.deepEqual(requests, [{
          options: { stripeAccount: "acct_Exemplo", idempotencyKey: attempt.id },
          environment: "test",
          method,
          params: {
            currency: "brl", amount: 10350, application_fee_amount: 250,
            payment_method_types: [method === "credit" || method === "debit" ? "card" : method],
            metadata: { vehicle_attempt_id: attempt.id },
          },
    }]);
  }
});

test("T-8 · tempo esgotado só permite consulta na conta original, inclusive depois do vencimento", async () => {
  const { attempt, store } = harness("boleto");
  let creates = 0;
  let finds = 0;
  const port: VehicleDirectChargeProvider = {
    async create() {
      creates++;
      throw new Error("tempo esgotado");
    },
    async find(request) {
      finds++;
      assert.deepEqual(request, { stripeAccount: "acct_Exemplo", environment: "test", attemptId: attempt.id });
      return finds === 1 ? { status: "not_found" } : { ...confirmed, attemptId: attempt.id };
    },
  };
  assert.equal(await dispatchVehicleDirectCharge(store, port, scope, attempt.id, now, settings.release), "uncertain");
  const afterExpiry = new Date("2027-01-03T14:00:00Z");
  assert.equal(await dispatchVehicleDirectCharge(store, port, scope, attempt.id, afterExpiry, null), "uncertain");
  assert.equal(await dispatchVehicleDirectCharge(store, port, scope, attempt.id, afterExpiry, null), "sent");
  assert.deepEqual([creates, finds], [1, 2]);
});

test("T-8 · cotação divergente e canal OFF recusam antes da escrita", () => {
  assert.throws(() => prepareVehicleDirectAttempt({ ...settings, method: "pix", release: null }), { code: "dispatch_off" });
  assert.throws(
    () => prepareVehicleDirectAttempt({ ...settings, method: "pix", quote: { ...settings.quote, amountCents: 10250 } }),
    { code: "quote_invalid" },
  );
});

test("T-8 · outra referência de tentativa fica em divergência mesmo com conta e centavos iguais", async () => {
  const { attempt, store } = harness("pix");
  const port: VehicleDirectChargeProvider = {
    async create() { return { ...confirmed, attemptId: "outra-tentativa" }; },
    async find() { return { status: "not_found" }; },
  };
  assert.equal(await dispatchVehicleDirectCharge(store, port, scope, attempt.id, now, settings.release), "divergent");
});
