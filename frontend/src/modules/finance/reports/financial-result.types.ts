export type FinancialResult = {
  readonly competence: string;
  readonly currency: string;
  readonly status: "complete" | "classification_pending" | "close_mismatch";
  readonly rows: readonly {
    readonly code: string;
    readonly group: "revenue" | "variable_cost" | "gross_result" | "fixed_cost" | "net_result";
    readonly label: string;
    readonly amount: string;
  }[];
  readonly totals: { readonly revenue: string; readonly variableCosts: string; readonly grossResult: string; readonly fixedCosts: string; readonly netResult: string };
  readonly close: { readonly status: "open" | "closed"; readonly expectedNet: string | null; readonly reportNet: string; readonly difference: string | null; readonly matches: boolean | null };
  readonly held: { readonly count: number; readonly amount: string };
  readonly lineage: { readonly liveRows: number; readonly historicalRows: number; readonly reportVersion: string };
};

export type FinancialResultFilters = { readonly competence: string; readonly yardId?: string; readonly branchId?: string };
