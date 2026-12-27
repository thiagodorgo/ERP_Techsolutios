// B-PAGINA-DO-CAIXA F2 — o dia do caixa do pátio. Todo valor é texto com duas casas e vem somado do servidor.

export const CASH_METHODS = ["cash", "pix", "card", "transfer", "boleto"] as const;
export type CashMethod = (typeof CASH_METHODS)[number];

export type CashMovementKind = "settlement" | "reversal" | "other_in" | "other_out";

export type CashMovement = {
  readonly id: string;
  readonly kind: CashMovementKind;
  readonly at: string;
  readonly yardId: string;
  readonly method: CashMethod;
  /** Negativo é estorno ou outra saída. */
  readonly amount: string;
  /** null na outra saída em dinheiro: a tela mostra só a hora e o valor. */
  readonly receivedBy: string | null;
  readonly inDrawer: boolean;
  readonly paidOn: string | null;
  /** Ficha e recibo só vêm quando o veículo ainda está num pátio que a pessoa alcança. */
  readonly processId: string | null;
  readonly receiptId: string | null;
  readonly vehicle: { readonly plate: string; readonly model: string | null } | null;
};

export type CashDayTotals = {
  /** Dia civil (AAAA-MM-DD) que o servidor somou: a tela só diz "hoje" quando ele é o dia de agora. */
  readonly day: string;
  readonly received: string;
  readonly byMethod: Readonly<Record<CashMethod, string>>;
};

export type CashDayReport = {
  readonly totals: CashDayTotals;
  /** Quantos lançamentos o filtro de agora tem, em todas as páginas. */
  readonly total: number;
  readonly items: readonly CashMovement[];
};

export type CashToReview = { readonly count: number; readonly short: string; readonly over: string };

export type CashFilters = {
  readonly yardId?: string;
  readonly method?: CashMethod;
  readonly plate?: string;
  readonly limit: number;
  readonly offset: number;
};

/** Uma das três leituras da tela: cada uma carrega, falha e envelhece sozinha. */
export type CashSource<T> = {
  readonly data: T | null;
  readonly failed: boolean;
  readonly forbidden: boolean;
  readonly updatedAt: string | null;
};
