import {
  maskEdictReference,
} from "./auction.validators.js";
import { centsToMoney, moneyToCents } from "../charging/charge.validators.js";
import type {
  AuctionAttempt,
  AuctionClassification,
  AuctionEdict,
  AuctionEdictStatus,
  AuctionOutcome,
  AuctionView,
  RecordAttemptResult,
  RecordSaleResult,
  RegisterEdictResult,
} from "./auction.types.js";
import type { AuctionEventChangeRecord, AuctionEventRecord, AuctionLotProcessSnapshot, AuctionLotRecord, AuctionPickupState, AuthorizeAuctionPickupResult, PickupReplacementResult, RecordAuctionPickupResult } from "./auction.types.js";

export function toAuctionEventDto(event: AuctionEventRecord) {
  return { id: event.id, branch_id: event.branchId,
    has_sent_outside: event.hasSentOutside === true,
    ...(event.branchName === null ? {} : { branch_name: event.branchName }),
    name: event.name,
    auction_on: event.auctionOn.toISOString().slice(0, 10), edict_on: event.edictOn?.toISOString().slice(0, 10) ?? null,
    classification: event.classification, legacy_classification_label: event.legacyClassificationLabel,
    classification_pending: Boolean(event.legacyClassificationLabel && !event.classification),
    status: event.status, version: event.version, published_at: event.publishedAt?.toISOString() ?? null,
    cancelled_at: event.cancelledAt?.toISOString() ?? null, cancelled_reason: event.cancelledReason,
    created_at: event.createdAt.toISOString(), updated_at: event.updatedAt.toISOString() };
}

export function toAuctionEventChangeDto(change: AuctionEventChangeRecord) {
  return { id: change.id, version: change.version, actor_id: change.actorId, reason: change.reason,
    before: change.before, after: change.after, created_at: change.createdAt.toISOString() };
}

export function toAuctionLotDto(lot: AuctionLotRecord) {
  return { id: lot.id, event_id: lot.eventId, process_id: lot.processId, classification: lot.classification,
    legacy_classification_label: lot.legacyClassificationLabel,
    classification_pending: Boolean(lot.legacyClassificationLabel && !lot.classification), status: lot.status,
    // B-LEG-M06-04: novos campos do lote (allowlist: sem tenant_id, sem PII)
    lot_number: lot.lotNumber ?? null,
    withdrawn_at: lot.withdrawnAt ? lot.withdrawnAt.toISOString() : null,
    withdraw_reason: lot.withdrawReason ?? null,
    created_at: lot.createdAt.toISOString(), updated_at: lot.updatedAt.toISOString() };
}

// G-02 (§2.8, P-EM749 = A): DTO público do lote em massa — allowlist; sem tenantId; saldo só com charging:project.
export function toAuctionLotMassItemDto(lot: AuctionLotRecord, created: boolean, canProject: boolean) {
  const base = toAuctionLotDto(lot);
  const balance = canProject
    ? { balance_snapshot: lot.balanceSnapshot, balance_as_of: lot.balanceAsOf, balance_as_of_source: lot.balanceAsOfSource }
    : { balance_restricted: true as const };
  return { lot: { ...base, ...balance }, created };
}

export function toAuctionLotWithProcessDto(
  lot: AuctionLotRecord,
  process: AuctionLotProcessSnapshot | null,
  processRestricted: boolean,
  internalConductEnabled = false,
) {
  return { ...toAuctionLotDto(lot),
    close_reason: lot.closeReason ?? null,
    closed_at: lot.closedAt?.toISOString() ?? null,
    process: process ? {
        conduct: process.conduct === "AUCTIONEER" ? "AUCTIONEER"
          : internalConductEnabled && (process.conduct == null || process.conduct === "INTERNAL") ? "INTERNAL" : null,
      plate: process.plate,
      vehicle_label: process.vehicleLabel,
      vehicle_type_name: process.vehicleTypeName,
      entered_at: process.enteredAt ? process.enteredAt.toISOString() : null,
      custody_seq: process.custodySeq ?? null,
      restriction_alerts: process.restrictionAlerts,
      // B-LEG-M06-04 — estado FSM e congelamento das diárias (allowlist: sem tenant/PII; null quando ausente).
      status: process.status ?? null,
      frozen_at: process.frozenAt ? process.frozenAt.toISOString() : null,
    } : null,
    process_restricted: processRestricted };
}

