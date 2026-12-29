import { randomUUID } from "node:crypto";

import { deriveCompetencia } from "../../config/business-time.js";
import { assertTitlePaymentPeriodInUnit, reverseEntryInUnit } from "../financial-entries/financial-entry.service.js";
import { FinancialEntryError, type FinancialEntry } from "../financial-entries/financial-entry.types.js";
import type { FinancialTitle } from "../financial-titles/financial-title.types.js";
import type { FinancialUowContext } from "../financial-uow/index.js";
import type { DuePeriod } from "./charge.accrual.js";
import { dailyUncoveredPeriodSeqs, isFullyReversedDaily, isWaivedDaily, settlementStateChangedError } from "./charge.repository.js";
import {
  ChargeError,
  type AccrualContext,
  type ChargeActorContext,
  type OnlineSettlementUnlink,
  type ProcessCharge,
  type SettlementReversalResult,
  type SettlementUnitContext,
  type StoredManualSettlement,
  type StoredSettlementReversal,
} from "./charge.types.js";
import { moneyToCents, type SettlementReversalBody } from "./charge.validators.js";

// ── B-LEG-M03-08a — ESTORNO da quitação de balcão lançada errada, com o veículo ainda no pátio (fluxo 023) ──────────
// UMA transação por ato: o dinheiro sai do caixa (contra-lançamento), o título é CANCELADO (aberto, ele cobraria a
// mesma dívida outra vez), as cobranças do ato voltam a ficar em aberto, o requisito de quitação da liberação volta a
// pendente e o recibo ganha um registro de estorno (nunca é alterado). Falhou qualquer passo ⇒ nada fica gravado.
// Ordem das travas no balcão: virada SHARED → período(s) SHARED, em ordem crescente → vaga (quando há retorno) →
// processo → pátio/ator → título → lançamento. O retorno à vaga e o lançamento de diárias podem preceder o dinheiro.

// Lista do que PODE (nunca do que não pode): situação nova nasce recusada. Fora daqui o veículo já saiu,
// foi arrematado ou o processo acabou. Em lote sem arremate, o gestor decide se permanece no leilão.
export const REVERSIBLE_PROCESS_STATUSES: ReadonlySet<string> = new Set([
  "RECEPTION",
  "ACTIVE_CUSTODY",
  "JUDICIAL_HOLD",
  "RELEASE_IN_PROGRESS",
  "AUCTION_ELIGIBLE",
  "AUCTION_PREP",
  "LOTTED",
]);

export type SettlementReversalUnitInput = {
  readonly actor: ChargeActorContext;
  readonly processId: string;
  readonly settlementId: string;
  readonly parsed: SettlementReversalBody;
  readonly fingerprint: string;
  /** Campos imutáveis lidos antes da unidade para escolher as travas do estorno de balcão. */
  readonly paidAt: Date;
  readonly origin: StoredManualSettlement["origin"];
  readonly now: Date;
  /** Os dias devidos até agora (teto e congelamento), pela MESMA conta da varredura — vem do serviço. */
  readonly duePeriods: (accrual: AccrualContext, now: Date) => readonly DuePeriod[];
};

export function settlementNotFoundError(): ChargeError {
  return new ChargeError(404, "CHARGE_SETTLEMENT_NOT_FOUND", "settlement_not_found", "Settlement receipt was not found.");
}

export function settlementAlreadyReversedError(): ChargeError {
  return new ChargeError(409, "CHARGE_CONFLICT", "settlement_already_reversed", "This settlement has already been reversed.");
}

/** Repetição de uma quitação JÁ ESTORNADA: devolver o recibo original diria "quitado" sem estar. */
export function settlementReversedError(): ChargeError {
  return new ChargeError(409, "CHARGE_CONFLICT", "settlement_reversed", "This settlement was reversed; start a new settlement.");
}

export function reversalDuplicateActionError(): ChargeError {
  return new ChargeError(
    409,
    "CHARGE_CONFLICT",
    "duplicate_action",
    "A settlement reversal with this client_action_id already exists for a different request.",
  );
}

