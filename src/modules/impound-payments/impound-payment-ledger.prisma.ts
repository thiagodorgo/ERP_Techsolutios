import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  ImpoundPaymentLedgerError,
  type ImpoundPaymentLedgerRepository,
  type ImpoundPaymentLedgerSnapshot,
  type LedgerPart,
} from "./impound-payment-ledger.service.js";

export class PrismaImpoundPaymentLedgerRepository implements ImpoundPaymentLedgerRepository {
  constructor(private readonly prisma: PrismaClient) {}

  createOrReplay(snapshot: ImpoundPaymentLedgerSnapshot): Promise<{ snapshot: ImpoundPaymentLedgerSnapshot; replay: boolean }> {
    return withTenantRls(this.prisma, snapshot.tenantId, (tx) => writeLedgerInTx(tx, snapshot));
  }
}

// B-LEG-M03-05 (05b-1-R2, R2.4 item 3) — o corpo do `createOrReplay`, MOVIDO sem mudar linha, para que o POST durável grave o
// livro no MESMO `tx` da intenção, da referência e da fila. Quem chama já abriu a transação com o GUC da organização.
export async function writeLedgerInTx(
  tx: Prisma.TransactionClient,
  snapshot: ImpoundPaymentLedgerSnapshot,
): Promise<{ snapshot: ImpoundPaymentLedgerSnapshot; replay: boolean }> {
  // PostgreSQL can reject out-of-range values before checking ON CONFLICT.
  const existing = await readSnapshot(tx, snapshot.tenantId, snapshot.yardId, snapshot.intentId, snapshot.operation);
  if (existing) return replaySnapshot(existing, snapshot);

  const inserted = await tx.$executeRaw`
    INSERT INTO impound_payment_ledgers (
      id, tenant_id, yard_id, intent_id, operation, provider, external_reference, status, currency,
      service_due_cents, platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents,
      tariff_id, tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
      tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at,
      request_fingerprint, created_by
    ) VALUES (
      ${snapshot.id}::uuid, ${snapshot.tenantId}::uuid, ${snapshot.yardId}::uuid, ${snapshot.intentId}::uuid,
      ${snapshot.operation}, 'stripe', ${snapshot.externalReference}, 'PENDING', 'BRL',
      ${snapshot.serviceDueCents}, ${BigInt(snapshot.platformMarginRateMicros)}, ${snapshot.platformMarginCents},
      ${snapshot.providerFeeCents}, ${snapshot.amountCents}, ${snapshot.tariff.id}::uuid, ${snapshot.tariff.effectiveFrom},
      ${snapshot.tariff.paymentMethod}, ${snapshot.tariff.cardRegion}, ${snapshot.tariff.installmentCount},
      ${snapshot.tariff.fixedFeeCents}, ${BigInt(snapshot.tariff.percentageRateMicros)}, ${snapshot.tariff.calculationRule},
      ${snapshot.chargeBusinessAt}, ${snapshot.requestFingerprint}, ${snapshot.createdBy}::uuid
    ) ON CONFLICT ("tenant_id", "yard_id", "intent_id", "operation") DO NOTHING
  `;
  if (inserted === 0) {
    const concurrent = await readSnapshot(tx, snapshot.tenantId, snapshot.yardId, snapshot.intentId, snapshot.operation);
    return replaySnapshot(concurrent, snapshot);
  }
  for (const part of snapshot.parts) {
    await tx.impoundPaymentLedgerPart.create({ data: {
      tenant_id: snapshot.tenantId,
      ledger_id: snapshot.id,
      kind: part.kind,
      amount_cents: part.amountCents,
      recipient_ref: part.recipientRef,
    } });
  }
  await tx.patioChargeOutbox.create({ data: {
    tenant_id: snapshot.tenantId,
    ledger_id: snapshot.id,
    kind: "patio_charge_create",
    reference: snapshot.externalReference,
  } });
  return { snapshot, replay: false };
}

function replaySnapshot(existing: ImpoundPaymentLedgerSnapshot | null, requested: ImpoundPaymentLedgerSnapshot) {
  if (!existing || !sameReplayInput(existing, requested)) {
    throw new ImpoundPaymentLedgerError(409, "ledger_replay_conflict", "The operation was replayed with a different payload.");
  }
  return { snapshot: existing, replay: true };
}

