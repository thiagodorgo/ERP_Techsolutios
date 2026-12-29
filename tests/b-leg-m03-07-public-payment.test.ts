
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { ImpoundPaymentService } from "../src/modules/impound-payments/impound-payment.service.js";
import type { ImpoundLedgerInputsPort } from "../src/modules/impound-payments/impound-payment.types.js";

function fixture() {
  const tenantId = randomUUID();
  const processId = randomUUID();
  const yardId = randomUUID();
  const payer = { id: randomUUID(), name: "Pagador de teste", document: "11144477735" };
  const now = new Date("2026-12-28T15:00:00Z");
  let currentPayer: typeof payer | undefined = payer;
  let dueCents = 10_000;
  const repository = new InMemoryImpoundPaymentRepository({
    findYardAccount: async () => ({ status: "active", isActive: true, currency: "BRL" }),
    processState: async () => ({ processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD", yardId }),
    settleableDue: async () => ({ dueCents, overAccruedUnreconciled: false, currency: "BRL" }),
    findPublicPayer: async () => currentPayer,
  });
  const ledgerInputs: ImpoundLedgerInputsPort = {
    async resolve(input) {
      return { ok: true, value: {
        yardId, serviceDueCents: input.serviceDueCents, platformMarginPercentage: "2.5",
        yardAmountCents: input.serviceDueCents, managerAmountCents: 0,
        yardRecipientRef: "yard:server", managerRecipientRef: "manager:server", platformRecipientRef: "platform:server",
        tariff: {
          id: randomUUID(), provider: "stripe", currency: "BRL", paymentMethod: "pix",
          cardRegion: "not_applicable", installmentCount: 0, fixedFeeCents: 100, percentageRateMicros: 0,
          calculationRule: "gross_up_minimum_net_v1", effectiveFrom: now, createdBy: null, createdAt: now,
        },
        chargeBusinessAt: input.at,
      } };
    },
  };
  const service = new ImpoundPaymentService(repository, {
    resolve: async () => ({ ok: true, provider: "stripe", methods: ["pix", "credit_card"],
      account: { scope: "organization", connectionId: randomUUID(), ownerTenantId: tenantId } }),
  }, { isEnabled: async () => true }, () => now, undefined, undefined, ledgerInputs);
  return { service, repository, payer, session: { tenantId, processId },
    changePayer: (next: typeof payer | undefined) => { currentPayer = next; },
    changeDue: (next: number) => { dueCents = next; },
  };
}

test("T-R2-04: concurrent replay has one intent, reference and outbox; a different method conflicts", async () => {
  const { service, repository, payer, session, changePayer, changeDue } = fixture();
  const input = { clientActionId: randomUUID(), method: "pix" as const };
  assert.deepEqual(await service.projectPublicPayment(session, "pix"), {
    yardAmountCents: 10_000, platformFeeCents: 250, providerFeeCents: 100, totalPayableCents: 10_350, currency: "BRL",
  });
  assert.equal(repository.allIntentsForTests().length, 0);
  assert.equal(repository.allRefsForTests().length, 0);
  assert.equal(repository.outboxForTests().length, 0);
  const [first, second] = await Promise.all([
    service.createOrReplayPublic(session, input),
    service.createOrReplayPublic({ ...session }, input),
  ]);
  assert.equal(second.id, first.id);
  assert.equal(first.publicPrincipalId, payer.id);
  assert.equal(first.createdBy, undefined);
  assert.equal(first.payerDocument, payer.document);
  assert.equal(first.amountCents, 10_000);
  assert.equal(repository.allIntentsForTests().length, 1);
  assert.equal(repository.allRefsForTests().length, 1);
  const [line, ...duplicates] = repository.outboxForTests();
  assert.equal(duplicates.length, 0);
  assert.equal(line.ledgers[0].amountCents, 10_350);
  changeDue(20_000);
  assert.equal((await service.createOrReplayPublic(session, input)).id, first.id);
  await assert.rejects(service.createOrReplayPublic(session, { ...input, method: "credit_card" }),
    { statusCode: 409, reason: "duplicate_action" });
  changePayer(undefined);
  await assert.rejects(service.createOrReplayPublic(session, input), { statusCode: 404 });
});

test("CA-4: portal status reads the frozen ledger after the current debt changes", async () => {
  const { service, repository, session, changeDue, changePayer } = fixture();
  await service.createOrReplayPublic(session, { clientActionId: randomUUID(), method: "pix" });
  changeDue(20_000);
  assert.deepEqual(await service.readPublicPayment(session), {
    method: "pix", status: "pending", expiresAt: "2026-12-29T15:00:00.000Z",
    yardAmountCents: 10_000, platformFeeCents: 250, providerFeeCents: 100,
    totalPayableCents: 10_350, currency: "BRL", checkoutAvailable: false,
  });
  assert.equal(repository.outboxForTests().length, 1);
  changePayer(undefined);
  await assert.rejects(service.readPublicPayment(session), { statusCode: 404 });
});
