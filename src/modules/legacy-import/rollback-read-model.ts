import { validateCutoverEventMetadata } from "./cutover-events.js";
import {
  foldRollbackState, readStoredAfterOpenCapture, readStoredAfterOpenReconciliation,
  type RollbackFactDecision, type RollbackLedgerEvent, type RollbackScope,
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
      destinationConfirmed: decision !== null && confirmed.has(String(data.factRef)),
    }];
  });
  return { state, events };
}
