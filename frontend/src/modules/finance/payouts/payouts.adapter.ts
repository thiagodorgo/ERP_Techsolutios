import type { PayoutDetail, PayoutHoldReason, PayoutList, PayoutPart, PayoutRow, PayoutStatus, PayoutSummary, PayoutTotal } from "./payouts.types";

type Raw = Record<string, unknown>;

const STATUSES: readonly PayoutStatus[] = ["TO_PAY", "SENT", "SETTLED", "RETAINED", "RELEASED", "CANCELLED"];
const REASONS: readonly PayoutHoldReason[] = ["NO_RULE", "PENDING_ACCOUNT", "YARD_INACTIVE"];

// Resposta fora do contrato é erro, nunca linha a menos nem valor zero: numa lista de dinheiro, sumir com a linha que não se
// entendeu esconderia justamente o que precisa de atenção.
export class PayoutContractError extends Error {
  constructor() { super("Resposta dos repasses fora do contrato."); }
}
function fail(): never { throw new PayoutContractError(); }

function record(value: unknown): Raw { return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : fail(); }
function list(value: unknown): readonly unknown[] { return Array.isArray(value) ? value : fail(); }
function text(value: unknown): string { return typeof value === "string" && value.trim() !== "" ? value : fail(); }
function optional(value: unknown): string | null { return value === null || value === undefined || value === "" ? null : text(value); }
function money(value: unknown): string { return typeof value === "string" && /^-?\d+\.\d{2}$/.test(value) ? value : fail(); }
/** Só muda a representação de centavos para reais, sem passar por ponto flutuante. */
function centsAmount(value: unknown): string {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return fail();
  const padded = value.padStart(3, "0");
  return `${padded.slice(0, -2)}.${padded.slice(-2)}`;
}
function flag(value: unknown): boolean { return typeof value === "boolean" ? value : fail(); }
function monthCode(value: unknown): string { return typeof value === "string" && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value) ? value : fail(); }
function count(value: unknown): number { return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fail(); }
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T { return allowed.find((item) => item === value) ?? fail(); }
function reason(value: unknown): PayoutHoldReason | null { return value === null || value === undefined ? null : oneOf(value, REASONS); }
function total(value: unknown): PayoutTotal { const raw = record(value); return { amount: money(raw.amount), count: count(raw.count) }; }

export function adaptPayoutList(input: unknown): PayoutList {
  const raw = record(input);
  return {
    items: list(raw.items).map(adaptRow), page: count(raw.page), pageSize: count(raw.pageSize), total: count(raw.total),
    ...(raw.totalAmount === undefined ? {} : { totalAmount: money(raw.totalAmount) }),
  };
}

function adaptRow(input: unknown): PayoutRow {
  const raw = record(input);
  return {
    id: text(raw.id), payoutId: text(raw.payoutId), kind: oneOf(raw.kind, ["share", "hold"] as const),
    plate: optional(raw.vehiclePlate), processNumber: optional(raw.removalDocumentNumber),
    yardId: text(raw.yardId), yardName: text(raw.yardName), timezone: text(raw.timezone),
    recipientName: optional(raw.recipientName), paymentMethod: optional(raw.paymentMethod), paidAt: text(raw.paidAt),
    paidAmount: money(raw.paidAmount), gatewayFee: money(raw.gatewayFee), taxes: money(raw.taxes),
    percentage: optional(raw.percentage), amount: money(raw.amount), status: oneOf(raw.status, STATUSES), holdReason: reason(raw.holdReason),
  };
}

export function adaptPayoutSummary(input: unknown): PayoutSummary {
  const raw = record(input);
  return {
    toPay: total(raw.toPay), settled: total(raw.settled), retained: total(raw.retained), monthFees: total(raw.monthFees), monthTaxes: total(raw.monthTaxes),
    retainedByReason: list(raw.retainedByReason).map((item) => ({ ...total(item), reason: oneOf(record(item).reason, REASONS) })),
    months: list(raw.months).map((item) => {
      const month = record(item);
      return {
        month: /^\d{4}-\d{2}$/.test(String(month.month)) ? text(month.month) : fail(), yards: money(month.yards), retained: money(month.retained),
        organization: money(month.organization), platformMargin: money(month.platformMargin), charges: money(month.charges), gross: money(month.gross),
      };
    }),
    yards: list(raw.yards).map((item) => ({ id: text(record(item).id), name: text(record(item).name) })),
    // Servidor anterior sem este campo não fornece sinal; ausência não vira queda nem valor zero.
    yardMonthlyPayouts: (raw.yardMonthlyPayouts === undefined ? [] : list(raw.yardMonthlyPayouts)).map((input) => {
      const row = record(input);
      return {
        yardId: text(row.yardId), month: monthCode(row.month), closed: flag(row.closed),
        amount: centsAmount(row.payoutCents), previousAmount: row.previousPayoutCents === null ? null : centsAmount(row.previousPayoutCents),
        dropAlert: flag(row.dropAlert),
      };
    }),
  };
}

export function adaptPayoutDetail(input: unknown): PayoutDetail {
  const raw = record(input);
  const values = record(raw.calculation);
  return {
    id: text(raw.id),
    calculation: {
      gross: money(values.gross), platformMargin: money(values.platformMargin), serviceDue: money(values.serviceDue), gatewayFee: money(values.gatewayFee),
      invoiceTax: money(values.invoiceTax), municipalTax: money(values.municipalTax), distributableBase: money(values.distributableBase),
      yardPercentage: optional(values.yardPercentage), organizationNet: money(values.organizationNet),
    },
    parts: list(raw.parts).map((item): PayoutPart => {
      const part = record(item);
      return {
        id: text(part.id), kind: oneOf(part.kind, ["share", "hold"] as const), recipientName: optional(part.recipientName), percentage: optional(part.percentage),
        ruleVersion: part.ruleVersion === null ? null : count(part.ruleVersion), amount: money(part.amount), originalAmount: money(part.originalAmount),
        status: oneOf(part.status, STATUSES), holdReason: reason(part.holdReason),
      };
    }),
  };
}
