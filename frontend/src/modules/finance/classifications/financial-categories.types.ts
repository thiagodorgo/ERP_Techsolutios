import type { FinancialTitlesApiContext } from "../titles/financial-titles.types";

// B-LEG-M12-08H — camada de dados da lista FECHADA de históricos bancários (GET /financial-categories).
// A tela só consome kind=HISTORICO, ativo e visível à organização; o servidor decide a visibilidade.

export type FinancialCategoryKind = "ORIGEM" | "HISTORICO";

export type HistoryCategory = {
  readonly id: string;
  readonly kind: FinancialCategoryKind;
  readonly name: string;
  readonly isActive: boolean;
  readonly isGlobal: boolean;
};

export type FinancialCategoriesApiContext = FinancialTitlesApiContext;

export type HistoryCategoriesData = {
  readonly items: readonly HistoryCategory[];
  readonly pagination: { readonly limit: number; readonly offset: number; readonly total: number };
  readonly source: "api" | "mock" | "fallback";
  readonly fallbackReason?: string;
};