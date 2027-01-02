import type { VerifyChainResult } from "./impound.hashchain.js";
import type { YardTransfer, YardTransferOption, YardTransferView } from "./impound-yard-transfer.js";
import type { EntryBranchOptions, EntryChargePreview } from "./impound.service.js";
import { maskName } from "../parties/party.dto.js";
import type {
  ApprovalUndoDetail,
  CanonicalValue,
  CustodyEvent,
  CustodyEventType,
  ImpoundProcess,
  ImpoundProcessDetail,
  ImpoundProcessExitSummary,
  IssuingLetterhead,
  ImpoundExitAggregates,
  ImpoundStatus,
  LegalRestrictionOrigin,
  LegalRestrictionType,
  ListImpoundProcessResult,
  ProcessExit,
  ExitDocumentEntry,
  ProcessLegalRestriction,
  ProcessOperationalProfile,
} from "./impound.types.js";

export function toIssuingLetterheadDto(letterhead: IssuingLetterhead) {
  return {
    source: letterhead.source,
    displayName: letterhead.displayName,
    cnpj: letterhead.cnpj,
    phone: letterhead.phone,
    companyEmail: letterhead.companyEmail,
    address: letterhead.address,
  };
}

// Labels PT-BR (neutralidade white-label: "autoridade/órgão/pátio/vaga", NUNCA termo de público-alvo/"polícia").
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
  RELEASED_BY_COURT: "Ordem judicial",
  CLOSED: "Encerrado",
  CANCELLED: "Anulado",
};

const EVENT_TYPE_LABELS: Record<CustodyEventType, string> = {
  RECEPTION: "Recepção",
  INSPECTION: "Vistoria",
  SPOT_ASSIGNED: "Vaga atribuída",
  SPOT_MOVED: "Vaga movida",
  YARD_TRANSFER: "Transferência de pátio",
  PHOTO_SET: "Conjunto fotográfico",
  PHOTO_INVALIDATED: "Foto invalidada",
  CHARGE_ACCRUAL: "Acúmulo de diária",
  NOTIFICATION: "Notificação",
  PRESENTATION: "Reapresentação",
  STATUS_CHANGE: "Mudança de estado",
  SEAL: "Lacre confirmado",
  RELEASE: "Liberação",
  RELEASE_APPROVAL_UNDONE: "Autorização da saída desfeita",
  RELEASE_RECIPIENT_CHANGED: "Retirante trocado",
  REENTRY_LINKED: "Reentrada vinculada",
  SETTLEMENT: "Quitação",
  SETTLEMENT_REVERSAL: "Estorno de quitação",
  AUCTION_PREP: "Preparação de leilão",
  AUCTION_LOTTED: "Loteamento",
  AUCTION_SOLD: "Arrematação",
  LEGACY_IMPORT: "Importação do legado",
  AUCTION_CLOSED: "Leilão encerrado",
  AUCTION_SETTLEMENT: "Liquidação do leilão",
  AUCTION_RESULT_CORRECTED: "Correção do resultado do leilão",
  ADJUSTMENT: "Ajuste (correção retroativa)",
  LEGACY_SALE_REGULARIZATION_REQUESTED: "Pedido de regularização da venda importada",
  LEGACY_SALE_REGULARIZATION_APPROVED: "Aprovação da regularização da venda importada",
};

