import { RECEIPT_STATUSES, type ReceiptGroup, type ReceiptHoldReason, type ReceiptItem, type ReceiptPart, type ReceiptReport, type ReceiptStatus } from "./payment-receipts.types";

type Raw = Record<string, unknown>;

const PARTS: readonly ReceiptPart[] = ["RULE", "RESIDUAL", "PLATFORM_MARGIN", "HOLD", "COUNTER", "COUNTER_REVERSAL"];
const HOLDS: readonly ReceiptHoldReason[] = ["NO_RULE", "PENDING_ACCOUNT", "YARD_INACTIVE"];

/** Resposta fora do contrato é erro, inclusive uma linha só: a tela nunca mostra lista que não fecha com o total. */
export function adaptReceiptReport(input: unknown): ReceiptReport {
  const raw = record(record(input)?.data);
  const totals = record(raw?.totals);
  const held = record(raw?.heldPayments);
  if (!raw || !totals || !held || !Array.isArray(raw.items)) throw outOfContract();
  return {
    items: raw.items.map(adaptItem),
    total: count(raw.total),
    limit: count(raw.limit),
    offset: count(raw.offset),
    currency: text(totals.currency),
    totals: {
      parts: count(totals.parts), payments: count(totals.payments), amount: money(totals.amount), received: money(totals.received),
      toPay: money(totals.toPay), retained: money(totals.retained), refunded: money(totals.refunded), platformMargin: money(totals.platformMargin),
      gross: money(totals.gross), gatewayFee: money(totals.gatewayFee), invoiceTax: money(totals.invoiceTax), municipalTax: money(totals.municipalTax),
      byMethod: groups(totals.byMethod, text),
      byStatus: groups(totals.byStatus, status),
    },
    held: { count: count(held.count), amount: money(held.amount) },
  };
}

function adaptItem(input: unknown): ReceiptItem {
  const raw = record(input);
  const id = text(raw?.id);
  const yardName = text(raw?.yardName);
  const issuedOn = text(raw?.issuedOn);
  const paidOn = text(raw?.paidOn);
  if (!raw || !id || !yardName || !issuedOn || !paidOn) throw outOfContract();
  return {
    id, yardName, issuedOn, paidOn,
    origin: oneOf(["counter", "online"] as const, raw.origin ?? "online"),
    part: oneOf(PARTS, raw.partKind),
    status: status(raw.status),
    holdReason: raw.holdReason === null ? null : oneOf(HOLDS, raw.holdReason),
    amount: money(raw.amount), receivedAmount: money(raw.receivedAmount), pendingAmount: money(raw.pendingAmount), refundedAmount: money(raw.refundedAmount),
    confirmedOn: text(raw.confirmedOn),
    recipientId: text(raw.recipientId), recipientName: text(raw.recipientName),
    plate: text(raw.vehiclePlate), removalNumber: text(raw.removalDocumentNumber), branchName: text(raw.branchName), method: text(raw.paymentMethod),
  };
}

function groups<Key>(input: unknown, keyOf: (value: unknown) => Key): readonly ReceiptGroup<Key>[] {
  if (!Array.isArray(input)) throw outOfContract();
  return input.map((item) => { const raw = record(item); return { key: keyOf(raw?.key), count: count(raw?.count), amount: money(raw?.amount) }; });
}

function outOfContract(): Error { return new Error("Resposta dos recebimentos fora do contrato."); }
function oneOf<Value extends string>(values: readonly Value[], input: unknown): Value {
  const found = values.find((value) => value === input);
  if (!found) throw outOfContract();
  return found;
}
function status(value: unknown): ReceiptStatus { return oneOf(RECEIPT_STATUSES, value); }
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw outOfContract();
  return value;
}
function money(value: unknown): string {
  if (typeof value !== "string" || !/^-?\d+\.\d{2}$/.test(value)) throw outOfContract();
  return value;
}
function text(value: unknown): string | null { return typeof value === "string" && value.trim() !== "" ? value : null; }
function record(value: unknown): Raw | null { return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null; }
