// B-LEG-M09-07 — Reboques / frota de guinchos dos fornecedores (cadastro denso, multi-tenant).
// Espelho do padrão registry (suppliers/authority-credentials): o backend `provider-vehicles` já
// existe e é a autoridade final; o frontend só consome, lista e cria/atualiza pelo contrato REST
// já publicado (`/api/v1/provider-vehicles`). A lista é o DTO de lista do backend: {id, plate, kind,
// supplierId, isActive, createdAt} — SEM `authorizedUntil` nem `branchId` nas colunas.

export const PROVIDER_VEHICLE_KINDS = [
  "PLATAFORMA_HIDRAULICA",
  "RAMPA",
  "LANCA",
  "ASA_DELTA",
  "MUNK",
  "LANCA_CAMINHAO",
  "PLATAFORMA_CAMINHAO",
  "CARRO_MOTOS_SOS",
] as const;

export type ProviderVehicleKind = (typeof PROVIDER_VEHICLE_KINDS)[number];

export const PROVIDER_VEHICLE_KIND_LABELS: Record<ProviderVehicleKind, string> = {
  PLATAFORMA_HIDRAULICA: "Plataforma hidráulica",
  RAMPA: "Rampa",
  LANCA: "Lança",
  ASA_DELTA: "Asa delta",
  MUNK: "Munk",
  LANCA_CAMINHAO: "Lança caminhão",
  PLATAFORMA_CAMINHAO: "Plataforma caminhão",
  CARRO_MOTOS_SOS: "Carro/motos (SOS)",
};

/** Rótulo seguro para qualquer `kind` vindo do backend (fallback = valor cru / travessão). */
export function getProviderVehicleKindLabel(kind: string | null | undefined): string {
  if (!kind) return "—";
  return (PROVIDER_VEHICLE_KIND_LABELS as Record<string, string>)[kind] ?? kind;
}

/** Situação da autorização de transporte, calculada no servidor (a validade é um DIA no fuso de negócio). */
export type ReboqueAuthorizationStatus = "VALID" | "EXPIRING" | "EXPIRED" | "NONE";

/** Filtro de situação aceito pelo servidor (`?authorization=`). */
export type ReboqueAuthorizationFilter = "valid" | "expiring" | "expired" | "none";

export const AUTHORIZATION_FILTERS: readonly ReboqueAuthorizationFilter[] = ["valid", "expiring", "expired", "none"];

/** DTO de LISTA do backend `/api/v1/provider-vehicles` (com a situação da autorização; sem `branchId`). */
export type ReboqueItem = {
  readonly id: string;
  readonly plate: string;
  readonly kind: string;
  readonly supplierId: string | null;
  /** Presente no DTO único e na lista: pátio de lotação (null em cadastro antigo incompleto). */
  readonly yardId?: string | null;
  readonly isActive: boolean;
  /** Presente no DTO único; ausente no DTO de lista. */
  readonly authorizedUntil?: string | null;
  /** Situação calculada pelo servidor; ausente só em resposta antiga. */
  readonly authorizationStatus?: ReboqueAuthorizationStatus;
  /** Marca e modelo do caminhão e a segunda placa, a do reboque. */
  readonly brand?: string | null;
  readonly model?: string | null;
  readonly trailerPlate?: string | null;
  /** Pessoa dona do equipamento (transportador autorizado). */
  readonly transporterPartyId?: string | null;
  readonly createdAt: string;
};

export type ReboquesPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type ReboquesSource = "api" | "mock" | "fallback";

export type ReboquesData = {
  readonly items: ReboqueItem[];
  readonly pagination: ReboquesPagination;
  readonly source: ReboquesSource;
  readonly fallbackReason?: string;
  /** Só falha temporária permite conservar a última leitura do mesmo contexto. */
  readonly retryable?: boolean;
};

export type ReboquesFilters = {
  readonly search: string;
  // Janela de busca (parâmetro `limit` do backend); ordenação/paginação são client-side.
  readonly limit?: number;
  readonly offset?: number;
  // Situação da autorização e só ativos: filtros do servidor (o bloco clicado busca a lista já filtrada).
  readonly authorization?: ReboqueAuthorizationFilter;
  readonly isActive?: boolean;
};

export type ReboquesApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// Criação — payload camelCase conforme o contrato do backend. Reboque novo nasce COMPLETO:
// fornecedor, pátio e validade são obrigatórios (linha 14 da tabela do dono). Sem `branchId`, sem `tenant_id`.
export type ReboqueCreatePayload = {
  readonly plate: string;
  readonly kind: string;
  readonly isActive: boolean;
  readonly authorizedUntil: string;
  readonly supplierId: string;
  readonly yardId: string;
  /** Só vai quando a pessoa escolheu um transportador (e tem a chave para escolher). */
  readonly transporterPartyId?: string;
  readonly brand?: string;
  readonly model?: string;
  readonly trailerPlate?: string;
};

// Edição: só vão os campos que a pessoa mudou (um campo ausente nunca mexe no que outra pessoa gravou).
// `authorizedUntil` pode ser null na edição para RETIRAR a autorização (comportamento anterior, mantido).
export type ReboqueUpdatePayload = {
  readonly plate?: string;
  readonly kind?: string;
  readonly isActive?: boolean;
  readonly authorizedUntil?: string | null;
  readonly supplierId?: string | null;
  readonly yardId?: string;
  /** `null` retira o vínculo; ausente preserva. */
  readonly transporterPartyId?: string | null;
  readonly brand?: string | null;
  readonly model?: string | null;
  readonly trailerPlate?: string | null;
  readonly renewAuthorization?: true;
  /** A validade que a pessoa viu (`null` = sem data). O servidor recusa se ela já for outra. */
  readonly expectedAuthorizedUntil?: string | null;
};

export type ReboqueAuthorizationTotals = Readonly<Record<ReboqueAuthorizationFilter, number | null>>;

/** Transportador autorizado, como o servidor o lista (documento mascarado para quem não lê dado pessoal). */
export type TransportadorOption = { readonly id: string; readonly name: string; readonly document: string | null };

export type TransportadorCreatePayload = {
  readonly name: string;
  readonly documentType: "CPF" | "CNPJ" | "FOREIGN";
  readonly document: string;
  readonly phone: string;
  readonly email: string;
};
