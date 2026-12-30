import type { FinanceApiContext } from "../entries/financial-entries.types";

// B-SEG-FINANCEIRO-CARIMBO (F2) — tipos da tela "Sem pátio". Espelham o contrato de `/financial-yard-stamps`.

export type YardStampsApiContext = FinanceApiContext & { readonly onForbidden?: () => void };

export type StampRecordType = "title" | "entry" | "cheque";
export type StampOrigin = "manual_settlement" | "work_order_title" | "title_propagation" | "reversal" | "cheque_settlement";
export type StampRecordRef = { readonly type: StampRecordType; readonly recordId: string };

/** Filtros da fila que o servidor aplica às somas e à lista. Datas civis `AAAA-MM-DD`; nulo = sem filtro. */
export type PendingFilters = {
  readonly accountId: string | null;
  readonly partyId: string | null;
  readonly from: string | null;
  readonly to: string | null;
};

/** Soma dos valores de um tipo, feita pelo servidor, e quantos registros ficaram sem valor disponível. */
export type StampAmounts = Readonly<Record<StampRecordType, { readonly amount: string | null; readonly unavailable: number; readonly count: number }>>;

/** A classificação é do servidor: os cartões e as listas da tela pedem a mesma. */
export type PendingCategory = "certain" | "to_decide" | "company";

/** Quantos registros de um tipo há numa categoria e a soma deles, os dois contados pelo servidor; `type: null` é o total de todos os tipos. */
export type PendingTotal = { readonly category: PendingCategory; readonly type: StampRecordType | null; readonly count: number; readonly amount: number };

/** Registros que andam juntos (título, pagamentos e cheques ligados), com o pátio que a origem prova. */
export type StampFamily = {
  readonly familyId: string;
  readonly yardId: string | null;
  /** A conta não recebe mais deste pátio: aplicar pede confirmação com justificativa. */
  readonly formerAccount: boolean;
  readonly origin: StampOrigin;
  readonly processId: string | null;
  readonly items: readonly (StampRecordRef & { readonly amountCents: number | null })[];
  /** `null` quando o servidor não tem o valor da família. */
  readonly amount: number | null;
  readonly accountId: string | null;
  readonly occurredAt: string | null;
};

export type StampDraft = { readonly batchId: string; readonly families: readonly StampFamily[]; readonly amounts: StampAmounts | null };

export type StampItemStatus = "proposed" | "excluded" | "applied" | "changed" | "undone" | "kept";
export type StampBatchItem = StampRecordRef & {
  readonly amountCents: number | null;
  readonly familyId: string;
  readonly yardId: string | null;
  readonly status: StampItemStatus;
};
export type StampBatch = {
  readonly id: string;
  readonly mode: "certain" | "manual";
  readonly status: "draft" | "applied" | "undone";
  readonly appliedAt: string | null;
  /** Motivo gravado da escolha à mão; nulo nos lotes de origem certa e nos anteriores ao registro. */
  readonly manualReason: string | null;
  readonly amounts: StampAmounts | null;
  readonly items: readonly StampBatchItem[];
};

export type ApplyResult = { readonly applied: number; readonly kept: number };
export type UndoKeptReason = "linked_record_after" | "title_changed_after" | "reconciled_after";
export type UndoResult = { readonly undone: number; readonly kept: readonly { readonly familyId: string; readonly reason: UndoKeptReason | null }[] };

/** Um título, lançamento ou cheque como a lista mostra. */
export type StampRecord = StampRecordRef & {
  readonly person: string | null;
  readonly amount: number;
  readonly date: string | null;
  readonly accountId: string | null;
  readonly document: string | null;
  readonly titleId: string | null;
  /** O que se sabe da origem, em texto. É só indício: nunca escolhe o pátio. */
  readonly hint: string;
};

/** Uma página da fila do servidor: só as referências. `nextOffset` nulo = tudo foi lido. */
export type PendingRefsPage = { readonly refs: readonly StampRecordRef[]; readonly nextOffset: number | null };

/** Um lote aplicado como a lista do servidor mostra. A contagem guarda tudo o que o lote marcou, mesmo depois de desfeito. */
export type StampBatchSummary = {
  readonly id: string;
  readonly mode: "certain" | "manual";
  readonly status: "applied" | "undone";
  readonly appliedAt: string | null;
  readonly appliedBy: string | null;
  readonly manualReason: string | null;
  readonly countsByYard: readonly { readonly yardId: string | null; readonly count: number }[];
};
export type StampBatchesPage = { readonly items: readonly StampBatchSummary[]; readonly total: number };
