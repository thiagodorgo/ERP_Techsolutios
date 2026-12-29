import assert from "node:assert/strict";
import test from "node:test";

import { buildLedgerSnapshot, type CreateLedgerInput, type ImpoundPaymentLedgerSnapshot, ImpoundPaymentLedgerError, ImpoundPaymentLedgerService } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { frozenParts } from "../src/modules/impound-payments/impound-payment-payout-basis.js";
import type { ProviderTariff } from "../src/modules/subscription-billing/providers/provider-tariff.repository.js";

const tariff: ProviderTariff = {
  id: "10000000-0000-4000-8000-000000000001",
  provider: "stripe",
  currency: "BRL",
  paymentMethod: "pix",
  cardRegion: "not_applicable",
  installmentCount: 0,
  fixedFeeCents: 100,
  percentageRateMicros: 2500000,
  calculationRule: "gross_up_minimum_net_v1",
  effectiveFrom: new Date("2030-01-01T00:00:00.000Z"),
  createdBy: null,
  createdAt: new Date("2030-01-01T00:00:00.000Z"),
};

const input: CreateLedgerInput = {
  tenantId: "20000000-0000-4000-8000-000000000001",
  yardId: "30000000-0000-4000-8000-000000000001",
  intentId: "40000000-0000-4000-8000-000000000001",
  operation: "charge",
  serviceDueCents: 10000,
  platformMarginPercentage: "2.5",
  yardAmountCents: 8000,
  managerAmountCents: 2000,
  yardRecipientRef: "yard:resolved-server-side",
  managerRecipientRef: "manager:resolved-server-side",
  platformRecipientRef: "PLATFORM_MARGIN",
  hasPlatformSplit: true,
  tariff,
  chargeBusinessAt: new Date("2030-01-02T00:00:00.000Z"),
  createdBy: "50000000-0000-4000-8000-000000000001",
};

test("T-F2-01 conta unica cobra uma vez e ledger fecha destinos mais tarifa igual ao total", () => {
  const snapshot = buildLedgerSnapshot(input);
  assert.equal(snapshot.parts.reduce((sum, part) => sum + part.amountCents, 0) + snapshot.providerFeeCents, snapshot.amountCents);
  assert.equal(snapshot.platformMarginCents, 250);
  assert.equal(snapshot.serviceDueCents, 10000);
  assert.match(snapshot.externalReference, /^pcl_[a-f0-9]{32}$/);
});

test("T-M05-11-MARGEM-INTERNA registra margem sem conta externa e recusa destino externo positivo", () => {
  const snapshot = buildLedgerSnapshot({ ...input, platformRecipientRef: undefined });
  assert.deepEqual(snapshot.parts.find(part => part.kind === "PLATFORM_MARGIN"), {
    kind: "PLATFORM_MARGIN", amountCents: 250, recipientRef: "PLATFORM_MARGIN",
  });
  assert.throws(() => buildLedgerSnapshot({ ...input, platformRecipientRef: "acct_external" }),
    { code: "platform_margin_external_destination", statusCode: 422 });
  const zeroMargin = buildLedgerSnapshot({
    ...input, platformMarginPercentage: "0", platformRecipientRef: "acct_external",
  });
  assert.ok(zeroMargin.parts.every(part => part.kind !== "PLATFORM_MARGIN"));
});

test("T-LIVRO-TAR-01 aceita o instante inicial da tarifa", () => {
  const snapshot = buildLedgerSnapshot({ ...input, chargeBusinessAt: new Date(tariff.effectiveFrom) });
  assert.equal(snapshot.tariff.id, tariff.id);
  assert.equal(snapshot.providerFeeCents, 366);
  assert.equal(snapshot.amountCents, 10616);
});