// §allowlist: tenant_id NUNCA é exposto (resolvido pelo ator autenticado). Esta é a superfície do CONSOLE
// AUTENTICADO (impound:read) — origem/nº do auto/BO/identidade do bem são visíveis a operadores autorizados.
// §2.8: o PORTAL PÚBLICO (owner-portal, PR-16) usará um DTO PRÓPRIO que minimiza (sem origem/agente/BO/dados
// do proprietário); os hashes são PROVA (não segredo), storage keys/tokens NUNCA entram aqui.
export function toImpoundProcessDto(process: ImpoundProcess) {
  return {
    id: process.id,
    vehiclePlate: process.vehiclePlate ?? null,
    vehicleChassis: process.vehicleChassis ?? null,
    vehicleRenavam: process.vehicleRenavam ?? null,
    vehicleBrand: process.vehicleBrand ?? null,
    vehicleModel: process.vehicleModel ?? null,
    vehicleColor: process.vehicleColor ?? null,
    vehicleYear: process.vehicleYear ?? null,
    vehicleCategory: process.vehicleCategory ?? null,
    vehicleTypeId: process.vehicleTypeId ?? null,
    removalDocumentNumber: process.removalDocumentNumber ?? null,
    sealNumber: process.sealNumber ?? null,
    engineNumber: process.engineNumber ?? null,
    removalCalledTime: process.removalCalledTime ?? null,
    removalArrivalTime: process.removalArrivalTime ?? null,
    removalDistanceKm: process.removalDistanceKm ?? null,
    removalOriginCity: process.removalOriginCity ?? null,
    removalDestinationCity: process.removalDestinationCity ?? null,
    driverName: process.driverName ?? null,
    owner: {
      name: process.ownerName ?? null,
      address: {
        postalCode: process.ownerPostalCode ?? null,
        street: process.ownerStreet ?? null,
        number: process.ownerNumber ?? null,
        complement: process.ownerComplement ?? null,
        neighborhood: process.ownerNeighborhood ?? null,
        city: process.ownerCity ?? null,
        state: process.ownerState ?? null,
        ibge: process.ownerIbge ?? null,
      },
    },
    vehicleUnidentified: process.vehicleUnidentified,
    unidentifiedReason: process.unidentifiedReason ?? null,
    yardId: process.yardId ?? null,
    profileId: process.profileId,
    branchId: process.branchId ?? null,
    branchName: process.branchName ?? null,
    uopId: process.authorityUnitId ?? process.uopId ?? null,
    uopName: process.uopName ?? null,
    supplierId: process.supplierId ?? null,
    towDriverId: process.towDriverId ?? null,
    authorityCredentialId: process.authorityCredentialId ?? null,
    status: process.status,
    statusLabel: STATUS_LABELS[process.status],
    enteredAt: process.enteredAt ? process.enteredAt.toISOString() : null,
    // B-LEG-M12-12C — data de entrada informada na criação; confirma na recepção (vira enteredAt).
    declaredEnteredAt: process.declaredEnteredAt ? process.declaredEnteredAt.toISOString() : null,
    // B-CORRECAO-DEPOIS-DA-SAIDA — a entrada foi corrigida depois do encerramento: a cobrança segue pela data presa, que só
    // vem nesse caso (é data, não valor; no processo comum seria a própria entrada).
    entryRecordOnly: process.billingEntryLockedAt !== undefined,
    ...(process.billingEntryLockedAt ? { billingEnteredAt: process.billingEnteredAt?.toISOString() ?? null } : {}),
    frozenAt: process.frozenAt ? process.frozenAt.toISOString() : null,
    originAuthority: process.originAuthority,
    originAgentName: process.originAgentName ?? null,
    authorityCaseNumber: process.authorityCaseNumber ?? null,
    incidentReportNumber: process.incidentReportNumber ?? null,
    legalBasis: process.legalBasis ?? null,
    serviceOrderId: process.serviceOrderId ?? null,
    financialInstitutionId: process.financialInstitutionId ?? null,
    financialInstitutionName: process.financialInstitutionName ?? null,
    custodySeqHead: process.custodySeqHead,
    custodyHashHead: process.custodyHashHead ?? null,
    createdBy: process.createdBy ?? null,
    updatedBy: process.updatedBy ?? null,
    createdAt: process.createdAt.toISOString(),
    updatedAt: process.updatedAt.toISOString(),
  };
}

