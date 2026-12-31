// B-LEG-M10-06f — pagamento público: consumidor financeiro do webhook por conexão e cartão À VISTA.
// D-DONO-3012-CARTAO-A-VISTA (30/12 11:42): cartão aceito só à vista (uma parcela), cartão brasileiro;
// dimensão fora disso é recusada com motivo claro da lista fechada (LEDGER_REFUSAL_REASONS).
// R-WH-4/5: o corpo do webhook nunca decide — o recibo global nasce do vínculo PERSISTIDO, dentro da
// transação do envelope; erro → nada muda (T-06F-04); repetição → um recibo só (T-06F-03).
import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { createProviderWebhookFinancialConsumer } from "../src/modules/provider-connections/provider-webhook.financial.js";
import { createPrismaImpoundLedgerInputs } from "../src/modules/impound-payments/impound-payment-ledger-inputs.prisma.js";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CONNECTION = "22222222-2222-4222-8222-222222222222";
const INTENT = "33333333-3333-4333-8333-333333333333";
const RESOURCE = "cs_fixtureCheckout001";

type ReceiptRow = {
  provider: string;
  external_event_id: string;
  external_reference: string | null;
  external_resource_id: string | null;
  provenance: string;
  signature_ok: boolean;
  status?: string;
};

/** tx sintético: só as três leituras/escritas que o consumidor usa, com a mesma idempotência do Postgres. */
function fakeTx(binding: {
  intent?: { id: string; external_charge_id: string | null; provider?: string; payment_connection_id?: string | null } | null;
  ref?: { tenant_id: string; provider: string; payment_connection_id: string | null; external_charge_id: string | null } | null;
}) {
  const receipts: ReceiptRow[] = [];
  const tx = {
    impoundPaymentIntent: {
      findFirst: async (query: { where: Record<string, unknown> }) => {
        assert.equal(query.where.tenant_id, TENANT);
        assert.equal(query.where.id, INTENT);
        const intent = binding.intent;
        if (!intent) return null;
        if (intent.provider !== "stripe" || intent.payment_connection_id !== CONNECTION) return null;
        return intent;
      },
    },
    impoundPaymentRef: {
      findUnique: async (query: { where: { intent_id: string } }) => {
        assert.equal(query.where.intent_id, INTENT);
        return binding.ref ?? null;
      },
    },
    billingWebhookEvent: {
      createMany: async (input: { data: ReceiptRow[]; skipDuplicates?: boolean }) => {
        assert.equal(input.skipDuplicates, true, "o recibo global exige ON CONFLICT DO NOTHING");
        const [row] = input.data;
        const duplicate = receipts.some(existing =>
          existing.provider === row!.provider && existing.external_event_id === row!.external_event_id);
        if (duplicate) return { count: 0 };
        receipts.push(row!);
        return { count: 1 };
      },
    },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, receipts };
}

const fullBinding = () => ({
  intent: { id: INTENT, external_charge_id: RESOURCE, provider: "stripe", payment_connection_id: CONNECTION },
  ref: { tenant_id: TENANT, provider: "stripe", payment_connection_id: CONNECTION, external_charge_id: null },
});

const delivered = { tenantId: TENANT, connectionId: CONNECTION, intentId: INTENT, providerEventId: "evt_Fixture001" };

test("T-06F-03 · o consumidor grava o recibo global uma vez e dispara a reconciliação", async () => {
  const { tx, receipts } = fakeTx(fullBinding());
  const enqueued: { provider: string; externalEventId: string }[] = [];
  const consumer = createProviderWebhookFinancialConsumer({
    enqueueReconcile: async (input) => { enqueued.push(input); },
    now: () => new Date("2026-12-30T12:00:00Z"),
  });
  await consumer.deliver(delivered, tx);
  assert.equal(receipts.length, 1);
  const [receipt] = receipts;
  assert.equal(receipt!.provider, "stripe");
  assert.equal(receipt!.external_event_id, "evt_Fixture001");
  assert.equal(receipt!.external_reference, `patio:${INTENT}`);
  assert.equal(receipt!.external_resource_id, RESOURCE); // vínculo persistido, nunca o corpo
  assert.equal(receipt!.provenance, "webhook");
  assert.equal(receipt!.signature_ok, true);
  assert.deepEqual(enqueued, [{ provider: "stripe", externalEventId: "evt_Fixture001" }]);

  // Repetição com o recibo já gravado (rota global ou replay do provedor): nenhum segundo efeito.
  await consumer.deliver(delivered, tx);
  assert.equal(receipts.length, 1);
  assert.equal(enqueued.length, 1);
});

