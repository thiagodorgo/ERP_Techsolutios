import type {
  ImpoundDocumentType,
  ImpoundProcessDocument,
  IssuedDocumentPrint,
  ProcessDocumentPrintRecord,
} from "./impound.document.types.js";

// B-LEG-M01-07 — §allowlist: tenant_id NUNCA é exposto. issued_by é id interno do ator (já visível ao operador),
// payload é o retrato congelado do ato (servido só a impound:read). document_type sai com rótulo PT-BR (linguagem
// de UI — AGENTS.md §B3): o termo técnico em inglês nunca aparece na tela.
export const DOCUMENT_TYPE_LABELS: Record<ImpoundDocumentType, string> = {
  RELEASE_RECEIPT: "Termo de liberação",
  AUCTION_COMMITMENT_TERM: "Termo de compromisso do arrematante",
  REPAIR_PRESENTATION_TERM: "Termo de reapresentação após reparo",
  JUDICIAL_RELEASE_TERM: "Termo de liberação judicial",
};

export function toImpoundDocumentDto(document: ImpoundProcessDocument, chargingRead = false) {
  return {
    id: document.id,
    documentId: document.documentId,
    processId: document.processId,
    documentType: document.documentType,
    documentTypeLabel: DOCUMENT_TYPE_LABELS[document.documentType],
    title: document.title,
    version: document.version,
    reason: document.reason ?? null,
    payload: redactDocumentMoney(document.payload, chargingRead),
    issuedBy: document.issuedBy ?? null,
    issuedAt: document.issuedAt.toISOString(),
  };
}

export function toImpoundDocumentListDto(documents: readonly ImpoundProcessDocument[], chargingRead = false) {
  return { items: documents.map((document) => toImpoundDocumentDto(document, chargingRead)) };
}

export function toImpoundDocumentVersionsDto(latest: ImpoundProcessDocument | null, versions: readonly ImpoundProcessDocument[], chargingRead = false) {
  return {
    documentId: latest?.documentId ?? null,
    documentType: latest?.documentType ?? null,
    documentTypeLabel: latest ? DOCUMENT_TYPE_LABELS[latest.documentType] : null,
    title: latest?.title ?? null,
    versions: versions.map((document) => toImpoundDocumentDto(document, chargingRead)),
  };
}

// B-LEG-M02-12 (12a) — §2.8: o registro de impressão NÃO leva dado pessoal (só ids, papel, quem/quando e o
// flag). part_role/part_role_id são sempre null na emissão (12a prevê só pessoa, sem papel); mantidos no DTO
// por paridade com o contrato de impressões de M08. tenant_id/versioned_document_id nunca saem.
export function toProcessDocumentPrintDto(print: ProcessDocumentPrintRecord) {
  return {
    id: print.id,
    processId: print.processId,
    documentType: print.documentType,
    documentTypeLabel: DOCUMENT_TYPE_LABELS[print.documentType],
    partyId: print.partyId,
    partyRole: print.partyRole,
    partyRoleId: print.partyRoleId,
    withPersonalData: print.withPersonalData,
    printedBy: print.printedBy,
    printedAt: print.printedAt.toISOString(),
  };
}

export function toIssuedDocumentPrintDto(result: IssuedDocumentPrint, chargingRead = false) {
  return {
    document: toImpoundDocumentDto(result.document, chargingRead),
    print: toProcessDocumentPrintDto(result.print),
  };
}

function redactDocumentMoney(payload: ImpoundProcessDocument["payload"], chargingRead: boolean) {
  if (chargingRead) return payload;

  const redacted = { ...payload } as Record<string, unknown>;
  for (const field of ["settledTotal", "soldAmount", "debtOpenAmount"]) {
    if (Object.prototype.hasOwnProperty.call(redacted, field)) redacted[field] = null;
  }
  return redacted;
}
