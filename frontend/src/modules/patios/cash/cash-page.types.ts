// B-PAGINA-DO-CAIXA F2 — o dia do caixa do pátio. Todo valor é texto com duas casas e vem somado do servidor.

import type { YardCashOutName } from "../release/cash/yard-cash-session.types";

export const CASH_METHODS = ["pix", "card", "cash", "transfer", "boleto", "counter_received"] as const;
export type CashMethod = (typeof CASH_METHODS)[number];

/** Despesa do pátio ou retirada da gaveta. */
export type CashOutKind = "expense" | "withdrawal";
/** Tudo o que entra ou sai da gaveta por esta página sem ser de veículo: as duas saídas e a entrada avulsa. */
export type DrawerKind = CashOutKind | "supply";
export type CashOutStatus = "paid" | "pending" | "rejected" | "cancelled";
/** O que o servidor decidiu. `entryId` é a linha do movimento, quando o dinheiro saiu. */
export type CashOutAnswer = {
  readonly status: CashOutStatus;
  readonly entryId: string | null;
  /** Só no pedido que passou do limite: o limite do dia e quanto o pátio já tinha usado dele, somados no servidor. */
  readonly limit?: { readonly value: string; readonly used: string };
};

/** Pedido de saída de quem está na tela que não virou lançamento: espera o gestor ou foi recusado. */
export type MyCashOut = {
  readonly id: string;
  readonly yardId: string;
  readonly kind: CashOutKind;
  readonly amount: string;
  readonly destination: string;
  readonly description: string | null;
  readonly status: "pending" | "rejected";
  readonly requestedAt: string;
  readonly rejectReason: string | null;
};

export type PendingCashOut = {
  readonly id: string;
  readonly cashSessionId: string;
  readonly yardId: string;
  readonly kind: CashOutKind;
  readonly amount: string;
  readonly destination: string;
  readonly description: string | null;
  readonly responsibleName: string | null;
  readonly receiptId: string | null;
  readonly requestedAt: string;
  readonly requestedBy: string;
};
export type PendingCashOuts = { readonly total: number; readonly items: readonly PendingCashOut[] };

export type CashMovementKind = "settlement" | "reversal" | "other_in" | "other_out";

export type CashMovement = {
  readonly id: string;
  readonly kind: CashMovementKind;
  readonly at: string;
  readonly yardId: string;
  readonly method: CashMethod;
  /** Negativo é estorno ou outra saída. */
  readonly amount: string;
  /** null na outra saída em dinheiro sem descrição: a tela mostra só a hora e o valor. */
  readonly receivedBy: string | null;
  readonly inDrawer: boolean;
  readonly paidOn: string | null;
  /** Ficha e recibo só vêm quando o veículo ainda está num pátio que a pessoa alcança. */
  readonly processId: string | null;
  readonly receiptId: string | null;
  readonly vehicle: { readonly plate: string; readonly model: string | null } | null;
  /** Despesa ou retirada paga por esta página; null em qualquer outra linha. */
  readonly cashOut: {
    readonly requestId: string;
    readonly kind: CashOutKind;
    readonly destination: string;
    readonly registeredBy: string | null;
    readonly description?: string;
    readonly responsible?: string;
    readonly approvedBy?: string;
    readonly receiptId?: string;
    readonly reversed?: boolean;
  } | null;
  /** Esta linha é o estorno de uma despesa ou retirada. */
  readonly cashOutReversalOf?: YardCashOutName;
  /** Entrada avulsa (dinheiro que não vem de veículo) ou o estorno dela; null em qualquer outra linha. */
  readonly cashIn: CashInDetail | null;
};

export type CashInDetail = {
  readonly id: string;
  readonly reason: string;
  readonly broughtBy: string;
  readonly registeredBy: string;
  readonly reversed: boolean;
  /** Esta linha é o estorno, e não a entrada. */
  readonly reversal: boolean;
  /** Quem decide é o servidor: autor ou gestor, caixa aberto e lançamento não conferido com o banco. */
  readonly canReverse: boolean;
  readonly reverseUnavailableReason: string | null;
};

export type CashDayTotals = {
  /** Dia civil (AAAA-MM-DD) que o servidor somou: a tela só diz "hoje" quando ele é o dia de agora. */
  readonly day: string;
  readonly received: string;
  readonly byMethod: Readonly<Record<CashMethod, string>>;
  readonly byPerson?: readonly {
    readonly userId: string;
    readonly name: string;
    readonly received: string;
    readonly byMethod: Readonly<Record<CashMethod, string>>;
  }[];
};

export type CashDayReport = {
  readonly totals: CashDayTotals;
  /** Quantos lançamentos o filtro de agora tem, em todas as páginas. */
  readonly total: number;
  readonly items: readonly CashMovement[];
  /** Fora dos totais e da lista: nenhum deles tirou dinheiro da gaveta. */
  readonly myCashOuts?: readonly MyCashOut[];
};

export type CashToReview = { readonly count: number; readonly short: string; readonly over: string };

/** A marca da conferência (F4): o servidor devolve a etiqueta, o autor, a data e a nota do que foi apurado. */
export type CashReview = { readonly label: string; readonly by: string; readonly at: string; readonly note: string };

export type CashHistoryFilters = {
  readonly period: "30" | "7" | "custom";
  readonly from?: string;
  readonly to?: string;
  readonly personId?: string;
  readonly onlyToReview: boolean;
  readonly limit: number;
  readonly offset: number;
};

export type CashHistoryItem = {
  readonly id: string;
  readonly yardName: string;
  readonly accountName: string | null;
  readonly openedBy: string;
  readonly openedAt: string;
  readonly closedBy: string | null;
  readonly closedAt: string | null;
  readonly opening: string;
  readonly expected: string | null;
  readonly counted: string | null;
  readonly difference: string | null;
  readonly differenceJustification: string | null;
  /** Quem conferiu a diferença, quando e o que apurou; null enquanto ninguém marcou (F4). */
  readonly review: CashReview | null;
  readonly received: string;
  readonly otherInflow: string;
  readonly otherOutflow: string;
  readonly previousCounted: string | null;
};

export type CashHistory = {
  readonly total: number;
  readonly people: readonly { readonly id: string; readonly name: string }[];
  readonly toReview: CashToReview;
  readonly items: readonly CashHistoryItem[];
};

export type CashFilters = {
  readonly yardId?: string;
  readonly method?: CashMethod;
  readonly plate?: string;
  readonly limit: number;
  readonly offset: number;
};

/** Uma das leituras da tela: cada uma carrega, falha e envelhece sozinha. */
export type CashSource<T> = {
  readonly data: T | null;
  readonly failed: boolean;
  readonly forbidden: boolean;
  readonly updatedAt: string | null;
};