// Labels PT-BR (neutralidade white-label: "leilão/arrematação/reciclagem/sucata/autoridade", NUNCA "polícia").
const OUTCOME_LABELS: Record<AuctionOutcome, string> = {
  DESERTED: "Leilão deserto",
  SOLD: "Arrematado",
  NO_PAYMENT: "Arrematante inadimplente",
};

const CLASSIFICATION_LABELS: Record<AuctionClassification, string> = {
  CONSERVED: "Conservado",
  SCRAP: "Sucata",
  UNRECOVERABLE: "Inservível",
};

const EDICT_STATUS_LABELS: Record<AuctionEdictStatus, string> = {
  DESIGNATED: "Designado",
  LOTTED: "Lotado",
  CLOSED: "Encerrado",
};

// §allowlist: tenant_id NUNCA exposto. appraisal_amount/min_bid_amount são SIGILOSOS (art. 28) — só emergem quando
// `canAppraise` (o ator tem auction:appraise); o DTO os OMITE aos demais (não vaza a avaliação sigilosa). auctioneer_ref
// MASCARADO (§2.8: pode ser leiloeiro pessoa). edict_reference é a referência PÚBLICA do edital (visível ao operador
// autorizado). Superfície do CONSOLE AUTENTICADO (impound:read/transition).
export function toAuctionEdictDto(edict: AuctionEdict, canAppraise = false) {
  return {
    id: edict.id,
    processId: edict.processId,
    roundNumber: edict.roundNumber,
    classification: edict.classification ?? null,
    conduct: edict.conduct ?? null,
    classificationLabel: edict.classification ? CLASSIFICATION_LABELS[edict.classification] : null,
    edictReference: edict.edictReference ?? null,
    edictPlatform: edict.edictPlatform ?? null,
    publishedAt: edict.publishedAt ? edict.publishedAt.toISOString() : null,
    auctioneerRef: maskEdictReference(edict.auctioneerRef),
    pncpUrl: edict.pncpUrl ?? null,
    businessDays: edict.businessDays ?? null,
    // SIGILO art. 28: os valores da avaliação só entram no payload de quem tem auction:appraise.
    ...(canAppraise
      ? { appraisalAmount: edict.appraisalAmount ?? null, minBidAmount: edict.minBidAmount ?? null }
      : {}),
    status: edict.status,
    statusLabel: EDICT_STATUS_LABELS[edict.status],
    notes: edict.notes ?? null,
    createdAt: edict.createdAt.toISOString(),
    updatedAt: edict.updatedAt.toISOString(),
  };
}

// E-DONO-180 (b) — resíduo de 1ª ordem: max(0, dívida congelada − valor arrematado), em centavos exatos (NUNCA float).
// DERIVADO dos dois operandos JÁ persistidos e imutáveis na linha SOLD; não cria coluna. Herda a visibilidade de
// debt_snapshot_amount (o campo só emerge onde o snapshot emerge). null quando não há fotografia (não é linha SOLD
// com snapshot). "0.00" quando a venda cobre a dívida.
function residualFromSale(debtSnapshotAmount: string | null | undefined, soldAmount: string | null | undefined): string | null {
  if (debtSnapshotAmount === undefined || debtSnapshotAmount === null) return null;
  const sold = soldAmount === undefined || soldAmount === null ? "0.00" : soldAmount;
  const residualCents = moneyToCents(debtSnapshotAmount) - moneyToCents(sold);
  return centsToMoney(Math.max(0, residualCents));
}

