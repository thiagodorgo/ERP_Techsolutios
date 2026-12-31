import { validateCutoverEventMetadata } from "./cutover-events.js";
import type { RollbackActor } from "./rollback-authority.js";
import {
  canRefreshFinanceAfterFreeze, foldRollbackState, readStoredAfterOpenCapture, readStoredAfterOpenReconciliation,
  type LegacyRollbackState, type RollbackFactDecision, type RollbackLedgerEvent, type RollbackScope,
} from "./rollback.service.js";

export const ROLLBACK_PENDING_MESSAGES = {
  sources_unavailable: "A operação aguarda as fontes aprovadas para a volta.",
  legacy_rollback_drain_pending: "As escritas admitidas antes do congelamento ainda não terminaram.",
  legacy_rollback_dispatch_time_unknown: "Há envio confirmado sem horário registrado. A captura permanece bloqueada e a organização continua congelada.",
  legacy_rollback_finance_pending: "Há pagamento ou documento fiscal pós-abertura. A volta permanece congelada até o carimbo vigente do Financeiro.",
  legacy_rollback_not_approved: "Os carimbos vigentes de Plataforma e do Grupo precisam ser confirmados.",
  legacy_rollback_reconciliation_pending: "A volta aguarda a conciliação da captura após a última confirmação de destino.",
} as const;

export type RollbackPending = keyof typeof ROLLBACK_PENDING_MESSAGES;

export type RollbackUserAction =
  | "REQUEST" | "APPROVE_PLATFORM" | "APPROVE_GROUP" | "APPROVE_FINANCE"
  | "EXECUTE_BEFORE_OPEN" | "AUTHORIZE_REOPEN" | "CONFIRM_REOPEN" | "FINALIZE_BEFORE_OPEN"
  | "FREEZE" | "CAPTURE" | "CONFIRM_DESTINATION" | "FINALIZE_AFTER_OPEN";

/** Próximos atos ao alcance desta pessoa. Serve à tela; cada ato é reconferido pelo servidor ao executar. */
export function availableRollbackActions(
  { phase, status, captured, confirmed }: LegacyRollbackState,
  actor: RollbackActor,
  pending: RollbackPending | null,
): readonly RollbackUserAction[] {
  const actions: RollbackUserAction[] = [];
  const offer = (allowed: boolean, action: RollbackUserAction) => { if (allowed) actions.push(action); };
  const { platformOperator: platform, groupManager: group, finance } = actor;
  if (status === "NOT_REQUESTED") offer(platform, "REQUEST");
  if (status === "REQUESTED") offer(platform, "APPROVE_PLATFORM");
  if (status === "PLATFORM_APPROVED") offer(group, "APPROVE_GROUP");
  if (status === "GROUP_APPROVED") offer(finance, "APPROVE_FINANCE");
  if (phase === "BEFORE_OPEN") {
    if (status === "PREOPEN_READY") offer(platform, "EXECUTE_BEFORE_OPEN");
    if (status === "PREOPEN_EXECUTED") offer(group, "AUTHORIZE_REOPEN");
    if (status === "LEGACY_REOPEN_AUTHORIZED") offer(platform, "CONFIRM_REOPEN");
    if (status === "LEGACY_REOPEN_CONFIRMED") offer(platform, "FINALIZE_BEFORE_OPEN");
    return actions;
  }
  if (status === "GROUP_APPROVED" || status === "FINANCE_APPROVED") offer(platform, "FREEZE");
  if (canRefreshFinanceAfterFreeze(status)) {
    offer(finance && pending === "legacy_rollback_finance_pending", "APPROVE_FINANCE");
    if (status === "WRITES_FROZEN") offer(platform, "CAPTURE");
    else offer(platform, confirmed < captured ? "CONFIRM_DESTINATION" : "FINALIZE_AFTER_OPEN");
  }
  return actions;
}

export function describeRollback(
  scope: RollbackScope,
  phase: "BEFORE_OPEN" | "AFTER_OPEN",
  ledger: readonly RollbackLedgerEvent[],
) {
  const capture = readStoredAfterOpenCapture(scope, ledger)?.capture;
  const reconciliation = readStoredAfterOpenReconciliation(scope, capture, ledger);
  const state = foldRollbackState(phase, ledger, capture, reconciliation);
  const confirmed = new Set<string>();
  for (const { eventType, metadata } of ledger) {
    if (eventType === "REENTRY_CONFIRMED") {
      confirmed.add(String(validateCutoverEventMetadata(eventType, metadata).factRef));
    }
  }
  const events = ledger.flatMap(({ eventType, metadata, sourceOccurredAt }) => {
    if (eventType === "REENTRY_CONFIRMED") return [];
    const when = sourceOccurredAt?.toISOString() ?? null;
    const data = validateCutoverEventMetadata(eventType, metadata);
    const decision = eventType === "REENTRY_PENDING" ? data.decisionCode as RollbackFactDecision : null;
    return [{
      kind: eventType,
      when,
      decision,
      // Referência opaca do fato: é ela que a confirmação de destino recebe de volta.
      factRef: decision !== null ? String(data.factRef) : null,
      destinationConfirmed: decision !== null && confirmed.has(String(data.factRef)),
    }];
  });
  return { state, events };
}
