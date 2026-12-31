import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type { FinancialTitleDirection } from "../financial-titles/financial-title.types.js";

// Ω4-4 — Lançamento de caixa (Caixa/Extrato) e LIQUIDAÇÃO de título. direction ∈ {in,out},
// payment_method ∈ {cash,pix,boleto,card,transfer,check}, currency = moeda da conta (BRL no v1) — todos
// validados na aplicação. competencia ('YYYY-MM') é DERIVADA de occurred_at no servidor (mesma
// deriveCompetencia do título). account_id é OBRIGATÓRIA e ATIVA. title_id só é preenchido pela
// liquidação. reversal_of aponta o lançamento original de um estorno (contra-lançamento). reconciled
// nasce false (Ω4-5). Delete LÓGICO via deleted_at.

export const FINANCIAL_ENTRY_DIRECTIONS = ["in", "out"] as const;
export const FINANCIAL_ENTRY_INPUT_PAYMENT_METHODS = ["cash", "pix", "boleto", "card", "transfer", "check"] as const;
export const FINANCIAL_ENTRY_PAYMENT_METHODS = [...FINANCIAL_ENTRY_INPUT_PAYMENT_METHODS, "counter_received"] as const;
export const FINANCIAL_ENTRY_CURRENCIES = ["BRL"] as const;

// Ω4-5 — divergence_type ∈ {value,date}: "conciliado com ressalva" (bate no extrato, mas VALOR ou DATA
// divergem) → só faz sentido com reconciled=true. Estreitado do guia original {value,date,missing,duplicate}:
// missing/duplicate são razões de NÃO-conciliação (estado reconciled=false), inalcançáveis num write-path que
// só grava divergence quando reconciled=true — a semântica ficaria contraditória (ver P-Ω4-5-DIVERGENCE).
export const FINANCIAL_ENTRY_DIVERGENCE_TYPES = ["value", "date"] as const;
export type FinancialEntryDivergenceType = (typeof FINANCIAL_ENTRY_DIVERGENCE_TYPES)[number];

export type FinancialEntryDirection = (typeof FINANCIAL_ENTRY_DIRECTIONS)[number];
export type FinancialEntryPaymentMethod = (typeof FINANCIAL_ENTRY_PAYMENT_METHODS)[number];

export type FinancialEntryActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
  readonly deniedPermissions?: readonly Permission[];
  readonly screenedDirections?: readonly FinancialTitleDirection[];
};

export type FinancialEntry = {
  readonly id: string;
  readonly tenantId: string;
  readonly accountId: string;
  readonly titleId?: string;
  readonly yardId?: string;
  readonly settlementBatchId?: string;
  readonly cashSessionId?: string;
  readonly cashOutRequestId?: string;
  readonly direction: string;
  readonly amount: number;
  readonly currency: string;
  readonly paymentMethod: string;
  readonly category?: string;
  readonly financialCategoryId?: string;
  readonly occurredAt: Date;
  readonly competencia: string;
  readonly description?: string;
  readonly reversalOf?: string;
  readonly reconciled: boolean;
  readonly divergenceType?: string;
  readonly reconciliationRef?: string;
  readonly reconciledAt?: Date;
  readonly reconciledBy?: string;
  readonly clientActionId?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly deletedAt?: Date;
};

// B-LEG-M04-03c (R6.3) — `details` ALLOWLISTADO da repetição VERDADEIRA (mesmo ator, mesma ação). Só
// a repetição verdadeira leva `details`; a colisão opaca de R6.4/R6.5 vai SEM `details`. `entry` é o
// MESMO corpo que o 201 devolveu (serializado por toFinancialEntryDto, §2.8: sem tenant_id, sem
// client_action_id, sem deleted_at). `reversed` = há estorno ativo desse lançamento (R6.7).
export type FinancialEntryReplayDetails = {
  readonly replayed: true;
  readonly reversed: boolean;
  readonly entry: Readonly<Record<string, unknown>>;
};

// title_id/reversal_of NÃO entram pelo create público (avulso). title_id vem só da liquidação
// (payTitle); reversal_of vem só do estorno (reverse). reconciled nasce false (Ω4-5).
/** B-J4 — o que a unidade do lote já travou, para não repetir por parte. */
export type LedgerReservation = { readonly cashSessionId?: string; readonly accountsReserved: true };