function reversalNotAllowedError(): ChargeError {
  return new ChargeError(
    409,
    "CHARGE_CONFLICT",
    "reversal_not_allowed",
    "The vehicle is no longer in the yard; this settlement cannot be reversed here.",
  );
}

function reversalNeedsDailyReviewError(): ChargeError {
  return new ChargeError(
    409,
    "CHARGE_CONFLICT",
    "reversal_needs_daily_review",
    "There are days owed that could not be charged (no daily service or tariff in force); review them before reversing this settlement.",
  );
}

function settlementTitleChangedError(): ChargeError {
  return new ChargeError(
    409,
    "CHARGE_CONFLICT",
    "settlement_title_changed",
    "The title of this settlement was changed in the financial module; nothing was reversed.",
  );
}

/** Desconstitui o ato, mantendo o ingresso original e o recibo. O caixa segue os fatos do provedor. */
export async function unlinkOnlineSettlementInUnit(
  unit: SettlementUnitContext,
  act: StoredManualSettlement,
  link: OnlineSettlementUnlink,
  titlePeriodOpen: boolean,
): Promise<void> {
  const { tenantId, processId, actorUserId, titleId } = act;
  if (act.origin !== "online" || act.onlineUnlinked || act.tenantId !== link.tenantId ||
    act.receiptId !== link.receiptId || act.id !== link.settlementId || !act.allocations?.length ||
    act.allocations.reduce((sum, row) => sum + row.serviceCents, 0) !== moneyToCents(act.amount)) {
    throw settlementTitleChangedError();
  }
  await unit.assertFiscalRitoBeforeReversal(tenantId, processId);
  const title = await unit.fin.titles.findByIdForUpdate(tenantId, titleId);
  if (!title || title.deletedAt || title.direction !== "receivable" || title.status !== "paid" ||
    title.sourceId !== act.id || title.sourceType !== "impound_process" || title.currency !== act.receipt.currency ||
    title.competencia !== act.postingDate?.slice(0, 7) || title.abatementAmount !== 0 ||
    title.paidAmount !== title.amount || Math.round(title.amount * 100) !== moneyToCents(act.amount) ||
    (await unit.fin.cheques.findPendingByTitle(tenantId, titleId)).length > 0) {
    throw settlementTitleChangedError();
  }
  for (const source of act.allocations) {
    const entry = await unit.fin.entries.findByIdForUpdate(tenantId, source.entryId);
    if (!entry || entry.deletedAt || entry.reconciled || entry.direction !== "in" ||
      entry.accountId !== act.accountId || entry.currency !== title.currency ||
      entry.competencia !== source.postingDate.slice(0, 7) ||
      await unit.fin.entries.findActiveReversalOf(tenantId, entry.id)) {
      throw settlementTitleChangedError();
    }
  }
  unit.captureOnlineSettlement(tenantId, processId);
  if (titlePeriodOpen) {
    const restored = await unit.fin.titles.restorePaymentGuarded({
      tenantId, financialTitleId: titleId, amount: title.amount, updatedBy: actorUserId,
    });
    if (restored?.status !== "open" || restored.paidAmount !== 0) throw settlementTitleChangedError();
    await cancelRestoredTitle(unit.fin, { tenantId, userId: actorUserId }, restored);
  }
  await unit.unlinkOnlineSettlement(link);
  await unit.charges.reopenSettledCharges({
    tenantId, processId, settlementId: act.id, chargeIds: act.receipt.chargeIds,
    settledAt: act.paidAt, actorId: actorUserId, occurredAt: link.occurredAt,
  });
  await unit.charges.resumeDailiesAfterReversal({ tenantId, processId, reversedActRecordedAt: act.createdAt });
  await unit.resetDebtsSettledRequirement(tenantId, processId);
}

