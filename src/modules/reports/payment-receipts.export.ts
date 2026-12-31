import { buildXlsx, csvCell } from "./report.export.js";
import type { PaymentReceiptFilters, PaymentReceiptItem, PaymentReceiptReport, PaymentReceiptStatus } from "./payment-receipts.types.js";
import type { ReportExportFile, ReportExportFormat } from "./report.types.js";

const STATUS_LABELS: Readonly<Record<PaymentReceiptStatus, string>> = {
  TO_PAY: "A repassar",
  SENT: "Enviado, sem confirmação",
  RECEIVED: "Recebido",
  RETAINED: "Retido",
  RELEASED: "Liberado, sem confirmação",
  REFUNDED: "Devolvido",
  PLATFORM_MARGIN: "Margem da plataforma",
};
const PART_LABELS: Readonly<Record<PaymentReceiptItem["partKind"], string>> = {
  COUNTER_REVERSAL: "Estorno de balcão",
  RULE: "Parte do pátio", RESIDUAL: "Parte da organização", PLATFORM_MARGIN: "Margem da plataforma", HOLD: "Valor retido", COUNTER: "Recebimento de balcão",
};
const HOLD_LABELS = { NO_RULE: "Sem regra de repasse", PENDING_ACCOUNT: "Conta pendente", YARD_INACTIVE: "Pátio inativo" } as const;
const METHOD_LABELS: Readonly<Record<string, string>> = { pix: "PIX", credit_card: "Cartão de crédito", debit_card: "Cartão de débito", boleto: "Boleto", cash: "Dinheiro", card: "Cartão", transfer: "Transferência", check: "Cheque" };

const COLUMNS: readonly (readonly [string, (item: PaymentReceiptItem) => string])[] = [
  ["Emissão", (item) => item.issuedOn],
  ["Pagamento", (item) => item.paidOn],
  ["Origem", (item) => item.origin === "counter" ? "Balcão" : "On-line"],
  ["Placa", (item) => item.vehiclePlate ?? ""],
  ["DRV", (item) => item.removalDocumentNumber ?? ""],
  ["Filial", (item) => item.branchName ?? ""],
  ["Pátio", (item) => item.yardName],
  ["Destinatário", (item) => item.recipientName ?? "Sem destinatário"],
  ["Parte", (item) => PART_LABELS[item.partKind]],
  ["Forma", (item) => methodLabel(item.paymentMethod)],
  ["Valor", (item) => item.amount],
  ["Recebido", (item) => item.receivedAmount],
  ["Pendente", (item) => item.pendingAmount],
  ["Devolvido", (item) => item.refundedAmount],
  ["Situação", (item) => STATUS_LABELS[item.status]],
  ["Motivo da retenção", (item) => (item.holdReason ? HOLD_LABELS[item.holdReason] : "")],
  ["Confirmado em", (item) => item.confirmedOn ?? ""],
];
const MONEY_COLUMNS = new Set(["Valor", "Recebido", "Pendente", "Devolvido"]);

function methodLabel(method: string | null): string {
  return method === null ? "Não identificada" : METHOD_LABELS[method] ?? "Não identificada";
}

export function buildPaymentReceiptsExport(format: ReportExportFormat, report: PaymentReceiptReport, filters: PaymentReceiptFilters): ReportExportFile {
  const { totals, heldPayments } = report;
  const headers = COLUMNS.map(([label]) => label);
  const line = (label: string, value: string) => headers.map((header, index) => (index === 0 ? label : header === "Valor" ? value : ""));
  const rows = [
    ...report.items.map((item) => COLUMNS.map(([, cell]) => cell(item))),
    line("TOTAL", totals.amount),
    line("Recebido", totals.received),
    line("A repassar", totals.toPay),
    line("Retido", totals.retained),
    line("Devolvido", totals.refunded),
    line("Margem da plataforma", totals.platformMargin),
    line("Total cobrado", totals.gross),
    line("Tarifa", totals.gatewayFee),
    line("Imposto da nota", totals.invoiceTax),
    line("Imposto municipal", totals.municipalTax),
    line("Pago e ainda não distribuído", heldPayments.amount),
  ];
  const fileName = `recebimentos-${filters.from}-a-${filters.to}.${format}`;
  if (format === "xlsx") {
    const cells = rows.map((row) => row.map((value, index) =>
      moneyCell(value, headers[index]!) ? { decimal: value } : value,
    ));
    return { body: buildXlsx(headers, cells, { merges: [] }), contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", fileName, rowCount: report.items.length };
  }
  // Só decimais canônicos nas colunas monetárias são números; texto continua escapado por csvCell.
  const csv = [headers, ...rows].map((row) => row.map((value, index) =>
    moneyCell(value, headers[index]!) ? value : csvCell(value),
  ).join(";")).join("\r\n");
  return { body: Buffer.from(`\ufeff${csv}`, "utf8"), contentType: "text/csv; charset=utf-8", fileName, rowCount: report.items.length };
}

function moneyCell(value: string, header: string): boolean {
  return MONEY_COLUMNS.has(header) && /^-?\d+\.\d{2}$/.test(value);
}
