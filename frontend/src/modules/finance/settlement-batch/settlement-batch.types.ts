import type { BaixaPaymentMethod } from "../titles/financial-titles.types";

// B-J4-BAIXA-AGRUPADA-CAIXA (F4) — corpo e resposta de POST /financial-title-settlement-batches, e o rascunho da janela.

export type SettlementBatchPart = {
  readonly amount: number;
  readonly payment_method: BaixaPaymentMethod | "check";
  readonly account_id: string;
  readonly financial_category_id?: string;
  readonly cheque?: { readonly bank: string; readonly cheque_number: string; readonly is_sight?: true; readonly due_date?: string };
};

export type SettlementBatchBody = {
  readonly yard_id: string;
  readonly client_action_id: string;
  readonly occurred_at: string;
  readonly direction: "in" | "out";
  readonly titles: readonly { readonly financial_title_id: string; readonly parts: readonly SettlementBatchPart[] }[];
};

export type SettlementBatchResult = {
  readonly id: string;
  readonly entryIds: readonly string[];
  readonly chequeIds: readonly string[];
  /** O servidor já tinha gravado este mesmo envio: nada foi lançado de novo. */
  readonly replayed: boolean;
};

export type CommonDraft = { readonly method: BaixaPaymentMethod; readonly accountId: string; readonly categoryId: string; readonly date: string };

export type LineMode = "padrao" | "outro" | "dividir" | "cheque";

export type LineDraft = {
  readonly mode: LineMode;
  readonly method: BaixaPaymentMethod;
  readonly accountId: string;
  readonly firstText: string;
  readonly secondMethod: BaixaPaymentMethod;
  readonly secondAccountId: string;
  readonly chequeNumber: string;
  readonly bank: string;
  readonly settlement: "" | "sight" | "date";
  readonly dueDate: string;
};

/** Envio que saiu para o servidor e ainda não tem resposta: o corpo congelado e os nomes para mostrar ao reabrir. */
export type BatchAttempt = {
  readonly body: SettlementBatchBody;
  readonly yardName: string;
  readonly labels: Readonly<Record<string, string>>;
};