export async function runSettlementReversalInUnit(
  unit: SettlementUnitContext,
  input: SettlementReversalUnitInput,
): Promise<SettlementReversalResult> {
  const { tenantId, userId } = input.actor;
  // (1) Após a porta da virada vêm os períodos do recebimento e do contra-lançamento, em ordem crescente e
  // sem repetir. Fechado, qualquer um dos dois ⇒ 422 period_closed.
  const competencia = deriveCompetencia(input.now);
  // A origem imutável permite chegar à recusa on-line mesmo com o período fechado.
  if (input.origin !== "online") {
    if (await unit.observeManualCutover()) {
      throw new ChargeError(409, "CHARGE_CONFLICT", "cutover_in_progress", "Estorno da quitação suspenso durante a virada.");
    }
    const months = [...new Set([deriveCompetencia(input.paidAt), competencia])].sort();
    for (const month of months) await assertTitlePaymentPeriodInUnit(unit.fin, month); // REVERSAL_BOTH_MONTHS
    if (input.parsed.vehicleLocation === "IN_YARD" && input.parsed.spotId) await unit.lockReturnSpot(tenantId, input.parsed.spotId);
  }
  // (2) Processo FOR UPDATE; depois pátio e ator, com o recorte decidido nesta transação.
  const process = await unit.findProcessForUpdate(tenantId, input.processId);
  if (!process) throw settlementNotFoundError();
  await withSettlementNotFound(async () => {
    await unit.assertActorScopeAfterProcessLock(input.actor, process); // recorte-patio tx-reverse
  });
  // (3) O ato, relido sob a trava. De outro processo = inexistente.
  const settlement = await unit.settlements.findById(tenantId, input.settlementId);
  if (!settlement || settlement.processId !== input.processId) throw settlementNotFoundError();
  if (settlement.origin === "online") {
    throw new ChargeError(409, "CHARGE_CONFLICT", "online_settlement_refund_required", "Refund this online settlement through the payment provider.");
  }
  // (4) Repetição antes de qualquer regra: o mesmo pedido devolve o gravado, mesmo que o veículo já tenha saído depois.
  const byAction = await unit.reversals.findByAction(tenantId, userId, input.parsed.clientActionId);
  if (byAction) return replaySettlementReversal(byAction, input.fingerprint, settlement);
  const previous = await unit.reversals.findBySettlement(tenantId, settlement.id);
  if (previous) throw settlementAlreadyReversedError(); // REVERSAL_ONCE
  const financialOnly = new Set(["AUCTIONED", "AUCTION_CLOSED", "CLOSED"]).has(process.status);
  const releasedOutside = process.status === "RELEASED" && input.parsed.vehicleLocation === "OUTSIDE";
  const releasedInside = process.status === "RELEASED" && input.parsed.vehicleLocation === "IN_YARD" && input.parsed.spotId !== undefined;
  // (5) Arrematado ou encerrado: somente o acerto financeiro.
  if (!financialOnly && !releasedOutside && !releasedInside && !REVERSIBLE_PROCESS_STATUSES.has(process.status)) throw reversalNotAllowedError(); // REVERSAL_IN_YARD_ONLY
  if (input.parsed.vehicleLocation === "IN_YARD" && !releasedInside) throw reversalNotAllowedError();
  // (6) Nota fiscal viva recusa. Depois, os dias devidos que o livro não tem entram pelo motor da varredura: reabrir as
  // cobranças do ato não traria de volta o dia que o sistema zerou.
  await unit.assertFiscalRitoBeforeReversal(tenantId, input.processId); // D7_SETTLEMENT_UNDO
  if (releasedInside) await unit.undoReleasedInYard({ tenantId, processId: input.processId, spotId: input.parsed.spotId!, yardId: process.yardId ?? null, actorId: userId, occurredAt: input.now });
  const chargeIds = settlement.receipt.chargeIds; // REVERSAL_ALL_STAMPED
  if (!financialOnly && !releasedOutside) await postDueDailiesOrRefuse(unit, input, settlement.createdAt);
  // (7) O dinheiro: contra-lançamento e devolução do pagamento ao título, pelo miolo do Financeiro. O TÍTULO é travado
  // antes do lançamento, como nas portas do Financeiro (B-GRV-FIN-DEADLOCK): na ordem inversa, um travaria o outro.
  await unit.fin.titles.findByIdForUpdate(tenantId, settlement.titleId); // REVERSAL_TITLE_FIRST
  const { counter, restoredTitle } = await reverseSettlementEntry(unit.fin, {
    tenantId,
    userId,
    entryId: settlement.entryId,
    occurredAt: input.now,
    competencia,
    undo: { reason: input.parsed.reason },
  });
  // (8) O título tem de estar como a quitação o deixou: aberto, nada pago, mesmo valor e sem cheque a compensar.
  const isFullyRestored = (title: FinancialTitle | undefined): boolean =>
    title?.status === "open" &&
    title.paidAmount === 0 &&
    title.abatementAmount === 0 &&
    Math.round(title.amount * 100) === moneyToCents(settlement.amount);
  if (!isFullyRestored(restoredTitle)) throw settlementTitleChangedError(); // REVERSAL_TITLE_OPEN
  if ((await unit.fin.cheques.findPendingByTitle(tenantId, settlement.titleId)).length > 0) throw settlementTitleChangedError();
  await cancelRestoredTitle(unit.fin, input.actor, restoredTitle); // REVERSAL_CANCELS_TITLE
  // (9) e (11) As cobranças do ato — todas as que ele marcou, e só elas — voltam a ficar em aberto; 1 evento na trilha.
  const reopenedChargeCount = financialOnly ? 0 : await unit.charges.reopenSettledCharges({
    tenantId,
    processId: input.processId,
    settlementId: settlement.id,
    chargeIds,
    settledAt: settlement.paidAt,
    actorId: userId,
    occurredAt: input.now,
  });
  // (10) A liberação em andamento deixa de ter a quitação como atendida.
  if (!financialOnly && !releasedOutside) await unit.resetDebtsSettledRequirement(tenantId, input.processId);
  // (12) O registro do estorno, por ÚLTIMO: a unicidade do banco é a última barreira e desfaz tudo acima.
  const record: StoredSettlementReversal = {
    id: randomUUID(),
    tenantId,
    processId: input.processId,
    settlementId: settlement.id,
    titleId: settlement.titleId,
    originalEntryId: settlement.entryId,
    counterEntryId: counter.id,
    actorUserId: userId,
    clientActionId: input.parsed.clientActionId,
    requestFingerprint: input.fingerprint,
    reason: input.parsed.reason,
    reopenedChargeCount,
    occurredAt: input.now,
  };
  await unit.reversals.insert(record); // REVERSAL_RECORD_IN_UNIT
  return { reversal: record, amount: settlement.amount, currency: settlement.receipt.currency, replayed: false };
}

