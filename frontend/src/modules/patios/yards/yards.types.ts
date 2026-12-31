import type { TermTemplate } from "../../registry/branches/branches.types";

// Ω5P PR-04 — Pátios (console do operador). Cadastro físico do pátio: áreas hierárquicas (Quadra→Corredor→
// Fileira) e vagas. Espelho de registry/branches (cadastro denso, multi-tenant). Consome os endpoints do módulo
// backend `yard` (PR-01). Neutralidade white-label: "Pátio/Área/Vaga", NUNCA termo técnico nem público-alvo.
// §allowlist: tenant_id NUNCA é dado renderizado (resolvido pelo ator autenticado).

// Enums (inglês no código/claims; rótulo PT-BR vem do backend em *Label). App-validados; sem enum-CHECK no banco.
export type YardAreaKind = "BLOCK" | "CORRIDOR" | "ROW";
export type YardVehicleClass = "ANY" | "MOTORCYCLE" | "CAR" | "TRUCK";
export type YardSpotStatus = "FREE" | "OCCUPIED" | "BLOCKED";
// Status editável na UI (bloqueio operacional): OCCUPIED é READ-ONLY (alocação por processo = PR-06/08).
export type YardSpotOperationalStatus = "FREE" | "BLOCKED";

export type YardItem = {
  readonly id: string;
  readonly name: string;
  readonly address: string;
  readonly capacityHint: number | null;
  readonly timezone: string;
  readonly active: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly document: string | null;
  readonly legalName: string | null;
  readonly tradeName: string | null;
  readonly cityIbgeCode: string | null;
  readonly street: string | null;
  readonly addressNumber: string | null;
  readonly addressComplement: string | null;
  readonly addressNeighborhood: string | null;
  readonly addressCity: string | null;
  readonly addressState: string | null;
  readonly zipCode: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly managerName: string | null;
  readonly managerDocument: string | null;
  readonly policeStationId: string | null;
  readonly financialAccountId: string | null;
  readonly bankCode: string | null;
  readonly bankAgency: string | null;
  readonly bankAgencyDigit: string | null;
  readonly bankAccount: string | null;
  readonly bankAccountDigit: string | null;
  readonly bankAccountType: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  /** B-PATIO-FILIAL-OBRIGATORIA — filial do pátio (só para o formulário; nunca renderizado como texto). */
  readonly branchId?: string | null;
  /** B-CADASTROS-COMPLETOS (F3/F4) — grupo do pátio (só para o formulário e o filtro; nunca renderizado como texto). */
  readonly yardGroupId?: string | null;
  /** Modelo do termo de liberação do próprio pátio; ausente na lista e quando o servidor não informou. */
  readonly termTemplate?: TermTemplate;
};