// B-LEG-M01-01b — resumo do ato de saída na linha das filas R/O. Furto é protegido (EM-2a/A-11): o tipo e o
// motivo somem e o rótulo vira "Destino restrito" (a ficha autorizada preserva o dado). O número da ordem só
// desce para quem tem impound:read_judicial_removals E em item judicial (A-10/A-11).
function toExitSummaryDto(exit: ImpoundProcessExitSummary, canReadJudicial: boolean, chargingRead: boolean) {
  if (exit.destinationType === "THEFT_REPORT") {
    return {
      kind: exit.kind,
      destinationType: null,
      destinationLabel: "Destino restrito",
      exitAt: exit.exitAt.toISOString(),
      reason: null,
      courtCaseNumber: null,
    };
  }
  return {
    kind: exit.kind,
    destinationType: exit.destinationType,
    destinationLabel: exit.destinationLabel,
    exitAt: exit.exitAt.toISOString(),
    reason: exit.reason ?? null,
    courtCaseNumber: canReadJudicial && exit.kind === "JUDICIAL" ? exit.courtCaseNumber ?? null : null,
    // Dados da ordem só com a chave judicial; o débito, só com a leitura de valores.
    ...(canReadJudicial && exit.kind === "JUDICIAL"
      ? {
          courtName: exit.courtName ?? null,
          officerName: exit.officerName ?? null,
          orderReference: exit.orderReference ?? null,
          ...(chargingRead ? { debtOpenAmount: exit.debtOpenAmount ?? null } : {}),
        }
      : {}),
  };
}

