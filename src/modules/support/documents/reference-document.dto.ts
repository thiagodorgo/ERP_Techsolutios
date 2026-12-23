import type { ListReferenceDocumentsResult, ReferenceDocument } from "./reference-document.types.js";

// Allowlist explícita: título, versão, data e a referência do ACERVO. Nunca expõe storage key,
// bucket, path, token ou base64 em payload (regra §2 item 8).
export function toReferenceDocumentDto(document: ReferenceDocument) {
  return {
    id: document.id,
    title: document.title,
    version: document.version,
    documentDate: document.documentDate ? document.documentDate.toISOString() : null,
    archiveRef: document.archiveRef,
    isGlobal: document.tenantId === null,
    isActive: document.isActive,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
}

export function toReferenceDocumentListDto(result: ListReferenceDocumentsResult) {
  return {
    items: result.items.map(toReferenceDocumentDto),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}