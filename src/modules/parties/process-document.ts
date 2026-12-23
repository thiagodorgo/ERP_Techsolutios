import type { ImpoundProcess, ImpoundStatus } from "../impound/impound.types.js";
import { IMPOUND_STATUSES } from "../impound/impound.types.js";
import type { ReleaseView } from "../release/release.types.js";
import { PartyError } from "./party.types.js";
import type {
  DocumentPrintPartyRole,
  ExitDocumentPayload,
  ExitDocumentPrintEnvelope,
  ExitDocumentType,
  RegisterProcessDocumentPrintInput,
} from "./process-document.types.js";
import { DOCUMENT_PRINT_PARTY_ROLES } from "./process-document.types.js";
import type { ProcessPartyRole } from "./process-party.types.js";

// B-LEG-M08-06 — FUNÇÕES PURAS dos documentos de saída (sem I/O; o serviço faz a leitura).
// De-para ve_status → ImpoundStatus por complemento; divergências declaradas no plano (§3.3 e §9.1).
export const ALWAYS_DENIED_EXIT_STATUSES: readonly ImpoundStatus[] = [
  "IN_REMOVAL",
  "RECEPTION",
  "JUDICIAL_HOLD",
  "DIRECT_RECYCLING",
  "TRANSFERRED_OUT",
  "CLOSED",
  "RELEASED_BY_COURT",
  "CANCELLED",
];

const DENIED_ONLY_FOR: Record<ExitDocumentType, readonly ImpoundStatus[]> = {
  // velho 5, 6, 7, 9, 11 → tudo, menos a saída para reparo e os sempre-recusados.
  TRANSPORT_AUTHORIZATION: ["RELEASED_FOR_REPAIR"],
  // velho 5, 7, 9 → em pátio, em leilão e débitos quitados. Quem conduz não é a oficina.
  DRIVER_TERM: ["RELEASED_FOR_REPAIR", "RELEASED", "AUCTIONED", "AUCTION_CLOSED"],
  // idem + RELEASED_FOR_REPAIR (divergência declarada no §9.1 do plano).
  REPAIR_SHOP_TERM: ["RELEASED", "AUCTIONED", "AUCTION_CLOSED"],
};

export function allowedStatusesFor(documentType: ExitDocumentType): readonly ImpoundStatus[] {
  const denied = [...ALWAYS_DENIED_EXIT_STATUSES, ...DENIED_ONLY_FOR[documentType]];
  return IMPOUND_STATUSES.filter((status) => !denied.includes(status));
}

// ve_confirmado == 'S' no velho ⇒ a entrada foi confirmada ⇒ entered_at preenchido.
export function assertDocumentAllowed(
  process: Pick<ImpoundProcess, "status" | "enteredAt">,
  documentType: ExitDocumentType,
): void {
  if (!process.enteredAt) {
    throw new PartyError(
      409,
      "DOCUMENT_STATUS_NOT_ALLOWED",
      "entry_not_confirmed",
      "The custody entry is not confirmed, so no exit document can be issued.",
    );
  }
  if (!allowedStatusesFor(documentType).includes(process.status)) {
    throw new PartyError(
      409,
      "DOCUMENT_STATUS_NOT_ALLOWED",
      `status_${process.status.toLowerCase()}`,
      `The exit document cannot be issued while the process is ${process.status}.`,
    );
  }
}

const MONTHS_PT_BR = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
] as const;

// B-LEG-M08-06b — a data por extenso do papel velho ("12 de Dezembro de 2026": dia sem zero à esquerda, mês com
// inicial maiúscula), calculada UMA vez por emissão, no fuso do pátio do processo.
export function formatIssuedDateLong(issuedAt: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, day: "numeric", month: "numeric", year: "numeric" }).formatToParts(issuedAt);
  const day = Number(parts.find((entry) => entry.type === "day")?.value);
  const month = Number(parts.find((entry) => entry.type === "month")?.value);
  const year = Number(parts.find((entry) => entry.type === "year")?.value);
  return `${day} de ${MONTHS_PT_BR[month - 1]} de ${year}`;
}

