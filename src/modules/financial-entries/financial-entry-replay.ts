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

// ---------------------------------------------------------------------------
// B-GRV-AVULSO-REENVIO — reenvio do lançamento AVULSO (title_id NULL).
// "Mesmos dados" = conta, direção, valor, meio de pagamento, categoria, categoria financeira,
// descrição e — SÓ quando o reenvio traz — o pátio (C-06) e a data de ocorrência (ausente no envio original o
// servidor usou "agora"; ausência não se compara). UUIDs chegam normalizados (minúsculos) pelo
// serviço; valor em centavos inteiros. created_by é anulável em linhas
// legadas: sem ator gravado NÃO há replay (recusa opaca, fail-closed).
export interface LooseEntryFacts {
  readonly createdBy: string | undefined;
  readonly accountId: string;
  readonly yardId: string | undefined;
  readonly direction: string;
  readonly looseAmountCents: number;
  readonly paymentMethod: string;
  readonly category: string | undefined;
  readonly financialCategoryId: string | undefined;
  readonly description: string | undefined;
  readonly occurredAtMs: number | undefined;
}

export interface LooseEntryAttempt {
  readonly actorUserId: string;
  readonly accountId: string;
  readonly yardId: string | undefined;
  readonly direction: string;
  readonly looseAmountCents: number;
  readonly paymentMethod: string;
  readonly category: string | undefined;
  readonly financialCategoryId: string | undefined;
  readonly description: string | undefined;
  readonly occurredAtMs: number | undefined;
}

export function isSameLooseEntry(stored: LooseEntryFacts, attempt: LooseEntryAttempt): boolean {
  return (
    stored.createdBy !== undefined &&
    stored.createdBy === attempt.actorUserId &&
    stored.accountId === attempt.accountId &&
    (attempt.yardId === undefined || stored.yardId === attempt.yardId) &&
    stored.direction === attempt.direction &&
    stored.looseAmountCents === attempt.looseAmountCents &&
    stored.paymentMethod === attempt.paymentMethod &&
    stored.category === attempt.category &&
    stored.financialCategoryId === attempt.financialCategoryId &&
    stored.description === attempt.description &&
    (attempt.occurredAtMs === undefined || stored.occurredAtMs === attempt.occurredAtMs)
  );
}
