import assert from "node:assert/strict";
import test from "node:test";
import { decidePayoutHoldLegacyGate } from "../src/modules/payouts/payout-hold.service.js";
import type {
  LegacyChargePosition,
  PayoutObligationReceipt,
} from "../src/modules/payouts/payout-obligation.types.js";

// Mesmas estruturas de F1 (tests/leg-m05-03-settlement.test.ts): fixture sintético em
// memória, sem extrato real, sem banco. A porta é pura: recebe o fato persistido e a
// posição resolvida pelo escritor e devolve a decisão tipada.
const obligation = {
  tenantId: "tenant-fixture",
  yardId: "yard-fixture",
  obligationKey: "tenant-fixture:acervo:titulo-42:parcela-1",
};
const facts = {
  currency: "BRL",
  accumulatedCents: 10_000,
  state: "PAID",
  confirmedAt: "2026-12-28T12:00:00Z",
} as const;
const legacyCredit = {
  recipientRef: "old-partner",
  creditRef: "old-credit",
  creditedCents: 6_000,
  creditedAt: "2026-12-28T11:59:00Z",
};
const primaryReceipt: PayoutObligationReceipt = {
  ...obligation,
  ...facts,
  channel: "NEW",
  paymentRef: "new-payment-7",
  expectedCents: 10_000,
  evidenceRef: "fixture-requery-7",
  recipientCredits: [{ ...legacyCredit, recipientRef: "new-platform", creditRef: "new-credit", creditedCents: 10_000 }],
  kind: "PRIMARY",
};
const duplicateReceipt: PayoutObligationReceipt = {
  ...primaryReceipt,
  channel: "LEGACY",
  paymentRef: "old-payment-3",
  evidenceRef: "fixture-imported-statement",
  recipientCredits: [legacyCredit],
  kind: "DUPLICATE_HELD",
  refundCase: { status: "RECOVERY_REQUIRED" },
};
const finalPosition = {
  state: "FINAL_WITHOUT_PARTNER_CREDIT",
  obligationKey: obligation.obligationKey,
  evidenceRef: "fixture-closing-statement",
} as const;
const partnerCreditPosition = {
  ...finalPosition,
  state: "FINAL_WITH_PARTNER_CREDIT",
} as const;

function gate(overrides: Partial<Parameters<typeof decidePayoutHoldLegacyGate>[0]> = {}) {
  return decidePayoutHoldLegacyGate({
    hold: obligation,
    receipt: primaryReceipt,
    ...overrides,
  });
}

test("T-HOLD-POSICAO posição ausente, desconhecida, pagável ou em compensação retém o repasse", () => {
  for (const legacyChargePosition of [
    undefined,
    { state: "UNKNOWN" },
    { state: "PAYABLE" },
    { state: "CLEARING" },
  ] as const) {
    assert.deepEqual(gate({ legacyChargePosition }), {
      status: "HELD_BY_LEGACY_CHARGE",
      reason: "UNPROVEN_POSITION",
    });
  }
});

test("T-HOLD-POSICAO confirmação final sem crédito ao parceiro e ausência comprovada deixam de reter", () => {
  for (const legacyChargePosition of [
    finalPosition,
    { ...finalPosition, state: "NO_LEGACY_CHARGE" },
  ] as const) {
    assert.deepEqual(gate({ legacyChargePosition }), {
      status: "LEGACY_CHARGE_NO_LONGER_HOLDS",
    });
  }
});

test("T-HOLD-POSICAO caso retido por duplicidade nunca libera, mesmo com posição final", () => {
  for (const legacyChargePosition of [
    undefined,
    finalPosition,
    { ...finalPosition, state: "NO_LEGACY_CHARGE" },
  ] as const) {
    assert.deepEqual(gate({ receipt: duplicateReceipt, legacyChargePosition }), {
      status: "HELD_BY_LEGACY_CHARGE",
      reason: "DUPLICATE_HELD",
    });
  }
});

