import type { ImpoundStatus } from "../impound/impound.types.js";
import type { ReleaseKind } from "../release/release.types.js";
import type {
  ExitDocumentPayload,
  ListProcessDocumentPrintsResult,
  ProcessDocumentPrint,
} from "./process-document.types.js";
import {
  DOCUMENT_PRINT_ROLE_LABELS,
  EXIT_DOCUMENT_LABELS,
  type DocumentPrintPartyRole,
} from "./process-document.types.js";

// B-LEG-M08-06 — DTO dos documentos de saída e do registro de impressão.
// §2.8 / allowlist: NUNCA saem tenant_id, token, path, bucket, storage key, base64 ou conteúdo binário;
// o registro de impressão NÃO traz nome, documento nem contato da pessoa (só ids, papel, quem e quando).
const STATUS_LABELS: Record<ImpoundStatus, string> = {
  IN_REMOVAL: "Em remoção",
  RECEPTION: "Recepção",
  ACTIVE_CUSTODY: "Custódia ativa",
  RELEASE_IN_PROGRESS: "Liberação em andamento",
  RELEASED_FOR_REPAIR: "Liberado para reparo",
  RELEASED: "Liberado",
  AUCTION_ELIGIBLE: "Elegível a leilão",
  AUCTION_PREP: "Em preparação de leilão",
  LOTTED: "Loteado",
  AUCTIONED: "Arrematado",
  AUCTION_CLOSED: "Leilão encerrado",
  DIRECT_RECYCLING: "Reciclagem direta",
  JUDICIAL_HOLD: "Bloqueio judicial",
  TRANSFERRED_OUT: "Transferido",
  CLOSED: "Encerrado",
  RELEASED_BY_COURT: "Ordem judicial",
  CANCELLED: "Anulado",
};

const RELEASE_KIND_LABELS: Record<ReleaseKind, string> = {
  STANDARD: "Restituição definitiva",
  FOR_REPAIR: "Saída para reparo",
};

function partyRoleLabel(role: DocumentPrintPartyRole | null): string | null {
  return role ? DOCUMENT_PRINT_ROLE_LABELS[role] : null;
}

export function toExitDocumentDto(payload: ExitDocumentPayload) {
  return {
    documentType: payload.documentType,
    documentTypeLabel: EXIT_DOCUMENT_LABELS[payload.documentType],
    issuedAt: payload.issuedAt,
    personalData: payload.personalData,
    process: {
      id: payload.process.id,
      status: payload.process.status,
      statusLabel: STATUS_LABELS[payload.process.status],
      vehiclePlate: payload.process.vehiclePlate,
      vehicleUnidentified: payload.process.vehicleUnidentified,
      unidentifiedReason: payload.process.unidentifiedReason,
      vehicleChassis: payload.process.vehicleChassis,
      vehicleRenavam: payload.process.vehicleRenavam,
      vehicleBrand: payload.process.vehicleBrand,
      vehicleModel: payload.process.vehicleModel,
      vehicleColor: payload.process.vehicleColor,
      vehicleYear: payload.process.vehicleYear,
      vehicleCategory: payload.process.vehicleCategory,
      originAuthority: payload.process.originAuthority,
      authorityCaseNumber: payload.process.authorityCaseNumber,
      incidentReportNumber: payload.process.incidentReportNumber,
      legalBasis: payload.process.legalBasis,
      yardId: payload.process.yardId,
      enteredAt: payload.process.enteredAt,
    },
    // B-LEG-M08-06b (decisoes-dono.md:1197) — sem pessoa nos três documentos.
    party: null,
    release: payload.release
      ? {
          kind: payload.release.kind,
          kindLabel: RELEASE_KIND_LABELS[payload.release.kind as ReleaseKind] ?? payload.release.kind,
          releasedAt: payload.release.releasedAt,
          repairDeadline: payload.release.repairDeadline,
        }
      : null,
    // B-LEG-M08-06b (ERRATA-R2 2) — a ÚLTIMA chave da raiz, na ordem fechada do contrato.
    print: {
      issuer: { legalName: payload.print.issuer.legalName, document: payload.print.issuer.document },
      letterhead: {
        branchId: payload.print.letterhead.branchId,
        hasLogo: payload.print.letterhead.hasLogo,
        ...(payload.print.letterhead.logoAttachmentId === undefined ? {} : {
          logoAttachmentId: payload.print.letterhead.logoAttachmentId,
        }),
        address: payload.print.letterhead.address,
        phone: payload.print.letterhead.phone,
        email: payload.print.letterhead.email,
      },
      yard: {
        name: payload.print.yard.name,
        street: payload.print.yard.street,
        number: payload.print.yard.number,
        neighborhood: payload.print.yard.neighborhood,
        city: payload.print.yard.city,
        state: payload.print.yard.state,
        timezone: payload.print.yard.timezone,
      },
      vehicleTypeName: payload.print.vehicleTypeName,
      issuedDateLong: payload.print.issuedDateLong,
      ombudsman: { phone: payload.print.ombudsman.phone, email: payload.print.ombudsman.email },
    },
  };
}

export function toPrintRecordDto(record: ProcessDocumentPrint) {
  return {
    id: record.id,
    processId: record.processId,
    documentType: record.documentType,
    documentTypeLabel: EXIT_DOCUMENT_LABELS[record.documentType],
    partyId: record.partyId,
    partyRole: record.partyRole,
    partyRoleLabel: partyRoleLabel(record.partyRole),
    partyRoleId: record.partyRoleId,
    withPersonalData: record.withPersonalData,
    printedBy: record.printedBy,
    printedAt: record.printedAt.toISOString(),
    ...(record.term ? { term: record.term } : {}),
  };
}

export function toPrintListDto(result: ListProcessDocumentPrintsResult, limit: number) {
  return {
    data: result.rows.map(toPrintRecordDto),
    meta: {
      limit,
      snapshotPrintIds: result.rows.filter((record) => record.documentType === "TRANSPORT_AUTHORIZATION" &&
        record.partyId === null && record.versionedDocumentId).map((record) => record.id),
      nextBefore: result.nextBefore ? `${result.nextBefore.printedAt}_${result.nextBefore.id}` : null,
    },
  };
}
