// B-LEG-M12-06 (D-MIG-TIPOS-VEICULO-A-E-B) — Tipos de Veículo (cadastro denso, multi-tenant).
// Espelho de tags (padrão registry). Cada tipo aponta para UMA categoria FIXA do ERP
// (MOTORCYCLE | CAR | TRUCK) — a fonte única do domínio de preço/tarifa/vaga.

export type VehicleCategory = "MOTORCYCLE" | "CAR" | "TRUCK";

export type VehicleTypeItem = {
  readonly id: string;
  readonly name: string;
  readonly category: VehicleCategory;
  readonly categoryLabel: string;
  readonly description: string | null;
  readonly isActive: boolean;
  readonly createdAt: string;
};

export type VehicleTypesPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type VehicleTypesSource = "api" | "mock" | "fallback";

export type VehicleTypesData = {
  /** O servidor recusou a leitura (401/403). */
  readonly refused?: boolean;
  readonly items: VehicleTypeItem[];
  readonly pagination: VehicleTypesPagination;
  readonly source: VehicleTypesSource;
  readonly fallbackReason?: string;
};

// Situação de cadastro (isActive) — mesmo vocabulário da dense-list ("all"/"active"/"inactive").
export type VehicleTypeActiveFilter = "all" | "active" | "inactive";

export type VehicleTypesFilters = {
  readonly search: string;
  readonly isActive: VehicleTypeActiveFilter;
  // Janela de busca (parâmetro `limit` do backend); ordenação/paginação são client-side.
  readonly limit?: number;
  readonly offset?: number;
};

export type VehicleTypesApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// Criação — nome e categoria obrigatórios; descrição opcional.
export type VehicleTypeCreatePayload = {
  readonly name: string;
  readonly category: VehicleCategory;
  readonly description?: string;
};

export type VehicleTypeUpdatePayload = Partial<VehicleTypeCreatePayload> & {
  readonly isActive?: boolean;
};

export type VehicleTypeField = keyof VehicleTypeCreatePayload;

export type VehicleTypeFieldError = {
  readonly field: VehicleTypeField;
  readonly message: string;
};
