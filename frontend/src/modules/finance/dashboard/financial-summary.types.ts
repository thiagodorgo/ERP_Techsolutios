// Ω4-8b — espelho do DTO do backend GET /financial-summary (agregados já SOMADOS no servidor; o front nunca
// soma). source distingue api/mock/fallback (D-007: nunca fabricar número).

export type DirectionSummary = {
  readonly openAmount: number;
  readonly openCount: number;
  readonly overdueAmount: number;
  readonly overdueCount: number;
  readonly inDisputeCount: number;
};

export type CashFlowPoint = {
  readonly competencia: string;
  readonly inflow: number;
  readonly outflow: number;
};

// B-LEG-M13-08 (08a) — liquidado por MEIO DE PAGAMENTO (competência corrente), já somado no servidor. `paymentMethod` é um
// dos meios reconhecidos pelo financeiro ou SETTLED_PAYMENT_METHOD_OTHER ("Outro", dado legado). `net` = inflow − outflow.
export type PaymentMethodSettlement = {
  readonly paymentMethod: string;
  readonly inflow: number;
  readonly outflow: number;
  readonly net: number;
  readonly entryCount: number;
};

// Espelha o rótulo técnico do backend para o bucket de meios fora do allowlist. A UI o mostra como "Outro" e NÃO o torna
// clicável (P-R1850-1 parada). Mantido igual ao backend (`src/modules/financial-summary`).
export const SETTLED_PAYMENT_METHOD_OTHER = "other";

export type RecentTitle = {
  readonly id: string;
  readonly direction: string;
  readonly partyName: string;
  readonly amount: number;
  readonly openAmount: number;
  readonly dueDate: string;
  readonly status: string;
  readonly overdue: boolean;
};

export type FinancialSummary = {
  readonly receivable: DirectionSummary;
  readonly payable: DirectionSummary;
  readonly settledThisMonth: { readonly competencia: string; readonly inflow: number; readonly outflow: number };
  /** `partial`: o servidor deixou contas de fora porque o perfil não alcança o saldo inteiro delas. */
  readonly cash: { readonly totalBalance: number; readonly accountCount: number; readonly currency: string; readonly partial?: boolean };
  readonly cheques: {
    readonly pendingReceivedCount: number;
    readonly pendingReceivedAmount: number;
    readonly pendingIssuedCount: number;
    readonly pendingIssuedAmount: number;
    // B-SAN3-12a (§4.7) — pendentes COM título vinculado (o rótulo "já cobertos por cheque a compensar", B-SAN3-12b).
    readonly linkedPendingCount: number;
    readonly linkedPendingAmount: number;
  };
  readonly cashFlow: readonly CashFlowPoint[];
  readonly recentTitles: readonly RecentTitle[];
  /** Contas nascidas na Frota, somadas no servidor. OPCIONAL (fail-closed): sem o bloco, o cartão não aparece. */
  readonly fleet?: { readonly competencia: string; readonly monthAmount: number; readonly openAmount: number };
  // B-LEG-M13-08 (08a) — OPCIONAL (E4-A fail-closed): backend antigo/fallback que não traz o campo degrada SÓ o bloco de
  // meio ("indisponível"), sem derrubar o resumo. Presente, traz os seis meios + "Outro" quando houver.
  readonly settledByPaymentMethod?: readonly PaymentMethodSettlement[];
};

export type FinancialSummarySource = "api" | "mock" | "fallback";

export type FinancialSummaryData = FinancialSummary & {
  readonly source: FinancialSummarySource;
  readonly fallbackReason?: string;
};

export type FinancialSummaryApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

const EMPTY_DIRECTION: DirectionSummary = { openAmount: 0, openCount: 0, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 };

// Agregado ZERADO honesto (mock/erro): tudo em zero, sem inventar linha (D-007).
export function emptyFinancialSummary(): FinancialSummary {
  return {
    receivable: { ...EMPTY_DIRECTION },
    payable: { ...EMPTY_DIRECTION },
    settledThisMonth: { competencia: "", inflow: 0, outflow: 0 },
    cash: { totalBalance: 0, accountCount: 0, currency: "BRL" },
    cheques: { pendingReceivedCount: 0, pendingReceivedAmount: 0, pendingIssuedCount: 0, pendingIssuedAmount: 0, linkedPendingCount: 0, linkedPendingAmount: 0 },
    cashFlow: [],
    recentTitles: [],
  };
}
