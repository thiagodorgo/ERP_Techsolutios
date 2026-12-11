import type { ImpoundProcess, ImpoundStatus } from "../impound/impound.types.js";
import { IMPOUND_STATUSES } from "../impound/impound.types.js";
import type { ReleaseView } from "../release/release.types.js";
import { maskDocument, maskEmail, maskName, maskText } from "./party.dto.js";
import type { Party } from "./party.types.js";
import { PartyError } from "./party.types.js";
import type {
  DocumentPrintPartyRole,
  ExitDocumentContact,
  ExitDocumentParty,
  ExitDocumentPayload,
  ExitDocumentType,
  RegisterProcessDocumentPrintInput,
} from "./process-document.types.js";
import { DOCUMENT_PRINT_PARTY_ROLES } from "./process-document.types.js";
import type { ProcessPartyRole, SnapshotContact } from "./process-party.types.js";

// B-LEG-M08-06 — FUNÇÕES PURAS dos documentos de saída (sem I/O; o serviço faz a leitura).
//
// De-para declarado (§3.3 do plano): o velho guardava por ve_status numérico
// (5 Em Pátio · 6 Retirado pelo proprietário · 7 Em processo de leilão · 9 Débitos quitados ·
// 11 Liberado por leilão). O ERP tem 15 estados e não há tabela de de-para na main; a construção aqui
// é por COMPLEMENTO: allowedStatusesFor devolve os 15 estados menos os sempre-recusados menos os
// recusados só daquele documento. RELEASED_FOR_REPAIR entra apenas no Termo da Oficina — superioridade
// declarada (o ERP tem estado próprio de saída para reparo, que é exatamente o caso daquele termo).
// TRANSFERRED_OUT (#805) ≈ velho 10 "Removido outros destinos", fora das guardas do velho ⇒ recusado nos três.
export const ALWAYS_DENIED_EXIT_STATUSES: readonly ImpoundStatus[] = [
  "IN_REMOVAL",
  "RECEPTION",
  "JUDICIAL_HOLD",
  "DIRECT_RECYCLING",
  "TRANSFERRED_OUT",
  "CLOSED",
];

const DENIED_ONLY_FOR: Record<ExitDocumentType, readonly ImpoundStatus[]> = {
  // velho 5, 6, 7, 9, 11 → tudo, menos a saída para reparo e os sempre-recusados.
  TRANSPORT_AUTHORIZATION: ["RELEASED_FOR_REPAIR"],
  // velho 5, 7, 9 → em pátio, em leilão e débitos quitados. Quem conduz não é a oficina.
  DRIVER_TERM: ["RELEASED_FOR_REPAIR", "RELEASED", "AUCTIONED", "AUCTION_CLOSED"],
  // idem + RELEASED_FOR_REPAIR (superioridade declarada).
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

function toContact(
  source: SnapshotContact | Party["contacts"][number],
  personal: boolean,
): ExitDocumentContact {
  return {
    kind: source.kind,
    street: personal ? source.street ?? null : maskText(source.street),
    number: personal ? source.number ?? null : null,
    complement: personal ? source.complement ?? null : null,
    neighborhood: personal ? source.neighborhood ?? null : null,
    city: personal ? source.city ?? null : maskText(source.city),
    state: personal ? source.state ?? null : null,
    postalCode: personal ? source.postalCode ?? null : maskDocument(source.postalCode),
    phone: personal ? source.phone ?? null : maskDocument(source.phone),
    email: personal ? source.email ?? null : maskEmail(source.email),
  };
}

// A máscara é decidida NO SERVIDOR (§2.8 / D5) e usa as MESMAS funções de party.dto.ts que
// toProcessPartyDto — o documento mascarado é idêntico ao que o cartão de pessoas mostrará.
export function buildExitDocumentPayload(input: {
  readonly process: ImpoundProcess;
  readonly documentType: ExitDocumentType;
  readonly party: Party;
  readonly role: ProcessPartyRole | null;
  readonly release: ReleaseView | undefined;
  readonly personal: boolean;
  readonly issuedAt: Date;
}): ExitDocumentPayload {
  const { process, documentType, party, role, release, personal } = input;
  // Os dois termos saem do RETRATO do papel (prova imutável do que foi informado naquela entrada);
  // a Autorização de Transporte sai do cadastro (contatos VIGENTES do transportador autorizado).
  const fromSnapshot = documentType !== "TRANSPORT_AUTHORIZATION" && role !== null;
  const snapshot = role?.snapshot;
  const displayName = fromSnapshot ? snapshot!.displayName : party.displayName;
  const tradeName = fromSnapshot ? snapshot!.tradeName : party.tradeName;
  const documentTypeOfParty = fromSnapshot ? snapshot!.documentType : party.documentType;
  const documentKey = fromSnapshot ? snapshot!.documentKey : party.documentKey;
  const documentCountry = fromSnapshot ? snapshot!.documentCountry : party.documentCountry;
  const contacts: readonly ExitDocumentContact[] = fromSnapshot
    ? snapshot!.contacts.map((contact) => toContact(contact, personal))
    : party.contacts.filter((contact) => contact.isCurrent).map((contact) => toContact(contact, personal));

  const partyPayload: ExitDocumentParty = {
    id: party.id,
    role: printPartyRoleOf(documentType, role),
    partyRoleId: role?.id ?? null,
    displayName: personal ? displayName : maskName(displayName),
    tradeName: personal ? tradeName ?? null : maskName(tradeName),
    documentType: documentTypeOfParty,
    document: personal ? documentKey ?? null : maskDocument(documentKey),
    documentCountry: documentCountry ?? null,
    contacts,
  };

  const forRepair = release?.release.kind === "FOR_REPAIR" ? release.release : undefined;
  return {
    documentType,
    issuedAt: input.issuedAt.toISOString(),
    personalData: personal,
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
    party: partyPayload,
    // Sem liberação FOR_REPAIR em curso os dois campos saem null (nada se inventa, D-007).
    release:
      documentType === "REPAIR_SHOP_TERM" && forRepair
        ? {
            kind: forRepair.kind,
            releasedAt: forRepair.releasedAt ? forRepair.releasedAt.toISOString() : null,
            repairDeadline: forRepair.repairDeadline ? forRepair.repairDeadline.toISOString() : null,
          }
        : null,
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
  readonly partyId: string;
  readonly role: ProcessPartyRole | null;
  readonly withPersonalData: boolean;
  readonly printedBy: string;
}): RegisterProcessDocumentPrintInput {
  const partyRole = printPartyRoleOf(input.documentType, input.role);
  return {
    tenantId: input.tenantId,
    processId: input.processId,
    documentType: input.documentType,
    partyId: input.partyId,
    partyRole,
    // CHECK process_document_prints_role_pair_chk: papel e id do papel nascem e morrem juntos.
    partyRoleId: partyRole ? input.role?.id ?? null : null,
    withPersonalData: input.withPersonalData,
    printedBy: input.printedBy,
  };
}
