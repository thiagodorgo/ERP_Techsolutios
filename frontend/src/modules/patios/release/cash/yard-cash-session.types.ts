// B-FECHA-BALCAO-QUITACAO-TELA (C1b) — o caixa do pátio visto por quem atende o balcão. Todo valor é texto com duas casas
// e vem somado do servidor; a tela só formata.

export type YardCashProblem = "yard_account_missing" | "yard_account_inactive" | "yard_disabled";

export type YardCashCurrent = {
  readonly id: string;
  readonly openedAt: string;
  readonly openedBy: string;
  /** Quitações em dinheiro deste caixa, menos os estornos delas. */
  readonly received: string;
  /** Quanto deve haver na gaveta agora. */
  readonly expected: string;
};

/** Fechamento anterior do pátio: o troco que ficou, quando e por quem — mostrado ao abrir. */
export type YardCashPrevious = {
  readonly counted: string;
  readonly closedAt: string;
  readonly closedBy: string;
};

/** Caixa ainda aberto em conta que não é a do pátio agora (conta trocada/paralela). */
export type YardCashOther = {
  readonly id: string;
  readonly openedAt: string;
  readonly openedBy: string;
  readonly accountName: string | null;
};

export type YardCashLine = {
  readonly yardId: string;
  readonly yardName: string;
  readonly accountName: string | null;
  readonly problem: YardCashProblem | null;
  readonly current: YardCashCurrent | null;
  readonly previous: YardCashPrevious | null;
  readonly others: readonly YardCashOther[];
};

/** Despesa ou retirada da gaveta, como a tela a chama. */
export type YardCashOutName = { readonly kind: "expense" | "withdrawal"; readonly destination: string; readonly description: string | null };

export type YardCashReceipt = {
  /** Negativo é estorno/outra saída. */
  readonly amount: string;
  readonly occurredAt: string;
  /** null na outra saída em dinheiro: não se sabe nem de quem nem do que é. */
  readonly receivedBy: string | null;
  readonly origin: "settlement" | "other" | "other_out";
  /** Entrou depois de o caixa ser fechado: não faz parte da conta do fechamento. */
  readonly postClosure: boolean;
  /** A despesa ou a retirada desta linha; ausente nas outras saídas. */
  readonly cashOut?: YardCashOutName;
  /** Esta linha é o estorno daquela despesa ou retirada. */
  readonly cashOutReversalOf?: YardCashOutName;
};

export type YardCashDetail = {
  readonly opening: string;
  /** Quitações em dinheiro menos os estornos delas. */
  readonly received: string;
  readonly otherInflow: string;
  readonly otherOutflow: string;
  readonly expected: string;
  readonly counted: string | null;
  readonly difference: string | null;
  /** O motivo que quem fechou escreveu; nulo sem diferença ou com o caixa aberto. */
  readonly differenceJustification: string | null;
  readonly openedBy: string;
  readonly openedAt: string;
  readonly closedBy: string | null;
  readonly closedAt: string | null;
  readonly receipts: readonly YardCashReceipt[];
  /** Quantas linhas a lista inteira tem, com estornos e outras entradas; `receipts` pode trazer só as primeiras. */
  readonly receiptTotal: number;
};
