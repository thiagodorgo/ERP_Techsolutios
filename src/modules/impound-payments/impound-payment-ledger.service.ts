import { createHash, randomUUID } from "node:crypto";

import { assertValidSplitChargeInput, calculatePlatformMarginCents, type SplitDestination } from "../subscription-billing/providers/payment/split-payment-provider.port.js";
import type { ProviderTariff } from "../subscription-billing/providers/provider-tariff.repository.js";
import { calculateStripeGrossUp } from "../subscription-billing/providers/provider-tariff.service.js";

export const STRIPE_MAX_CHARGE_CENTS = 99_999_999;

export type LedgerPart = Readonly<{ kind: "YARD" | "MANAGER" | "PLATFORM_MARGIN"; amountCents: number; recipientRef: string }>;

export type ImpoundPaymentLedgerSnapshot = Readonly<{
  id: string;
  tenantId: string;
  yardId: string;
  intentId: string;
  operation: string;
  provider: "stripe";
  externalReference: string;
  serviceDueCents: number;
  platformMarginPercentage: string;
  platformMarginRateMicros: number;
  platformMarginCents: number;
  providerFeeCents: number;
  amountCents: number;
  currency: "BRL";
  tariff: ProviderTariff;
  chargeBusinessAt: Date;
  requestFingerprint: string;
  createdBy: string | null;
  parts: readonly LedgerPart[];
}>;

export type CreateLedgerInput = Readonly<{
  tenantId: string;
  yardId: string;
  intentId: string;
  operation: string;
  serviceDueCents: number;
  platformMarginPercentage: string;
  yardAmountCents: number;
  managerAmountCents: number;
  yardRecipientRef: string;
  managerRecipientRef: string;
  /** A margem de conta única só admite o destino contábil interno. */
  platformRecipientRef?: string;
  /**
   * CA-4 / D-DONO-2912-TAXA-DA-PLATAFORMA-SO-PELO-STRIPE — a margem da plataforma só entra na COBRANÇA
   * (valor do pagador) quando a MESMA cobrança leva a divisão (split Stripe Connect). Sem divisão, o
   * pagador paga só dívida + tarifa e o livro grava margem 0 — "sem divisão não se cobra nem se finge".
   * Ausente = sem divisão (fail-closed): a margem não é cobrada nem lançada.
   */
  hasPlatformSplit?: boolean;
  tariff: ProviderTariff;
  chargeBusinessAt: Date;
  createdBy: string | null;
}>;

export interface ImpoundPaymentLedgerRepository {
  createOrReplay(snapshot: ImpoundPaymentLedgerSnapshot): Promise<{ snapshot: ImpoundPaymentLedgerSnapshot; replay: boolean }>;
}

export class ImpoundPaymentLedgerError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly reason: string;
  constructor(statusCode: number, code: string, message: string) { super(message); this.name = "ImpoundPaymentLedgerError"; this.statusCode = statusCode; this.code = code; this.reason = code; }
}

export class ImpoundPaymentLedgerService {
  constructor(private readonly repository: ImpoundPaymentLedgerRepository) {}

  createOrReplay(input: CreateLedgerInput) {
    return this.repository.createOrReplay(buildLedgerSnapshot(input));
  }
}

/** Computes the amount charged without creating a ledger or external reference. */
export function calculateLedgerChargeAmounts(
  input: Pick<CreateLedgerInput, "serviceDueCents" | "platformMarginPercentage" | "hasPlatformSplit" | "platformRecipientRef">
    & { readonly tariff: Pick<ProviderTariff, "fixedFeeCents" | "percentageRateMicros"> },
) {
  const platformMarginCents = input.hasPlatformSplit === true
    ? calculatePlatformMarginCents(input.serviceDueCents, input.platformMarginPercentage)
    : 0;
  if (platformMarginCents > 0 && input.platformRecipientRef !== undefined &&
      input.platformRecipientRef !== "PLATFORM_MARGIN") {
    throw new ImpoundPaymentLedgerError(422, "platform_margin_external_destination",
      "Platform margin can only be recorded in the ERP.");
  }
  const gross = calculateStripeGrossUp({
    serviceDueCents: input.serviceDueCents,
    platformMarginCents,
    fixedFeeCents: input.tariff.fixedFeeCents,
    percentageRateMicros: input.tariff.percentageRateMicros,
  });
  if (gross.amountCents > STRIPE_MAX_CHARGE_CENTS) {
    throw new ImpoundPaymentLedgerError(422, "amount_above_provider_limit", "The gross amount exceeds the Stripe charge limit.");
  }
  return { gross, platformMarginCents };
}

