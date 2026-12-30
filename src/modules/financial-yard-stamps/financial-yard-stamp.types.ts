// B-SEG-FINANCEIRO-CARIMBO (F1) — tipos do carimbo de pátio do dinheiro legado.

export type StampItemType = "title" | "cheque" | "entry";
export const STAMP_PENDING_CATEGORIES = ["certain", "to_decide", "company"] as const;
export type StampPendingCategory = (typeof STAMP_PENDING_CATEGORIES)[number];
export type StampStatus = "draft" | "applied" | "undone";
export type StampItemStatus = "proposed" | "excluded" | "applied" | "changed" | "undone" | "kept";
export type StampOrigin = "manual_settlement" | "work_order_title" | "title_propagation" | "reversal" | "cheque_settlement";

export type StampActor = {
  readonly tenantId: string;
  readonly userId: string;
  readonly permissions: readonly string[];
};

/** Uma linha da família resolvida pela prova (evidence). */
export type StampRecordRef = {
  readonly type: StampItemType;
  readonly recordId: string;
  /** Resumo (hash) do registro no momento da leitura; ausente quando ele não existe ou foi apagado. */
  readonly state?: string;
  /** Os cheques ligados ao registro naquele momento, só ids: `cheque:título:pátio`, separados por vírgula. */
  readonly links?: string;
};

export function stampRecordKey(item: StampRecordRef): string {
  return `${item.type}:${item.recordId}`;
}

/** Agrupa as linhas da família por `type` (title|cheque|entry). Via `Map.get`, sem `x.type === y` de propósito:
 *  o censo 07c lê `.type` como despacho de tipo de ação e reprovaria a comparação dinâmica. */
export function groupStampItemsByType(items: readonly StampRecordRef[]): ReadonlyMap<string, readonly StampRecordRef[]> {
  const map = new Map<string, StampRecordRef[]>();
  for (const item of items) {
    const list = map.get(item.type) ?? [];
    list.push(item);
    map.set(item.type, list);
  }
  return map;
}

/** Uma família resolvida: registros que andam juntos + o pátio provado (ou nenhum). */
export type StampFamily = {
  readonly familyId: string;
  /** Pátio provado quando a origem é certa; `null` = sem pátio provado. */
  readonly yardId: string | null;
  /** Conta que hoje não serve ao pátio (grupo "Conta antiga", §3.2); só ids. */
  readonly unlinkedAccountId: string | null;
  readonly origin: StampOrigin;
  /** Só ids — nunca valor, nome, placa ou texto livre. */
  readonly proof: Record<string, string>;
  readonly items: readonly StampRecordRef[];
  readonly certain: boolean;
  /** `undecided` + motivo curto (código de máquina, não texto ao cliente). */
  readonly reason: string | null;
  /** Soma em centavos da família reportável (o valor do título/cheque/lançamento principal). */
  readonly amountCents: number;
  readonly personId: string | null;
  readonly accountId: string | null;
  readonly occurredAt: string | null;
};

/** Item gravado no rascunho (espelho de financial_yard_stamp_items). */
export type StoredStampItem = {
  readonly id: string;
  readonly batchId: string;
  readonly familyId: string;
  readonly type: StampItemType;
  readonly recordId: string;
  readonly proposedYardId: string | null;
  readonly origin: StampOrigin;
  readonly proof: Record<string, string>;
  readonly status: StampItemStatus;
};

export type StoredStampBatch = {
  readonly id: string;
  readonly mode: "certain" | "manual";
  readonly status: StampStatus;
  readonly manualReason: string | null;
  /** Criação do rascunho, no relógio do banco: corte do "registro novo ligado à família". */
  readonly createdAt: Date;
  /** Carimbo da aplicação (null enquanto em rascunho); usado pelo desfazer como corte de "usado depois". */
  readonly appliedAt: Date | null;
  readonly items: readonly StoredStampItem[];
};

/** Resumo histórico. A contagem conserva todos os registros que chegaram a ser aplicados. */
export type AppliedStampBatchSummary = Pick<StoredStampBatch, "id" | "mode" | "appliedAt" | "manualReason"> & {
  readonly status: Exclude<StampStatus, "draft">;
  readonly appliedBy: string | null;
  readonly countsByYard: ReadonlyArray<{ readonly yardId: string | null; readonly count: number }>;
};

export type StampDraftReplay = {
  readonly actionId: string;
  readonly fingerprint: string;
};

type StampAmount = { readonly amountCents: number | null };

/** Total dos valores disponíveis e quantidade sem valor, por universo financeiro independente. */
export type StampAmountsByType = Readonly<Record<StampItemType, {
  readonly amountCents: number | string;
  readonly unavailableCount: number;
}>>;

export type StampReviewFamily = Omit<StampFamily, "items" | "amountCents"> & StampAmount & {
  readonly items: readonly (StampRecordRef & StampAmount)[];
};

