export type ServicePricingMode = "fixed" | "on_estimate";

export type ServiceItem = {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly category: string | null;
  // Ω3F-2b — discriminador de tipo (C4): dirige os campos dinâmicos do form de OS (#23)
  // e a exigência de destino (#24). Soft-enum (reboque|socorro|residencial|outro).
  readonly serviceType: string | null;
  readonly requiresDestination: boolean;
  readonly estimatedDurationMinutes: number | null;
  readonly basePrice: number | null;
  // Forma de preço e "é de veículo?": null = cadastro antigo, ainda sem resposta.
  readonly pricingMode: ServicePricingMode | null;
  readonly isVehicleService: boolean | null;
  // D-DONO-2312-CHAMADO-SERVICO-RECIBO — ligação "Abre custódia com o perfil". null = não abre custódia.
  readonly custodyProfileId: string | null;
  readonly custodyProfileName: string | null;
  readonly status: string;
  readonly isActive: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type ServiceCatalogPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type ServiceCatalogSource = "api" | "mock" | "fallback";

export type ServiceCatalogData = {
  readonly items: ServiceItem[];
  readonly pagination: ServiceCatalogPagination;
  // D-DONO-2312-CHAMADO-SERVICO-RECIBO — quando false e há serviços, a tela avisa que nenhum ativo abre custódia.
  readonly hasActiveCustodyLink: boolean;
  readonly source: ServiceCatalogSource;
  readonly fallbackReason?: string;
  // O servidor recusou a leitura (401/403), o que é diferente de uma queda de rede.
  readonly refused?: boolean;
};

export type ServiceCatalogStatusFilter = "all" | "active" | "inactive";

export type ServiceCatalogFilters = {
  readonly search: string;
  readonly isActive: ServiceCatalogStatusFilter;
  // Janela de busca (parâmetro `limit` do backend); ordenação/paginação são client-side.
  readonly limit?: number;
  readonly offset?: number;
};

export type ServiceCatalogApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type ServiceItemCreatePayload = {
  readonly name: string;
  readonly description?: string;
  readonly category?: string;
  // Ω3F-2b — o backend aceita camelCase (service_type ?? serviceType / requires_destination ?? requiresDestination).
  readonly serviceType?: string;
  readonly requiresDestination?: boolean;
  readonly estimatedDurationMinutes?: number;
  // null = sob orçamento (limpa o preço anterior).
  readonly basePrice?: number | null;
  readonly pricingMode?: ServicePricingMode;
  readonly isVehicleService?: boolean;
  // D-DONO-2312-CHAMADO-SERVICO-RECIBO — null/ausente = "Não abre custódia".
  readonly custodyProfileId?: string | null;
  readonly status?: string;
  readonly isActive?: boolean;
};

export type ServiceItemUpdatePayload = Partial<Omit<ServiceItemCreatePayload, "custodyProfileId">> & {
  // null = "Não abre custódia" (limpa); undefined = deixa como está.
  readonly custodyProfileId?: string | null;
};

export type ServiceItemField = keyof ServiceItemCreatePayload;

export type ServiceItemFieldError = {
  readonly field: ServiceItemField;
  readonly message: string;
};