export function buildLedgerSnapshot(input: CreateLedgerInput): ImpoundPaymentLedgerSnapshot {
  const tariffMethod = input.tariff?.paymentMethod;
  if (
    (tariffMethod !== "pix" && tariffMethod !== "credit_card" && tariffMethod !== "boleto") ||
    (input.operation.startsWith("charge:") && input.operation !== `charge:${tariffMethod}`)
  ) {
    throw new ImpoundPaymentLedgerError(422, "provider_tariff_not_configured", "No provider tariff is effective for this payment method.");
  }

  const effectiveFrom = input.tariff.effectiveFrom?.getTime();
  const chargeBusinessAt = input.chargeBusinessAt?.getTime();
  if (!Number.isFinite(effectiveFrom) || !Number.isFinite(chargeBusinessAt) || effectiveFrom > chargeBusinessAt) {
    throw new ImpoundPaymentLedgerError(422, "provider_tariff_not_configured", "No provider tariff is effective for this charge.");
  }

  const { yardAmountCents, managerAmountCents, serviceDueCents } = input;
  if (![yardAmountCents, managerAmountCents, serviceDueCents].every(n => Number.isSafeInteger(n) && n >= 0) ||
      serviceDueCents === 0 || yardAmountCents + managerAmountCents !== serviceDueCents) {
    throw new ImpoundPaymentLedgerError(422, "ledger_amount_mismatch", "Yard and manager parts must equal the service due.");
  }

  const shouldChargePlatformMargin = input.hasPlatformSplit === true;
  const { gross, platformMarginCents } = calculateLedgerChargeAmounts(input);
  const parts: LedgerPart[] = [];
  if (yardAmountCents > 0) {
    parts.push({ kind: "YARD", amountCents: yardAmountCents, recipientRef: requiredServerRef(input.yardRecipientRef) });
  }
  if (managerAmountCents > 0) {
    parts.push({ kind: "MANAGER", amountCents: managerAmountCents, recipientRef: requiredServerRef(input.managerRecipientRef) });
  }
  if (platformMarginCents > 0) {
    parts.push({ kind: "PLATFORM_MARGIN", amountCents: platformMarginCents, recipientRef: "PLATFORM_MARGIN" });
  }
  const splitDestinations: readonly SplitDestination[] = parts.map((part) => ({ role: part.kind, recipientRef: part.recipientRef, amountCents: part.amountCents }));
  assertValidSplitChargeInput({
    customerId: "server-resolved-ledger-customer",
    amountCents: gross.amountCents,
    dueDate: input.chargeBusinessAt.toISOString().slice(0, 10),
    externalReference: "ledger-validation",
    method: tariffMethod,
    idempotencyKey: "ledger-validation",
    tenantId: input.tenantId,
    intentId: input.intentId,
    serviceDueCents: input.serviceDueCents,
    platformMarginPercentage: shouldChargePlatformMargin ? input.platformMarginPercentage : null,
    providerFeeCents: gross.providerFeeCents,
    destinations: splitDestinations,
  });
  const sum = parts.reduce((total, part) => total + part.amountCents, 0);
  const snapshot = {
    tenantId: input.tenantId,
    yardId: input.yardId,
    intentId: input.intentId,
    operation: input.operation,
    provider: "stripe" as const,
    serviceDueCents: input.serviceDueCents,
    platformMarginPercentage: shouldChargePlatformMargin ? input.platformMarginPercentage : "0",
    platformMarginRateMicros: percentageToMicros(shouldChargePlatformMargin ? input.platformMarginPercentage : "0"),
    platformMarginCents,
    providerFeeCents: gross.providerFeeCents,
    amountCents: gross.amountCents,
    currency: "BRL" as const,
    tariff: input.tariff,
    chargeBusinessAt: input.chargeBusinessAt,
    createdBy: input.createdBy,
    parts,
  };
  if (sum + snapshot.providerFeeCents !== snapshot.amountCents) {
    throw new ImpoundPaymentLedgerError(422, "ledger_amount_mismatch", "Ledger parts plus provider fee must equal the charged amount.");
  }
  const requestFingerprint = fingerprint(snapshot);
  return {
    ...snapshot,
    id: randomUUID(),
    requestFingerprint,
    externalReference: `pcl_${requestFingerprint.slice(0, 32)}`,
  };
}

function fingerprint(value: object): string {
  return createHash("sha256").update(JSON.stringify(value, (_key, item) => item instanceof Date ? item.toISOString() : item)).digest("hex");
}

function requiredServerRef(value: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new ImpoundPaymentLedgerError(422, "recipient_resolution_failed", "A server-resolved recipient is required.");
  return value;
}

function percentageToMicros(value: string): number {
  const match = /^(100(?:\.0{1,6})?|\d{1,2}(?:\.\d{1,6})?)$/.exec(value);
  if (!match) throw new ImpoundPaymentLedgerError(422, "platform_margin_invalid", "Platform margin must be a canonical percentage.");
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 1_000_000 + Number(fraction.padEnd(6, "0"));
}
