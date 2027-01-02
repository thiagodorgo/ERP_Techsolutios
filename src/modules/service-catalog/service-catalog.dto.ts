import type { ServiceCatalog, ListServiceCatalogResult } from "./service-catalog.types.js";

export function toServiceCatalogDto(service: ServiceCatalog) {
  return {
    id: service.id,
    name: service.name,
    description: service.description ?? null,
    category: service.category ?? null,
    // Ω3F-2a — tipo + flag de destino; dirigem o form dinâmico da OS e o 422 de destino no cliente.
    serviceType: service.serviceType ?? null,
    requiresDestination: service.requiresDestination,
    estimatedDurationMinutes: service.estimatedDurationMinutes ?? null,
    basePrice: service.basePrice ?? null,
    pricingMode: service.pricingMode ?? null,
    isVehicleService: service.isVehicleService ?? null,
    freeAllowance: service.freeAllowance ?? null,
    quantityCap: service.quantityCap ?? null,
    custodyProfileId: service.custodyProfileId ?? null,
    custodyProfileName: service.custodyProfileName ?? null,
    status: service.status,
    isActive: service.isActive,
    createdBy: service.createdBy ?? null,
    updatedBy: service.updatedBy ?? null,
    createdAt: service.createdAt.toISOString(),
    updatedAt: service.updatedAt.toISOString(),
  };
}

/** O que o formulário da OS usa do serviço. Preço, termo de cobrança e perfil de custódia ficam fora de propósito. */
export function toWorkOrderServiceOptionsDto(result: ListServiceCatalogResult) {
  return {
    items: result.items.map((service) => ({
      id: service.id,
      name: service.name,
      serviceType: service.serviceType ?? null,
      requiresDestination: service.requiresDestination,
      isVehicleService: service.isVehicleService ?? null,
      opensCustody: Boolean(service.custodyProfileId),
    })),
    pagination: { limit: result.limit, offset: result.offset, total: result.total },
  };
}

export function toServiceCatalogListDto(result: ListServiceCatalogResult) {
  return {
    items: result.items.map((service) => ({
      id: service.id,
      name: service.name,
      category: service.category ?? null,
      // Ω3F-2a — o form da OS precisa do tipo/flag já na listagem para popular o seletor de serviço.
      serviceType: service.serviceType ?? null,
      requiresDestination: service.requiresDestination,
      estimatedDurationMinutes: service.estimatedDurationMinutes ?? null,
      basePrice: service.basePrice ?? null,
    pricingMode: service.pricingMode ?? null,
    isVehicleService: service.isVehicleService ?? null,
      freeAllowance: service.freeAllowance ?? null,
      quantityCap: service.quantityCap ?? null,
      custodyProfileId: service.custodyProfileId ?? null,
      custodyProfileName: service.custodyProfileName ?? null,
      status: service.status,
      isActive: service.isActive,
      createdAt: service.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
    hasActiveCustodyLink: result.hasActiveCustodyLink,
  };
}
