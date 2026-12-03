import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export type BranchActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export const BRANCH_KINDS = ["FILIAL", "SETOR", "UOP"] as const;
export type BranchKind = (typeof BRANCH_KINDS)[number];

// Ω2-b — Filial (cadastro). O model Branch pré-existe (migration 20260608000000) e NÃO tem
// is_active/created_by/updated_by: desativação lógica = status "inactive" (sem delete físico).
// B-LEG-M12-11 — dados cadastrais da empresa legada (= filial, D-M02-7). Todos opcionais/nulos;
// nenhum segredo ou referência de storage em coluna de acesso público.
export type BranchCompanyFields = {
  readonly tradeName: string | null;
  readonly stateRegistration: string | null;
  readonly phone: string | null;
  readonly postalCode: string | null;
  readonly street: string | null;
  readonly number: string | null;
  readonly complement: string | null;
  readonly district: string | null;
  readonly city: string | null;
  readonly cityIbge: string | null;
  readonly state: string | null;
  readonly contactName: string | null;
  readonly contactEmail: string | null;
  readonly contactPhone: string | null;
  readonly accountantName: string | null;
  readonly accountantEmail: string | null;
  readonly accountantPhone: string | null;
};

export type BranchCompanyInput = { [K in keyof BranchCompanyFields]?: string | null };

export type Branch = {
  readonly id: string;
  readonly tenantId: string;
  readonly parentBranchId?: string;
  readonly yardId?: string;
  readonly name: string;
  readonly code: string;
  readonly kind: BranchKind;
  readonly status: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
} & BranchCompanyFields;

export type ListBranchInput = {
  readonly tenantId: string;
  readonly status?: string;
  readonly search?: string;
  readonly kind?: BranchKind;
  readonly parentBranchId?: string;
  readonly yardId?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListBranchResult = {
  readonly items: readonly Branch[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateBranchInput = Omit<Branch, "id" | "createdAt" | "updatedAt">;

export type UpdateBranchInput = Partial<Pick<Branch, "name" | "code" | "kind" | "status">> & BranchCompanyInput & {
  readonly tenantId: string;
  readonly branchId: string;
  readonly parentBranchId?: string | null;
  readonly yardId?: string | null;
};

export class BranchError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "BranchError";
  }
}