export function toImpoundProcessListDto(result: ListImpoundProcessResult, options: { canReadJudicial?: boolean; chargingRead?: boolean; personalDataRead?: boolean; userNames?: ReadonlyMap<string, string> } = {}) {
  const canReadJudicial = options.canReadJudicial === true;
  const personalDataRead = options.personalDataRead === true;
  return {
    items: result.items.map((process) => ({
      id: process.id,
      vehiclePlate: process.vehiclePlate ?? null,
      // B-LEG-M01-02 — colunas do velho. Chassi/fabricante/modelo/cor vêm do processo; "Saída" (releasedAt) é a
      // última liberação consumada; "Ent." (entryCount) conta as passagens do veículo na organização pela placa
      // normalizada. Lacre segue no B-LEG-M01-04; tipo e documento de remoção entram no B-LEG-M01-03.
      vehicleChassis: process.vehicleChassis ?? null,
      vehicleBrand: process.vehicleBrand ?? null,
      vehicleModel: process.vehicleModel ?? null,
      vehicleColor: process.vehicleColor ?? null,
      vehicleTypeId: process.vehicleTypeId ?? null,
      vehicleTypeName: process.vehicleTypeName ?? null,
      removalDocumentNumber: process.removalDocumentNumber ?? null,
      ownerDisplayName: personalDataRead ? process.ownerName ?? null : maskName(process.ownerName),
      sealNumber: process.sealNumber ?? null,
      // B-LEG-M01-04a (A4) — motivos EM TEXTO das restrições ativas. Vetor vazio = nenhuma restrição
      // registrada; a lista nunca afirma "sem restrição" (T-03) e nunca carrega case_number (A9/M9).
      restrictionAlerts: (process.restrictionAlerts ?? []).map((alert) => ({
        type: alert.type,
        typeLabel: LEGAL_RESTRICTION_TYPE_LABELS[alert.type],
        reason: alert.reason,
      })),
      vehicleUnidentified: process.vehicleUnidentified,
      yardId: process.yardId ?? null,
      yardName: process.yardName ?? null,
      profileId: process.profileId,
      branchId: process.branchId ?? null,
      branchName: process.branchName ?? null,
      uopId: process.authorityUnitId ?? process.uopId ?? null,
      uopName: process.uopName ?? null,
      status: process.status,
      statusLabel: STATUS_LABELS[process.status],
      activeAuctionEvent: process.activeAuctionEvent ?? null,
      enteredAt: process.enteredAt ? process.enteredAt.toISOString() : null,
      declaredEnteredAt: process.declaredEnteredAt ? process.declaredEnteredAt.toISOString() : null,
      releasedAt: process.releasedAt ? process.releasedAt.toISOString() : null,
      ...(process.nfse === undefined ? {} : { nfse: process.nfse }),
      // FP-5a — entrega no pátio (conclusão da OS vinculada); null = sem OS concluída. Não é a entrada nem início de diária.
      delivery: process.delivery
        ? {
            deliveredAt: process.delivery.deliveredAt?.toISOString() ?? null,
            deliveredBy: process.delivery.deliveredBy ?? null,
            deliveredByName: process.delivery.deliveredBy ? options.userNames?.get(process.delivery.deliveredBy) ?? null : null,
          }
        : null,
      ...(process.receptionPending === undefined ? {} : {
        receptionPending: process.receptionPending ? {
          reason: process.receptionPending.reason,
          actorName: process.receptionPending.actorName
            ?? options.userNames?.get(process.receptionPending.actorId ?? "") ?? null,
          recordedAt: process.receptionPending.recordedAt.toISOString(),
        } : null,
      }),
      entryCount: process.entryCount ?? null,
      frozenAt: process.frozenAt ? process.frozenAt.toISOString() : null,
      originAuthority: process.originAuthority,
      financialInstitutionId: process.financialInstitutionId ?? null,
      financialInstitutionName: process.financialInstitutionName ?? null,
      custodySeqHead: process.custodySeqHead,
      createdAt: process.createdAt.toISOString(),
      originProcessId: process.originProcessId ?? null,
      termIssued: process.termIssued === true,
      exit: process.exit ? toExitSummaryDto(process.exit, canReadJudicial, options.chargingRead === true) : null,
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
    ...(result.queueTotals === undefined ? {} : { queueTotals: result.queueTotals }),
  };
}

export function toImpoundExitAggregatesDto(result: ImpoundExitAggregates) {
  return {
    total: result.total,
    monthlySeries: result.monthlySeries,
    byDestination: result.byDestination,
    byYardDays: result.byYardDays,
    byCourt: result.byCourt,
    byYard: result.byYard,
    trend: result.trend,
    periodStart: result.periodStart.toISOString(),
    periodEnd: result.periodEnd.toISOString(),
  };
}

// Evento de custódia — hashes/seq/prev_hash são PROVA (expostos). payload é o dado do evento (canonicalizável,
// sem PII sensível nesta fatia: STATUS_CHANGE {from,to,reason}, SPOT_ASSIGNED {spotId}). tenant_id NUNCA.
export function toCustodyEventDto(event: CustodyEvent, chargingRead = false, nonDebtMoneyRead = false, showReasons = false) {
  return {
    id: event.id,
    seq: event.seq,
    type: event.type,
    typeLabel: EVENT_TYPE_LABELS[event.type],
    payload: redactCustodyEventPayload(event, chargingRead, nonDebtMoneyRead),
    occurredAt: event.occurredAt.toISOString(),
    actorId: event.actorId ?? null,
    prevHash: event.prevHash,
    hash: event.hash,
    createdAt: event.createdAt.toISOString(),
    ...(event.approvalUndo ? { approvalUndo: toApprovalUndoDto(event.approvalUndo, showReasons) } : {}),
  };
}

// Autorização da saída desfeita: quem só consulta vê o ato inteiro, menos os dois motivos, que são texto livre.
function toApprovalUndoDto(undo: ApprovalUndoDetail, showReasons: boolean) {
  return {
    approvedByName: undo.approvedByName ?? null,
    approvedAt: undo.approvedAt.toISOString(),
    authorityReference: undo.authorityReference ?? null,
    documentType: undo.documentType ?? null,
    documentUploadedAt: undo.documentUploadedAt?.toISOString() ?? null,
    undoneByName: undo.undoneByName ?? null,
    undoneAt: undo.undoneAt.toISOString(),
    reason: showReasons ? undo.reason : null, // REASON_ONLY_TO_WHO_ACTS
    samePersonReason: showReasons ? (undo.samePersonReason ?? null) : null,
  };
}

export function toCustodyEventListDto(events: readonly CustodyEvent[], chargingRead = false, nonDebtMoneyRead = false, showReasons = false) {
  return { items: events.map((event) => toCustodyEventDto(event, chargingRead, nonDebtMoneyRead, showReasons)) };
}

// Débito (cobrança, ajuste, quitação, liberação) segue `charging:read`; o dinheiro da venda segue canReadNonDebtMoney.
function redactCustodyEventPayload(event: CustodyEvent, chargingRead: boolean, nonDebtMoneyRead: boolean) {
  const isSale = event.type === "AUCTION_SOLD" || event.type === "AUCTION_SETTLEMENT" || event.type === "AUCTION_RESULT_CORRECTED";
  if ((isSale ? nonDebtMoneyRead : chargingRead) || !event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) {
    return event.payload;
  }

  const payload = { ...event.payload } as Record<string, unknown>;
  const fields = event.type === "CHARGE_ACCRUAL" || event.type === "ADJUSTMENT"
    ? ["quantity", "unitAmount", "totalAmount", "currency"]
    : event.type === "SETTLEMENT" || event.type === "RELEASE"
      ? ["settledTotal"]
      : event.type === "AUCTION_SOLD"
        ? ["soldAmount"]
        : event.type === "AUCTION_SETTLEMENT"
          ? ["hammer", "ownerBalance"]
          : [];

  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(payload, field)) payload[field] = null;
  }

  // Correção do resultado: o valor antigo e o novo da venda vêm dentro de `from` e `to`.
  if (event.type === "AUCTION_RESULT_CORRECTED") {
    for (const side of ["from", "to"]) {
      const result = payload[side];
      if (result && typeof result === "object") payload[side] = { ...result, sold_amount: null };
    }
  }

  if (event.type === "AUCTION_SETTLEMENT" && Array.isArray(payload.breakdown)) {
    payload.breakdown = payload.breakdown.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const allocation = { ...item } as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(allocation, "amount")) allocation.amount = null;
      return allocation;
    });
  }

  return payload;
}

