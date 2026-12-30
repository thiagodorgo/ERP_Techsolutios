// B-LEG-M13-01 (01d) — a folha das quatro relações de contas, no molde do sistema antigo. Mesmas colunas e mesma ordem do
// arquivo exportado; os totais são os do servidor. Aqui só se escreve o que veio pronto: nada é somado.
import type { FinancialReport, FinancialRow, FinancialView } from "./financial-reports.service";

type PrintColumn = { readonly label: string; readonly value: (row: FinancialRow, money: Money) => string; readonly align?: "right" | "center" };
type Money = (value: string | null, currency: string | null) => string;

/** Formata o decimal do servidor inteiro, inclusive quando o total não informa uma moeda única. */
export function formatReportMoney(value: string | null | undefined, currency: string | null): string {
  const decimal = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value?.trim() ?? "");
  if (!decimal) return "—";
  const [, sign, whole, fraction = ""] = decimal;
  const units = BigInt(whole);
  const signed = sign ? (units === 0n ? -0 : -units) : units;
  const formatter = new Intl.NumberFormat("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    ...(currency && /^[A-Z]{3}$/.test(currency) ? { style: "currency", currency } : {}),
  });
  return formatter.formatToParts(signed)
    .map((part) => part.type === "fraction" ? fraction.padEnd(2, "0") : part.value)
    .join("");
}

const civil = (value: string | null): string => (value ? value.slice(0, 10).split("-").reverse().join("/") : "");

const DOCUMENT: PrintColumn = { label: "Documento", value: (row) => row.document ?? "" };
const INSTALLMENT: PrintColumn = { label: "Parcela", value: (row) => row.installment, align: "center" };
const DUE: PrintColumn = { label: "Vencimento", value: (row) => civil(row.dueDate) };
const PAYMENT: PrintColumn = { label: "Pagamento", value: (row) => civil(row.paymentDate) };
const SUPPLIER: PrintColumn = { label: "Fornecedor", value: (row) => row.partyName ?? "" };
const CUSTOMER: PrintColumn = { label: "Cliente/Parceiro", value: (row) => row.partyName ?? "" };
const description = (label: string): PrintColumn => ({ label, value: (row) => row.description ?? "" });
const AMOUNT: PrintColumn = { label: "Valor", value: (row, money) => money(row.amount, row.currency), align: "right" };
const PAID: PrintColumn = { label: "Valor Pago", value: (row, money) => money(row.paidAmount, row.currency), align: "right" };
const TYPE: PrintColumn = { label: "Tipo Documento", value: (row) => row.documentType ?? "", align: "center" };
const HISTORY: PrintColumn = { label: "Histórico", value: (row) => row.history ?? "" };

export const FINANCIAL_PRINT_LAYOUT: Readonly<Record<FinancialView, { readonly title: string; readonly party: string; readonly columns: readonly PrintColumn[] }>> = {
  receivable_open: { title: "Relação de Contas a Receber", party: "Cliente", columns: [DOCUMENT, INSTALLMENT, DUE, CUSTOMER, AMOUNT, TYPE, HISTORY] },
  receivable_paid: { title: "Relação de Contas Recebidas", party: "Cliente", columns: [DOCUMENT, INSTALLMENT, PAYMENT, CUSTOMER, PAID, TYPE, HISTORY] },
  payable_open: { title: "Relação de Contas a Pagar", party: "Fornecedor", columns: [DOCUMENT, INSTALLMENT, DUE, SUPPLIER, description("Descrição da Despesa"), AMOUNT, TYPE, HISTORY] },
  payable_paid: { title: "Relação de Contas Pagas", party: "Fornecedor", columns: [DOCUMENT, INSTALLMENT, PAYMENT, SUPPLIER, description("Descrição"), PAID, TYPE, HISTORY] },
};

/** O que a pessoa escolheu, já com os nomes; o que ficou sem escolha sai como "Todos"/"Todas", como no sistema antigo. */
export type FinancialPrintFilters = {
  /** Cliente (a receber/recebidas) ou fornecedor (a pagar/pagas). */
  readonly party?: string; readonly documentType?: string; readonly history?: string; readonly costCenter?: string; readonly origin?: string; readonly account?: string;
  readonly from?: string; readonly to?: string; readonly basis: "due" | "issue";
  /** Recortes que o sistema antigo não tinha (filial, pátio, unidade, delegacia e busca): só saem quando usados. */
  readonly others: readonly (readonly [string, string])[];
};

export type FinancialSheet = {
  readonly title: string;
  readonly organizationName: string;
  readonly issuedAt: string;
  readonly filters: readonly (readonly [string, string])[];
  readonly columns: readonly { readonly label: string; readonly align?: "right" | "center" }[];
  readonly rows: readonly { readonly id: string; readonly cells: readonly string[] }[];
  readonly pendingReviewCount: number;
  readonly count: number;
  readonly total: string;
};

export function formatFinancialReportTotal(
  report: FinancialReport, paid: boolean, money: Money, singleCurrency: string | null,
): string {
  if (report.totalsByCurrency?.length) {
    return report.totalsByCurrency
      .map((group) => money(paid ? group.totalPaidAmount : group.totalAmount, group.currency))
      .join(" · ");
  }
  if (report.total > 0 && singleCurrency === null) return "—";
  return money(paid ? report.totalPaidAmount : report.totalAmount, singleCurrency ?? "BRL");
}

export function buildFinancialSheet(input: {
  readonly view: FinancialView; readonly report: FinancialReport; readonly filters: FinancialPrintFilters;
  readonly organizationName: string; readonly now: Date; readonly money: Money; readonly totalCurrency: string | null;
}): FinancialSheet {
  const { view, report, filters, money } = input;
  const layout = FINANCIAL_PRINT_LAYOUT[view];
  const paid = view.endsWith("_paid");
  const period = filters.from && filters.to
    ? `${civil(filters.from)} até ${civil(filters.to)}${!paid && filters.basis === "issue" ? " (data de emissão)" : ""}`
    : "Todo o período";
  const clock = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(input.now);
  const day = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo" }).format(input.now);
  return {
    title: layout.title,
    organizationName: input.organizationName,
    issuedAt: `Emitido em ${day} - ${clock}`,
    filters: [
      [layout.party, filters.party ?? "Todos"],
      ["Forma Pagto.", filters.documentType ?? "Todas"],
      ["Histórico", filters.history ?? "Todos"],
      ["Cent.Custo", filters.costCenter ?? "Todos"],
      ["Origem", filters.origin ?? "Todas"],
      ["Caixa", filters.account ?? "Todos"],
      ...filters.others,
      ["Período Selecionado", period],
    ],
    columns: layout.columns.map(({ label, align }) => ({ label, align })),
    rows: report.items.map((row) => ({ id: row.id, cells: layout.columns.map((column) => column.value(row, money)) })),
    pendingReviewCount: report.pendingReviewCount,
    count: report.total,
    total: formatFinancialReportTotal(report, paid, money, input.totalCurrency),
  };
}
