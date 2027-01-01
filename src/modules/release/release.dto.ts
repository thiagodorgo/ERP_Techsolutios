import type {
  ImpoundRelease,
  RecipientRelationship,
  ReleaseApprovalView,
  ReleaseKind,
  ReleaseRequirementCheck,
  ReleaseStatus,
  ReleaseView,
  ReleaseTerm,
  TransportMode,
} from "./release.types.js";
import { maskDocument, maskName, maskText } from "../parties/party.dto.js";
import { approvedWithoutDocument } from "./release-approval.js";
import { authorizationUntilIso } from "../provider-vehicles/provider-vehicle-authorization-day.js";
import { releaseVersionToken } from "./release-version.js";

// Labels PT-BR (neutralidade white-label: "autoridade/órgão/proprietário/quem retira", NUNCA "polícia").
const KIND_LABELS: Record<ReleaseKind, string> = {
  STANDARD: "Restituição definitiva",
  FOR_REPAIR: "Saída para reparo",
};

const STATUS_LABELS: Record<ReleaseStatus, string> = {
  IN_PROGRESS: "Em andamento",
  AUTHORIZED: "Autorizada",
  COMPLETED: "Concluída",
  RETURNED: "Retornada",
  REVOKED: "Revogada",
};

const RELATIONSHIP_LABELS: Record<RecipientRelationship, string> = {
  OWNER: "Proprietário",
  ATTORNEY: "Procurador",
  DRIVER: "Condutor",
  THIRD_PARTY: "Terceiro autorizado",
};

// B-LEG-M08-03 — quem recebe a nota (proprietário, procurador ou condutor; o M07 consome).
const INVOICE_RECIPIENT_LABELS: Record<string, string> = {
  OWNER: "Proprietário",
  ATTORNEY: "Procurador",
  DRIVER: "Condutor",
};

// B-LEG-M01-06a — rótulos PT-BR do transporte (linguagem de papel, nunca termo técnico na UI).
const TRANSPORT_MODE_LABELS: Record<TransportMode, string> = {
  CONVENIADO: "Transporte conveniado",
  THIRD_PARTY: "Transporte por terceiro",
};

// §allowlist: tenant_id NUNCA é exposto (resolvido pelo ator autenticado). Superfície do CONSOLE AUTENTICADO
// (release:process / impound:read) — recipient_* são dados de domínio visíveis ao operador autorizado (RLS +
// permissão), mas JAMAIS entram no payload da cadeia nem no audit. O portal público (Fase 5) usará DTO minimizado.
// B-LEG-M01-06a (§2.8): os campos de transporte/contato seguem a MESMA regra já documentada — sem
// parties:read_personal, máscara pelo padrão dos contatos da Party (phone/postalCode → maskDocument;
// street/city → maskText; number/complement/neighborhood → omitidos); carrierPlate é dado de veículo de
// terceiro, visível ao operador autorizado (o velho exibia na lista do pátio). Nada disso entra em cadeia,
// audit, log, telemetria ou resposta de erro.
export function toImpoundReleaseDto(release: ImpoundRelease, personalDataRead = false, chargingRead = false) {
  return {
    id: release.id,
    processId: release.processId,
    kind: release.kind,
    kindLabel: KIND_LABELS[release.kind],
    status: release.status,
    statusLabel: STATUS_LABELS[release.status],
    authorityApprovedBy: release.authorityApprovedBy ?? null,
    authorityApprovedAt: release.authorityApprovedAt ? release.authorityApprovedAt.toISOString() : null,
    authorityReference: release.authorityReference ?? null,
    authorityNote: release.authorityNote ?? null,
    // Marcas da autorização dada por dentro. O motivo escrito não sai aqui: só em `approval`, para quem autoriza.
    approvedWithoutDocument: approvedWithoutDocument(release),
    approvedBySamePerson: release.authoritySamePersonReason !== undefined,
    recipientName: personalDataRead ? release.recipientName ?? null : maskName(release.recipientName),
    recipientDocument: personalDataRead ? release.recipientDocument ?? null : maskDocument(release.recipientDocument),
    recipientRelationship: release.recipientRelationship ?? null,
    recipientRelationshipLabel: release.recipientRelationship ? RELATIONSHIP_LABELS[release.recipientRelationship] : null,
    recipientPartyId: release.recipientPartyId ?? null,
    invoiceRecipientRole: release.invoiceRecipientRole ?? null,
    invoiceRecipientRoleLabel: release.invoiceRecipientRole ? INVOICE_RECIPIENT_LABELS[release.invoiceRecipientRole] : null,
    // B-LEG-M01-06a — transporte declarado + retrato do transportador + contato do retirador (§2.8; aditivo).
    transportMode: release.transportMode ?? null,
    transportModeLabel: release.transportMode ? TRANSPORT_MODE_LABELS[release.transportMode] : null,
    carrierPlate: release.carrierPlate ?? null,
    carrierAuthorizedUntil: release.carrierAuthorizedUntil ? authorizationUntilIso(release.carrierAuthorizedUntil) : null,
    // P-06-2=A: data INFORMADA (yyyy-mm-dd); released_at segue sendo o instante real do servidor.
    releaseDateInformed: release.releaseDateInformed ? release.releaseDateInformed.toISOString().slice(0, 10) : null,
    recipientPhone: personalDataRead ? release.recipientPhone ?? null : maskDocument(release.recipientPhone),
    recipientPostalCode: personalDataRead ? release.recipientPostalCode ?? null : maskDocument(release.recipientPostalCode),
    recipientStreet: personalDataRead ? release.recipientStreet ?? null : maskText(release.recipientStreet),
    recipientNumber: personalDataRead ? release.recipientNumber ?? null : null,
    recipientComplement: personalDataRead ? release.recipientComplement ?? null : null,
    recipientNeighborhood: personalDataRead ? release.recipientNeighborhood ?? null : null,
    recipientCity: personalDataRead ? release.recipientCity ?? null : maskText(release.recipientCity),
    recipientState: release.recipientState ?? null,
    releasedAt: release.releasedAt ? release.releasedAt.toISOString() : null,
    repairDeadline: release.repairDeadline ? release.repairDeadline.toISOString() : null,
    // Ω5P PR-10b — observabilidade do estouro do prazo (art. 23 §1º): now > repair_deadline. NÃO muda o estado
    // (o veículo permanece RELEASED_FOR_REPAIR); a coerção (reapreensão/leilão) é Fase 4. Calculado no ato.
    repairOverdue: release.repairDeadline ? Date.now() > release.repairDeadline.getTime() : false,
    settledTotal: chargingRead ? release.settledTotal ?? null : null,
    createdBy: release.createdBy ?? null,
    updatedBy: release.updatedBy ?? null,
    createdAt: release.createdAt.toISOString(),
    updatedAt: release.updatedAt.toISOString(),
    // B-LIBERACAO-VERSAO (F1) — token de leitura para a conferência; a tela devolve em expected_version.
    version: releaseVersionToken(release),
  };
}