// Resultado da verificação da cadeia (I2). Determinístico, sem PII (só hashes/seq/reason).
export function toVerifyDto(result: VerifyChainResult) {
  return {
    processId: result.processId,
    valid: result.valid,
    eventCount: result.eventCount,
    headHash: result.headHash,
    brokenAt: result.brokenAt ?? null,
    checkedAt: result.checkedAt,
  };
}

// B-LEG-M12-12b — opções do modal de entrada manual: só id, nome e tipo de cada filial (nada de endereço, CNPJ
// ou contato), e os padrões que o servidor herdaria.
export function toEntryBranchOptionsDto(options: EntryBranchOptions) {
  return {
    yardId: options.yardId ?? null,
    sectors: options.sectors.map((sector) => ({ id: sector.id, name: sector.name, kind: sector.kind })),
    uops: options.uops.map((uop) => ({ id: uop.id, name: uop.name })),
    formerUops: options.formerUops.map((uop) => ({ id: uop.id, name: uop.name })),
    defaultBranchId: options.defaultBranchId ?? null,
    defaultUopId: options.defaultUopId ?? null,
  };
}

// B-LEG-M12-12C — prévia dos itens de cobrança da entrada. Allowlist §2.8: nada de tenant_id, endereço ou CNPJ;
// dinheiro em string canônica; tariffId/serviceCatalogId são referências que a tela devolve, nunca renderiza.
export function toEntryChargePreviewDto(preview: EntryChargePreview) {
  return {
    entryDate: preview.entryDate.toISOString(),
    currency: preview.currency,
    items: preview.items.map((item) => ({
      source: item.source,
      serviceCatalogId: item.serviceCatalogId,
      serviceCatalogName: item.serviceCatalogName,
      kind: item.kind,
      kindLabel: item.kindLabel,
      billingMode: item.billingMode,
      billingModeLabel: item.billingModeLabel,
      quantity: item.quantity,
      unitAmount: item.unitAmount,
      totalAmount: item.totalAmount,
      currency: item.currency,
      tariffId: item.tariffId,
      editable: item.editable,
    })),
    daily: preview.daily
      ? {
          serviceCatalogId: preview.daily.serviceCatalogId,
          serviceCatalogName: preview.daily.serviceCatalogName,
          billingMode: preview.daily.billingMode,
          billingModeLabel: preview.daily.billingModeLabel,
          quantity: preview.daily.quantity,
          unitAmount: preview.daily.unitAmount,
          currency: preview.daily.currency,
          tariffId: preview.daily.tariffId,
          previewOnly: preview.daily.previewOnly,
        }
      : null,
    warnings: preview.warnings.map((warning) => ({ code: warning.code, message: warning.message })),
  };
}
// B-LEG-M01-04a — rótulos PT-BR das restrições legais: a tela mostra TEXTO, nunca só cor ou sigla (A4/A11).
export const LEGAL_RESTRICTION_TYPE_LABELS: Record<LegalRestrictionType, string> = {
  RENAJUD: "Renajud",
  FINANCING: "Financiamento",
  THEFT: "Furto/Roubo",
  BLOCK: "Bloqueio",
  JUDICIAL_CASE: "Processo judicial",
};

