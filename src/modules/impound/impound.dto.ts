import type { VerifyChainResult } from "./impound.hashchain.js";
import type { EntryBranchOptions, EntryChargePreview } from "./impound.service.js";
import type {
  CustodyEvent,
  CustodyEventType,
  ImpoundProcess,
  ImpoundStatus,
  ListImpoundProcessResult,
} from "./impound.types.js";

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
  CLOSED: "Encerrado",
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
  SETTLEMENT: "Quitação",
  AUCTION_PREP: "Preparação de leilão",
  AUCTION_LOTTED: "Loteamento",
  AUCTION_SOLD: "Arrematação",
  AUCTION_CLOSED: "Leilão encerrado",
  AUCTION_SETTLEMENT: "Liquidação do leilão",
  ADJUSTMENT: "Ajuste (correção retroativa)",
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
    uopId: process.uopId ?? null,
    uopName: process.uopName ?? null,
    status: process.status,
    statusLabel: STATUS_LABELS[process.status],
    enteredAt: process.enteredAt ? process.enteredAt.toISOString() : null,
    // B-LEG-M12-12C — data de entrada informada na criação; confirma na recepção (vira enteredAt).
    declaredEnteredAt: process.declaredEnteredAt ? process.declaredEnteredAt.toISOString() : null,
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

export function toImpoundProcessListDto(result: ListImpoundProcessResult) {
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
      removalDocumentNumber: process.removalDocumentNumber ?? null,
      sealNumber: process.sealNumber ?? null,
      vehicleUnidentified: process.vehicleUnidentified,
      yardId: process.yardId ?? null,
      profileId: process.profileId,
      branchId: process.branchId ?? null,
      branchName: process.branchName ?? null,
      uopId: process.uopId ?? null,
      uopName: process.uopName ?? null,
      status: process.status,
      statusLabel: STATUS_LABELS[process.status],
      enteredAt: process.enteredAt ? process.enteredAt.toISOString() : null,
      declaredEnteredAt: process.declaredEnteredAt ? process.declaredEnteredAt.toISOString() : null,
      releasedAt: process.releasedAt ? process.releasedAt.toISOString() : null,
      entryCount: process.entryCount ?? null,
      frozenAt: process.frozenAt ? process.frozenAt.toISOString() : null,
      originAuthority: process.originAuthority,
      financialInstitutionId: process.financialInstitutionId ?? null,
      financialInstitutionName: process.financialInstitutionName ?? null,
      custodySeqHead: process.custodySeqHead,
      createdAt: process.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}

// Evento de custódia — hashes/seq/prev_hash são PROVA (expostos). payload é o dado do evento (canonicalizável,
// sem PII sensível nesta fatia: STATUS_CHANGE {from,to,reason}, SPOT_ASSIGNED {spotId}). tenant_id NUNCA.
export function toCustodyEventDto(event: CustodyEvent) {
  return {
    id: event.id,
    seq: event.seq,
    type: event.type,
    typeLabel: EVENT_TYPE_LABELS[event.type],
    payload: event.payload,
    occurredAt: event.occurredAt.toISOString(),
    actorId: event.actorId ?? null,
    prevHash: event.prevHash,
    hash: event.hash,
    createdAt: event.createdAt.toISOString(),
  };
}

export function toCustodyEventListDto(events: readonly CustodyEvent[]) {
  return { items: events.map(toCustodyEventDto) };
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