export type CreateFinancialEntryInput = {
  readonly tenantId: string;
  readonly accountId: string;
  readonly titleId?: string;
  readonly yardId?: string;
  readonly settlementBatchId?: string;
  readonly cashOutRequestId?: string;
  // B-J4 — reservas que a unidade do lote já fez (uma vez por lote). Uso interno: nenhuma rota preenche. Sem isto, a
  // escrita em dinheiro trava sozinha o caixa aberto do pátio e da conta; ninguém de fora escolhe o caixa.
  readonly reserved?: LedgerReservation;
  readonly direction: string;
  readonly amount: number;
  readonly currency: string;
  readonly paymentMethod: string;
  readonly category?: string;
  readonly financialCategoryId?: string;
  readonly occurredAt: Date;
  readonly competencia: string;
  readonly description?: string;
  readonly reversalOf?: string;
  readonly clientActionId?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly reserveAccount?: boolean;
  // B-GRV-FIN-DEADLOCK F2 — a porta DESFAZ um lançamento (estorno, devolução de cheque): a conta desativada é aceita só
  // com o motivo escrito. Ausente = dinheiro novo, e a conta desativada segue recusada. Nunca vai para a linha gravada.
  readonly undo?: { readonly reason: string | undefined };
};

// PATCH — editáveis: category/description. IMUTÁVEIS pós-create: amount/direction/account/occurred_at/
// competencia/currency (mexer em occurred_at moveria a competência e furaria o chokepoint do período).
export type UpdateFinancialEntryInput = {
  readonly tenantId: string;
  readonly financialEntryId: string;
  readonly category?: string;
  readonly description?: string;
  readonly updatedBy?: string;
};

// PATCH /reconcile — write-path da conciliação bancária (Ω4-5). O service SEMPRE resolve os 5 campos de
// estado (reconciled + os 4 metadados), inclusive null explícito no desconciliar (limpa divergence/ref/at/by).
// B-SAN3-12a (§4.6, R2-05) — CAS OBRIGATÓRIO por ESTADO LÓGICO: o repositório só grava se o par
// (`reconciled`, `reconciled_at`) da linha for o que o cliente LEU (`expected*`); senão 0 linhas → undefined.
export type ReconcileFinancialEntryInput = {
  readonly tenantId: string;
  readonly financialEntryId: string;
  readonly expectedReconciled: boolean;
  readonly expectedReconciledAt: Date | null;
  readonly reconciled: boolean;
  readonly divergenceType: string | null;
  readonly reconciliationRef: string | null;
  readonly reconciledAt: Date | null;
  readonly reconciledBy: string | null;
  readonly updatedBy?: string;
};

export type ListFinancialEntryInput = {
  readonly tenantId: string;
  readonly includeDeleted: boolean;
  readonly accountId?: string;
  // B-J4 — recorte de pátio do ator. Ausente = organização inteira (inclui o legado sem pátio); presente = só esses
  // pátios, e lista vazia não casa nada.
  readonly yardIds?: readonly string[];
  readonly direction?: string;
  readonly category?: string;
  // B-LEG-M13-08 (08a, R-1850.1) — filtro por MEIO DE PAGAMENTO do extrato, por igualdade, aplicado no servidor (o
  // bloco de meio clicável). Só leitura: não toca create/update/reconcile nem o agregado dos cards.
  readonly paymentMethod?: string;
  readonly reconciled?: boolean;
  readonly divergenceType?: string;
  readonly occurredFrom?: Date;
  readonly occurredTo?: Date;
  readonly limit: number;
  readonly offset: number;
};

// B-SAN3-12a (§4.5) — agregado do extrato no FUSO DO NEGÓCIO. `bucket`: null (none) | "YYYY-MM" (month = a coluna
// `competencia`) | "YYYY-MM-DD" (day = data civil de `occurred_at` em BUSINESS_TIMEZONE).
export const FINANCIAL_ENTRY_AGGREGATE_GROUPS = ["none", "month", "day"] as const;
export type FinancialEntryAggregateGroup = (typeof FINANCIAL_ENTRY_AGGREGATE_GROUPS)[number];

export type AggregateFinancialEntryInput = {
  readonly tenantId: string;
  readonly groupBy: FinancialEntryAggregateGroup;
  readonly accountId?: string;
  readonly direction?: string;
  readonly reconciled?: boolean;
  readonly divergenceType?: string;
  readonly yardIds?: readonly string[]; // B-J4 — mesmo recorte de ListFinancialEntryInput
  // Datas CIVIS do negócio (inclusivas), comparadas com a data civil de `occurred_at` em BUSINESS_TIMEZONE.
  readonly fromDate?: string;
  readonly toDate?: string;
};

export type FinancialEntryAggregateItem = {
  readonly bucket: string | null;
  readonly currency?: string;
  readonly count: number;
  readonly inflow: number;
  readonly outflow: number;
  readonly net: number;
};

export type FinancialEntryAggregate = {
  readonly groupBy: FinancialEntryAggregateGroup;
  readonly currency: string | null;
  readonly timezone: string;
  readonly items: readonly FinancialEntryAggregateItem[];
};

