// B-FECHA-BALCAO-QUITACAO-TELA (C1b) — o caixa do pátio visto por quem atende o balcão. Todo valor é texto com duas casas
// e vem somado do servidor; a tela só formata.

export type YardCashProblem = "yard_account_missing" | "yard_account_inactive";

export type YardCashCurrent = {
  readonly id: string;
  readonly openedAt: string;
  readonly openedBy: string;
  /** Quitações em dinheiro deste caixa, menos os estornos delas. */
  readonly received: string;
  /** Quanto deve haver na gaveta agora. */
  readonly expected: string;
};

export type YardCashLine = {
  readonly yardId: string;
  readonly yardName: string;
  readonly accountName: string | null;
  readonly problem: YardCashProblem | null;
  readonly current: YardCashCurrent | null;
};

export type YardCashReceipt = {
  /** Negativo é estorno. */
  readonly amount: string;
  readonly occurredAt: string;
  readonly receivedBy: string;
  readonly origin: "settlement" | "other";
  /** Entrou depois de o caixa ser fechado: não faz parte da conta do fechamento. */
  readonly postClosure: boolean;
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