// §allowlist: tenant_id NUNCA é exposto (resolvido pelo ator autenticado). Superfície do CONSOLE AUTENTICADO
// (impound:read/transition). notes é dado de domínio visível ao operador autorizado (RLS + permissão), mas JAMAIS
// entra no payload da cadeia nem no audit.
export function toAuctionAttemptDto(attempt: AuctionAttempt) {
  return {
    id: attempt.id,
    processId: attempt.processId,
    roundNumber: attempt.roundNumber,
    outcome: attempt.outcome,
    outcomeLabel: OUTCOME_LABELS[attempt.outcome],
    notes: attempt.notes ?? null,
    // Ω5P PR-13b — RESULTADO do certame ARREMATADO (só a linha SOLD carrega). winnerRef MASCARADO (BAIXO-4, §2.8 —
    // como auctioneerRef: nunca o rótulo bruto, que pode ser pessoa); soldAmount é o valor PÚBLICO arrematado (base de
    // I7); saleNoteReference é a ref da nota (art. 34). defaultedSaleRound (só na NO_PAYMENT) amarra a SOLD superada (I7).
    winnerRef: maskEdictReference(attempt.winnerRef),
    soldAmount: attempt.soldAmount ?? null,
    saleOrigin: attempt.outcome === "SOLD" ? attempt.origin ?? null : null,
    saleNoteReference: attempt.saleNoteReference ?? null,
    defaultedSaleRound: attempt.defaultedSaleRound ?? null,
    recordedBy: attempt.recordedBy ?? null,
    createdAt: attempt.createdAt.toISOString(),
    updatedAt: attempt.updatedAt.toISOString(),
  };
}

export function toAuctionViewDto(view: AuctionView, canAppraise = false, directRecyclingEnabled = false, internalConductEnabled = false) {
  return {
    data: {
      strikeCount: view.strikeCount,
      maxAttempts: view.maxAttempts,
      status: view.status,
      resalePending: view.resalePending,
      nextRoundNumber: view.nextRoundNumber ?? Math.max(0, ...view.attempts.map((attempt) => attempt.roundNumber)) + 1,
      nextEdictRoundNumber: Math.max(0, ...view.attempts.map((attempt) => attempt.roundNumber), ...view.edicts.map((edict) => edict.roundNumber)) + 1,
      custodySeq: view.custodySeq ?? null,
      closeBlockedReason: view.closeBlockedReason ?? null,
      ...(view.saleWinner ? { saleWinner: { blockedForReader: view.saleWinner.blockedForReader } } : {}),
      ...(view.samePersonExceptionAvailable === undefined ? {} : { samePersonExceptionAvailable: view.samePersonExceptionAvailable }),
      pickupReplacementBlockedForReader: view.pickupReplacementBlockedForReader !== false,
      financialInstitutionId: view.financialInstitutionId ?? null,
      financialInstitutionName: view.financialInstitutionName ?? null,
      // Elegível quando ainda não esgotou o teto de rodadas (visão HINT p/ a UI; o backend é a autoridade).
      strikesRemaining: Math.max(view.maxAttempts - view.strikeCount, 0),
      // B-RECICLAGEM-DIRETA-DESLIGA — a tela só oferece reciclar com `true`; quem decide é o serviço.
      directRecyclingEnabled,
      internalConductEnabled,
    },
    attempts: view.attempts.map(toAuctionAttemptDto),
    edicts: view.edicts.map((edict) => toAuctionEdictDto(edict, canAppraise)),
  };
}

// Ω5P PR-13a — resultado do registro do edital: o edital + created (false = idempotência).
export function toRegisterEdictDto(result: RegisterEdictResult) {
  return {
    data: {
      edict: toAuctionEdictDto(result.edict),
      created: result.created,
    },
  };
}

export function toRecordAttemptDto(result: RecordAttemptResult) {
  return {
    data: {
      attempt: toAuctionAttemptDto(result.attempt),
      strikeCount: result.strikeCount,
      // reclassified é sempre false em PR-12 (a reciclagem a sucata é PR-13); status permanece AUCTION_ELIGIBLE.
      reclassified: result.reclassified,
      created: result.created,
      status: result.status,
    },
  };
}