// B-LEG-M08-06b (decisoes-dono.md:1197) — o documento sai SEM pessoa nos três tipos: nada de pessoa, contato,
// retrato ou máscara entra na carga; `party` é null e `personalData` é false. O envelope `print` é a única
// fonte do cabeçalho, do pátio e da data impressos.
export function buildExitDocumentPayload(input: {
  readonly process: ImpoundProcess;
  readonly documentType: ExitDocumentType;
  readonly release: ReleaseView | undefined;
  readonly issuedAt: Date;
  readonly print: ExitDocumentPrintEnvelope;
}): ExitDocumentPayload {
  const { process, documentType, release } = input;
  const forRepair = release?.release.kind === "FOR_REPAIR" ? release.release : undefined;
  return {
    documentType,
    issuedAt: input.issuedAt.toISOString(),
    personalData: false,
    process: {
      id: process.id,
      status: process.status,
      vehiclePlate: process.vehiclePlate ?? null,
      vehicleUnidentified: process.vehicleUnidentified,
      unidentifiedReason: process.unidentifiedReason ?? null,
      vehicleChassis: process.vehicleChassis ?? null,
      vehicleRenavam: process.vehicleRenavam ?? null,
      vehicleBrand: process.vehicleBrand ?? null,
      vehicleModel: process.vehicleModel ?? null,
      vehicleColor: process.vehicleColor ?? null,
      vehicleYear: process.vehicleYear ?? null,
      vehicleCategory: process.vehicleCategory ?? null,
      originAuthority: process.originAuthority,
      authorityCaseNumber: process.authorityCaseNumber ?? null,
      incidentReportNumber: process.incidentReportNumber ?? null,
      legalBasis: process.legalBasis ?? null,
      yardId: process.yardId ?? null,
      enteredAt: process.enteredAt ? process.enteredAt.toISOString() : null,
    },
    party: null,
    // Sem liberação FOR_REPAIR em curso os dois campos saem null (nada se inventa, D-007).
    release:
      documentType === "REPAIR_SHOP_TERM" && forRepair
        ? {
            kind: forRepair.kind,
            releasedAt: forRepair.releasedAt ? forRepair.releasedAt.toISOString() : null,
            repairDeadline: forRepair.repairDeadline ? forRepair.repairDeadline.toISOString() : null,
          }
        : null,
    print: input.print,
  };
}

// O papel gravado no registro: o do papel ativo do processo, ou NULL quando o transportador vem só do
// cadastro de autorizados (a FK de três colunas e o CHECK do par exigem papel e party_role_id juntos).
export function printPartyRoleOf(
  documentType: ExitDocumentType,
  role: ProcessPartyRole | null,
): DocumentPrintPartyRole | null {
  if (!role) return null;
  const expected: Record<ExitDocumentType, DocumentPrintPartyRole> = {
    TRANSPORT_AUTHORIZATION: "TRANSPORTER",
    DRIVER_TERM: "DRIVER",
    REPAIR_SHOP_TERM: "REPAIR_SHOP_CONTACT",
  };
  const wanted = expected[documentType];
  return role.role === wanted && (DOCUMENT_PRINT_PARTY_ROLES as readonly string[]).includes(role.role)
    ? wanted
    : null;
}

export function toPrintRecord(input: {
  readonly tenantId: string;
  readonly processId: string;
  readonly documentType: ExitDocumentType;
  readonly partyId: string | null;
  readonly role: ProcessPartyRole | null;
  readonly withPersonalData: boolean;
  readonly printedBy: string;
}): RegisterProcessDocumentPrintInput {
  // B-LEG-M08-06b — sem pessoa, nada de papel nem de dado pessoal (CHECK process_document_prints_party_required_chk).
  const withoutParty = input.partyId === null;
  const partyRole = withoutParty ? null : printPartyRoleOf(input.documentType, input.role);
  return {
    tenantId: input.tenantId,
    processId: input.processId,
    documentType: input.documentType,
    partyId: input.partyId,
    partyRole,
    // CHECK process_document_prints_role_pair_chk: papel e id do papel nascem e morrem juntos.
    partyRoleId: partyRole ? input.role?.id ?? null : null,
    withPersonalData: withoutParty ? false : input.withPersonalData,
    printedBy: input.printedBy,
  };
}
