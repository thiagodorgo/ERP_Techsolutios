import assert from "node:assert/strict";
import test from "node:test";

import { buildPatioChargeInput } from "../src/modules/impound-payments/patio-charge.dispatch.js";
import { decideOnlineSettlement } from "../src/modules/impound-payments/impound-payment.online-settlement.js";
import { InMemoryPatioChargeRepository } from "../src/modules/impound-payments/patio-charge.repository.js";

const occurredAt = new Date("2027-02-13T15:00:00.000Z");

test("T-F2-10 memória · novo envio usa a chave do livro persistido", async () => {
  const repo = new InMemoryPatioChargeRepository();
  const externalReference = "pcl_gross_boundary";
  repo.add({
    tenantId: "tenant-boundary", intentId: "intent-boundary", ledgerId: "ledger-boundary",
    provider: "stripe", method: "pix", amountCents: 10_350, dueDate: "2027-02-13",
    externalReference, payerName: "Pagador de teste", payerDocument: "00000000000",
  }, occurredAt);

  const requests = [];
  for (const attempt of [1, 2]) {
    const row = await repo.claimNext(occurredAt, 60_000);
    assert.ok(row);
    const context = await repo.loadContext(row);
    requests.push(buildPatioChargeInput(context, "cus_boundary"));
    if (attempt === 1) assert.equal(await repo.reschedule(row, { attempt }, occurredAt, "local_confirmation_lost"), true);
  }

  assert.deepEqual(requests.map(request => request.idempotencyKey), [externalReference, externalReference]);
  assert.deepEqual(requests.map(request => request.reconciliationReference), [
    "patio:intent-boundary", "patio:intent-boundary",
  ]);
});

test("T-F2B-05 memória · um centavo abaixo do bruto retém por amount_short", () => {
  const serviceDueCents = 10_000;
  const marginCents = 250;
  const feeCents = 100;
  const ledger = { serviceDueCents, amountCents: serviceDueCents + marginCents + feeCents };
  const grossCents = ledger.amountCents - 1;
  const result = decideOnlineSettlement({
    ledger, grossCents, dueCents: serviceDueCents, occurredAt,
    resolved: { kind: "open", postingDate: "2027-02-13", competencia: "2027-02" },
    status: "pending",
    otherBalances: { paidCents: 0, appliedCents: 0, heldCents: 0, refundedCents: 0 },
    yardAccountAvailable: true, settlementAllowed: true,
  });

  assert.equal(result.heldReason, "amount_short");
  assert.equal(result.status, "funds_held");
  assert.equal(result.act, undefined);
  assert.equal(result.appliedCents, 0);
  assert.equal(result.heldCents, grossCents);
});