test("T-06F-04 · vínculo divergente derruba a entrega e a transação do envelope volta inteira", async () => {
  const conflict = fakeTx({
    intent: { id: INTENT, external_charge_id: RESOURCE, provider: "stripe", payment_connection_id: CONNECTION },
    ref: { tenant_id: TENANT, provider: "stripe", payment_connection_id: "44444444-4444-4444-8444-444444444444", external_charge_id: null },
  });
  const consumer = createProviderWebhookFinancialConsumer({ enqueueReconcile: async () => { assert.fail("não pode enfileirar"); } });
  await assert.rejects(consumer.deliver(delivered, conflict.tx), /binding_conflict/);
  assert.deepEqual(conflict.receipts, []);

  const missing = fakeTx({ intent: null, ref: null });
  await assert.rejects(consumer.deliver(delivered, missing.tx), /binding_conflict/);
  assert.deepEqual(missing.receipts, []);
});

test("T-06F-04 · intenção sem recurso persistido não grava recibo e não derruba o envelope (retomável)", async () => {
  const { tx, receipts } = fakeTx({
    intent: { id: INTENT, external_charge_id: null, provider: "stripe", payment_connection_id: CONNECTION },
    ref: { tenant_id: TENANT, provider: "stripe", payment_connection_id: CONNECTION, external_charge_id: null },
  });
  let enqueued = 0;
  const consumer = createProviderWebhookFinancialConsumer({ enqueueReconcile: async () => { enqueued += 1; } });
  await consumer.deliver(delivered, tx);
  assert.deepEqual(receipts, []);
  assert.equal(enqueued, 0);
});

test("T-06F-03 · falha da fila não desfaz o recibo durável (a agenda de recuperação retoma)", async () => {
  const { tx, receipts } = fakeTx(fullBinding());
  const consumer = createProviderWebhookFinancialConsumer({
    enqueueReconcile: async () => { throw new Error("queue_unavailable"); },
  });
  await consumer.deliver(delivered, tx); // não lança
  assert.equal(receipts.length, 1);
});

const AT = new Date("2026-12-30T12:00:00Z");

function ledgerClient(cardTariff: unknown) {
  const tariffReads: Record<string, unknown>[] = [];
  const client = {
    yard: { findFirst: async () => ({ active: true }) },
    payoutRule: { findMany: async () => [] },
    tenantPayoutSetting: { findMany: async () => [{ id: "tax", invoice_tax_rate: 0, municipal_tax_rate: 0, valid_from: AT, valid_to: null }] },
    yardPayoutTaxSetting: { findMany: async () => [] },
    platformPayoutShareRate: { findMany: async () => [{ id: "margin", status: "ACTIVE", version: 1,
      rate_percent: { toFixed: () => "0.000000" }, effective_from: AT, effective_to: null, contract_approved_at: AT }] },
    payoutRecipient: { findMany: async () => [
      { id: "manager", kind: "ORGANIZATION", status: "ACTIVE", payment_account_ref: "manager-account", account_confirmed_at: AT },
    ] },
    billingProviderTariff: {
      findFirst: async (query: { where: Record<string, unknown> }) => {
        tariffReads.push(query.where);
        return cardTariff;
      },
    },
  };
  return { client: client as unknown as Prisma.TransactionClient, tariffReads };
}

const CARD_TARIFF_ROW = {
  id: "tariff-card", payment_method: "credit_card", card_region: "domestic", installment_count: 1,
  fixed_fee_cents: 499, percentage_rate_micros: 0, effective_from: AT, created_at: AT, created_by: null,
};

test("T-06F-01 · cartão à vista resolve a tarifa (doméstico, 1 parcela) com valor do servidor", async () => {
  const { client, tariffReads } = ledgerClient(CARD_TARIFF_ROW);
  const port = createPrismaImpoundLedgerInputs(client);
  const result = await port.resolve({ tenantId: TENANT, processId: "p", yardId: "y", serviceDueCents: 10_000, method: "credit_card", at: AT });
  assert.equal(result.ok, true, JSON.stringify(result.ok ? { ok: true } : result));
  assert.deepEqual(tariffReads, [
    { provider: "stripe", currency: "BRL", payment_method: "credit_card", card_region: "domestic",
      installment_count: 1, effective_from: { lte: AT } },
  ]);
  if (result.ok) assert.equal(result.value.tariff.installmentCount, 1);
});

test("T-06F-01 · cartão sem tarifa vigente é recusado com motivo claro da lista fechada", async () => {
  const { client } = ledgerClient(null);
  const port = createPrismaImpoundLedgerInputs(client);
  const result = await port.resolve({ tenantId: TENANT, processId: "p", yardId: "y", serviceDueCents: 10_000, method: "credit_card", at: AT });
  assert.deepEqual(result, { ok: false, reason: "provider_tariff_not_configured" });
});