for (const [scenario, effectiveFrom, chargeBusinessAt] of [
  ["tarifa futura por 1 ms", new Date(input.chargeBusinessAt.getTime() + 1), input.chargeBusinessAt],
  ["vigência inválida", new Date(NaN), input.chargeBusinessAt],
  ["cobrança inválida", tariff.effectiveFrom, new Date(NaN)],
] as const) {
  test(`T-LIVRO-TAR-01 recusa ${scenario} antes de persistir`, (t) => {
    const createOrReplay = t.mock.fn(async (snapshot: ImpoundPaymentLedgerSnapshot) => ({ snapshot, replay: false }));
    const service = new ImpoundPaymentLedgerService({ createOrReplay });
    assert.throws(
      () => service.createOrReplay({ ...input, tariff: { ...tariff, effectiveFrom }, chargeBusinessAt }),
      { name: ImpoundPaymentLedgerError.name, code: "provider_tariff_not_configured", statusCode: 422 },
    );
    assert.equal(createOrReplay.mock.callCount(), 0);
  });
}

for (const yardAmountCents of [10000, 0, 8000]) {
  for (const platformMarginPercentage of ["0", "2.5"]) {
    test(`T-02B-PARTE-ZERO pátio ${yardAmountCents} margem ${platformMarginPercentage}`, () => {
      const managerAmountCents = input.serviceDueCents - yardAmountCents;
      const snapshot = buildLedgerSnapshot({
        ...input, yardAmountCents, managerAmountCents, platformMarginPercentage,
        yardRecipientRef: yardAmountCents ? input.yardRecipientRef : "",
        managerRecipientRef: managerAmountCents ? input.managerRecipientRef : "",
      });
      const margin = platformMarginPercentage === "0" ? 0 : 250;
      const expected = [
        { kind: "YARD", amountCents: yardAmountCents, recipientRef: input.yardRecipientRef },
        { kind: "MANAGER", amountCents: managerAmountCents, recipientRef: input.managerRecipientRef },
        { kind: "PLATFORM_MARGIN", amountCents: margin, recipientRef: input.platformRecipientRef },
      ].filter(part => part.amountCents > 0);
      assert.deepEqual(snapshot.parts, expected);
      assert.equal(snapshot.platformMarginCents, margin);
      assert.equal(snapshot.amountCents, 10000 + margin + snapshot.providerFeeCents);
      assert.deepEqual(frozenParts(snapshot), expected);
    });
  }
}

for (const [scenario, yardAmountCents, managerAmountCents] of [
  ["negativo", -1, 10001], ["fração", 9999.5, 0.5],
  ["inseguro", 0, Number.MAX_SAFE_INTEGER + 1], ["soma", 0, 9999],
] as const) {
  test(`T-02B-PARTE-ZERO recusa ${scenario}`, () => {
    assert.throws(() => buildLedgerSnapshot({ ...input, yardAmountCents, managerAmountCents }),
      { name: ImpoundPaymentLedgerError.name, code: "ledger_amount_mismatch" });
  });
}

test("T-02B-PARTE-ZERO rejeita referência vazia em destino positivo", () => {
  assert.throws(() => buildLedgerSnapshot({ ...input, managerRecipientRef: " " }), { code: "recipient_resolution_failed" });
});

test("T-02B-PARTE-ZERO leitura recusa partes e totais inválidos", () => {
  const ledger = buildLedgerSnapshot(input);
  const [yard, manager, margin] = ledger.parts;
  const full = { ...yard!, amountCents: 10000 };
  for (const parts of [
    [full, { ...manager!, amountCents: 0 }, margin!],
    [full, { ...manager!, kind: "OTHER" as const }, margin!],
    [yard!, yard!, margin!], [full], [full, { ...margin!, amountCents: 249 }],
    [full, { ...margin!, recipientRef: " " }], [yard!, margin!],
  ]) {
    assert.equal(frozenParts({ ...ledger, parts: parts as typeof ledger.parts }), undefined);
  }
  assert.equal(frozenParts({ ...ledger, amountCents: ledger.amountCents - 1 }), undefined);
});
