import assert from "node:assert/strict";
import test from "node:test";

import { acceptsVehicleRefundRoute, decideVehicleMarginAdjustment, dispatchVehicleMarginReturn, planVehicleMarginReturn, type VehicleMarginReturnClaim, type VehicleMarginReturnStore } from "../src/modules/impound-payments/vehicle-margin-adjustment.service.js";

const origin = { serviceCents: 101, marginCents: 25 };
const none = {
  appliedMovementIds: new Set<string>(),
  returnedServiceCents: 0,
  returnedMarginCents: 0,
  openDisputeId: null,
};

test("T-10 · devolução parcial acumulada fecha os centavos da margem original", () => {
  const partial = decideVehicleMarginAdjustment(origin, none, {
    kind: "refund", route: "external", movementId: "re_exemplo1", returnedServiceCents: 50,
  });
  assert.equal(partial.kind, "adjust");
  assert.equal(partial.returnedMarginCents, 12);
  const prior = { ...none, returnedServiceCents: 50, returnedMarginCents: 12, appliedMovementIds: new Set(["re_exemplo1"]) };
  assert.deepEqual(decideVehicleMarginAdjustment(origin, prior, {
    kind: "refund", route: "external", movementId: "re_exemplo1", returnedServiceCents: 50,
  }), { kind: "replay" });
  const rest = decideVehicleMarginAdjustment(origin, prior, {
    kind: "refund", route: "external", movementId: "re_exemplo2", returnedServiceCents: 51,
  });
  assert.equal(rest.kind, "adjust");
  assert.equal(rest.returnedMarginCents, 13);
});

test("T-10 · litígio reserva, vitória solta e perda separa a tarifa da empresa", () => {
  assert.deepEqual(decideVehicleMarginAdjustment(origin, none, {
    kind: "dispute_open", disputeId: "dp_exemplo",
  }), { kind: "reserve", disputeId: "dp_exemplo", marginCents: 25 });
  const prior = { ...none, openDisputeId: "dp_exemplo" };
  assert.deepEqual(decideVehicleMarginAdjustment(origin, prior, {
    kind: "dispute_won", disputeId: "dp_exemplo",
  }), { kind: "release", disputeId: "dp_exemplo" });
  assert.deepEqual(decideVehicleMarginAdjustment(origin, prior, {
    kind: "dispute_lost", disputeId: "dp_exemplo", movementId: "txn_exemplo", returnedServiceCents: 101, unrecoverableFeeCents: 18,
  }), {
    kind: "adjust", economicId: "txn_exemplo", returnedServiceCents: 101, returnedMarginCents: 25,
    separateCompanyFeeCents: 18, resolvedDisputeId: "dp_exemplo",
  });
});

test("T-10 · margem já devolvida pelo provedor não abre uma segunda devolução", () => {
  const returned = { economicId: "re_exemplo", marginCents: 50, evidence: "ch_Exemplo" };
  assert.equal(planVehicleMarginReturn({ ...returned, mode: "provider_refund_confirmed", feeAlreadyReturnedCents: 50 }), null);
  assert.deepEqual(planVehicleMarginReturn({ ...returned, mode: "provider_refund_confirmed", feeAlreadyReturnedCents: 47 }),
    { economicId: "re_exemplo", evidence: "ch_Exemplo", amountCents: 3, channel: "separate_fee" });
  assert.deepEqual(planVehicleMarginReturn({ ...returned, mode: "external_confirmed", feeAlreadyReturnedCents: 0 }),
    { economicId: "re_exemplo", evidence: "ch_Exemplo", amountCents: 50, channel: "separate_fee" });
  assert.deepEqual(planVehicleMarginReturn({ ...returned, mode: "provider_refund", feeAlreadyReturnedCents: 0 }),
    { economicId: "re_exemplo", evidence: "ch_Exemplo", amountCents: 50, channel: "provider_refund" });
});

