// B-LEG-M13-01 (01c) — os filtros da aba "A receber" / "A pagar" levados ao relatório de contas, onde a exportação
// acontece. O relatório lê e soma no servidor; nada se calcula aqui. Filtro que ele não tem não é ignorado em silêncio.
import { financialFiltersFromSearch, searchFromFinancialFilters } from "../../financial-reports/financial-reports.service";

export const FINANCIAL_REPORT_LINK_ROUTE = "/relatorios/financeiro";
const DAY_MS = 86_400_000;
const EARLIEST_DUE = "1900-01-01";

export type ReportLinkInput = {
  readonly tab: "rec" | "pag";
  readonly target: string | null;
  readonly search: string;
  readonly costCenterId?: string;
  readonly originCategoryId?: string;
  readonly withoutCostCenter?: boolean;
  readonly fleet?: boolean;
  /** Dia civil de hoje (`AAAA-MM-DD`). */
  readonly today: string;
};

export type ReportLink = { readonly href: string } | { readonly blocked: string };

const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export function financialReportLink(input: ReportLinkInput): ReportLink {
  const missing = input.target === "parcial" ? "pagamento parcial"
    : input.withoutCostCenter ? "sem centro de custo"
      : input.fleet && input.tab === "pag" ? "Frota"
        : input.target?.startsWith("titulo:") ? "um título só"
          : null;
  if (missing) return { blocked: `O relatório não tem o filtro “${missing}”. Tire o filtro para abrir o relatório.` };
  const period = input.target === "venc" ? { from: EARLIEST_DUE, to: addDays(input.today, -1) }
    : input.target === "hoje" ? { from: input.today, to: input.today }
      : input.target === "sem7" ? { from: addDays(input.today, 1), to: addDays(input.today, 7) }
        // Recorte da conferência (visão C) sem indicador: vencidos, hoje e os próximos 7 dias.
        : input.target === "rotina" ? { from: EARLIEST_DUE, to: addDays(input.today, 7) }
          : {};
  const query = searchFromFinancialFilters({
    ...financialFiltersFromSearch(new URLSearchParams()),
    view: input.tab === "rec" ? "receivable_open" : "payable_open",
    ...period,
    ...(input.search.trim() ? { search: input.search.trim() } : {}),
    ...(input.costCenterId ? { costCenterId: input.costCenterId } : {}),
    ...(input.originCategoryId ? { originCategoryId: input.originCategoryId } : {}),
  }).toString();
  return { href: query ? `${FINANCIAL_REPORT_LINK_ROUTE}?${query}` : FINANCIAL_REPORT_LINK_ROUTE };
}
