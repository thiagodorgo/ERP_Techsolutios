import {
  formatMonthlyAuthorityCents,
  formatMonthlyAuthorityCivilDate,
  monthlyAuthorityColumns,
  monthlyAuthorityGroups,
  type MonthlyAuthorityCoverage,
  type MonthlyAuthorityGroupLabels,
  type MonthlyAuthorityPeriod,
  type MonthlyAuthorityRow,
  type MonthlyAuthorityTotals,
} from "./monthly-authority.types.js";
import { buildXlsx, type XlsxCell } from "./report.export.js";

interface MonthlyAuthoritySheet {
  readonly period: MonthlyAuthorityPeriod;
  readonly rows: readonly MonthlyAuthorityRow[];
  readonly totals: MonthlyAuthorityTotals;
  readonly groupLabels?: MonthlyAuthorityGroupLabels;
  readonly coverage?: MonthlyAuthorityCoverage;
}

export function buildMonthlyAuthorityXlsx(sheet: MonthlyAuthoritySheet): Buffer {
  const from = formatMonthlyAuthorityCivilDate(sheet.period.from);
  const through = formatMonthlyAuthorityCivilDate(sheet.period.through);
  if (!from || !through || sheet.period.from > sheet.period.through) {
    throw new Error("monthly_authority_invalid_period");
  }

  const title = sheetLine("RELATÓRIO MENSAL DE INFORMAÇÕES");
  const period = sheetLine(`Período de ${from} a ${through}`);
  const groups = sheetLine();
  groups[10] = "Dados do Proprietário";
  groups[12] = "Dados do Condutor/Responsável";
  monthlyAuthorityGroups.forEach(({ key, label }, index) => {
    groups[14 + 2 * index] = sheet.groupLabels?.[key] ?? label;
  });

  const rows = sheet.rows.map((row) => monthlyAuthorityColumns.map(({ key, format }): XlsxCell => {
    const value = row[key];
    if (value == null) return "";
    return format === "money" || format === "quantity" ? { decimal: value } : value;
  }));

  const footers = [
    footerLine("Quantidade de Veículos Recolhidos no Período", String(sheet.totals.collected)),
    footerLine("Quantidade de Veículos Liberados no Período", String(sheet.totals.released)),
    footerLine("Veículos em Pátio", String(sheet.totals.inYard)),
    footerLine("Valores Recebidos", { decimal: formatMonthlyAuthorityCents(sheet.totals.receivedCents) }),
  ];
  const merges = [
    "A1:AP1", "A2:AP2", "K3:L3", "M3:N3", "O3:P3", "Q3:R3", "S3:T3",
    "U3:V3", "W3:X3", "Y3:Z3", "AA3:AB3",
    ...footers.map((_, index) => {
      const line = 5 + rows.length + index;
      return `A${line}:D${line}`;
    }),
  ];

  const highlightedCells = new Set<string>();
  sheet.rows.forEach((row, index) => {
    if (row.receiptsPartial) highlightedCells.add(`AD${index + 5}`);
  });
  const notes = [];
  if (sheet.coverage?.receiptsPartial || highlightedCells.size) notes.push("Cobertura parcial de valores recebidos.");
  if (highlightedCells.size) notes.push("A coluna Valor Recebido destaca as fichas com cobertura parcial.");
  if (sheet.coverage?.custodyPartial) notes.push("Cobertura parcial de custódia por pátio.");
  if (sheet.coverage?.groupClassificationPending) notes.push("Pares L3–L7 aguardam definição do cadastro.");
  if (sheet.coverage?.personalFieldsPending) notes.push("Nomes e CPF/CNPJ aguardam autorização para a prestação ao órgão.");
  const coverage = notes.length ? [sheetLine(notes.join(" "))] : [];
  if (coverage.length) {
    const line = 5 + rows.length + footers.length;
    merges.push(`A${line}:AP${line}`);
  }

  const headers = monthlyAuthorityColumns.map(({ label }) => label);
  return buildXlsx(title, [period, groups, headers, ...rows, ...footers, ...coverage], { merges, highlightedCells });
}

function sheetLine(first = ""): string[] {
  return monthlyAuthorityColumns.map((_, index) => index === 0 ? first : "");
}

function footerLine(label: string, value: XlsxCell): XlsxCell[] {
  const row: XlsxCell[] = sheetLine(label);
  row[4] = value;
  return row;
}
