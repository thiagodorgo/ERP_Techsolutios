import { createHash } from "node:crypto";

import { OPEN_PROCESS_STATUSES, type ImpoundStatus } from "../impound/impound.types.js";
import type { ItemBillingMode } from "./charge.item-terms.js";
import { ChargeError, type EntryCompositionReceipt, type EntryExemptionReference, type RegisteredEntryExemption } from "./charge.types.js";

export type EntryBelowAllowancePolicy = "REJECT" | "ALLOW";
export const ENTRY_BELOW_ALLOWANCE_POLICY: EntryBelowAllowancePolicy = "REJECT";

export type ResolvedEntryItem = {
  readonly serviceCatalogId: string;
  readonly kind: "REMOVAL" | "ADDITIONAL";
  readonly billingMode: ItemBillingMode;
  readonly informedQuantity: string;
  readonly unitAmount: string;
  readonly freeAllowance: string | null;
  readonly quantityCap: string | null;
};

export type EntryCompositionInput = {
  readonly items?: readonly ResolvedEntryItem[];
  readonly exemptionReason?: string;
};

export type ValidatedEntryComposition = {
  readonly items: readonly ResolvedEntryItem[];
  readonly exemptionReason?: string;
};

export class ChargeEntryError extends ChargeError {
  constructor(
    readonly statusCode: number,
    readonly reason: string,
    message: string,
  ) {
    super(statusCode, "CHARGE_INVALID", reason, message);
    this.name = "ChargeEntryError";
  }
}

export class ChargeEntryItemError extends ChargeEntryError {
  constructor(
    statusCode: number,
    reason: string,
    message: string,
    readonly itemIndex: number,
    readonly serviceCatalogId?: string,
  ) {
    super(statusCode, reason, message);
    this.name = "ChargeEntryItemError";
  }
}

/** Itens da entrada só entram na guia enquanto o veículo está sob a guarda; depois da saída a conta já foi fechada. */
export function assertEntryStillInCustody(status: string): void {
  if (OPEN_PROCESS_STATUSES.has(status as ImpoundStatus)) return;
  throw new ChargeError(409, "CHARGE_CONFLICT", "process_left_custody", "O veículo já saiu do pátio. Não é possível lançar itens da entrada neste processo.");
}

/** A isenção registrada na entrada continua valendo: nenhuma via lança a remoção por cima dela. */
export function assertEntryNotExempt(receipt: { readonly exempt: boolean } | undefined): void {
  if (!receipt?.exempt) return;
  throw new ChargeError(409, "CHARGE_CONFLICT", "entry_exempted", "A entrada foi registrada com isenção. A remoção não é cobrada neste processo.");
}

/** Uma guia vazia só pode usar a isenção registrada, com motivo, autoria e referência íntegros. */
export function registeredEntryExemption(receipt: EntryCompositionReceipt | undefined): RegisteredEntryExemption | undefined {
  const reason = receipt?.exemptionReason?.trim();
  if (!receipt?.exempt || !reason || reason.length < 5 || reason.length > 500 ||
      !receipt.actorUserId?.trim() || !receipt.clientActionId?.trim() || receipt.chargeIds.length !== 0 ||
      !Number.isFinite(receipt.createdAt.getTime())) return undefined;
  return { reason, actorUserId: receipt.actorUserId, clientActionId: receipt.clientActionId, registeredAt: receipt.createdAt.toISOString() };
}

/** O motivo livre fica só no recibo: o evento aponta para esse registro imutável. */
export function entryExemptionEventReference(exemption: EntryExemptionReference) {
  return { actorUserId: exemption.actorUserId, clientActionId: exemption.clientActionId, registeredAt: exemption.registeredAt };
}

/** Só a remoção que faltou pode entrar depois de a composição estar registrada; o resto segue sendo um ato único. */
export function isMissingRemovalOnly(input: { readonly charges: readonly { readonly kind: string }[]; readonly exemptionReason?: string }): boolean {
  return input.exemptionReason === undefined && input.charges.length === 1 && input.charges[0]?.kind === "REMOVAL";
}