// Ω5P PR-13b — registro do resultado (arremate SOLD / inadimplência NO_PAYMENT): a linha + created (idempotência).
// B-LEG-M06-04: inclui debt_snapshot + frozen_at (allowlist: sem tenant_id, sem PII do arrematante)
export function toRecordSaleDto(result: RecordSaleResult) {
  const attempt = result.attempt as typeof result.attempt & { debtSnapshotAmount?: string | null; debtSnapshotAt?: Date | null; lotNumber?: string | null; externalRef?: string | null; origin?: string | null };
  return {
    data: {
      attempt: { ...toAuctionAttemptDto(result.attempt),
        debt_snapshot_amount: attempt.debtSnapshotAmount ?? null,
        debt_snapshot_at: attempt.debtSnapshotAt ? attempt.debtSnapshotAt.toISOString() : null,
        // E-DONO-180 (b): o que a venda não cobrir fica ANOTADO (mesma visibilidade de debt_snapshot_amount).
        saldo_devedor_residual: residualFromSale(attempt.debtSnapshotAmount, result.attempt.soldAmount),
        lot_number: attempt.lotNumber ?? null,
        external_ref: attempt.externalRef ?? null,
        origin: attempt.origin ?? null,
      },
      frozen_at: result.frozenAt?.toISOString() ?? null,
      created: result.created,
      status: result.status,
    },
  };
}

// Ω5P PR-13b — registro da AVALIAÇÃO sigilosa (auction:appraise): o edital com os valores expostos (canAppraise=true).
export function toSetAppraisalDto(edict: AuctionEdict) {
  return { data: { edict: toAuctionEdictDto(edict, true) } };
}

// B-LEG-M06-04 — resultado em lote (recordResults): 207 Multi-Status, lista de linhas por item
// §2.8: allowlist por linha. O serviço devolve o registro interno (tenantId, arrematante cru e, no deserto, os editais
// com a avaliação sigilosa): nada disso sai sem passar pelos DTOs do processo.
export function toRecordResultsDto(result: { readonly rows: unknown[]; readonly appliedCount: number; readonly failedCount: number }, canAppraise = false, internalConductEnabled = false) {
  return { data: { applied_count: result.appliedCount, failed_count: result.failedCount, rows: result.rows.map((row) => toResultRowDto(row, canAppraise, internalConductEnabled)) } };
}

type ResultRow = {
  readonly row: number; readonly code?: string; readonly reason?: string; readonly changed?: readonly string[];
  readonly processId?: string; readonly created?: boolean; readonly result?: RecordSaleResult | AuctionView;
};

function toResultRowDto(input: unknown, canAppraise: boolean, internalConductEnabled: boolean) {
  const row = input as ResultRow;
  if (!row.result) {
    return { row: row.row, code: row.code, reason: row.reason, ...(row.changed ? { changed: row.changed } : {}) };
  }
  return { row: row.row, processId: row.processId, result: toRowResultDto(row.result, canAppraise, internalConductEnabled), created: row.created };
}

function toRowResultDto(result: RecordSaleResult | AuctionView, canAppraise: boolean, internalConductEnabled: boolean) {
  if ("attempts" in result) {
    const { data, ...lists } = toAuctionViewDto(result, canAppraise, false, internalConductEnabled);
    return { ...data, ...lists };
  }
  const { attempt } = result;
  return {
    attempt: {
      ...toAuctionAttemptDto(attempt),
      debtSnapshotAmount: attempt.debtSnapshotAmount ?? null,
      debtSnapshotAt: attempt.debtSnapshotAt?.toISOString() ?? null,
      lotNumber: attempt.lotNumber ?? null,
      externalRef: attempt.externalRef ?? null,
      origin: attempt.origin ?? null,
    },
    created: result.created,
    status: result.status,
  };
}

export function toResultImportHistoryDto(result: { readonly items: readonly import("./auction.types.js").AuctionResultImportHistoryItem[]; readonly hasMore: boolean; readonly limit: number; readonly offset: number }) {
  return { data: { items: result.items.map((row) => ({ id: row.id, row_count: row.rowCount,
    applied_count: row.appliedCount, replayed_count: row.replayedCount, rejected_count: row.rejectedCount,
    status: row.status, created_at: row.createdAt.toISOString() })), has_more: result.hasMore, limit: result.limit, offset: result.offset } };
}