export type StampBatchDetail = Omit<StoredStampBatch, "items"> & {
  readonly items: readonly (StoredStampItem & StampAmount)[];
  readonly amountsByType: StampAmountsByType;
};

export function summarizeStampAmounts(items: readonly (StampRecordRef & StampAmount)[]): StampAmountsByType {
  const totals = {
    title: { amountCents: 0n, unavailableCount: 0 },
    entry: { amountCents: 0n, unavailableCount: 0 },
    cheque: { amountCents: 0n, unavailableCount: 0 },
  };
  const seen = new Set<string>();
  for (const item of items) {
    const key = stampRecordKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const total = totals[item.type];
    if (item.amountCents === null) total.unavailableCount += 1;
    else total.amountCents += BigInt(item.amountCents);
  }
  const serialize = ({ amountCents, unavailableCount }: { amountCents: bigint; unavailableCount: number }) => {
    const number = Number(amountCents);
    return { amountCents: Number.isSafeInteger(number) ? number : amountCents.toString(), unavailableCount };
  };
  return { title: serialize(totals.title), entry: serialize(totals.entry), cheque: serialize(totals.cheque) };
}

/** Resultado do POST /batches (rascunho criado). */
export type CreateBatchResult = {
  readonly batchId: string;
  readonly mode: "certain" | "manual";
  readonly families: readonly StampReviewFamily[];
  readonly amountsByType: StampAmountsByType;
};

/** Resultado do apply. `changed` só vem preenchido em lote antigo: hoje a mudança recusa o lote inteiro (409). */
export type ApplyBatchResult = {
  readonly batchId: string;
  readonly applied: readonly string[];
  readonly changed: readonly string[];
  readonly kept: readonly string[];
  readonly replayed: boolean;
};

/** Por que a família não voltou ao vazio: ganhou registro, o título mudou ou um lançamento foi conciliado. */
export type StampUsedReason = "linked_record_after" | "title_changed_after" | "reconciled_after";

export type UndoBatchResult = {
  readonly batchId: string;
  readonly undone: readonly string[];
  readonly kept: readonly string[];
  readonly keptReasons: ReadonlyArray<{ readonly familyId: string; readonly reason: StampUsedReason }>;
};

export class FinancialYardStampError extends Error {
  readonly code = "FINANCIAL_YARD_STAMP_ERROR";

  constructor(
    readonly statusCode: number,
    readonly reason: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "FinancialYardStampError";
  }
}

export function stampError(statusCode: number, reason: string, message: string, details?: unknown): FinancialYardStampError {
  return new FinancialYardStampError(statusCode, reason, message, details);
}

export function organizationScopeRequired(): FinancialYardStampError {
  return stampError(403, "organization_scope_required", "Acesso não permitido. A marcação exige acesso à organização inteira.");
}

export function batchNotFound(): FinancialYardStampError {
  return stampError(404, "batch_not_found", "O lote não foi encontrado.");
}

export function accountNotLinkedToYard(families: readonly { readonly familyId: string; readonly accountId: string; readonly yardId: string }[]): FinancialYardStampError {
  // Só ids e contas na resposta — nunca valor, nome ou texto livre.
  return stampError(422, "account_not_linked_to_yard", "A conta de um ou mais registros da família não recebe deste pátio.", { unlinked: families });
}

export function batchAlreadyApplied(): FinancialYardStampError {
  return stampError(409, "batch_already_applied", "O lote ainda não está pronto para aplicar ou já foi aplicado.");
}

export function batchOutdated(familyIds: readonly string[]): FinancialYardStampError {
  return stampError(409, "batch_outdated", "Os registros mudaram depois da conferência e nada foi gravado. Simule de novo.", { families: familyIds });
}

export function batchNotDraft(): FinancialYardStampError {
  return stampError(409, "batch_not_draft", "O lote não está em rascunho.");
}

export function undoReasonRequired(): FinancialYardStampError {
  return stampError(400, "undo_reason_required", "A justificativa do desfazer precisa ter entre 10 e 1000 letras.");
}

export function confirmationRequired(): FinancialYardStampError {
  return stampError(422, "confirmation_required", "Confirme esta conta antiga do pátio com a justificativa (entre 10 e 1000 letras).");
}

export function tooManyFamilies(): FinancialYardStampError {
  return stampError(422, "too_many_families", "O lote tem mais de 100 famílias. Divida em lotes menores.");
}

export function familyYardMismatch(familyIds: readonly string[]): FinancialYardStampError {
  return stampError(422, "family_yard_mismatch", "Os registros da mesma família foram enviados com pátios diferentes e nada foi gravado. Escolha um pátio só.", { families: familyIds });
}

export function stampTimeoutError(): FinancialYardStampError {
  return stampError(503, "yard_stamp_timeout", "A marcação demorou demais e nada foi gravado. Tente de novo.");
}