function sameReplayInput(existing: ImpoundPaymentLedgerSnapshot, requested: ImpoundPaymentLedgerSnapshot): boolean {
  const frozenTariff = existing.tariff;
  const requestedTariff = requested.tariff;
  if (
    existing.serviceDueCents !== requested.serviceDueCents ||
    existing.platformMarginRateMicros !== requested.platformMarginRateMicros ||
    existing.createdBy !== (requested.createdBy?.toLowerCase() ?? null) ||
    frozenTariff.paymentMethod !== requestedTariff.paymentMethod ||
    frozenTariff.cardRegion !== requestedTariff.cardRegion ||
    frozenTariff.installmentCount !== requestedTariff.installmentCount ||
    frozenTariff.calculationRule !== requestedTariff.calculationRule
  ) {
    return false;
  }

  // Compare the stored business inputs. A different effective tariff can change
  // the gross amount and fingerprint, but the original reference stays frozen.
  const sameTariff = frozenTariff.id === requestedTariff.id.toLowerCase();
  const sameEffectiveFrom = frozenTariff.effectiveFrom.getTime() === requestedTariff.effectiveFrom.getTime();
  const compatibleTariff = sameTariff
    ? sameEffectiveFrom && frozenTariff.fixedFeeCents === requestedTariff.fixedFeeCents &&
      frozenTariff.percentageRateMicros === requestedTariff.percentageRateMicros
    : !sameEffectiveFrom;
  if (!compatibleTariff) return false;

  const requestedParts = new Map(requested.parts.map((part) => [part.kind, part]));
  return existing.parts.length === requested.parts.length && existing.parts.every((part) => {
    const requestedPart = requestedParts.get(part.kind);
    return requestedPart !== undefined &&
      requestedPart.amountCents === part.amountCents && requestedPart.recipientRef === part.recipientRef;
  });
}

type LedgerRow = Prisma.ImpoundPaymentLedgerGetPayload<{ include: { parts: true } }>;

async function readSnapshot(tx: Prisma.TransactionClient, tenantId: string, yardId: string, intentId: string, operation: string): Promise<ImpoundPaymentLedgerSnapshot | null> {
  const row = await tx.impoundPaymentLedger.findUnique({
    where: { tenant_id_yard_id_intent_id_operation: { tenant_id: tenantId, yard_id: yardId, intent_id: intentId, operation } },
    include: { parts: { orderBy: { kind: "asc" } } },
  });
  return row ? mapRow(row) : null;
}

function mapRow(row: LedgerRow): ImpoundPaymentLedgerSnapshot {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    yardId: row.yard_id,
    intentId: row.intent_id,
    operation: row.operation,
    provider: "stripe",
    externalReference: row.external_reference,
    serviceDueCents: row.service_due_cents,
    platformMarginPercentage: microsToPercentage(Number(row.platform_margin_rate_micros)),
    platformMarginRateMicros: Number(row.platform_margin_rate_micros),
    platformMarginCents: row.platform_margin_cents,
    providerFeeCents: row.provider_fee_cents,
    amountCents: row.amount_cents,
    currency: "BRL",
    tariff: {
      id: row.tariff_id,
      provider: "stripe",
      currency: "BRL",
      paymentMethod: row.tariff_payment_method as ImpoundPaymentLedgerSnapshot["tariff"]["paymentMethod"],
      cardRegion: row.tariff_card_region as ImpoundPaymentLedgerSnapshot["tariff"]["cardRegion"],
      installmentCount: row.tariff_installment_count,
      fixedFeeCents: row.tariff_fixed_fee_cents,
      percentageRateMicros: Number(row.tariff_percentage_rate_micros),
      calculationRule: "gross_up_minimum_net_v1",
      effectiveFrom: row.tariff_effective_from,
      createdBy: null,
      createdAt: row.created_at,
    },
    chargeBusinessAt: row.charge_business_at,
    requestFingerprint: row.request_fingerprint,
    createdBy: row.created_by,
    parts: row.parts.map((part): LedgerPart => ({ kind: part.kind as LedgerPart["kind"], amountCents: part.amount_cents, recipientRef: part.recipient_ref })),
  };
}

function microsToPercentage(value: number): string {
  const whole = Math.floor(value / 1_000_000);
  const fraction = String(value % 1_000_000).padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}
