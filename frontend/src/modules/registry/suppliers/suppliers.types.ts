// Ω2-b — Fornecedores (cadastro denso, multi-tenant). Espelho de customers/tariffs (padrão
// registry), com a diferença-chave de que o NOME é a chave natural do 409 (duplicado por
// organização) mas PERMANECE editável — o backend aceita renomear (não é imutável como o
// `code` de Filiais ou as referências de Tarifas).

export type SupplierItem = {
  readonly id: string;
  readonly name: string;
  readonly document: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly address: string | null;
  readonly category: string | null;
  readonly notes: string | null;
  // `status` textual opaco do backend; a situação de cadastro exibida vem de `isActive`.
  readonly status: string;
  readonly isActive: boolean;
  // B-FROTA-COMPRAS (a): oficina ligada ao cadastro. A categoria segue texto livre.
  readonly isWorkshop: boolean;
  readonly workshopSpecialties: readonly string[];
  // Vínculos ativos (detalhe) — o formulário usa para pré-marcar os pátios/filiais da edição.
  readonly accessScopes?: readonly SupplierAccessScopeItem[];
  readonly createdAt: string;
};

export type SuppliersPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type SuppliersSource = "api" | "mock" | "fallback";

export type SuppliersData = {
  readonly items: SupplierItem[];
  readonly pagination: SuppliersPagination;
  readonly source: SuppliersSource;
  readonly fallbackReason?: string;
};

// Situação de cadastro (isActive) — mesmo vocabulário da dense-list ("all"/"active"/"inactive").
export type SupplierActiveFilter = "all" | "active" | "inactive";

// Vínculo explícito do prestador (BRANCH|YARD|AUTHORITY) — mesmo contrato do backend.
export type SupplierAccessScopeItem = {
  readonly type: "BRANCH" | "YARD" | "AUTHORITY";
  readonly resourceId: string;
};

export type SuppliersFilters = {
  readonly search: string;
  readonly isActive: SupplierActiveFilter;
  // Janela de busca (parâmetro `limit` do backend); ordenação/paginação são client-side.
  readonly limit?: number;
  readonly offset?: number;
};

export type SuppliersApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// Criação — nome, documento, um contato e pelo menos um vínculo (pátio/filial) são obrigatórios.
export type SupplierCreatePayload = {
  readonly name: string;
  readonly document?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly address?: string;
  readonly category?: string;
  readonly notes?: string;
  readonly accessScopes?: readonly SupplierAccessScopeItem[];
  // Só vão no corpo quando o usuário tem `suppliers:workshop` (o backend recusa sem a chave).
  readonly isWorkshop?: boolean;
  readonly workshopSpecialties?: readonly string[];
};

export type SupplierUpdatePayload = Partial<SupplierCreatePayload> & {
  readonly isActive?: boolean;
};

export type SupplierField = Exclude<keyof SupplierCreatePayload, "isWorkshop">;

export type SupplierFieldError = {
  readonly field: SupplierField;
  readonly message: string;
};
