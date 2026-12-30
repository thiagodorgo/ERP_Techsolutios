import { formatCents, parseCents } from "./billing.money.js";

export const HISTORICAL_BILLING_SCHEMAS = {
  veiculos: "veiculos@2",
  veiculos_itens: "veiculos_itens@1",
} as const;

export interface HistoricalBillingRecord {
  sourceSystem?: string;
  sourceTable: string;
  schemaVersion?: string;
  payload: unknown;
  /** Item da carga M03: dinheiro em centavos inteiros. Ausente ou falso: reais, como o antigo escrevia. */
  amountsInCents?: boolean;
  recordClass: string;
  periodState: string;
}

type HistoricalBillingProjection =
  | { kind: "pending_review" }
  | { kind: "excluded" }
  | {
      kind: "included";
      paymentDate: string;
      amount: string;
      unitAmount: string;
      quantity: string;
      description: string;
      chargeType: string;
      selected: boolean;
    };

export function historicalPayload(payload: unknown): Readonly<Record<string, unknown>> {
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
}

export function legacyKey(value: unknown): string | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === "string" && /^[1-9]\d*$/.test(value) ? value : null;
}

export function legacyCivilDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d:\d\d(?:\.\d+)?Z?)?$/.test(value)) return null;
  const civil = value.slice(0, 10);
  const date = new Date(`${civil}T00:00:00.000Z`);
  return !civil.startsWith("0000") && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === civil ? civil : null;
}

function legacyDecimal(value: unknown, scale: number, signed: boolean): string | null {
  if (typeof value === "number" && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER / 100)) return null;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const decimal = String(value);
  const match = /^(-?)(\d{1,18})(?:\.(\d{1,8}))?$/.exec(decimal);
  if (!match || (!signed && match[1]) || (match[3]?.length ?? 0) > scale) return null;
  return `${match[1]}${BigInt(match[2])}${match[3] ? `.${match[3]}` : ""}`;
}

function legacyMoney(value: unknown, inCents = false): string | null {
  if (inCents) return typeof value === "string" && /^-?\d{1,18}$/.test(value) ? formatCents(BigInt(value)) : null;
  const decimal = legacyDecimal(value, 2, true);
  if (decimal === null) return null;
  const [whole, fraction = ""] = decimal.split(".");
  return formatCents(parseCents(`${whole}.${fraction.padEnd(2, "0")}`));
}

function matchesQuantity(quantity: string, unitAmount: string, amount: string): boolean {
  const [whole, fraction = ""] = quantity.split(".");
  return BigInt(whole + fraction) * parseCents(unitAmount) === parseCents(amount) * 10n ** BigInt(fraction.length);
}

export function projectHistoricalBillingRecord(
  item: HistoricalBillingRecord,
  vehicle?: HistoricalBillingRecord,
): HistoricalBillingProjection {
  const pending = { kind: "pending_review" } as const;
  const excluded = { kind: "excluded" } as const;
  if (item.recordClass === "test" || vehicle?.recordClass === "test") return pending;
  if (item.sourceTable !== "veiculos_itens" || item.schemaVersion !== HISTORICAL_BILLING_SCHEMAS.veiculos_itens) return pending;
  const row = historicalPayload(item.payload);
  if (row.vei_apagado === "S") return excluded;
  if (!vehicle || vehicle.sourceTable !== "veiculos" || vehicle.schemaVersion !== HISTORICAL_BILLING_SCHEMAS.veiculos || vehicle.sourceSystem !== item.sourceSystem) return pending;
  const car = historicalPayload(vehicle.payload);
  const company = legacyKey(row.vei_empresa);
  const vehicleKey = legacyKey(row.vei_id_veic);
  if (!company || company !== legacyKey(car.ve_empresa) || !vehicleKey || vehicleKey !== legacyKey(car.ve_id)) return pending;
  if (car.ve_apagado === "S") return excluded;
  if (row.vei_apagado !== "N" || car.ve_apagado !== "N" || item.periodState !== "historical" || vehicle.periodState !== "historical") return pending;

  const paymentDate = legacyCivilDate(car.ve_data_pagto);
  const quantity = legacyDecimal(row.vei_quant_cobrada, 0, false);
  const unitAmount = legacyMoney(row.vei_valunit, item.amountsInCents);
  const amount = legacyMoney(row.vei_valtotal, item.amountsInCents);
  const { vei_descricao: description, vei_tipo_cobranca: chargeType, vei_selecionado: selected } = row;
  if (!paymentDate || quantity === null || unitAmount === null || amount === null || !matchesQuantity(quantity, unitAmount, amount)) return pending;
  if (typeof description !== "string" || !description.trim() || typeof chargeType !== "string" || !chargeType.trim() || (selected !== "S" && selected !== "N")) return pending;
  return { kind: "included", paymentDate, amount, unitAmount, quantity, description, chargeType, selected: selected === "S" };
}
