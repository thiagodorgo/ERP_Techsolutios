import type { Prisma } from "@prisma/client";

type AppliedVehiclePayment = {
  tenantId: string;
  intentId: string;
  receiptId: string;
  installment: number;
  appliedCents: number;
  postingMonth: string;
};

type DirectPaymentRow = {
  attempt_id: string;
  charge_id: string;
  yard_id: string;
  paid_at: Date;
  service_cents: bigint;
  margin_cents: bigint;
  fee_cents: bigint;
  rate_id: string;
  rate_version: number;
  rate_percent: string;
};

/** Uses the settlement transaction and the captured guide's immutable amounts. */
export async function recordVehicleMarginInTx(tx: Prisma.TransactionClient, payment: AppliedVehiclePayment) {
  const [source] = await tx.$queryRaw<DirectPaymentRow[]>`
    SELECT a.id AS attempt_id, r.external_charge_id AS charge_id, a.yard_id, r.provider_paid_at AS paid_at,
           a.service_cents, a.margin_cents, a.fee_cents, a.rate_id, a.rate_version, a.rate_percent::text
    FROM vehicle_direct_charge_attempts a
    JOIN vehicle_direct_charge_outbox o ON o.tenant_id = a.tenant_id AND o.attempt_id = a.id AND o.state = 'sent'
    JOIN impound_payment_receipts r ON r.tenant_id = a.tenant_id AND r.intent_id = a.intent_id
      AND r.provider = 'stripe' AND r.provider_payment_intent_id = o.provider_intent_id
    WHERE a.tenant_id = ${payment.tenantId}::uuid AND a.intent_id = ${payment.intentId}::uuid AND r.id = ${payment.receiptId}::uuid
      AND r.gross_cents = a.amount_cents AND NOT r.is_duplicate
    FOR UPDATE OF r
  `;
  if (!source) return;

  const ref = `vehicle-receipt:${payment.receiptId}`;
  const [prior] = await tx.$queryRaw<{ service: bigint; margin: bigint; already_recorded: boolean }[]>`
    SELECT COALESCE(sum(base_cents), 0)::bigint AS service,
      COALESCE(sum(margin_cents), 0)::bigint AS margin,
      COALESCE(bool_or(installment = ${payment.installment}), false) AS already_recorded
    FROM vehicle_margin_ledger_entries
    WHERE tenant_id = ${payment.tenantId}::uuid AND canonical_payment_ref = ${ref} AND adjustment_of_entry_id IS NULL
  `;
  if (prior!.already_recorded) return;
  const remaining = source.service_cents - prior!.service;
  if (remaining <= 0n) return;
  const actCents = BigInt(payment.appliedCents);
  const applied = actCents < remaining ? actCents : remaining;
  const cumulative = prior!.service + applied;
  if (applied <= 0n || cumulative > source.service_cents) throw new Error("Applied direct service outside captured guide.");
  // Cada ato carrega a sua cota inteira (piso) da margem congelada; o ato que esgota o serviço
  // carrega o resto, para o residual de centavos ficar SEMPRE no último ato e a soma bater exata.
  const margin = cumulative === source.service_cents
    ? source.margin_cents - prior!.margin
    : source.margin_cents * applied / source.service_cents;
  if (margin < 0n) throw new Error("Applied direct margin outside captured guide.");
  // The last act that exhausts the captured service carries the whole processing fee.
  const fee = cumulative === source.service_cents ? source.fee_cents : 0n;
  const evidence = JSON.stringify({ attemptId: source.attempt_id, providerChargeId: source.charge_id,
    capturedProcessingFeeCents: Number(source.fee_cents) });
  await tx.$executeRaw`
    INSERT INTO vehicle_margin_ledger_entries (tenant_id, yard_id, canonical_payment_ref, installment, channel, paid_at,
      competence_month, base_cents, rate_id, rate_version, rate_percent, margin_cents, fee_cents, gross_cents, modality, evidence, payment_receipt_id)
    VALUES (${payment.tenantId}::uuid, ${source.yard_id}::uuid, ${ref}, ${payment.installment}, 'stripe_direct', ${source.paid_at},
      ${payment.postingMonth + "-01"}::date, ${applied}, ${source.rate_id}::uuid, ${source.rate_version},
      ${source.rate_percent}::numeric, ${margin}, ${fee}, ${applied + margin + fee}, 'direct_charge', ${evidence}::jsonb, ${payment.receiptId}::uuid)
    ON CONFLICT (tenant_id, canonical_payment_ref, installment) WHERE adjustment_of_entry_id IS NULL DO NOTHING
  `;
}
