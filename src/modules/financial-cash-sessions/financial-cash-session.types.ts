import type { FinancialEntryActorContext } from "../financial-entries/financial-entry.types.js";

export type CashInMovement = {
  readonly id: string;
  readonly reason: string;
  readonly broughtBy: string;
  readonly requestedBy: string;
  readonly reversed: boolean;
  readonly reversal: boolean;
  readonly open: boolean;
  readonly reconciled: boolean;
};

export type CashInDisplay = {
  readonly id: string;
  readonly reason: string;
  readonly broughtBy: string;
  readonly registeredBy: string;
  readonly reversed: boolean;
  readonly reversal: boolean;
  readonly canReverse: boolean;
  readonly reverseUnavailableReason?: string;
};

type CashRequestDisplay = CashOutDisplay & { readonly cashIn?: CashInMovement };

export type CashOutDisplay = {
  readonly cashOutRequestId?: string;
  readonly cashOutKind?: string;
  readonly destination?: string;
  readonly requestedBy?: string;
  readonly cashOutReceiptId?: string;
  readonly cashOutDescription?: string;
  readonly cashOutResponsible?: string;
  readonly cashOutApprovedBy?: string;
  readonly cashOutReversed?: boolean;
  /** Esta linha é o estorno de uma despesa ou retirada do mesmo caixa. */
  readonly cashOutReversalOf?: CashOutReversalOf;
};

export type CashOutReversalOf = { readonly kind: string; readonly destination: string; readonly description: string | null };

/** Pedido de saída da própria pessoa que não virou lançamento: espera o gestor ou foi recusado. */
export type OwnCashOutRequest = {
  readonly id: string;
  readonly yardId: string;
  readonly kind: string;
  readonly amountCents: bigint;
  readonly destination: string;
  readonly description: string | null;
  readonly status: "pending" | "rejected";
  readonly requestedAt: Date;
  readonly rejectReason: string | null;
};

/** B-PAGINA-DO-CAIXA F1 — um movimento do dia (quitação, estorno, outra entrada ou outra saída em dinheiro). */
export type YardCashMovementKind = "settlement" | "reversal" | "other_in" | "other_out";

export type YardCashMovementRow = CashRequestDisplay & {
  readonly id: string;
  readonly at: Date;
  readonly yardId: string;
  readonly method: string;
  /** Negativo é estorno/outra saída. */
  readonly amountCents: bigint;
  readonly createdBy: string;
  readonly kind: YardCashMovementKind;
  /** true = afeta a gaveta (dinheiro). */
  readonly inDrawer: boolean;
  /** Data do pagamento (Pix de data passada) — só na quitação. */
  readonly paidOn: Date | null;
  readonly processId: string | null;
  readonly receiptId: string | null;
  /** Pátio ATUAL do processo — decide se a placa/recibo podem sair. */
  readonly processYardId: string | null;
  readonly plate: string | null;
  readonly model: string | null;
};

export type YardCashMovementPage = {
  readonly rows: readonly YardCashMovementRow[];
  /** Linhas do filtro (sem a página). */
  readonly total: number;
};

export type CashDifferenceReview = {
  readonly by: string;
  readonly at: Date;
  readonly note: string;
};

/** B-PAGINA-DO-CAIXA F1 — caixa fechado do histórico. */
export type ClosedCashSessionRow = {
  readonly id: string;
  readonly yardId: string;
  readonly yardName: string;
  readonly accountName: string | null;
  readonly openingCents: bigint;
  readonly expectedCents: bigint | null;
  readonly countedCents: bigint | null;
  readonly differenceCents: bigint | null;
  readonly differenceJustification: string | null;
  readonly openedBy: string;
  readonly openedAt: Date;
  readonly closedBy: string | null;
  readonly closedAt: Date | null;
  readonly previousCountedCents: bigint | null;
  readonly review: CashDifferenceReview | null;
};

export type ClosedCashSessionPage = {
  readonly rows: readonly ClosedCashSessionRow[];
  readonly total: number;
};

export type CashHistoryPerson = { readonly id: string; readonly name: string };

export type CashToReviewTotals = { readonly count: number; readonly shortCents: bigint; readonly overCents: bigint };

export type FinancialCashSessionActor = FinancialEntryActorContext;

export type FinancialCashSession = {
  readonly id: string;
  readonly tenantId: string;
  readonly yardId: string;
  readonly accountId: string;
  readonly status: "open" | "closed";
  readonly openingAmountCents: bigint;
  readonly expectedAmountCents?: bigint;
  readonly countedAmountCents?: bigint;
  readonly differenceAmountCents?: bigint;
  readonly differenceJustification?: string;
  readonly openedBy: string;
  readonly openedAt: Date;
  readonly closedBy?: string;
  readonly closedAt?: Date;
};

/** B-FECHA-BALCAO-CAIXA C1a — linha de leitura do quadro do balcão (um pátio por linha). */
export type CounterBoardRow = {
  readonly yardId: string;
  readonly yardName: string;
  readonly accountName: string | null;
  readonly accountIsActive: boolean | null;
  /** false = pátio desativado (fica no quadro só enquanto tem caixa a fechar). */
  readonly yardActive: boolean;
  readonly openSessionId: string | null;
  readonly openSessionOpenedAt: Date | null;
  readonly openSessionOpenedBy: string | null;
  readonly openSessionOpeningCents: bigint | null;
  /** Caixa fechado logo antes deste dia: contado, quando e por quem (o "fechamento anterior"). */
  readonly previousCountedCents: bigint | null;
  readonly previousClosedAt: Date | null;
  readonly previousClosedBy: string | null;
  /** Caixas ainda ABERTOS em conta que não é a do pátio agora (conta trocada/paralela). */
  readonly otherOpenSessions: readonly OtherOpenSessionRow[];
};

/** B-PAGINA-DO-CAIXA F1 — caixa aberto em conta que deixou de ser (ou não é) a do pátio. */
export type OtherOpenSessionRow = {
  readonly id: string;
  readonly openedAt: Date;
  readonly openedBy: string | null;
  readonly accountName: string | null;
};

/** B-FECHA-BALCAO-CAIXA C1a — somas de um caixa, em centavos. "Outras" é o que não vem de quitação do pátio. */
export type CashSessionFlows = {
  readonly inflowCents: bigint;
  readonly outflowCents: bigint;
  readonly otherInflowCents: bigint;
  readonly otherOutflowCents: bigint;
  readonly receiptTotal: number;
};

/** B-FECHA-BALCAO-CAIXA C1a — linha de recibo do detalhe do caixa do balcão. */
export type CounterReceiptRow = CashRequestDisplay & {
  readonly id: string;
  readonly amountCents: bigint;
  readonly occurredAt: Date;
  readonly createdBy: string;
  readonly origin: "settlement" | "other" | "other_out";
};