// B-SAN3-12a (§4.4) — a política de DESFAZER conciliação calculada PARA O ATOR (a tela só molda; o servidor decide).
export type ReconciliationPolicy = {
  readonly canUnreconcile: boolean;
  readonly delegatedToFinance: boolean;
};

/** `reversed`: há estorno ativo deste lançamento. Só a lista responde; não é campo do lançamento. */
export type ListedFinancialEntry = FinancialEntry & { readonly reversed?: boolean };

export type ListFinancialEntryResult = {
  readonly items: readonly ListedFinancialEntry[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

// Saldo COMPUTADO no backend (front nunca soma): opening_balance + Σ(in ativos) − Σ(out ativos).
export type FinancialAccountBalance = {
  readonly accountId: string;
  readonly currency: string;
  // B-J4 (EJ-1.4) — quem não vê todos os pátios da conta recebe null, nunca um número parcial com cara de saldo.
  readonly openingBalance: number | null;
  readonly in: number | null;
  readonly out: number | null;
  readonly balance: number | null;
  readonly consolidated: boolean;
};

// B-LEG-M04-04 F1 — extrato com SALDO CORRENTE por linha e totais do recorte (A2). `saldo_corrente_cents`
// de cada linha = opening_balance_cents + Σ(in) − Σ(out) sobre TODOS os lançamentos ATIVOS até a linha, na
// ordem occurred_at ASC, id ASC, ANTES de filtro/paginação. `ordering` (`asc` default | `desc`) inverte SÓ a
// exibição — o saldo de cada linha continua o acumulado cronológico.
export const FINANCIAL_STATEMENT_ORDERINGS = ["asc", "desc"] as const;
export type FinancialStatementOrdering = (typeof FINANCIAL_STATEMENT_ORDERINGS)[number];

export type FinancialStatementInput = {
  readonly print?: boolean;
  readonly tenantId: string;
  readonly accountId: string;
  // Datas CIVIS do negócio (YYYY-MM-DD, BUSINESS_TIMEZONE), inclusivas.
  readonly from?: string;
  readonly to?: string;
  readonly direction?: string;
  readonly reconciled?: boolean;
  readonly divergenceType?: string;
  readonly paymentMethod?: string;
  readonly category?: string;
  readonly yardIds?: readonly string[]; // B-J4 — mesmo recorte de ListFinancialEntryInput
  readonly limit: number;
  readonly offset: number;
  readonly ordering: FinancialStatementOrdering;
};

export type FinancialStatementAccount = {
  readonly id: string;
  readonly name: string;
  readonly currency: string;
  readonly isActive: boolean;
  readonly openingBalance: number;
};

export type FinancialStatementItem = {
  readonly entry: FinancialEntry;
  readonly saldoCorrenteCents: number;
};

export type FinancialStatementTotals = {
  readonly inflowCents: number;
  readonly outflowCents: number;
  readonly netCents: number;
  readonly count: number;
};

// Página bruta devolvida pelo reader (sem a resolução da conta nem o `closing` derivado da última linha
// exibida — ambos ficam no serviço). `accountBalanceCents` é o saldo COMPLETO da conta (E-4/G-2, campo
// SEPARADO); `boundaryBalanceCents` é o saldo imediatamente antes do limite inferior da janela (o `opening`
// inteiro no opening, sem `from`), usado pelo `closing` quando a página vem vazia.
export type FinancialStatementPage = {
  readonly revision?: string;
  readonly snapshotAccount?: import("./financial-entry.repository.js").FinancialAccountRef;
  readonly items: readonly FinancialStatementItem[];
  readonly totals: FinancialStatementTotals;
  readonly total: number;
  readonly accountBalanceCents: number;
  readonly boundaryBalanceCents: number;
};

// B-J4 (EJ-1.4) — `consolidated: false`: o ator vê só parte dos pátios da conta. As linhas são as dele; abertura, saldo
// por linha, totais e saldos da conta saem null.
export type FinancialStatementResult = {
  readonly snapshot?: string;
  readonly consolidated: boolean;
  readonly account: Omit<FinancialStatementAccount, "openingBalance"> & { readonly openingBalance: number | null };
  readonly openingBalanceCents: number | null;
  readonly items: readonly { readonly entry: FinancialEntry; readonly saldoCorrenteCents: number | null }[];
  readonly totals: FinancialStatementTotals | null;
  readonly closingBalanceCents: number | null;
  readonly accountBalanceCents: number | null;
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export class FinancialEntryError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
    // B-SAN3-12a — dados do próximo passo para a tela (nunca tenant_id, token, path ou binário — §B2.8). O envelope
    // comum (`core-saas/routes/http.ts`) não os carrega; o controller do módulo os anexa ao corpo do erro.
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "FinancialEntryError";
  }
}
