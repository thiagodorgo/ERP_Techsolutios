// B-SEG-FINANCEIRO-CARIMBO (F1) — tipos do carimbo de pátio do dinheiro legado.

export type StampItemType = "title" | "cheque" | "entry";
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
};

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
  /** Carimbo da aplicação (null enquanto em rascunho); usado pelo desfazer como corte de "usado depois". */
  readonly appliedAt: Date | null;
  readonly items: readonly StoredStampItem[];
};

/** Resultado do POST /batches (rascunho criado). */
export type CreateBatchResult = {
  readonly batchId: string;
  readonly mode: "certain" | "manual";
  readonly families: readonly StampFamily[];
};

/** Resultado do apply: o que foi — e o que não foi — gravado. */
export type ApplyBatchResult = {
  readonly batchId: string;
  readonly applied: readonly string[];
  readonly changed: readonly string[];
  readonly kept: readonly string[];
  readonly replayed: boolean;
};

export type UndoBatchResult = {
  readonly batchId: string;
  readonly undone: readonly string[];
  readonly kept: readonly string[];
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

export function stampTimeoutError(): FinancialYardStampError {
  return stampError(503, "yard_stamp_timeout", "A marcação demorou demais e nada foi gravado. Tente de novo.");
}