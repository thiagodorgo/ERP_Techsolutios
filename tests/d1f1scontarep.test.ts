import assert from "node:assert/strict";
import test from "node:test";
import { hasEligiblePayoutDestinations, type PayoutDestinationCandidate } from "../src/modules/payouts/payout-allocation.types.js";

const organization: PayoutDestinationCandidate = { kind: "ORGANIZATION", status: "ACTIVE", paymentAccountRef: "org-ref", accountConfirmed: true };
const platform: PayoutDestinationCandidate = { kind: "PLATFORM", status: "ACTIVE", paymentAccountRef: null, accountConfirmed: false };

test("CA-30: margem zero dispensa plataforma", () => {
  assert.equal(hasEligiblePayoutDestinations([organization], 0n), true);
});

test("CA-30: margem positiva exige plataforma", () => {
  assert.equal(hasEligiblePayoutDestinations([organization], 1n), false);
  assert.equal(hasEligiblePayoutDestinations([organization, platform], 1n), true);
});

test("CA-30: organização é sempre obrigatória", () => {
  assert.equal(hasEligiblePayoutDestinations([], 0n), false);
  assert.equal(hasEligiblePayoutDestinations([platform], 1n), false);
});

for (const candidate of [organization, platform]) {
  const invalidStates = candidate.kind === "ORGANIZATION" ? [
    ["sem estado ativo", { status: "INACTIVE" }],
    ["com referência vazia", { paymentAccountRef: "" }],
    ["com referência branca", { paymentAccountRef: "  " }],
    ["sem confirmação", { accountConfirmed: false }],
  ] as const : [
    ["sem estado ativo", { status: "INACTIVE" }],
    ["com referência vazia", { paymentAccountRef: "" }],
    ["com conta externa", { paymentAccountRef: "platform-ref" }],
    ["com confirmação de conta", { accountConfirmed: true }],
  ] as const;
  for (const [reason, changes] of invalidStates) {
    test(`CA-30: ${candidate.kind} ${reason} é inapta`, () => {
      const invalid = { ...candidate, ...changes };
      const candidates = candidate.kind === "ORGANIZATION" ? [invalid, platform] : [organization, invalid];
      assert.equal(hasEligiblePayoutDestinations(candidates, 1n), false);
    });
  }
}

test("CA-30: outro candidato apto satisfaz o destino", () => {
  assert.equal(hasEligiblePayoutDestinations([{ ...organization, accountConfirmed: false }, organization, platform], 1n), true);
});
