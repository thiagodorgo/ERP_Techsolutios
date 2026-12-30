import type { PayoutHoldReason, PayoutMonth, PayoutRow, PayoutStatus, PayoutView } from "./payouts.types";

export const VIEW_LABEL: Readonly<Record<PayoutView, string>> = {
  to_pay: "A repassar", settled: "Repassado", retained: "Retido", month_fees: "Tarifas do mês", month_taxes: "Impostos do mês",
};
export const STATUS_LABEL: Readonly<Record<PayoutStatus, string>> = {
  TO_PAY: "A repassar", SENT: "Enviado", SETTLED: "Repassado", RETAINED: "Retido", RELEASED: "Liberado", CANCELLED: "Cancelado",
};
export const STATUS_TONE: Readonly<Record<PayoutStatus, "info" | "success" | "danger" | "audit">> = {
  TO_PAY: "info", SENT: "info", SETTLED: "success", RETAINED: "danger", RELEASED: "success", CANCELLED: "audit",
};

/** Por que o dinheiro está parado e o que resolve. */
export const HOLD_LABEL: Readonly<Record<PayoutHoldReason, { readonly reason: string; readonly next: string }>> = {
  NO_RULE: { reason: "Pátio sem regra de repasse", next: "Defina o percentual do pátio." },
  PENDING_ACCOUNT: { reason: "Conta do recebedor sem confirmação", next: "Confirme a conta do recebedor no pátio." },
  YARD_INACTIVE: { reason: "Pátio desativado", next: "Confira a situação do pátio." },
};

const METHOD_LABEL: Readonly<Record<string, string>> = { pix: "Pix", credit_card: "Cartão de crédito", debit_card: "Cartão de débito" };
export function methodLabel(method: string | null): string { return method === null ? "—" : METHOD_LABEL[method] ?? "Outro meio"; }

/** O recebedor da parte; sem regra, o valor retido ainda não tem dono. */
export function recipientLabel(row: Pick<PayoutRow, "recipientName">): string { return row.recipientName ?? "A definir"; }

export function monthLabel(month: string, form: "short" | "long"): string {
  const name = new Intl.DateTimeFormat("pt-BR", { month: form, timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`)).replace(".", "");
  return form === "long" ? `${name} de ${month.slice(0, 4)}` : `${name}/${month.slice(2, 4)}`;
}

/** O dia do pagamento no fuso do pátio, não no do aparelho. */
export function paidDay(instant: string, timezone: string): string {
  const date = new Date(instant);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("pt-BR", { timeZone: timezone }).format(date);
}

export const MONTH_PARTS = [
  { key: "yards", tone: "inflow", label: "Recebedores dos pátios" },
  { key: "retained", tone: "age-critical", label: "Retido" },
  { key: "organization", tone: "age-week", label: "Organização" },
  { key: "platformMargin", tone: "outflow", label: "Margem da plataforma" },
  { key: "charges", tone: "age-old", label: "Tarifa e impostos" },
] as const satisfies readonly { readonly key: keyof PayoutMonth; readonly tone: string; readonly label: string }[];
