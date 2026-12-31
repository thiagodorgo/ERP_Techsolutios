// B-LEG-M12-01 — Cidades (catálogo geográfico). Espelho de tags/suppliers (padrão registry).
// A lista da tela mostra as cidades ATENDIDAS da organização (attended_only=true); o catálogo
// IBGE global é escrito pelo importador da plataforma e não aparece aqui.

export type CityKind = "MUNICIPIO" | "UF";

export type CityItem = {
  readonly id: string;
  readonly kind: CityKind;
  // Código IBGE: 7 dígitos para município, 2 para UF.
  readonly code: string;
  readonly name: string;
  readonly uf: string | null;
  readonly version: string;
  readonly isAttended: boolean;
  readonly createdAt: string;
};

export type CitiesPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type CitiesSource = "api" | "mock" | "fallback";

export type CitiesData = {
  readonly items: CityItem[];
  readonly pagination: CitiesPagination;
  readonly source: CitiesSource;
  readonly fallbackReason?: string;
  /** O servidor recusou a leitura (403): a tela diz "Acesso não permitido", não "erro". */
  readonly forbidden?: boolean;
};

export type CityKindFilter = "all" | CityKind;

export type CitiesFilters = {
  readonly search: string;
  readonly kind: CityKindFilter;
  // Janela de busca (parâmetro `limit` do backend); ordenação/paginação são client-side.
  readonly limit?: number;
  // Procura em todo o catálogo de municípios, e não só nas cidades atendidas (nome de cidade fora da tela de Cidades).
  readonly wholeCatalog?: boolean;
};

export type CitiesApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// Criação — nome e código IBGE são obrigatórios; a versão é a do catálogo IBGE.
export type CityCreatePayload = {
  readonly kind: CityKind;
  readonly code: string;
  readonly name: string;
  readonly uf?: string;
  readonly version: string;
  readonly isAttended?: boolean;
};

export type CityUpdatePayload = Partial<Pick<CityCreatePayload, "name" | "uf">> & {
  readonly isAttended?: boolean;
};

export type CityField = keyof CityCreatePayload;

export type CityFieldError = {
  readonly field: CityField;
  readonly message: string;
};