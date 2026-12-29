export const FINANCIAL_COMPLEMENTS_MANIFEST = {
  version: "financial_complements@1",
  result: [
    "revenue.removal", "revenue.daily", "revenue.auction", "variable_costs.total",
    "gross_result", "fixed_costs.total", "net_result",
  ],
  cashFlow: [
    { field: "confirmed_in", key: "confirmedIn" },
    { field: "confirmed_out", key: "confirmedOut" },
    { field: "forecast_in", key: "forecastIn" },
    { field: "forecast_out", key: "forecastOut" },
  ],
  cashFlowBalance: "projected_balance",
} as const;


/** Ordem estrutural da folha de auditoria definida no plano M13-07. */
export const FINANCIAL_AUDIT_PRINT_MANIFEST = {
  version: "financial_audit_print@1",
  fields: [
    "organization", "period", "collaborator", "date", "time", "description",
    "group_count", "total_count",
  ],
} as const;
