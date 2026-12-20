import type { FinancialCategoriesApiContext } from "../../finance/classifications/financial-categories.types";

export type CostCenterItem = {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly isActive: boolean;
  readonly createdAt: string;
  readonly updatedAt?: string;
};

export type CostCenterPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type CostCentersData = {
  readonly items: readonly CostCenterItem[];
  readonly pagination: CostCenterPagination;
  readonly source: "api" | "mock" | "fallback";
  readonly fallbackReason?: string;
};

export type CostCenterApiContext = FinancialCategoriesApiContext;

export type CostCenterPayload = {
  readonly name: string;
  readonly description: string | null;
  readonly isActive: boolean;
};