/** Mesma chave: o mesmo pedido devolve o estorno gravado; pedido diferente (outro recibo ou motivo) é recusado. */
export function replaySettlementReversal(
  stored: StoredSettlementReversal,
  fingerprint: string,
  settlement: Pick<StoredManualSettlement, "amount" | "receipt">,
): SettlementReversalResult {
  if (stored.requestFingerprint !== fingerprint) throw reversalDuplicateActionError();
  return { reversal: stored, amount: settlement.amount, currency: settlement.receipt.currency, replayed: true };
}

// O recorte de pátio na transação responde "processo não encontrado"; nesta rota o 404 é um só, igual ao do recibo.
async function withSettlementNotFound(check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (error) {
    if (error instanceof ChargeError && error.statusCode === 404) throw settlementNotFoundError();
    throw error;
  }
}

// Lança o que falta e recusa se o devido ficaria menor do que é:
//   · um dia devido, que o sistema tinha estornado, segue sem cobrança (faltou tarifa ou serviço de diária);
//   · a liberação está aberta (ninguém mais varre o processo) e algum dia devido não pôde ser lançado.
// Diária dispensada por pessoa cobre o dia dela. Veículo do sistema antigo em conferência não lança nem recusa: quem lança
// é a conferência. Fora da liberação, o dia comum que falta (sem estorno) fica com a varredura, como já ficava.
// B-PAGOU-PARA-DIARIA — a parada que este recibo sustentava sai ANTES da conta: os dias desde o pagamento desfeito voltam a
// ser devidos (decisão do dono) e entram neste mesmo ato. Recusou depois, a transação devolve a parada.
async function postDueDailiesOrRefuse(unit: SettlementUnitContext, input: SettlementReversalUnitInput, reversedActRecordedAt: Date): Promise<void> {
  const { tenantId, userId } = input.actor;
  await unit.charges.resumeDailiesAfterReversal({ tenantId, processId: input.processId, reversedActRecordedAt }); // REVERSAL_RESUMES_DAILIES
  const accrual = await unit.charges.loadAccrualContext(tenantId, input.processId);
  if (!accrual) throw settlementNotFoundError();
  const posted = await unit.postDueDailies(tenantId, input.processId, input.now, userId); // REVERSAL_POSTS_DUE_DAYS
  if (accrual.legacyHold || !accrual.enteredAt) return; // REVERSAL_LEGACY_HOLD
  const releaseOpen = accrual.frozenAt !== undefined && accrual.processStatus === "RELEASE_IN_PROGRESS";
  if (releaseOpen && posted.errors > 0) throw reversalNeedsDailyReviewError(); // REVERSAL_OPEN_RELEASE
  const ledger = await unit.charges.listCharges({ tenantId, processId: input.processId });
  if (hasReversedDayStillDue(input.duePeriods(accrual, input.now), ledger)) throw reversalNeedsDailyReviewError(); // REVERSAL_REVERSED_DAY
}

