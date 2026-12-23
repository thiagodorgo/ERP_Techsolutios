import type { DocumentType, ListDocumentTypeResult } from "./document-types.types.js";
import { DOCUMENT_TYPE_PAYMENT_METHOD_LABELS } from "./document-types.types.js";

export function toDocumentTypeDto(item: DocumentType) {
  return {
    id: item.id,
    code: item.code ?? null,
    name: item.name,
    shortName: item.shortName,
    paymentMethod: item.paymentMethod,
    paymentMethodLabel: DOCUMENT_TYPE_PAYMENT_METHOD_LABELS[item.paymentMethod],
    isActive: item.isActive,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toDocumentTypeListDto(result: ListDocumentTypeResult) {
  return {
    items: result.items.map((item) => ({
      id: item.id,
      code: item.code ?? null,
      name: item.name,
      shortName: item.shortName,
      paymentMethod: item.paymentMethod,
      paymentMethodLabel: DOCUMENT_TYPE_PAYMENT_METHOD_LABELS[item.paymentMethod],
      isActive: item.isActive,
      createdAt: item.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}