test("T-10 · perda e estorno do mesmo movimento conservam a devolução já registrada", () => {
  const prior = { ...none, openDisputeId: "dp_exemplo", returnedServiceCents: 50,
    returnedMarginCents: 12, appliedMovementIds: new Set(["txn_exemplo"]) };
  assert.deepEqual(decideVehicleMarginAdjustment(origin, prior, {
    kind: "dispute_lost", disputeId: "dp_exemplo", movementId: "txn_exemplo", returnedServiceCents: 50,
    unrecoverableFeeCents: 18,
  }), {
    kind: "adjust", economicId: "txn_exemplo", returnedServiceCents: 0, returnedMarginCents: 0,
    separateCompanyFeeCents: 18, resolvedDisputeId: "dp_exemplo",
  });
  assert.deepEqual(decideVehicleMarginAdjustment(origin, prior, {
    kind: "refund", route: "provider", movementId: "re_excedente", returnedServiceCents: 52,
  }), { kind: "review" });
});

test("T-10 · devolução separada fica OFF e consulta uma tentativa incerta sem enviar de novo", async () => {
  const input = { tenantId: "org", receiptId: "rec", economicId: "re_exemplo" };
  const claim = { ...input, accountId: "acct_Exemplo", environment: "test", channel: "separate_fee",
    amountCents: 50, evidence: "comprovante_exemplo", providerFeeId: "fee_Exemplo" } as const;
  const states: string[] = [];
  const keys: string[] = [];
  const store: VehicleMarginReturnStore = {
    claim: async () => ({ ...claim, action: states.length ? "find" : "create" }),
    async finish(_claim, outcome) { states.push(outcome.state); },
  };
  const provider = {
    async create(request: VehicleMarginReturnClaim & { idempotencyKey: string }) {
      keys.push(request.idempotencyKey);
      throw new Error("tempo esgotado");
    },
    async find(request: VehicleMarginReturnClaim & { idempotencyKey: string }) {
      keys.push(request.idempotencyKey);
      return { id: "fr_Exemplo", accountId: request.accountId, environment: request.environment, feeId: request.providerFeeId,
        economicId: request.economicId, amountCents: request.amountCents, currency: "brl" };
    },
  };
  assert.equal(await dispatchVehicleMarginReturn(store, null, input), "idle");
  assert.deepEqual(keys, []);
  assert.equal(await dispatchVehicleMarginReturn(store, provider, input), "uncertain");
  assert.equal(await dispatchVehicleMarginReturn(store, provider, input), "sent");
  assert.deepEqual(states, ["uncertain", "sent"]);
  assert.deepEqual(keys, ["vehicle-margin:rec:re_exemplo", "vehicle-margin:rec:re_exemplo"]);
});

test("T-10 · a base parcialmente aplicada conserva a proporção congelada na guia", () => {
  const applied = { serviceCents: 2, marginCents: 1 };
  const frozen = { serviceCents: 3, marginCents: 1 };
  const partial = decideVehicleMarginAdjustment(applied, none, {
    kind: "refund", route: "provider", movementId: "re_primeiro", returnedServiceCents: 1,
  }, frozen);
  assert.equal(partial.kind, "adjust");
  assert.equal(partial.returnedMarginCents, 0);
});

test("T-10 · boleto exige devolução externa comprovada", () => {
  const request = { kind: "refund", movementId: "re_exemplo", returnedServiceCents: 100 } as const;
  assert.equal(acceptsVehicleRefundRoute("boleto", { ...request, route: "provider" }), false);
  assert.equal(acceptsVehicleRefundRoute("boleto", { ...request, route: "external" }), false);
  assert.equal(acceptsVehicleRefundRoute("boleto", { ...request, route: "external", externalProof: "comprovante",
    feeReturn: { evidence: "comprovante", feeAlreadyReturnedCents: 0 } }), true);
  assert.equal(acceptsVehicleRefundRoute("pix", { ...request, route: "external", externalProof: "comprovante",
    feeReturn: { evidence: "comprovante", feeAlreadyReturnedCents: 0 } }), true);
});
