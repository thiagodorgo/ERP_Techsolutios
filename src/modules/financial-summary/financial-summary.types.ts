import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type { AccountReach } from "../financial-entries/financial-entry.repository.js";
import type { FinancialTitleSourceType } from "../financial-titles/financial-title.types.js";

// Ω4-8 — Agregado financeiro do tenant computado NO BACKEND (o front NUNCA soma; resolve P-Ω4-2B-KPI-AGREGADO:
// os KPIs somavam só a página carregada). Read-only: varre TÍTULOS, LANÇAMENTOS, CONTAS e CHEQUES do tenant e
// devolve totais/contagens já somados. Money rules herdadas do Ω4-6: "aberto" = status ∉ {paid,cancelled};
// "vencido" = a regra da lista (`isTitleOverdue`: dia civil do vencimento já passado em São Paulo); "saldo de caixa" = Σ(abertura + Σin − Σout) das contas ATIVAS.

export type FinancialSummaryActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type FinancialSummaryInput = {
  readonly tenantId: string;
  readonly userId?: string;
  readonly now: Date;
  // B-SEG-FINANCEIRO-PATIO (§4.4-2) — recorte de pátio de título/lançamento/cheque. Ausente = organização inteira.
  readonly yardIds?: readonly string[];
  // Contas que a pessoa vê INTEIRAS (decide o caixa). Ausente = organização inteira (painel do grupo inalterado).
  readonly reach?: AccountReach;
};

// Um lado (receber/pagar): aberto = Σ(amount − paidAmount) de status ∉ {paid,cancelled}; vencido = subconjunto
// aberto com o dia do vencimento já passado em São Paulo (`isTitleOverdue`).
export type DirectionSummary = {
  readonly openAmount: number;
  readonly openCount: number;
  readonly overdueAmount: number;
  readonly overdueCount: number;
  readonly inDisputeCount: number;
};

// Cheques pendentes (registered+deposited — ainda não compensados/devolvidos/cancelados) por direção.
export type ChequeSummary = {
  readonly pendingReceivedCount: number;
  readonly pendingReceivedAmount: number;
  readonly pendingIssuedCount: number;
  readonly pendingIssuedAmount: number;
  // B-SAN3-12a (§4.7; fecha P-SAN3-20-RESUMO-CHEQUE-VINCULADO) — dos pendentes, os que têm título (`title_id`): a tela
  // rotula "dos quais R$ X já cobertos por cheque a compensar" sem alterar o razão.
  readonly linkedPendingCount: number;
  readonly linkedPendingAmount: number;
};

// Fluxo de caixa mensal (últimos N meses, ordem cronológica) — alimenta o gráfico do dashboard.
export type CashFlowPoint = {
  readonly competencia: string; // 'YYYY-MM'
  readonly inflow: number;
  readonly outflow: number;
};

// B-LEG-M13-08 (08a) — liquidado NA competência CORRENTE agrupado por MEIO DE PAGAMENTO e direção (D-MIG-M13-RECOMENDACAO
// decisão 2). Calculado NO BACKEND; o front nunca soma. `paymentMethod` é um dos seis tokens do allowlist
// (FINANCIAL_ENTRY_PAYMENT_METHODS) ou SETTLED_PAYMENT_METHOD_OTHER para tokens legados fora do allowlist. `net` = inflow − outflow.
export type PaymentMethodSettlement = {
  readonly paymentMethod: string;
  readonly inflow: number;
  readonly outflow: number;
  readonly net: number;
  readonly entryCount: number;
};

export type FleetTitleAmounts = {
  readonly monthAmount: number;
  readonly openAmount: number;
};

export type FleetSummary = FleetTitleAmounts & {
  readonly competencia: string;
  readonly bySource: readonly (FleetTitleAmounts & { readonly sourceType: FinancialTitleSourceType })[];
};

// Projeção mínima de um título recente (sem PII crua além de party_name já modelado; sem tenant_id).
export type RecentTitle = {
  readonly id: string;
  readonly direction: string;
  readonly partyName: string;
  readonly amount: number;
  readonly openAmount: number;
  readonly dueDate: Date;
  readonly status: string;
  readonly overdue: boolean;
};

export type FinancialSummary = {
  readonly receivable: DirectionSummary;
  readonly payable: DirectionSummary;
  readonly fleet: FleetSummary;
  // liquidado NA competência CORRENTE: Σ das entradas (in) e saídas (out) de caixa do mês (base occurred_at).
  readonly settledThisMonth: {
    readonly competencia: string;
    readonly inflow: number;
    readonly outflow: number;
  };
  readonly cash: {
    readonly totalBalance: number;
    readonly accountCount: number;
    readonly currency: string;
    // B-SEG-FINANCEIRO-PATIO (§4.4-2) — false quando alguma conta ficou de fora do caixa (a pessoa não a vê inteira). Só
    // existe nesse caso: o resumo de quem vê tudo, e o painel do grupo que o repassa, seguem com as chaves de sempre.
    readonly consolidated?: false;
  };
  readonly cheques: ChequeSummary;
  readonly cashFlow: readonly CashFlowPoint[];
  readonly recentTitles: readonly RecentTitle[];
  // B-LEG-M13-08 (08a) — SEMPRE os seis meios do allowlist (inclusive zerados), mais "Outro" quando houver token legado.
  readonly settledByPaymentMethod: readonly PaymentMethodSettlement[];
};

// Nº de meses do gráfico de fluxo de caixa e de títulos recentes.
export const CASH_FLOW_MONTHS = 6;
export const RECENT_TITLES_LIMIT = 6;
