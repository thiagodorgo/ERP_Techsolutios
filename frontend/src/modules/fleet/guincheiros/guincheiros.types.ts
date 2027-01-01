// B-CADASTROS-COMPLETOS (F9) — Guincheiros (motoristas terceirizados): tela nova sobre o recurso `tow-drivers`.
// O backend é a autoridade final; o frontend só lista e cria/atualiza pelo contrato REST `/tow-drivers`.
// A lista é o DTO de lista do backend: {id, fullName, userId, supplierId, isActive, createdAt}; o pátio
// (`yardId`) vive no DTO único (GET/detalhe) e entra obrigatório na criação.

export type GuincheiroItem = {
  readonly id: string;
  readonly fullName: string | null;
  readonly userId: string | null;
  readonly supplierId: string | null;
  /** Presente no DTO único; ausente no DTO de lista. */
  readonly yardId?: string | null;
  /** Equipamento usual, só no DTO único: ausente quando a pessoa não tem. */
  readonly usualVehicleId?: string | null;
  readonly isActive: boolean;
  readonly createdAt: string;
};

export type GuincheirosPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type GuincheirosSource = "api" | "mock" | "fallback";

export type GuincheirosData = {
  readonly items: GuincheiroItem[];
  readonly pagination: GuincheirosPagination;
  readonly source: GuincheirosSource;
  readonly fallbackReason?: string;
};

export type GuincheirosFilters = {
  readonly search: string;
  readonly limit?: number;
  readonly offset?: number;
  readonly isActive?: boolean;
};

export type GuincheirosApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// Criação — o backend exige nome, prestador e pátio (422 `tow_driver_incomplete` sem um deles).
export type GuincheiroCreatePayload = {
  readonly fullName: string;
  readonly supplierId: string;
  readonly yardId: string;
  readonly isActive: boolean;
  readonly usualVehicleId?: string;
};

// Edição: só vão os campos que a pessoa mudou.
// `usualVehicleId: null` retira o equipamento usual.
export type GuincheiroUpdatePayload = Omit<Partial<GuincheiroCreatePayload>, "usualVehicleId"> & { readonly usualVehicleId?: string | null };

// "Usar como guincheiro" (POST /tow-drivers/from-user): o guincheiro nasce ligado a um usuário. Nada é inferido.
export type GuincheiroFromUserPayload = {
  readonly userId: string;
  readonly fullName: string;
  readonly supplierId: string;
  readonly yardId: string;
  readonly usualVehicleId?: string;
};
