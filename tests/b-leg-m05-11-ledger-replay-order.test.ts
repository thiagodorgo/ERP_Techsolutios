import assert from "node:assert/strict";
import test from "node:test";

import type { Prisma } from "@prisma/client";

import { writeLedgerInTx } from "../src/modules/impound-payments/impound-payment-ledger.prisma.js";
import { buildLedgerSnapshot, ImpoundPaymentLedgerError } from "../src/modules/impound-payments/impound-payment-ledger.service.js";

const frozenAt = new Date("2030-01-01T00:00:00.000Z");
const original = buildLedgerSnapshot({
  tenantId: "00000000-0000-4000-8000-000000000001",
  yardId: "00000000-0000-4000-8000-000000000002",
  intentId: "00000000-0000-4000-8000-000000000003",
  operation: "charge",
  serviceDueCents: 10000,
  platformMarginPercentage: "2.5",
  yardAmountCents: 8000,
  managerAmountCents: 2000,
  yardRecipientRef: "yard:server",
  managerRecipientRef: "manager:server",
  platformRecipientRef: "PLATFORM_MARGIN",
  hasPlatformSplit: true,
  tariff: {
    id: "00000000-0000-4000-8000-000000000004",
    provider: "stripe",
    currency: "BRL",
    paymentMethod: "pix",
    cardRegion: "not_applicable",
    installmentCount: 0,
    fixedFeeCents: 100,
    percentageRateMicros: 2500000,
    calculationRule: "gross_up_minimum_net_v1",
    effectiveFrom: frozenAt,
    createdAt: frozenAt,
    createdBy: null,
  },
  chargeBusinessAt: frozenAt,
  createdBy: null,
});
const requested = {
  ...original,
  id: "00000000-0000-4000-8000-000000000005",
  chargeBusinessAt: new Date("2030-01-02T00:00:00.000Z"),
};
const storedParts = [...original.parts].sort((a, b) => a.kind.localeCompare(b.kind));
const storedRow = {
  id: original.id,
  tenant_id: original.tenantId,
  yard_id: original.yardId,
  intent_id: original.intentId,
  operation: original.operation,
  external_reference: original.externalReference,
  service_due_cents: original.serviceDueCents,
  platform_margin_rate_micros: BigInt(original.platformMarginRateMicros),
  platform_margin_cents: original.platformMarginCents,
  provider_fee_cents: original.providerFeeCents,
  amount_cents: original.amountCents,
  tariff_id: original.tariff.id,
  tariff_payment_method: original.tariff.paymentMethod,
  tariff_card_region: original.tariff.cardRegion,
  tariff_installment_count: original.tariff.installmentCount,
  tariff_fixed_fee_cents: original.tariff.fixedFeeCents,
  tariff_percentage_rate_micros: BigInt(original.tariff.percentageRateMicros),
  tariff_effective_from: original.tariff.effectiveFrom,
  charge_business_at: original.chargeBusinessAt,
  request_fingerprint: original.requestFingerprint,
  created_by: original.createdBy,
  created_at: frozenAt,
  parts: storedParts.map(({ kind, amountCents, recipientRef }) => ({
    kind, amount_cents: amountCents, recipient_ref: recipientRef,
  })),
};

function transaction(reads: Array<typeof storedRow | null>, inserted: number) {
  const calls: string[] = [];
  const tx = {
    impoundPaymentLedger: {
      findUnique: async (args: Prisma.ImpoundPaymentLedgerFindUniqueArgs) => {
        calls.push("SELECT");
        assert.deepEqual(args.where, {
          tenant_id_yard_id_intent_id_operation: {
            tenant_id: original.tenantId,
            yard_id: original.yardId,
            intent_id: original.intentId,
            operation: original.operation,
          },
        });
        return reads.shift();
      },
    },
    $executeRaw: async (sql: TemplateStringsArray) => {
      calls.push("INSERT");
      assert.match(sql.join("?"), /ON CONFLICT \("tenant_id", "yard_id", "intent_id", "operation"\) DO NOTHING/);
      return inserted;
    },
    impoundPaymentLedgerPart: { create: async () => { calls.push("PART"); } },
    patioChargeOutbox: { create: async () => { calls.push("OUTBOX"); } },
  } as unknown as Prisma.TransactionClient;
  return { calls, tx };
}

test("T-LIVRO-PRELEITURA: replay compatível devolve o retrato persistido com zero INSERT", async () => {
  const { tx, calls } = transaction([storedRow], 0);
  const result = await writeLedgerInTx(tx, requested);
  assert.equal(calls.filter((call) => call === "INSERT").length, 0, "INSERTs em replay compatível");
  assert.deepEqual(calls, ["SELECT"]);
  assert.deepEqual(result, { snapshot: { ...original, parts: storedParts }, replay: true });
});

test("T-LIVRO-PRELEITURA: replay incompatível devolve 409 com zero INSERT", async () => {
  const { tx, calls } = transaction([storedRow], 0);
  await assert.rejects(
    writeLedgerInTx(tx, { ...requested, serviceDueCents: requested.serviceDueCents + 1 }),
    (error: unknown) => error instanceof ImpoundPaymentLedgerError &&
      error.statusCode === 409 && error.code === "ledger_replay_conflict",
  );
  assert.deepEqual(calls, ["SELECT"]);
});

test("T-LIVRO-PRELEITURA: chave ausente cria livro, partes e outbox", async () => {
  const { tx, calls } = transaction([null], 1);
  assert.deepEqual(await writeLedgerInTx(tx, requested), { snapshot: requested, replay: false });
  assert.deepEqual(calls, ["SELECT", "INSERT", "PART", "PART", "PART", "OUTBOX"]);
});

test("T-LIVRO-PRELEITURA: conflito no INSERT relê o retrato concorrente", async () => {
  const { tx, calls } = transaction([null, storedRow], 0);
  assert.deepEqual(await writeLedgerInTx(tx, requested), {
    snapshot: { ...original, parts: storedParts },
    replay: true,
  });
  assert.deepEqual(calls, ["SELECT", "INSERT", "SELECT"]);
});
