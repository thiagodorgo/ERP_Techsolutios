import {
  AUCTION_RELEASE_TERM_TITLE,
  type ImpoundDocumentType,
  type ImpoundProcessDocument,
  type IssuedDocumentPrint,
  type ProcessDocumentPrintRecord,
} from "./impound.document.types.js";

// B-LEG-M01-07 — §allowlist: tenant_id NUNCA é exposto. issued_by é id interno do ator (já visível ao operador),
// payload é o retrato congelado do ato (servido só a impound:read). document_type sai com rótulo PT-BR (linguagem
// de UI — AGENTS.md §B3): o termo técnico em inglês nunca aparece na tela.
export const DOCUMENT_TYPE_LABELS: Record<ImpoundDocumentType, string> = {
  TRANSPORT_AUTHORIZATION: "Autorização de Transporte",
  RELEASE_RECEIPT: "Termo de liberação",
  AUCTION_COMMITMENT_TERM: "Termo de compromisso do arrematante",
  REPAIR_PRESENTATION_TERM: "Termo de reapresentação após reparo",
  JUDICIAL_RELEASE_TERM: "Termo de liberação judicial",
  DRIVER_TERM: "Termo do condutor",
  REPAIR_SHOP_TERM: "Termo da oficina",
  ENTRY_INSPECTION_TERM: "Termo de vistoria de entrada",
  EXIT_INSPECTION_TERM: "Termo de vistoria de saída",
  AUCTION_RELEASE_TERM: AUCTION_RELEASE_TERM_TITLE,
};

// Débito (recebido, em aberto) e dinheiro da venda têm quem os vê decidido em separado (B-OPERADOR-VE-DEBITOS-LIBERACAO).
// B-LEG-M06-06: commitmentTermRead vem do predicado compartilhado do serviço (canReadAuctionCommitmentTerm).
export type DocumentMoneyVisibility = { readonly chargingRead: boolean; readonly nonDebtMoneyRead: boolean; readonly commitmentTermRead: boolean };
const NO_MONEY: DocumentMoneyVisibility = { chargingRead: false, nonDebtMoneyRead: false, commitmentTermRead: false };

export function toImpoundDocumentDto(document: ImpoundProcessDocument, money: DocumentMoneyVisibility = NO_MONEY) {
  const payload = redactDocumentMoney(document.payload, money);
  delete payload.recipientPartyId;
  return {
    id: document.id,
    documentId: document.documentId,
    processId: document.processId,
    documentType: document.documentType,
    documentTypeLabel: DOCUMENT_TYPE_LABELS[document.documentType],
    title: document.title,
    version: document.version,
    reason: document.reason ?? null,
    payload,
    issuedBy: document.issuedBy ?? null,
    issuedAt: document.issuedAt.toISOString(),
  };
}

export function toImpoundDocumentListDto(documents: readonly ImpoundProcessDocument[], money: DocumentMoneyVisibility = NO_MONEY) {
  return { items: documents.map((document) => toListItem(document, money, "collection")) };
}

export function toImpoundDocumentVersionsDto(latest: ImpoundProcessDocument | null, versions: readonly ImpoundProcessDocument[], money: DocumentMoneyVisibility = NO_MONEY) {
  return {
    documentId: latest?.documentId ?? null,
    documentType: latest?.documentType ?? null,
    documentTypeLabel: latest ? DOCUMENT_TYPE_LABELS[latest.documentType] : null,
    title: latest ? DOCUMENT_TYPE_LABELS[latest.documentType] : null,
    versions: versions.map((document) => toListItem(document, money, "history")),
  };
}

export function toImpoundDocumentVersionHistoryDto(
  latest: ImpoundProcessDocument | null,
  versions: readonly ImpoundProcessDocument[],
  nextBeforeVersion: number | null,
) {
  return {
    documentId: latest?.documentId ?? null,
    documentType: latest?.documentType ?? null,
    documentTypeLabel: latest ? DOCUMENT_TYPE_LABELS[latest.documentType] : null,
    title: latest ? DOCUMENT_TYPE_LABELS[latest.documentType] : null,
    versions: versions.map((version) => ({
      documentId: version.documentId,
      documentType: version.documentType,
      documentTypeLabel: DOCUMENT_TYPE_LABELS[version.documentType],
      title: DOCUMENT_TYPE_LABELS[version.documentType],
      version: version.version,
      issuedAt: version.issuedAt.toISOString(),
    })),
    nextBeforeVersion,
  };
}

