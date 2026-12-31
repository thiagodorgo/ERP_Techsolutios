import type { ReceiptHoldReason, ReceiptItem, ReceiptPart, ReceiptStatus } from "./payment-receipts.types";

// Os mesmos nomes da planilha exportada pelo servidor.
export const STATUS_LABEL: Readonly<Record<ReceiptStatus, string>> = {
  TO_PAY: "A repassar", SENT: "Enviado, sem confirmação", RECEIVED: "Recebido", RETAINED: "Retido",
  RELEASED: "Liberado, sem confirmação", REFUNDED: "Devolvido", PLATFORM_MARGIN: "Margem da plataforma",
};
/** Na linha da lista cabe o nome curto; o inteiro aparece ao passar o mouse e no detalhe. */
export const STATUS_SHORT: Readonly<Record<ReceiptStatus, string>> = { ...STATUS_LABEL, SENT: "Enviado", RELEASED: "Liberado", PLATFORM_MARGIN: "Margem" };
export const STATUS_TONE: Readonly<Record<ReceiptStatus, "info" | "success" | "danger" | "audit" | "warning">> = {
  TO_PAY: "info", SENT: "info", RECEIVED: "success", RETAINED: "danger", RELEASED: "warning", REFUNDED: "audit", PLATFORM_MARGIN: "audit",
};
export const STATUS_COLOR: Readonly<Record<ReceiptStatus, string>> = {
  TO_PAY: "var(--color-core-primary)", SENT: "var(--color-status-info)", RECEIVED: "var(--color-status-success)", RETAINED: "var(--color-status-danger)",
  RELEASED: "var(--color-status-warning)", REFUNDED: "var(--text-secondary)", PLATFORM_MARGIN: "var(--text-secondary)",
};
export const PART_LABEL: Readonly<Record<ReceiptPart, string>> = {
  COUNTER_REVERSAL: "Estorno de balcão",
  RULE: "Parte do pátio", RESIDUAL: "Parte da organização", PLATFORM_MARGIN: "Margem da plataforma", HOLD: "Valor retido", COUNTER: "Recebimento de balcão",
};
export const HOLD_LABEL: Readonly<Record<ReceiptHoldReason, string>> = {
  NO_RULE: "Pátio sem regra de repasse", PENDING_ACCOUNT: "Conta do destinatário sem confirmação", YARD_INACTIVE: "Pátio desativado",
};
const METHOD_LABEL: Readonly<Record<string, string>> = { pix: "PIX", credit_card: "Cartão de crédito", debit_card: "Cartão de débito", boleto: "Boleto", cash: "Dinheiro", card: "Cartão", transfer: "Transferência", check: "Cheque", unknown: "Sem forma identificada" };

export function methodLabel(method: string | null): string { return method === null ? "Não identificada" : METHOD_LABEL[method] ?? "Não identificada"; }
export function recipientLabel(row: Pick<ReceiptItem, "recipientName" | "part">): string {
  if (row.part === "COUNTER_REVERSAL") return PART_LABEL.COUNTER_REVERSAL;
  return row.recipientName ?? (row.part === "COUNTER" ? "Recebimento de balcão" : row.part === "PLATFORM_MARGIN" ? "Plataforma" : "Sem destinatário");
}