const LEGAL_RESTRICTION_ORIGIN_LABELS: Record<LegalRestrictionOrigin, string> = {
  MANUAL: "Registro manual",
  OFFICIAL_DOCUMENT: "Documento oficial",
  EXTERNAL_LOOKUP: "Consulta externa",
};

// A9/E6 — caseNumber (número do processo judicial) aparece SÓ na superfície autenticada de leitura do dossiê
// (impound:read). Nunca em lista, log, AuditLog, analytics, resposta de erro ou portal público.
export function toLegalRestrictionDto(restriction: ProcessLegalRestriction) {
  return {
    id: restriction.id,
    processId: restriction.processId,
    type: restriction.type,
    typeLabel: LEGAL_RESTRICTION_TYPE_LABELS[restriction.type],
    reason: restriction.reason,
    origin: restriction.origin,
    originLabel: LEGAL_RESTRICTION_ORIGIN_LABELS[restriction.origin],
    validFrom: restriction.validFrom.toISOString(),
    validTo: restriction.validTo ? restriction.validTo.toISOString() : null,
    caseNumber: restriction.caseNumber ?? null,
    legacyBlockCode: restriction.legacyBlockCode ?? null,
    closureReason: restriction.closureReason ?? null,
    createdBy: restriction.createdBy ?? null,
    updatedBy: restriction.updatedBy ?? null,
    createdAt: restriction.createdAt.toISOString(),
    updatedAt: restriction.updatedAt.toISOString(),
  };
}

export function toLegalRestrictionListDto(restrictions: readonly ProcessLegalRestriction[]) {
  return { items: restrictions.map(toLegalRestrictionDto) };
}

export function toLegalRestrictionAlertsDto(alerts: readonly { readonly type: LegalRestrictionType; readonly reason: string }[]) {
  return alerts.map((alert) => ({
    type: alert.type,
    typeLabel: LEGAL_RESTRICTION_TYPE_LABELS[alert.type],
    reason: alert.reason,
  }));
}

// §1.1 — perfil operacional: km CALCULADO da remoção e plataforma do guincho. declaredVehicleValue é somente
// leitura nesta superfície (a coluna existe para a carga do M14) e não alimenta cobrança.
type OperationalProfileDtoOptions = {
  readonly canReadDeclaredVehicleValue?: boolean;
};

export function toOperationalProfileDto(profile: ProcessOperationalProfile | undefined, options: OperationalProfileDtoOptions = {}) {
  if (!profile) return null;
  return {
    removalKm: profile.removalKm ?? null,
    removalPlatformType: profile.removalPlatformType ?? null,
    ...(options.canReadDeclaredVehicleValue ? { declaredVehicleValue: profile.declaredVehicleValue ?? null } : {}),
    updatedAt: profile.updatedAt.toISOString(),
  };
}

// A5 — dossiê: o processo do M01 (com o documento de remoção do 03 e o lacre corrente) + restrições + perfil
// operacional. ADITIVO: nenhuma chave existente foi removida ou renomeada (A12).
function toExitDocumentDto(document: ExitDocumentEntry, names: ReadonlyMap<string, string>) {
  return {
    id: document.id,
    documentType: document.documentType,
    fileName: document.fileName ?? null,
    uploadedAt: document.uploadedAt.toISOString(),
    uploadedByName: document.uploadedBy ? names.get(document.uploadedBy) ?? null : null,
  };
}