function toListItem(document: ImpoundProcessDocument, money: DocumentMoneyVisibility, scope: "collection" | "history") {
  const detail = toImpoundDocumentDto(document, money);
  const dto = { ...detail, title: detail.documentTypeLabel, reason: null };
  if (document.documentType === "TRANSPORT_AUTHORIZATION") {
    // Metadado para aplicar a mesma permissão do servidor sem carregar os dados pessoais.
    const fields = document.payload.documentFields as
      Partial<import("../parties/process-document.service.js").TransportAuthorizationPayload> | undefined;
    const withPersonalData = fields?.party?.id && typeof fields.personalData === "boolean" ? fields.personalData : null;
    return {
      documentId: dto.documentId,
      processId: dto.processId,
      documentType: dto.documentType,
      documentTypeLabel: dto.documentTypeLabel,
      title: dto.title,
      version: dto.version,
      issuedAt: dto.issuedAt,
      ...(scope === "collection" ? { withPersonalData } : {}),
      payload: null,
    };
  }
  if (document.documentType === "ENTRY_INSPECTION_TERM" || document.documentType === "EXIT_INSPECTION_TERM") {
    return { ...dto, payload: null };
  }
  // B-LEG-M06-06 (E-03) — coleção mista: os termos do leilão (compromisso e liberação) sem as duas chaves saem só
  // com metadados seguros (id/tipo/título/versão/data), mesmo contrato da vistoria; os outros fluxos preservam a
  // própria política. O predicado é o compartilhado (canReadAuctionCommitmentTerm, D-DONO-2712-TERMOS-LEILAO).
  if ((document.documentType === "AUCTION_COMMITMENT_TERM" || document.documentType === "AUCTION_RELEASE_TERM") && !money.commitmentTermRead) return { ...dto, payload: null }; // compromisso:METADADOS-SEGUROS
  // Coleções preservam os valores autorizados e marcos do ato. Nomes e campos livres só saem no documento.
  const payload: Record<string, unknown> = {};
  for (const field of ["settledTotal", "debtOpenAmount", "soldAmount"]) {
    const amount = dto.payload[field];
    if (amount === null || typeof amount === "string" && /^-?\d+(?:\.\d+)?$/.test(amount)) payload[field] = amount;
  }
  for (const field of ["releasedAt", "dueAt", "presentedAt"]) {
    const date = dto.payload[field];
    if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(date)) payload[field] = date;
  }
  if (typeof dto.payload.roundNumber === "number") payload.roundNumber = dto.payload.roundNumber;
  if (scope === "collection" && document.documentType === "REPAIR_PRESENTATION_TERM") {
    const sourceAct = dto.payload.sourceAct as { kind?: unknown; id?: unknown; version?: unknown } | undefined;
    if (sourceAct?.kind === "REPAIR_PRESENTATION" && typeof sourceAct.id === "string" && typeof sourceAct.version === "number") {
      payload.sourceAct = { kind: sourceAct.kind, id: sourceAct.id, version: sourceAct.version };
    }
  }
  return { ...dto, payload };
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

export function toIssuedDocumentPrintDto(result: IssuedDocumentPrint, money: DocumentMoneyVisibility = NO_MONEY) {
  return {
    document: toImpoundDocumentDto(result.document, money),
    print: toProcessDocumentPrintDto(result.print),
    ...(result.qrCode !== undefined ? { qrCode: result.qrCode } : {}),
  };
}

function redactDocumentMoney(payload: ImpoundProcessDocument["payload"], { chargingRead, nonDebtMoneyRead }: DocumentMoneyVisibility) {
  const redacted = { ...payload } as Record<string, unknown>;
  if (!chargingRead) for (const field of ["settledTotal", "debtOpenAmount"]) if (field in redacted) redacted[field] = null;
  if (!nonDebtMoneyRead && "soldAmount" in redacted) redacted.soldAmount = null; // SALE_AMOUNT_HIDDEN
  return redacted;
}