// B-CADASTROS-COMPLETOS (F3/F4) — grupo de pátios (cadastro auxiliar; janela própria de criar/renomear).
export type YardGroup = {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type YardAreaItem = {
  readonly id: string;
  readonly yardId: string;
  readonly parentId: string | null;
  readonly kind: YardAreaKind;
  readonly kindLabel: string;
  readonly name: string;
  readonly covered: boolean;
  readonly vehicleClass: YardVehicleClass;
  readonly vehicleClassLabel: string;
  /** B-CADSEM (F16) — área de topo cujo nome se repete no pátio (dado antigo a acertar). */
  readonly duplicateTopName?: boolean;
};

export type YardSpotItem = {
  readonly id: string;
  readonly areaId: string;
  readonly code: string;
  readonly covered: boolean;
  readonly vehicleClass: YardVehicleClass;
  readonly vehicleClassLabel: string;
  readonly status: YardSpotStatus;
  readonly statusLabel: string;
  // Ω5P PR-08a (D-Ω5P-UI-07) — ocupação passa a REAL: a vaga OCUPADA carrega o processo de custódia que a ocupa
  // (join client-side com a lista de processos para exibir a placa e linkar ao dossiê). §allowlist: NUNCA
  // renderizado cru como texto — só usado no href do dossiê e no join.
  readonly currentProcessId: string | null;
};

// Resumo de ocupação (contagens por status).
export type YardOccupancySummary = {
  readonly total: number;
  readonly free: number;
  readonly occupied: number;
  readonly blocked: number;
};

// Ocupação REAL (PR-08a): resumo + as vagas com o processo que as ocupa (mapa de ocupação por status/processo).
export type YardOccupancy = {
  readonly summary: YardOccupancySummary;
  readonly items: YardSpotItem[];
};

export type YardsPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type YardsSource = "api" | "mock" | "fallback";

export type YardsData = {
  readonly items: YardItem[];
  readonly pagination: YardsPagination;
  readonly source: YardsSource;
  readonly fallbackReason?: string;
  readonly failureKind?: "forbidden" | "unavailable";
};

// Situação de cadastro (active) — vocabulário da dense-list ("all"/"active"/"inactive").
export type YardActiveFilter = "all" | "active" | "inactive";

export type YardsFilters = {
  readonly search: string;
  readonly isActive: YardActiveFilter;
  readonly missingFiscal?: boolean;
  /** B-CADSEM (F16) — só os pátios sem conta financeira, município, CEP ou fuso. */
  readonly missingComplete?: boolean;
  readonly limit?: number;
  readonly offset?: number;
};

export type YardsApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// Criação/edição do Pátio — timezone default America/Sao_Paulo (foundation de diárias DST-safe, I4).
export type YardCreatePayload = {
  /** B-GRV-PATIO-CONTA-ALHEIA — a pessoa confirmou dividir a conta com o pátio que já a usa. */
  readonly confirmSharedAccount?: true;
  /** B-PATIO-FILIAL-OBRIGATORIA — todo pátio tem filial (obrigatória na criação). */
  readonly branchId: string;
  /** B-CADASTROS-COMPLETOS (F4) — todo pátio nasce num grupo ATIVO da organização (obrigatório ao criar). */
  readonly yardGroupId: string;
  /** Só para pátio sem filial: com filial, vale o modelo dela. */
  readonly termTemplate?: TermTemplate;
  readonly name: string;
  readonly address: string;
  readonly timezone?: string;
  readonly capacityHint?: number;
  readonly document?: string;
  readonly legalName?: string;
  readonly tradeName?: string;
  readonly cityIbgeCode?: string;
  readonly street?: string;
  readonly addressNumber?: string;
  readonly addressComplement?: string;
  readonly addressNeighborhood?: string;
  readonly addressCity?: string;
  readonly addressState?: string;
  readonly zipCode?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly managerName?: string;
  readonly managerDocument?: string;
  readonly policeStationId?: string;
  readonly financialAccountId?: string;
  readonly bankCode?: string;
  readonly bankAgency?: string;
  readonly bankAgencyDigit?: string;
  readonly bankAccount?: string;
  readonly bankAccountDigit?: string;
  readonly bankAccountType?: string;
  readonly latitude?: number;
  readonly longitude?: number;
};

export type YardUpdatePayload = {
  /** B-GRV-PATIO-CONTA-ALHEIA — a pessoa confirmou dividir a conta com o pátio que já a usa. */
  readonly confirmSharedAccount?: true;
  /** B-PATIO-FILIAL-OBRIGATORIA — só troca (nunca `null`); omitir mantém a filial. */
  readonly branchId?: string;
  /** B-CADASTROS-COMPLETOS (F4) — mover o pátio de grupo (omitir mantém). */
  readonly yardGroupId?: string;
  readonly termTemplate?: TermTemplate;
  readonly name?: string;
  readonly address?: string;
  readonly timezone?: string;
  readonly capacityHint?: number | null;
  readonly active?: boolean;
  readonly document?: string | null;
  readonly legalName?: string | null;
  readonly tradeName?: string | null;
  readonly cityIbgeCode?: string | null;
  readonly street?: string | null;
  readonly addressNumber?: string | null;
  readonly addressComplement?: string | null;
  readonly addressNeighborhood?: string | null;
  readonly addressCity?: string | null;
  readonly addressState?: string | null;
  readonly zipCode?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly managerName?: string | null;
  readonly managerDocument?: string | null;
  readonly policeStationId?: string | null;
  readonly financialAccountId?: string | null;
  readonly bankCode?: string | null;
  readonly bankAgency?: string | null;
  readonly bankAgencyDigit?: string | null;
  readonly bankAccount?: string | null;
  readonly bankAccountDigit?: string | null;
  readonly bankAccountType?: string | null;
  readonly latitude?: number | null;
  readonly longitude?: number | null;
};

export type YardField = "termTemplate" | "branchId" | "yardGroupId" | "name" | "address" | "timezone" | "capacityHint" | "document" | "legalName" | "tradeName" | "cityIbgeCode" | "street" | "addressNumber" | "addressComplement" | "addressNeighborhood" | "addressCity" | "addressState" | "zipCode" | "phone" | "email" | "managerName" | "managerDocument" | "bankCode" | "bankAgency" | "bankAgencyDigit" | "bankAccount" | "bankAccountDigit" | "bankAccountType" | "latitude" | "longitude" | "financialAccountId";

// B-LEG-M01-10 (A2) — rascunho cru do formulário de edição (strings + active). É a matéria-prima do diff
// "mande só os campos alterados", que evita limpar o que a tela não carregou.
export type YardFormDraft = {
  readonly name: string;
  readonly address: string;
  readonly timezone: string;
  readonly capacityHint: string;
  readonly active: boolean;
  readonly document: string;
  readonly legalName: string;
  readonly tradeName: string;
  readonly cityIbgeCode: string;
  readonly street: string;
  readonly addressNumber: string;
  readonly addressComplement: string;
  readonly addressNeighborhood: string;
  readonly addressCity: string;
  readonly addressState: string;
  readonly zipCode: string;
  readonly phone: string;
  readonly email: string;
  readonly managerName: string;
  readonly managerDocument: string;
  readonly bankCode: string;
  readonly bankAgency: string;
  readonly bankAgencyDigit: string;
  readonly bankAccount: string;
  readonly bankAccountDigit: string;
  readonly bankAccountType: string;
  readonly latitude: string;
  readonly longitude: string;
  /** Vínculos opcionais (ausentes no rascunho = o formulário não os mostrou; nunca viram `null`). */
  readonly policeStationId?: string;
  readonly financialAccountId?: string;
  /** B-PATIO-FILIAL-OBRIGATORIA — filial escolhida no formulário; só vai no PATCH quando muda. */
  readonly branchId?: string;
  /** B-CADASTROS-COMPLETOS (F4) — grupo escolhido no formulário; só vai no PATCH quando muda. */
  readonly yardGroupId?: string;
  /** Modelo do termo; ausente quando o formulário não o mostrou. */
  readonly termTemplate?: TermTemplate | "";
};

export type YardFieldError = {
  readonly field: YardField;
  readonly message: string;
};

// Área — quadra/corredor/fileira (árvore por parentId).
export type YardAreaCreatePayload = {
  readonly name: string;
  readonly kind: YardAreaKind;
  readonly covered?: boolean;
  readonly vehicleClass?: YardVehicleClass;
  readonly parentId?: string;
};

export type YardAreaUpdatePayload = {
  readonly name?: string;
  readonly covered?: boolean;
  readonly vehicleClass?: YardVehicleClass;
};

// Vaga — unidade de ocupação. Status editável só FREE⇄BLOCKED (OCCUPIED read-only, alocação = PR-06/08).
export type YardSpotCreatePayload = {
  readonly code: string;
  readonly covered?: boolean;
  readonly vehicleClass?: YardVehicleClass;
};

export type YardSpotUpdatePayload = {
  readonly code?: string;
  readonly covered?: boolean;
  readonly vehicleClass?: YardVehicleClass;
  readonly status?: YardSpotOperationalStatus;
};

// B-LEG-M01-10 — planilha de custos do pátio (pátio × tipo de veículo, itens Valor/Percentual).
export type YardPricingMode = "VALUE" | "PERCENT";

export type YardPriceSheetItem = {
  readonly id: string;
  readonly yardPriceSheetId: string;
  readonly name: string;
  readonly pricingMode: YardPricingMode;
  readonly pricingModeLabel: string;
  readonly value: number;
};

export type YardPriceSheet = {
  readonly id: string;
  readonly yardId: string;
  readonly vehicleCategory: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type YardPriceSheetWithItems = YardPriceSheet & { readonly items: YardPriceSheetItem[] };

export type YardPriceSheetCreatePayload = {
  readonly yardId: string;
  readonly vehicleCategory: string;
};

export type YardPriceSheetItemCreatePayload = {
  readonly name: string;
  readonly pricingMode: YardPricingMode;
  readonly value: number;
};
