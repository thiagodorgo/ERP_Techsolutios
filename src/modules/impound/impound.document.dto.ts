import type { ImpoundDocumentType, ImpoundProcessDocument } from "./impound.document.types.js";

// B-LEG-M01-07 — §allowlist: tenant_id NUNCA é exposto. issued_by é id interno do ator (já visível ao operador),
// payload é o retrato congelado do ato (servido só a impound:read). document_type sai com rótulo PT-BR (linguagem
// de UI — AGENTS.md §B3): o termo técnico em inglês nunca aparece na tela.
const DOCUMENT_TYPE_LABELS: Record<ImpoundDocumentType, string> = {
  RELEASE_RECEIPT: "Termo de liberação",
  AUCTION_COMMITMENT_TERM: "Termo de compromisso do arrematante",
  REPAIR_PRESENTATION_TERM: "Termo de reapresentação após reparo",
  JUDICIAL_RELEASE_TERM: "Termo de liberação judicial",
};

export function toImpoundDocumentDto(document: ImpoundProcessDocument) {
  return {
    id: document.id,
    documentId: document.documentId,
    processId: document.processId,
    documentType: document.documentType,
    documentTypeLabel: DOCUMENT_TYPE_LABELS[document.documentType],
    title: document.title,
    version: document.version,
    reason: document.reason ?? null,
    payload: document.payload,
    issuedBy: document.issuedBy ?? null,
    issuedAt: document.issuedAt.toISOString(),
  };
}

export function toImpoundDocumentListDto(documents: readonly ImpoundProcessDocument[]) {
  return { items: documents.map(toImpoundDocumentDto) };
}

export function toImpoundDocumentVersionsDto(latest: ImpoundProcessDocument | null, versions: readonly ImpoundProcessDocument[]) {
  return {
    documentId: latest?.documentId ?? null,
    documentType: latest?.documentType ?? null,
    documentTypeLabel: latest ? DOCUMENT_TYPE_LABELS[latest.documentType] : null,
    title: latest?.title ?? null,
    versions: versions.map(toImpoundDocumentDto),
  };
}