/** A remoção que faltou guarda a chave na própria cobrança: o reenvio devolve a mesma linha, outro pedido é recusado. */
export function assertSameMissingRemoval(
  stored: { readonly charge: { readonly processId: string }; readonly createdBy?: string; readonly manualRequestHash: string },
  input: { readonly processId: string; readonly actorUserId: string; readonly requestHash: string },
): void {
  if (stored.charge.processId === input.processId && stored.createdBy === input.actorUserId && stored.manualRequestHash === input.requestHash) return;
  throw entryKeyReusedError();
}

export function entryKeyReusedError(): ChargeError {
  return new ChargeError(409, "CHARGE_CONFLICT", "idempotency_key_reused", "The idempotency key was already used with another request.");
}

class ExactDecimal {
  private constructor(private readonly units: bigint, private readonly scale: number) {}

  static parse(value: string): ExactDecimal {
    const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value.trim());
    if (!match) throw new ChargeEntryError(400, "invalid_quantity", "Quantity must be a non-negative decimal.");
    const fraction = match[2] ?? "";
    return new ExactDecimal(BigInt(`${match[1]}${fraction}`), fraction.length);
  }

  compare(other: ExactDecimal): number {
    const scale = Math.max(this.scale, other.scale);
    const left = this.units * (10n ** BigInt(scale - this.scale));
    const right = other.units * (10n ** BigInt(scale - other.scale));
    return left < right ? -1 : left > right ? 1 : 0;
  }

  isZero(): boolean { return this.units === 0n; }
  isInteger(): boolean { return this.scale === 0 || this.units % (10n ** BigInt(this.scale)) === 0n; }
}

export function validateEntryComposition(
  input: EntryCompositionInput,
  belowAllowancePolicy: EntryBelowAllowancePolicy = ENTRY_BELOW_ALLOWANCE_POLICY,
): ValidatedEntryComposition {
  const items = input.items ?? [];
  const exemptionReason = input.exemptionReason?.trim();
  // M03-03c items xor exemption
  if (items.length === 0 && !exemptionReason) throw new ChargeEntryError(422, "no_charge_items", "Entry composition requires items or an exemption.");
  if (items.length > 0 && exemptionReason) throw new ChargeEntryError(422, "exemption_with_items", "Entry composition cannot combine items and an exemption.");
  if (exemptionReason && (exemptionReason.length < 5 || exemptionReason.length > 500)) {
    throw new ChargeEntryError(422, "invalid_exemption_reason", "Exemption reason must contain 5 to 500 characters.");
  }

  items.forEach((item, itemIndex) => {
    try {
      validateItem(item, belowAllowancePolicy);
    } catch (error) {
      if (error instanceof ChargeEntryError) {
        throw new ChargeEntryItemError(error.statusCode, error.reason, error.message, itemIndex, item.serviceCatalogId);
      }
      throw error;
    }
  });
  return { items, exemptionReason: exemptionReason || undefined };
}

function validateItem(item: ResolvedEntryItem, belowAllowancePolicy: EntryBelowAllowancePolicy): void {
  if (item.billingMode === "DAILY") throw new ChargeEntryError(422, "daily_item_is_engine_only", "Daily charges are created by the accrual engine.");
  const quantity = ExactDecimal.parse(item.informedQuantity);
  if ((item.billingMode === "DISTANCE" || item.billingMode === "HOURLY") && quantity.isZero()) {
    throw new ChargeEntryError(422, "zero_quantity", "Quantity must be greater than zero.");
  }
  if (item.billingMode === "DISTANCE" && item.freeAllowance) {
    const distance = quantity;
    const freeAllowance = ExactDecimal.parse(item.freeAllowance);
    if (belowAllowancePolicy === "REJECT" && distance.compare(freeAllowance) < 0) {
      throw new ChargeEntryError(422, "quantity_below_allowance", "Distance is below the configured allowance.");
    }
  }
  if (item.billingMode === "AMOUNT" && ExactDecimal.parse(item.unitAmount).isZero()) {
    throw new ChargeEntryError(422, "invalid_unit_amount", "Amount must be greater than zero.");
  }
  if (item.billingMode === "UNIT" && (quantity.isZero() || !quantity.isInteger())) {
    throw new ChargeEntryError(422, "invalid_quantity", "Unit quantity must be a positive integer.");
  }
}

export function canonicalEntryRequestHash(input: unknown): string {
  return createHash("sha256").update(stableJson(input)).digest("hex");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