// B-LEG-M06-04 — importação de arquivo (importResults): import_id, sha, contagens, linhas
// §2.8: file_name sem path; sha+contagens; sem base64/bucket/key; linhas só com row/status/code/reason/attempt_id.
export function toImportResultsDto(result: { readonly importId?: string; readonly fileSha256?: string; readonly rowCount: number; readonly appliedCount: number; readonly replayedCount?: number; readonly rejectedCount?: number; readonly status: string; readonly rows: unknown[]; readonly created: boolean }) {
  return { data: { import_id: result.importId ?? null, file_sha256: result.fileSha256 ?? null,
    row_count: result.rowCount, applied_count: result.appliedCount,
    replayed_count: result.replayedCount ?? 0, rejected_count: result.rejectedCount ?? 0,
    status: result.status, rows: result.rows, created: result.created } };
}

// B-LEG-M06-04 — retirada de lote (withdrawLot): lote atualizado
// §2.8: sem tenant_id, sem PII, withdraw_reason (motivo público do ato)
export function toWithdrawLotDto(result: unknown) {
  if (!result || typeof result !== "object") return { data: null };
  const lot = result as { lot?: unknown; processStatus?: string };
  return { data: { lot: lot.lot ? toAuctionLotDto(lot.lot as AuctionLotRecord) : null, process_status: lot.processStatus ?? null } };
}

// ── B-LEG-M06-05a — retirada física pelo arrematante (allowlist §2.8) ──
// Placa só com os 3 primeiros caracteres; nenhum nome, documento, contato, referência documental ou observação.
function maskPickupPlate(plate: string | null): string | null {
  if (!plate) return null;
  return `${plate.slice(0, 3)}****`;
}

export function toAuctionPickupProjectionDto(state: AuctionPickupState | undefined) {
  const authorization = state?.authorization;
  const pickup = state?.pickup;
  return {
    pickupAuthorization: authorization
      ? {
          id: authorization.id,
          soldRound: authorization.soldRound,
          version: state?.versionCount ?? 1,
          supersedesId: authorization.supersedesId,
          collectorIsWinner: authorization.collectorPartyId === authorization.winnerPartyId,
          collectorRelationship: authorization.collectorRelationship,
          hasAuthorizationDocument: authorization.authorizationDocumentReference !== null,
          transport: {
            modality: authorization.transport.modality,
            plate: maskPickupPlate(authorization.transport.plate),
            hasCarrier: authorization.transport.carrierName !== null,
          },
          restrictionAlerts: authorization.restrictionAlerts.map((alert) => ({ type: alert.type, label: alert.label })),
          authorizedAt: authorization.authorizedAt.toISOString(),
          termTemplateVersion: authorization.termTemplateVersion,
        }
      : null,
    pickup: pickup
      ? { id: pickup.id, exitId: pickup.processExitId, authorizationId: pickup.authorizationId, pickedUpAt: pickup.pickedUpAt.toISOString(), termTemplateVersion: pickup.termTemplateVersion }
      : null,
  };
}

export function toAuthorizePickupDto(result: AuthorizeAuctionPickupResult) {
  return {
    data: {
      authorizationId: result.authorization.id,
      soldRound: result.authorization.soldRound,
      authorizedAt: result.authorization.authorizedAt.toISOString(),
      restrictionAlerts: result.authorization.restrictionAlerts.map((alert) => ({ type: alert.type, label: alert.label })),
      created: result.created,
    },
  };
}

export function toRecordPickupDto(result: RecordAuctionPickupResult) {
  return {
    data: {
      pickupId: result.pickup.id,
      exitId: result.pickup.processExitId,
      authorizationId: result.pickup.authorizationId,
      pickedUpAt: result.pickup.pickedUpAt.toISOString(),
      status: "TRANSFERRED_OUT",
      created: result.created,
    },
  };
}

export function toReplacePickupDto(result: PickupReplacementResult) {
  return {
    data: {
      authorizationId: result.authorization.id,
      revokedAuthorizationId: result.revocation.revokedAuthorizationId,
      revocationId: result.revocation.id,
      authorizedAt: result.authorization.authorizedAt.toISOString(),
      created: result.created,
    },
  };
}