test("T-HOLD-POSICAO FINAL_WITH_PARTNER_CREDIT retém e vai para conferência, preservando posição e recebedor esperado", () => {
  const legacyReceipt: PayoutObligationReceipt = {
    ...duplicateReceipt,
    evidenceRef: partnerCreditPosition.evidenceRef,
    kind: "PRIMARY",
  };
  const receiptWithCredits = primaryReceipt;
  const before = structuredClone(receiptWithCredits);
  const decision = gate({
    receipt: receiptWithCredits,
    legacyReceipt,
    legacyChargePosition: partnerCreditPosition,
  });
  assert.notStrictEqual(decision.status, "LEGACY_CHARGE_NO_LONGER_HOLDS");
  assert.deepEqual(decision, {
    status: "HELD_FOR_CONFERENCE",
    reason: "FINAL_WITH_PARTNER_CREDIT",
    evidenceRef: partnerCreditPosition.evidenceRef,
    recipientCredits: [legacyCredit],
  });
  // A porta é pura: não muda o fato persistido que recebeu.
  assert.deepEqual(receiptWithCredits, before);
});

test("T-HOLD-POSICAO posição de outra obrigação retém, sem ir a conferência", () => {
  for (const legacyChargePosition of [
    { ...finalPosition, obligationKey: "tenant-fixture:acervo:titulo-42:parcela-2" },
    { ...partnerCreditPosition, obligationKey: "tenant-fixture:acervo:titulo-42:parcela-2" },
  ] as const) {
    assert.deepEqual(gate({ legacyChargePosition }), {
      status: "HELD_BY_LEGACY_CHARGE",
      reason: "UNPROVEN_POSITION",
    });
  }
});

test("T-HOLD-POSICAO prova sem referência retém", () => {
  for (const legacyChargePosition of [
    { ...finalPosition, evidenceRef: " " },
    { ...finalPosition, state: "NO_LEGACY_CHARGE", evidenceRef: "" },
    { ...partnerCreditPosition, evidenceRef: " " },
  ] as const) {
    assert.deepEqual(gate({ legacyChargePosition }), {
      status: "HELD_BY_LEGACY_CHARGE",
      reason: "UNPROVEN_POSITION",
    });
  }
});

test("T-HOLD-POSICAO fato persistido de outro pátio ou outra organização retém", () => {
  assert.deepEqual(
    gate({ receipt: { ...primaryReceipt, yardId: "yard-estranho" }, legacyChargePosition: finalPosition }),
    { status: "HELD_BY_LEGACY_CHARGE", reason: "FOREIGN_SCOPE" },
  );
  assert.deepEqual(
    gate({ receipt: { ...primaryReceipt, tenantId: "tenant-estranho" }, legacyChargePosition: finalPosition }),
    { status: "HELD_BY_LEGACY_CHARGE", reason: "FOREIGN_SCOPE" },
  );
  assert.deepEqual(
    gate({
      receipt: { ...primaryReceipt, obligationKey: "tenant-fixture:acervo:titulo-42:parcela-2" },
      legacyChargePosition: finalPosition,
    }),
    { status: "HELD_BY_LEGACY_CHARGE", reason: "FOREIGN_SCOPE" },
  );
});

test("T-HOLD-POSICAO ausência de fato persistido retém mesmo com posição final", () => {
  assert.deepEqual(gate({ receipt: undefined, legacyChargePosition: finalPosition }), {
    status: "HELD_BY_LEGACY_CHARGE",
    reason: "ABSENT_FACT",
  });
});

test("J1-01 recusa conferência sem origem legada comprovada", () => {
  for (const legacyReceipt of [
    undefined,
    { ...primaryReceipt, evidenceRef: partnerCreditPosition.evidenceRef },
    duplicateReceipt,
    { ...duplicateReceipt, evidenceRef: partnerCreditPosition.evidenceRef, recipientCredits: [] },
    { ...duplicateReceipt, evidenceRef: partnerCreditPosition.evidenceRef, yardId: "other" },
  ]) {
    assert.deepEqual(gate({ legacyChargePosition: partnerCreditPosition, legacyReceipt }), {
      status: "HELD_BY_LEGACY_CHARGE",
      reason: "UNPROVEN_POSITION",
    });
  }
});
