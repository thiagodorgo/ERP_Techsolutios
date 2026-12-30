import assert from "node:assert/strict";
import test from "node:test";

import {
  allocatePayoutCents,
  assertPayoutProfileShares,
  carryProfileEntries,
} from "../src/modules/payouts/payout.service.js";
import { PayoutError, type YardPayoutProfileShare } from "../src/modules/payouts/payout.types.js";

import { calculateYardPayoutExample } from "../src/modules/payouts/payout-allocation.engine.js";

test("T-F3-05: exemplo em Pix calcula o repasse de R$ 100 com tarifa, impostos e margem configurados", () => {
  const example = calculateYardPayoutExample(
    { invoiceRate: "5.000000", municipalRate: "2.000000", platformMarginRate: "3.120000" },
    { fixedFeeCents: 251, percentageRateMicros: 0 },
    "12.500000",
  );
  assert.deepEqual(example, {
    paymentMethod: "pix", serviceDue: "100.00", gatewayFee: "2.51", invoiceTax: "5.00",
    municipalTax: "2.00", distributableBase: "93.00", platformMargin: "0.00", gross: "102.51",
    yardPercentage: "12.500000", yardAmount: "11.63",
  });
  const zero = calculateYardPayoutExample(
    { invoiceRate: "0", municipalRate: "0", platformMarginRate: "0" },
    { fixedFeeCents: 100, percentageRateMicros: 1000000 },
    "0.000000",
  );
  assert.equal(zero.gatewayFee, "2.03");
  assert.equal(zero.yardAmount, "0.00");
});

const share = (
  recipientId: string,
  percentage: string,
  enteredProfileAt: string,
  entrySeq: bigint,
): YardPayoutProfileShare => ({ recipientId, percentage, enteredProfileAt: new Date(enteredProfileAt), entrySeq });

test("T-21 (a) empate 50/50 entrega o centavo a quem entrou primeiro", () => {
  const result = allocatePayoutCents(101n, [
    share("A", "50.000000", "2026-01-01T00:00:00Z", 1n),
    share("B", "50.000000", "2026-01-02T00:00:00Z", 2n),
  ]);
  assert.deepEqual(result, [{ recipientId: "A", cents: 51n }, { recipientId: "B", cents: 50n }]);
});

test("T-21 (b) data de entrada vence entry_seq", () => {
  const result = allocatePayoutCents(101n, [
    share("A", "50.000000", "2026-01-02T00:00:00Z", 1n),
    share("B", "50.000000", "2026-01-01T00:00:00Z", 2n),
  ]);
  assert.deepEqual(result, [{ recipientId: "A", cents: 50n }, { recipientId: "B", cents: 51n }]);
});

test("T-21 (c) mesma data usa a ordem do registro", () => {
  const entered = "2026-01-01T00:00:00Z";
  const result = allocatePayoutCents(101n, [
    share("A", "50.000000", entered, 1n),
    share("B", "50.000000", entered, 2n),
  ]);
  assert.deepEqual(result, [{ recipientId: "A", cents: 51n }, { recipientId: "B", cents: 50n }]);
});

test("T-21 (d) distribui dois centavos um por recebedor, da maior parte para a menor", () => {
  const result = allocatePayoutCents(101n, [
    share("A", "33.333334", "2026-01-03T00:00:00Z", 3n),
    share("B", "33.333333", "2026-01-01T00:00:00Z", 1n),
    share("C", "33.333333", "2026-01-02T00:00:00Z", 2n),
  ]);
  assert.deepEqual(result.map((item) => item.cents), [34n, 34n, 33n]);
});

test("T-21 (e) republicação conserva data e ordem dos recebedores herdados", () => {
  const firstAt = new Date("2026-01-01T00:00:00Z");
  const secondAt = new Date("2026-02-01T00:00:00Z");
  const v1 = carryProfileEntries([], [{ recipientId: "B", percentage: "100" }], firstAt, 0n);
  const v2 = carryProfileEntries(v1, [
    { recipientId: "B", percentage: "60" },
    { recipientId: "C", percentage: "40" },
  ], secondAt, 1n);
  assert.deepEqual(v2, [
    { recipientId: "B", percentage: "60.000000", enteredProfileAt: firstAt, entrySeq: 1n },
    { recipientId: "C", percentage: "40.000000", enteredProfileAt: secondAt, entrySeq: 2n },
  ]);
});

test("T-21 (f) propriedade: soma exata e no máximo um centavo acima do corte", () => {
  const totals = [0n, 1n, 99n, 100n, 101n, 999_999_999n];
  const profiles = [
    ["100.000000"],
    ["50.000000", "50.000000"],
    ["33.333334", "33.333333", "33.333333"],
    ["25.000000", "25.000000", "25.000000", "25.000000"],
    ["20.000000", "20.000000", "20.000000", "20.000000", "20.000000"],
  ];
  for (const percentages of profiles) {
    const shares = percentages.map((percentage, index) =>
      share(`R${index}`, percentage, `2026-01-0${index + 1}T00:00:00Z`, BigInt(index + 1)));
    for (const total of totals) {
      const allocated = allocatePayoutCents(total, shares);
      assert.equal(allocated.reduce((sum, item) => sum + item.cents, 0n), total);
      allocated.forEach((item, index) => {
        const scaled = BigInt(percentages[index]!.replace(".", ""));
        const cut = (total * scaled) / 100_000_000n;
        assert.ok(item.cents === cut || item.cents === cut + 1n);
      });
    }
  }
});

test("T-21 (f) rejeita soma quase 100, parte zero e recebedor repetido", () => {
  const entered = "2026-01-01T00:00:00Z";
  const invalid = [
    [share("A", "99.999999", entered, 1n)],
    [share("A", "100.000001", entered, 1n)],
    [share("A", "0.000000", entered, 1n), share("B", "100.000000", entered, 2n)],
    [share("A", "50.000000", entered, 1n), share("A", "50.000000", entered, 2n)],
  ];
  for (const shares of invalid) {
    assert.throws(() => assertPayoutProfileShares(shares), (error: unknown) =>
      error instanceof PayoutError && error.statusCode === 422);
  }
});
