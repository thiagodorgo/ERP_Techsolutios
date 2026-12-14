// B-LEG-M04-03c (R6.2) — classificação PURA da repetição da baixa. A identidade de uma ação é
// organização + ator + client_action_id no título em que foi feita; a organização não aparece aqui
// porque a leitura do detentor já é feita DENTRO da organização do ator (FinancialEntryReplayReader).
// O texto da função é literal e é o alvo das mutações M18–M21.

export type ReplayStored = {
  readonly createdBy: string | null | undefined;
  readonly titleId: string;
  readonly clientActionId: string;
  readonly amountCents: number;
  readonly abatementCents: number;
  readonly accountId: string;
  readonly paymentMethod: string;
  readonly occurredAtMs: number;
};

export type ReplayAttempt = {
  readonly actorUserId: string;
  readonly titleId: string;
  readonly clientActionId: string;
  readonly amountCents: number;
  readonly abatementCents: number;
  readonly accountId: string;
  readonly paymentMethod: string;
  readonly occurredAtMs?: number;
};

export function isSameActorSameAction(existing: ReplayStored | undefined, attempt: ReplayAttempt): boolean {
  return (
    existing !== undefined &&
    existing.createdBy != null &&
    existing.createdBy === attempt.actorUserId &&
    existing.titleId === attempt.titleId &&
    existing.clientActionId === attempt.clientActionId &&
    existing.amountCents === attempt.amountCents &&
    existing.abatementCents === attempt.abatementCents &&
    existing.accountId === attempt.accountId &&
    existing.paymentMethod === attempt.paymentMethod &&
    (attempt.occurredAtMs === undefined || existing.occurredAtMs === attempt.occurredAtMs)
  );
}