function hasReversedDayStillDue(periods: readonly DuePeriod[], ledger: readonly ProcessCharge[]): boolean {
  const uncovered = dailyUncoveredPeriodSeqs(ledger, periods);
  const reversedDays = new Set(ledger.filter((line) => isFullyReversedDaily(line, ledger) && !isWaivedDaily(line, ledger)).map((line) => line.refDate));
  return periods.some((period) => uncovered.has(period.periodSeq) && reversedDays.has(period.refDate));
}

// O recebimento já desfeito, apagado ou com o título alterado pelo Financeiro é o mesmo caso para quem está no balcão:
// "o título mudou no Financeiro". Conciliado e período fechado passam com o próprio motivo.
const TITLE_CHANGED_REASONS: ReadonlySet<string> = new Set([
  "already_reversed",
  "entry_not_found",
  "title_restore_conflict",
  "title_has_active_abatement",
]);

async function reverseSettlementEntry(
  fin: FinancialUowContext,
  entry: Parameters<typeof reverseEntryInUnit>[1],
): Promise<{ readonly counter: FinancialEntry; readonly restoredTitle?: FinancialTitle }> {
  try {
    return await reverseEntryInUnit(fin, { ...entry, description: "Estorno da quitação de débitos de custódia no balcão" });
  } catch (error) {
    if (error instanceof FinancialEntryError && TITLE_CHANGED_REASONS.has(error.reason)) throw settlementTitleChangedError();
    throw error;
  }
}

async function cancelRestoredTitle(
  fin: FinancialUowContext,
  actor: { readonly tenantId: string; readonly userId?: string },
  title: FinancialTitle | undefined,
): Promise<void> {
  const { tenantId, userId } = actor;
  const cancelled = title
    ? await fin.titles.changeStatus({ tenantId, financialTitleId: title.id, fromStatus: "open", status: "cancelled", updatedBy: userId })
    : undefined;
  if (!cancelled) throw settlementStateChangedError();
  await fin.titleChanges.record({
    tenantId,
    titleId: cancelled.id,
    kind: "status_changed",
    changes: { status: { from: "open", to: "cancelled" } },
    actorUserId: userId ?? null,
  });
}
