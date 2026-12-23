import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export type SupplierActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// Ω2-b — Fornecedor (cadastro). Chave natural = [tenant_id, name] (409 duplicate_name).
// Desativação lógica via is_active=false (sem delete físico).
export type Supplier = {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly document?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly address?: string;
  readonly category?: string;
  // B-FROTA-COMPRAS fatia (a) — oficina ligada ao cadastro (E-CRIT-01: `category` segue texto livre).
  readonly isWorkshop: boolean;
  readonly workshopSpecialties: readonly string[];
  readonly notes?: string;
  readonly status: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  // B-LEG-M09-03a-v — vínculos ATIVOS projetados por alcance (só no detalhe e nas respostas de escrita).
  readonly accessScopes?: readonly { readonly type: "BRANCH" | "YARD" | "AUTHORITY"; readonly resourceId: string }[];
};

export type ListSupplierInput = {
  readonly tenantId: string;
  readonly isActive?: boolean;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListSupplierResult = {
  readonly items: readonly Supplier[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateSupplierInput = Omit<
  Supplier,
  "id" | "isActive" | "createdAt" | "updatedAt" | "isWorkshop" | "workshopSpecialties"
> & {
  readonly isActive?: boolean;
  // Ausente = não é oficina e sem especialidades (o padrão do banco).
  readonly isWorkshop?: boolean;
  readonly workshopSpecialties?: readonly string[];
};

export type UpdateSupplierInput = Partial<
  Pick<
    Supplier,
    | "name"
    | "document"
    | "email"
    | "phone"
    | "address"
    | "category"
    | "isWorkshop"
    | "workshopSpecialties"
    | "notes"
    | "status"
    | "isActive"
    | "updatedBy"
  >
> & {
  readonly tenantId: string;
  readonly supplierId: string;
};

export class SupplierError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "SupplierError";
  }
}
