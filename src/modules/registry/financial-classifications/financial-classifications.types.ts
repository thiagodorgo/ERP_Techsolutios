import type { Permission, Role } from "../../core-saas/permissions/catalog.js";

export type FinancialClassificationActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// B-LEG-M12-08 — enum-app das classificações financeiras: ORIGEM (origem das contas) e HISTORICO
// (históricos bancários). Inglês no código; label PT-BR na fronteira de apresentação.
export const FINANCIAL_CATEGORY_KINDS = ["ORIGEM", "HISTORICO"] as const;
export type FinancialCategoryKind = (typeof FINANCIAL_CATEGORY_KINDS)[number];

export const FINANCIAL_CATEGORY_KIND_LABELS: Readonly<Record<FinancialCategoryKind, string>> = {
  ORIGEM: "Origem das Contas",
  HISTORICO: "Históricos Bancários",
};

export function isFinancialCategoryKind(value: unknown): value is FinancialCategoryKind {
  return typeof value === "string" && (FINANCIAL_CATEGORY_KINDS as readonly string[]).includes(value);
}

// Centro de custo (tenant-scoped). Chave natural [tenant_id, name] (409 duplicate_name). Desativação
// lógica via is_active=false (sem delete físico): título referenciando preserva o histórico.
export type CostCenter = {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly description?: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// Classificação financeira. tenant_id null = catálogo GLOBAL ("empresa 1" do velho, comum a todas as
// organizações); tenant_id preenchido = catálogo da organização. Global não é editável pelo fluxo de
// tenant (find/update casam tenant_id).
export type FinancialCategory = {
  readonly id: string;
  readonly tenantId?: string;
  readonly kind: FinancialCategoryKind;
  readonly name: string;
  readonly description?: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListCostCenterInput = {
  readonly tenantId: string;
  readonly isActive?: boolean;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListCostCenterResult = {
  readonly items: readonly CostCenter[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type ListFinancialCategoryInput = {
  readonly tenantId: string;
  readonly kind?: FinancialCategoryKind;
  readonly isActive?: boolean;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListFinancialCategoryResult = {
  readonly items: readonly FinancialCategory[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateCostCenterInput = Omit<CostCenter, "id" | "isActive" | "createdAt" | "updatedAt"> & {
  readonly isActive?: boolean;
};

export type UpdateCostCenterInput = Partial<Pick<CostCenter, "name" | "description" | "isActive" | "updatedBy">> & {
  readonly tenantId: string;
  readonly costCenterId: string;
};

export type CreateFinancialCategoryInput = Omit<
  FinancialCategory,
  "id" | "isActive" | "createdAt" | "updatedAt"
> & {
  readonly isActive?: boolean;
};

export type UpdateFinancialCategoryInput = Partial<
  Pick<FinancialCategory, "name" | "description" | "isActive" | "updatedBy">
> & {
  readonly tenantId: string;
  readonly financialCategoryId: string;
};

export class FinancialClassificationError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "FinancialClassificationError";
  }
}