function toExitViewDto(detail: ImpoundProcessDetail, options: ExitViewDtoOptions) {
  const names = options.userNames ?? new Map<string, string>();
  const exit = detail.exitAct;
  return {
    ...(detail.exitDocuments ? { exitDocuments: detail.exitDocuments.map((document) => toExitDocumentDto(document, names)) } : {}),
    ...(exit
      ? {
          exitAct: {
            kind: exit.kind,
            destinationType: exit.destinationType,
            destinationLabel: exit.destinationLabel,
            exitAt: exit.exitAt.toISOString(),
            reason: exit.reason ?? null,
            courtCaseNumber: exit.courtCaseNumber ?? null,
            courtName: exit.courtName ?? null,
            officerName: exit.officerName ?? null,
            orderReference: exit.orderReference ?? null,
            orderDocumentId: exit.orderDocumentId ?? null,
            document: exit.document ? toExitDocumentDto(exit.document, names) : null,
            ...(options.chargingRead ? { debtOpenAmount: exit.debtOpenAmount ?? null } : {}),
          },
        }
      : {}),
  };
}

type ExitViewDtoOptions = { readonly chargingRead?: boolean; readonly userNames?: ReadonlyMap<string, string> };

export function toImpoundProcessDetailDto(detail: ImpoundProcessDetail, options: OperationalProfileDtoOptions & ExitViewDtoOptions & { readonly personalDataRead?: boolean } = {}) {
  return {
    ...toExitViewDto(detail, options),
    ...(detail.yardTransfer ? { yardTransfer: toYardTransferViewDto(detail.yardTransfer) } : {}),
    ...(detail.canConfirmReceptionDocuments === undefined ? {} : { canConfirmReceptionDocuments: detail.canConfirmReceptionDocuments }),
    ...(detail.canRegisterReceptionPending === undefined ? {} : { canRegisterReceptionPending: detail.canRegisterReceptionPending }),
    ...(detail.canReceiveVehicle === undefined ? {} : { canReceiveVehicle: detail.canReceiveVehicle }),
    ...toImpoundProcessDto(detail.process),
    yardName: detail.place.yardName,
    vehicleTypeName: detail.place.vehicleTypeName,
    currentSpot: detail.place.currentSpot ? { id: detail.place.currentSpot.id, code: detail.place.currentSpot.code } : null,
    // A leitura da ficha não concede acesso aos dados pessoais do proprietário ou do condutor.
    ...(options.personalDataRead ? {} : {
      driverName: maskName(detail.process.driverName),
      owner: {
        name: maskName(detail.process.ownerName),
        address: {
          postalCode: null,
          street: null,
          number: null,
          complement: null,
          neighborhood: null,
          city: null,
          state: null,
          ibge: null,
        },
      },
    }),
    activeAuctionEvent: detail.activeAuctionEvent,
    legalRestrictions: detail.legalRestrictions.map(toLegalRestrictionDto),
    operationalProfile: toOperationalProfileDto(detail.operationalProfile, options),
    regimeEntryCompositionRequired: detail.process.regime?.entryCompositionRequired === true, // M03-03e-b F-4
  };
}


/** O que o pátio vê de uma troca em trajeto. Sem valor de dívida. */
export function toYardTransferViewDto(transfer: YardTransferView) {
  return {
    id: transfer.id,
    processId: transfer.processId,
    vehiclePlate: transfer.vehiclePlate ?? null,
    vehicleBrand: transfer.vehicleBrand ?? null,
    vehicleModel: transfer.vehicleModel ?? null,
    fromYardId: transfer.fromYardId,
    fromYardName: transfer.fromYardName,
    toYardId: transfer.toYardId,
    toYardName: transfer.toYardName,
    toSpotId: transfer.toSpotId,
    toSpotCode: transfer.toSpotCode,
    authorizedByName: transfer.authorizedByName ?? null,
    startedAt: transfer.startedAt.toISOString(),
  };
}

/** Só o que a escolha do destino usa: pátio e vagas livres, campo a campo. */
export function toYardTransferOptionDto(option: YardTransferOption) {
  return {
    id: option.id,
    name: option.name,
    spots: option.spots.map((spot) => ({ id: spot.id, code: spot.code, vehicleClass: spot.vehicleClass, covered: spot.covered })),
  };
}

