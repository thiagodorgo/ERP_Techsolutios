import { FISCAL_SITUATION, formatCents, formatDateTime, formatDay, situationOf } from "./fiscal-documents.labels";
import type { FiscalReport } from "./fiscal-documents.types";
import { appliedPeriod, type FiscalFilter } from "./fiscal-filter";

// B-LEG-M07-07 (07b) — a folha do relatório da lista, no molde do sistema anterior (logo, situação filtrada, período, data
// e hora; colunas Num. Nota, Emissão, Placa, Nome, Valor e Status; totais no fim). O impresso e a planilha recebem ESTA
// mesma folha, montada de um só retrato do servidor: não há segunda conta nem segunda leitura.

export type FiscalReportSheet = {
  readonly organizationName: string;
  readonly title: string;
  readonly scope: readonly (readonly [label: string, value: string])[];
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly totals: readonly (readonly [label: string, value: string])[];
};

export const FISCAL_REPORT_COLUMNS = ["Num. Nota", "Emissão", "Placa", "Nome", "Valor", "Status"] as const;
export const FISCAL_REPORT_AMOUNT_COLUMN = 4;

const civil = (day: string) => day.split("-").reverse().join("/");

export function periodText(filter: Pick<FiscalFilter, "from" | "to">): string {
  const period = appliedPeriod(filter);
  if (!period) return "Todo o período";
  return period.from === period.to ? civil(period.from) : `${civil(period.from)} a ${civil(period.to)}`;
}

export function buildFiscalReportSheet(report: FiscalReport, input: { readonly organizationName: string; readonly filter: FiscalFilter; readonly yardName: string | null; readonly singleProcess: boolean }): FiscalReportSheet {
  const { filter } = input;
  const scope: (readonly [string, string])[] = [
    ["Situação", filter.status ? FISCAL_SITUATION[filter.status].label : "Todas"],
    ["Período", periodText(filter)],
  ];
  if (filter.yardId) scope.push(["Pátio", input.yardName ?? "Pátio selecionado"]);
  if (input.singleProcess) scope.push(["Processo", "Somente as notas de um processo"]);
  if (filter.archived) scope.push(["Arquivadas", "Somente as notas arquivadas"]);
  if (filter.q) scope.push(["Busca", filter.q]);
  scope.push(["Data e hora da impressão", formatDateTime(report.generatedAt)]);
  return {
    organizationName: input.organizationName,
    title: "Relatório de Documentos Fiscais",
    scope,
    columns: FISCAL_REPORT_COLUMNS,
    rows: report.items.map((item) => [item.number ?? "Sem número", formatDay(item.issuedAt), item.plate ?? "—", item.partyName ?? "—", formatCents(item.amountCents), FISCAL_SITUATION[situationOf(item)].label]),
    totals: [
      ["Quantidade de notas", String(report.totalItems)],
      ["Valor total", formatCents(report.totalAmountCents)],
    ],
  };
}

/** Texto que a planilha executaria como fórmula ganha um apóstrofo: nome e número de nota vêm de fora do sistema. */
const plain = (value: string) => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

export function fiscalReportCsvRows(sheet: FiscalReportSheet): readonly (readonly string[])[] {
  return [[sheet.title], [sheet.organizationName], ...sheet.scope, [], sheet.columns, ...sheet.rows, [], ...sheet.totals].map((row) => row.map(plain));
}

export function fiscalReportRefusal(error: unknown): string {
  const { reason, status } = (error ?? {}) as { reason?: unknown; status?: unknown };
  if (reason === "report_limit_exceeded") return "O relatório vai até 100 notas, e este filtro tem mais. Escolha um período menor ou uma situação.";
  if (status === 403) return "O seu perfil não pode imprimir nem exportar esta lista.";
  return "Não foi possível preparar o relatório, e nada foi gerado. Tente de novo em instantes.";
}

export const REPORT_CHANGED = "As notas mudaram enquanto o relatório era preparado, e nada foi gerado. A lista foi atualizada: confira e tente de novo.";
