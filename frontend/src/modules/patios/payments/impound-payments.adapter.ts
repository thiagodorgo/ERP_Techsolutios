import {
  IMPOUND_PAYMENT_STATUSES,
  type ImpoundPayment,
  type ImpoundPaymentStatus,
  type KnownImpoundPaymentStatus,
} from "./impound-payments.types";

const STATUS_LABELS: Record<ImpoundPaymentStatus, string> = {
  pending: "Pendente",
  cancel_requested: "Cancelamento solicitado",
  cancelled: "Cancelada",
  expired: "Expirada",
  settled: "Liquidada",
  funds_held: "Valor retido",
  disputed: "Em contestação",
  reversed: "Devolvida",
  unknown: "Situação desconhecida",
};

const HELD_REASON_LABELS: Readonly<Record<string, string>> = {
  amount_short: "Valor pago abaixo do devido",
  overpayment: "Valor pago acima do devido",
  duplicate_payment: "Pagamento em duplicidade",
  paid_after_cancel: "Pagamento recebido após o cancelamento",
  paid_after_expire: "Pagamento recebido após o vencimento",
  paid_after_manual_settlement: "Pagamento recebido após a quitação no balcão",
  paid_after_reversal: "Pagamento recebido após a devolução",
  reversal_remainder: "Saldo remanescente de uma devolução",
  refund_requested: "Devolução solicitada",
  refund_unclassified: "Devolução aguardando classificação",
  chargeback_disputed: "Pagamento em contestação",
  yard_account_unavailable: "Pátio sem conta de recebimento na hora do pagamento",
  period_closed: "Mês fechado no Financeiro na hora do pagamento",
  settlement_blocked: "A quitação estava impedida na hora do pagamento",
};

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function readString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function readNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readCents(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
}

function readMethods(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function readScope(value: unknown): ImpoundPayment["accountScope"] {
  return value === "group" || value === "organization" ? value : null;
}

function readUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

export function isKnownStatus(value: unknown): value is KnownImpoundPaymentStatus {
  return typeof value === "string" && (IMPOUND_PAYMENT_STATUSES as readonly string[]).includes(value);
}

export function impoundPaymentStatusLabel(status: ImpoundPaymentStatus): string {
  return STATUS_LABELS[status];
}

export function impoundPaymentHeldReasonLabel(reason: string | null): string | null {
  if (!reason) return null;
  return HELD_REASON_LABELS[reason] ?? "Motivo informado pelo provedor";
}

export function adaptImpoundPayment(raw: unknown): ImpoundPayment {
  const r: Record<string, unknown> = asRecord(raw);
  const status: ImpoundPaymentStatus = isKnownStatus(r.status) ? r.status : "unknown";
  const payment: ImpoundPayment = {
    id: readString(r.id),
    status,
    cancelReason: readNullableString(r.cancelReason),
    currency: readString(r.currency, "BRL"),
    amountCents: readCents(r.amountCents),
    amountLabel: readString(r.amountLabel),
    paidCents: readCents(r.paidCents),
    appliedCents: readCents(r.appliedCents),
    heldCents: readCents(r.heldCents),
    heldReason: readNullableString(r.heldReason),
    refundedCents: readCents(r.refundedCents),
    methods: readMethods(r.methods),
    payerName: readString(r.payerName),
    payerDocument: readString(r.payerDocument),
    accountScope: readScope(r.accountScope),
    payUrl: readUrl(r.payUrl),
    pixCopyPaste: readNullableString(r.pixCopyPaste),
    expiresAt: readString(r.expiresAt),
    settledAt: readNullableString(r.settledAt),
    reversedAt: readNullableString(r.reversedAt),
    createdAt: readString(r.createdAt),
  };
  return payment;
}
