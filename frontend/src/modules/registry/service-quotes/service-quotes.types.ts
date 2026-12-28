// Ω3-a — Orçamentos (ServiceQuote). Documento de preço CONGELADO a partir de uma Tarifa de Tabela de
// Valores publicada. Espelho do padrão registry (tags/tariffs) adaptado: além de is_active, há uma
// máquina de situação (rascunho→aprovado/rejeitado/anulado). Linguagem PT-BR de negócio (nunca "tenant").

export type ServiceQuoteStatus = "draft" | "approved" | "rejected" | "void";
export type ServiceQuotePriceSource = "tariff" | "manual";

// Ω3F-4c — `ServiceQuoteRow` é a LINHA/REGISTRO do orçamento na lista (o documento inteiro), NÃO a
// linha-de-item. O nome "item" fica reservado para a linha-de-item real (ServiceQuoteLineItem).
export type ServiceQuoteRow = {
  readonly id: string;
  readonly workOrderId: string | null;
  readonly customerId: string | null;
  readonly serviceCatalogId: string;
  readonly sourceTariffId: string | null;
  readonly frozenUnitPrice: number;
  readonly frozenCurrency: string;
  readonly quantity: number;
  readonly frozenTotal: number;
  readonly frozenAt: string;
  readonly priceSource: ServiceQuotePriceSource;
  readonly status: ServiceQuoteStatus;
  readonly isActive: boolean;
  readonly createdAt: string;
  // Ω3F-4a/4b — cabeçalho do documento. O list DTO pode não emitir todos; leitura defensiva → null.
  readonly number: string | null;
  readonly issuedAt: string | null;
  readonly validUntil: string | null;
  readonly createdWorkOrderId: string | null;
  // B-ORCAMENTO-COMPLETO — os dados que a OS herda. A lista não traz `notes`; o detalhe traz.
  readonly notes: string | null;
  readonly vehiclePlate: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly ownerName: string | null;
  readonly yardId: string | null;
  readonly serviceAddress: string | null;
  readonly serviceCity: string | null;
  readonly serviceState: string | null;
  readonly serviceZipCode: string | null;
  readonly serviceLatitude: number | null;
  readonly serviceLongitude: number | null;
  readonly destinationAddress: string | null;
  readonly destinationCity: string | null;
  readonly destinationState: string | null;
  readonly destinationZipCode: string | null;
  readonly destinationLatitude: number | null;
  readonly destinationLongitude: number | null;
  readonly activationMode: string | null;
  readonly version: number;
  /** O que falta para aprovar, nas chaves do servidor; vazio = completo. */
  readonly missingFields: readonly string[];
  readonly rejectionReason: string | null;
  readonly rejectedAt: string | null;
};

export type ServiceQuotesPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type ServiceQuotesSource = "api" | "mock" | "fallback";

export type ServiceQuotesData = {
  readonly items: ServiceQuoteRow[];
  readonly pagination: ServiceQuotesPagination;
  readonly source: ServiceQuotesSource;
  readonly fallbackReason?: string;
  /** O servidor recusou a leitura (401/403): a tela tira o que mostrava. */
  readonly refused?: boolean;
};

// Ω3F-4c — linha-de-item real do orçamento (espelho de WorkOrderFinancialItem). Dinheiro SEMPRE com
// moeda; o total é AGREGADO no backend (o front NUNCA soma).
export type ServiceQuoteLineItem = {
  readonly id: string;
  readonly serviceQuoteId: string;
  readonly tariffId: string | null;
  readonly priceTableId: string | null;
  readonly description: string;
  readonly quantity: number;
  readonly unitAmount: number;
  readonly totalAmount: number;
  readonly currency: string;
  readonly source: string; // "tariff" | "manual"
  readonly notes: string | null;
};

export type ServiceQuoteLineList = {
  readonly items: readonly ServiceQuoteLineItem[];
  // Total já somado pelo backend (só itens não-deletados). O front apenas exibe.
  readonly totalAmount: number;
  readonly currency: string;
};

export type ServiceQuoteApproveResult = {
  readonly quote: ServiceQuoteRow | null;
  readonly workOrderId: string | null;
};

export type ServiceQuoteShareResult = {
  readonly shareToken: string | null;
  readonly sharePath: string | null;
};

export type ServiceQuoteActiveFilter = "all" | "active" | "inactive";

export type ServiceQuotesFilters = {
  readonly search: string;
  readonly isActive: ServiceQuoteActiveFilter;
  readonly limit?: number;
  // Ω3F-4c — filtro por OS (aba Orçamento do hub): GET /service-quotes?work_order_id=X.
  readonly workOrderId?: string;
};

export type ServiceQuotesApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

/** O pátio efetivo de uma ordem de serviço, que é o do orçamento dela. */
export type WorkOrderYard = { readonly yardId: string; readonly yardName: string };

// Opção de referência (id → rótulo humano) usada para resolver as colunas Serviço/OS/Cliente e
// preencher os selects do modal — espelho de TariffReferenceOption.
export type ServiceQuoteReferenceOption = {
  readonly id: string;
  readonly label: string;
};
