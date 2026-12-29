import { missingQuoteFields } from "./service-quote-completeness.js";
import type { ServiceQuote, ListServiceQuoteResult } from "./service-quote.types.js";

export function toServiceQuoteDto(quote: ServiceQuote) {
  return {
    ...quoteCompletionDto(quote),
    id: quote.id,
    workOrderId: quote.workOrderId ?? null,
    customerId: quote.customerId ?? null,
    serviceCatalogId: quote.serviceCatalogId,
    sourceTariffId: quote.sourceTariffId ?? null,
    sourcePriceTableId: quote.sourcePriceTableId ?? null,
    frozenUnitPrice: quote.frozenUnitPrice,
    frozenCurrency: quote.frozenCurrency,
    quantity: quote.quantity,
    frozenTotal: quote.frozenTotal,
    frozenAt: quote.frozenAt.toISOString(),
    priceSource: quote.priceSource,
    status: quote.status,
    isActive: quote.isActive,
    notes: quote.notes ?? null,
    // Ω3F-4a/4b — cabeçalho exposto. shareToken NUNCA entra aqui (§2.8): só o endpoint /share o devolve.
    number: quote.number ?? null,
    issuedAt: quote.issuedAt ? quote.issuedAt.toISOString() : null,
    validUntil: quote.validUntil ? quote.validUntil.toISOString() : null,
    createdWorkOrderId: quote.createdWorkOrderId ?? null,
    createdBy: quote.createdBy ?? null,
    updatedBy: quote.updatedBy ?? null,
    createdAt: quote.createdAt.toISOString(),
    updatedAt: quote.updatedAt.toISOString(),
  };
}

// B1 (crítico + lição recorrente) — o list DTO emite TODOS os campos que a tela lê: dinheiro SEMPRE
// com moeda (`frozenCurrency`), a fonte do preço (`priceSource`) e os links de volta (`workOrderId`,
// `customerId`). Sem eles a coluna de valor fica ambígua e a navegação para a OS morre — a classe de
// bug que reprovou 4 blocos.
export function toServiceQuoteListDto(result: ListServiceQuoteResult) {
  return {
    items: result.items.map((quote) => ({
      ...quoteCompletionDto(quote),
      id: quote.id,
      workOrderId: quote.workOrderId ?? null,
      customerId: quote.customerId ?? null,
      serviceCatalogId: quote.serviceCatalogId,
      sourceTariffId: quote.sourceTariffId ?? null,
      frozenUnitPrice: quote.frozenUnitPrice,
      frozenCurrency: quote.frozenCurrency,
      quantity: quote.quantity,
      frozenTotal: quote.frozenTotal,
      frozenAt: quote.frozenAt.toISOString(),
      priceSource: quote.priceSource,
      status: quote.status,
      isActive: quote.isActive,
      // B1 (lição recorrente que vetou 4 blocos) — o list DTO emite o cabeçalho que a aba Orçamento (Ω3F-4c)
      // lê: número, validade e a OS gerada. Sem eles a tela cai no id-curto e mostra "—" na validade.
      number: quote.number ?? null,
      issuedAt: quote.issuedAt ? quote.issuedAt.toISOString() : null,
      validUntil: quote.validUntil ? quote.validUntil.toISOString() : null,
      createdWorkOrderId: quote.createdWorkOrderId ?? null,
      createdAt: quote.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}

function quoteCompletionDto(quote: ServiceQuote) {
  return {
    vehiclePlate: quote.vehiclePlate ?? null,
    vehicleModel: quote.vehicleModel ?? null,
    vehicleColor: quote.vehicleColor ?? null,
    ownerName: quote.ownerName ?? null,
    yardId: quote.yardId ?? null,
    serviceAddress: quote.serviceAddress ?? null,
    serviceCity: quote.serviceCity ?? null,
    serviceState: quote.serviceState ?? null,
    serviceZipCode: quote.serviceZipCode ?? null,
    serviceLatitude: quote.serviceLatitude ?? null,
    serviceLongitude: quote.serviceLongitude ?? null,
    destinationAddress: quote.destinationAddress ?? null,
    destinationCity: quote.destinationCity ?? null,
    destinationState: quote.destinationState ?? null,
    destinationZipCode: quote.destinationZipCode ?? null,
    destinationLatitude: quote.destinationLatitude ?? null,
    destinationLongitude: quote.destinationLongitude ?? null,
    activationMode: quote.activationMode ?? null,
    version: quote.version,
    missingFields: quote.isVehicle === null
      ? ["is_vehicle", ...missingQuoteFields(quote, false)]
      : missingQuoteFields(quote, quote.isVehicle),
    rejectionReason: quote.rejectionReason ?? null,
    rejectedAt: quote.rejectedAt?.toISOString() ?? null,
  };
}
