import { maskName } from "../parties/party.dto.js";
import { formatCents, parseCents } from "./billing/billing.money.js";
import { PAYMENT_RECEIPT_STATUSES, type PaymentReceiptBreakdown, type PaymentReceiptDataset, type PaymentReceiptFact, type PaymentReceiptItem, type PaymentReceiptReport, type PaymentReceiptStatus } from "./payment-receipts.types.js";
import { ReportError } from "./report.types.js";

// Montagem pura do relatório: sem banco nem ambiente, porque o teste da tela a usa como corpo da resposta e só tem os
// pacotes do frontend.

/** Só o crédito confirmado deste destinatário vira "recebido"; valor retido é devido, nunca recebido. */
function statusOf(fact: PaymentReceiptFact): PaymentReceiptStatus {
  // Evento assinado: o dinheiro sai no dia do estorno, sem reclassificar a entrada anterior.
  if (fact.partKind === "COUNTER_REVERSAL") return "RECEIVED";
  if (parseCents(fact.refundedAmount) >= parseCents(fact.amount)) return "REFUNDED";
  if (fact.partKind === "PLATFORM_MARGIN") return "PLATFORM_MARGIN";
  if (fact.partKind === "HOLD") {
    if (fact.partStatus === "DUE") return "RETAINED";
    if (fact.partStatus === "RELEASED") return "RELEASED";
    throw new Error("Unexpected payout hold status");
  }
  if (fact.creditedAmount !== null) return "RECEIVED";
  if (fact.partStatus === "SENT") return "SENT";
  if (fact.partStatus === "CALCULATED") return "TO_PAY";
  throw new Error("Unexpected payout part status");
}

function toItem(fact: PaymentReceiptFact, readPersonal: boolean): PaymentReceiptItem {
  const status = statusOf(fact);
  const open = parseCents(fact.amount) - parseCents(fact.refundedAmount);
  const received = status === "RECEIVED" ? parseCents(fact.creditedAmount!) - parseCents(fact.refundedAmount) : 0n;
  const pending = status === "RECEIVED" || status === "PLATFORM_MARGIN" || status === "REFUNDED" ? 0n : open;
  return {
    id: fact.id, paymentId: fact.paymentId, origin: fact.origin ?? "online", partKind: fact.partKind, holdReason: fact.holdReason, amount: fact.amount, refundedAmount: fact.refundedAmount,
    confirmedOn: fact.confirmedOn, recipientId: fact.recipientId,
    recipientName: readPersonal || fact.recipientKind !== "YARD" ? fact.recipientName : maskName(fact.recipientName ?? undefined),
    recipientKind: fact.recipientKind, issuedOn: fact.issuedOn, paidOn: fact.paidOn, vehiclePlate: fact.vehiclePlate,
    removalDocumentNumber: fact.removalDocumentNumber, branchId: fact.branchId, branchName: fact.branchName, yardId: fact.yardId, yardName: fact.yardName,
    paymentMethod: fact.paymentMethod, currency: fact.currency,
    receivedAmount: formatCents(received), pendingAmount: formatCents(pending), status,
  };
}

function breakdown<Key>(items: readonly PaymentReceiptItem[], keyOf: (item: PaymentReceiptItem) => Key): PaymentReceiptBreakdown<Key>[] {
  const groups = new Map<Key, { count: number; cents: bigint }>();
  for (const item of items) {
    const group = groups.get(keyOf(item)) ?? { count: 0, cents: 0n };
    groups.set(keyOf(item), { count: group.count + 1, cents: group.cents + parseCents(item.amount) });
  }
  return [...groups].map(([key, { count, cents }]) => ({ key, count, amount: formatCents(cents) }));
}

export function buildPaymentReceiptReport(dataset: PaymentReceiptDataset, options: { readonly status?: PaymentReceiptStatus; readonly readPersonal: boolean }): PaymentReceiptReport {
  const facts = options.status ? dataset.facts.filter((fact) => statusOf(fact) === options.status) : dataset.facts;
  const currencies = new Set([...facts.map((fact) => fact.currency), ...dataset.held.map((held) => held.currency)]);
  if (currencies.size > 1) throw new ReportError(409, "MIXED_CURRENCY", "mixed_currency", "O relatório contém mais de uma moeda.");
  const items = facts.map((fact) => toItem(fact, options.readPersonal));
  // Imposto, tarifa e total cobrado são do pagamento: uma vez por cobrança, por mais partes que ela tenha.
  const payments = [...new Map(facts.map((fact) => [fact.paymentId, fact])).values()];
  const sum = <Row>(rows: readonly Row[], pick: (row: Row) => string) => formatCents(rows.reduce((total, row) => total + parseCents(pick(row)), 0n));
  const pendingOf = (statuses: readonly PaymentReceiptStatus[]) => sum(items.filter((item) => statuses.includes(item.status)), (item) => item.pendingAmount);
  const byStatus = breakdown(items, (item) => item.status);
  return {
    items,
    totals: {
      currency: [...currencies][0] ?? null,
      parts: items.length,
      payments: payments.length,
      amount: sum(items, (item) => item.amount),
      received: sum(items, (item) => item.receivedAmount),
      toPay: pendingOf(["TO_PAY", "SENT", "RELEASED"]),
      retained: pendingOf(["RETAINED"]),
      refunded: sum(items, (item) => item.refundedAmount),
      platformMargin: formatCents(items.reduce((total, item) => item.status === "PLATFORM_MARGIN" ? total + parseCents(item.amount) - parseCents(item.refundedAmount) : total, 0n)),
      gross: sum(payments, (fact) => fact.grossAmount),
      gatewayFee: sum(payments, (fact) => fact.gatewayFee),
      invoiceTax: sum(payments, (fact) => fact.invoiceTax),
      municipalTax: sum(payments, (fact) => fact.municipalTax),
      byMethod: breakdown(items, (item) => item.paymentMethod)
        .sort((left, right) => Number(left.key === null) - Number(right.key === null) || (left.key ?? "").localeCompare(right.key ?? "")),
      byStatus: PAYMENT_RECEIPT_STATUSES.flatMap((status) => byStatus.filter((group) => group.key === status)),
    },
    heldPayments: { count: dataset.held.reduce((total, held) => total + held.count, 0), amount: sum(dataset.held, (held) => held.amount) },
  };
}