/** Resposta de iniciar, receber e cancelar. O saldo do início só sai para quem lê cobrança. */
export function toYardTransferDto(transfer: YardTransfer, chargingRead: boolean) {
  return {
    id: transfer.id,
    processId: transfer.processId,
    status: transfer.status,
    fromYardId: transfer.fromYardId,
    toYardId: transfer.toYardId,
    fromSpotId: transfer.fromSpotId ?? null,
    toSpotId: transfer.toSpotId,
    reason: transfer.reason ?? null,
    authorizationDocumentKind: transfer.authorization.kind,
    startedAt: transfer.createdAt.toISOString(),
    closedAt: transfer.closedAt?.toISOString() ?? null,
    divergenceNote: transfer.divergenceNote ?? null,
    cancelReason: transfer.cancelReason ?? null,
    ...(chargingRead ? { debtOpenAmount: transfer.debtOpenAmount ?? null } : {}),
  };
}

// B-GRV-VALOR-SEM-PERMISSAO — sem charging:read, o retrato do débito sai com a MESMA FORMA (as chaves que
// existem no retrato persistem) e settledTotal nulo; com charging:read, o retrato é integral. Só mapeia
// chaves existentes — nunca inventa chave nova.
function redactDebtSnapshot(
  snapshot: CanonicalValue | null | undefined,
  chargingRead: boolean,
): CanonicalValue | null {
  if (snapshot === null || snapshot === undefined) return null;
  if (chargingRead) return snapshot;
  if (typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  return Object.fromEntries(
    Object.entries(snapshot).map(([key, value]) => [key, key === "settledTotal" ? null : value]),
  );
}

// B-LEG-M01-01a ? detalhe autorizado do ato de saida para outro destino. Sem numero de ordem/placa/endereco
// (esses vivem nos DTOs do processo, permissionados); destination_ref e opaca por contrato.
// chargingRead = actor.permissions.includes("charging:read"): sem ela, os VALORES de dinheiro
// (debtOpenAmount e settledTotal do retrato) saem nulos; a referência da ordem/vara/oficial e a FORMA
// das chaves continuam iguais para todo mundo com release:process + impound:transition.
export function toProcessExitDto(exit: ProcessExit, chargingRead = false) {
  return {
    id: exit.id,
    processId: exit.processId,
    kind: exit.kind,
    destinationType: exit.destinationType,
    destinationRef: exit.destinationRef ?? null,
    destinationLabel: exit.destinationLabel,
    destinationYardId: exit.destinationYardId ?? null,
    exitAt: exit.exitAt.toISOString(),
    recordedAt: exit.recordedAt.toISOString(),
    reason: exit.reason ?? null,
    // B-LEG-M01-01b — detalhe AUTORIZADO do ato JUDICIAL preserva a referência da ordem, vara, oficial e o
    // retrato do débito (T-03/T-13). Só o ato JUDICIAL carrega estes campos; os demais destinos não os têm
    // (o DTO da 01a segue sem campo judicial). Nunca em lista pública/log/audit — só aqui, na resposta a quem
    // tem release:process + impound:transition.
    ...(exit.kind === "JUDICIAL"
      ? {
          courtCaseNumber: exit.courtCaseNumber ?? null,
          courtName: exit.courtName ?? null,
          officerName: exit.officerName ?? null,
          orderReference: exit.orderReference ?? null,
          // B-SAIDA-JUDICIAL-MANDADO — o id do mandado anexado; ausente = ato antigo ("sem mandado anexado").
          orderDocumentId: exit.orderDocumentId ?? null,
          debtOpenAmount: chargingRead ? exit.debtOpenAmount ?? null : null,
          debtSnapshot: redactDebtSnapshot(exit.debtSnapshot, chargingRead),
        }
      : {}),
    // Só O QUE o documento é. Dívida, número e quem mandou ficam no ato, fora da resposta.
    ...(exit.kind === "OTHER_DESTINATION" ? { authorizationDocumentKind: exit.authorization?.kind ?? null } : {}),
    createdBy: exit.createdBy ?? null,
    createdAt: exit.createdAt.toISOString(),
  };
}