export function toReleaseRequirementCheckDto(check: ReleaseRequirementCheck) {
  return {
    id: check.id,
    releaseId: check.releaseId,
    code: check.code,
    label: check.label,
    required: check.required,
    satisfied: check.satisfied,
    note: check.note ?? null,
    attachmentId: check.attachmentId ?? null,
    checkedBy: check.checkedBy ?? null,
    checkedAt: check.checkedAt ? check.checkedAt.toISOString() : null,
    createdAt: check.createdAt.toISOString(),
    updatedAt: check.updatedAt.toISOString(),
  };
}

export function toReleaseViewDto(view: ReleaseView, personalDataRead = false, chargingRead = false) {
  return {
    data: {
      ...toImpoundReleaseDto(view.release, personalDataRead, chargingRead),
      ...(chargingRead && view.legacyPaidInFull !== undefined ? { legacyPaidInFull: view.legacyPaidInFull } : {}),
    },
    checks: view.checks.map(toReleaseRequirementCheckDto),
    approval: view.approval ? toReleaseApprovalDto(view.approval) : null,
    approvalUndo: view.approvalUndo ?? null,
    ...(view.returnProcessId ? { returnProcessId: view.returnProcessId } : {}),
  };
}

// Lista fechada: tipo, data e quem anexou. Nunca o nome do arquivo, que pode trazer dado pessoal.
function toReleaseApprovalDto(approval: ReleaseApprovalView) {
  return {
    documentType: approval.documentType,
    documents: approval.documents.map((document) => ({
      id: document.id,
      documentType: document.documentType,
      uploadedAt: document.uploadedAt.toISOString(),
      uploadedByName: document.uploadedByName ?? null,
    })),
    checkedLegacy: approval.checkedLegacy,
    samePersonReason: approval.samePersonReason ?? null,
  };
}

export function toReleaseTermDto(term: ReleaseTerm, chargingRead = false) {
  const ownerDocument = term.vehicle.ownerDocument;
  const personalDataMasked = !term.personalDataRead;
  return {
    kind: term.kind,
    titleVariant: term.titleVariant,
    issuer: term.issuer,
    letterhead: term.letterhead,
    vehicle: {
      enteredDate: term.vehicle.enteredDate,
      enteredTime: term.vehicle.enteredTime,
      origin: term.vehicle.origin,
      removalDocumentNumber: term.vehicle.removalDocumentNumber,
      typeName: term.vehicle.typeName,
      plate: term.vehicle.plate,
      brand: term.vehicle.brand,
      model: term.vehicle.model,
      color: term.vehicle.color,
      chassis: term.vehicle.chassis,
      renavam: term.vehicle.renavam,
      ownerName: term.vehicle.ownerName,
      ownerDocument: term.personalDataRead ? ownerDocument : (maskDocument(ownerDocument) ?? ""),
    },
    recipient: {
      name: term.recipient.name,
      document: term.recipient.document,
      documentKind: term.recipient.documentKind,
      phone: term.personalDataRead ? term.recipient.phone : (maskDocument(term.recipient.phone) ?? ""),
    },
    yard: term.yard,
    amount: {
      ...term.amount,
      receivedTotal: chargingRead ? term.amount.receivedTotal : null,
    },
    // B-LEG-IMPRESSOS-F2c-srv — lista fechada de chaves, sem id nenhum (§2.8).
    charges: {
      items: term.charges.items.map((item) => ({
        name: item.name,
        billingModeLabel: item.billingModeLabel,
        quantity: item.quantity,
        maxQuantity: item.maxQuantity,
        unitAmount: chargingRead ? item.unitAmount : null,
        total: chargingRead ? item.total : null,
        periodText: item.periodText,
      })),
      showMaxQuantity: term.charges.showMaxQuantity,
      showPeriod: term.charges.showPeriod,
      total: chargingRead ? term.charges.total : null,
      currency: chargingRead ? term.charges.currency : null,
      observation: term.charges.observation,
    },
    personalDataMasked, // release-term-allowlist
  };
}
