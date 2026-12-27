import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export const COMMISSION_POLICY_STATUSES = ["draft", "active", "paused", "archived"] as const;
export const COMMISSION_BASIS_EVENT_STATUSES = [
  "received",
  "eligible",
  "ineligible",
  "pending_review",
  "superseded",
] as const;
export const COMMISSION_CALCULATION_STATUSES = [
  "pending",
  "calculated",
  "disputed",
  "approved",
  "rejected",
  "reversed",
] as const;
export const COMMISSION_STATEMENT_STATUSES = ["open", "closed", "approved", "exported", "settled"] as const;

export type CommissionPolicyStatus = (typeof COMMISSION_POLICY_STATUSES)[number];
export type CommissionBasisEventStatus = (typeof COMMISSION_BASIS_EVENT_STATUSES)[number];
export type CommissionCalculationStatus = (typeof COMMISSION_CALCULATION_STATUSES)[number];
export type CommissionStatementStatus = (typeof COMMISSION_STATEMENT_STATUSES)[number];
export type CommissionJsonRecord = Record<string, unknown>;

export type CommissionActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type CommissionPolicyRule = {
  readonly id: string;
  readonly tenantId: string;
  readonly policyId: string;
  readonly ruleType: string;
  readonly basisType: string;
  readonly rateType: string;
  readonly rateValue: number;
  readonly conditions: CommissionJsonRecord;
  readonly priority: number;
  readonly active: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type CommissionPolicy = {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly scope: string;
  readonly yardId?: string;
  readonly vertical: string;
  readonly status: CommissionPolicyStatus;
  readonly effectiveFrom: Date;
  readonly effectiveTo?: Date;
  readonly version: number;
  readonly createdBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly rules: readonly CommissionPolicyRule[];
};

export type CommissionBasisEvent = {
  readonly id: string;
  readonly tenantId: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly sourceEventName: string;
  readonly idempotencyKey: string;
  readonly payload: CommissionJsonRecord;
  readonly occurredAt: Date;
  readonly status: CommissionBasisEventStatus;
  readonly policyId?: string;
  readonly createdAt: Date;
};

export type CommissionCalculation = {
  readonly id: string;
  readonly tenantId: string;
  readonly basisEventId: string;
  readonly policyId: string;
  readonly eligibleUserId?: string;
  readonly payeeId?: string;
  readonly amount: number;
  // B-APP-ORG-2S (S2e) — os centavos exatos, em texto de dígitos, do `Decimal(20,6)` (commission-money.ts).
  readonly amountCents: string;
  readonly currency: string;
  readonly status: CommissionCalculationStatus;
  readonly calculationSnapshot: CommissionJsonRecord;
  readonly idempotencyKey: string;
  // Ω4C PR-10 (D-Ω4C-REM-MODEL) — marcador de liquidação. settledAt = a "bolinha" (definida → liquidada);
  // settlementRef = o group_id do crédito no extrato do profissional (deep-link "Ver no extrato"). SEM
  // dinheiro (o crédito vive só no extrato); status legado permanece ortogonal.
  readonly settledAt?: Date;
  readonly settlementRef?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  // Basis origin resolved for the drill-down from the linked CommissionBasisEvent
  // (source_type/source_id). Undefined when the basis event cannot be resolved.
  readonly sourceType?: string;
  readonly sourceId?: string;
};

export type CommissionStatement = {
  readonly id: string;
  readonly tenantId: string;
  readonly payeeId: string;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly status: CommissionStatementStatus;
  readonly totalAmount: number;
  readonly currency: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListCommissionsInput = {
  readonly tenantId: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListCommissionPoliciesInput = ListCommissionsInput & {
  readonly status?: CommissionPolicyStatus;
  readonly vertical?: string;
  readonly allowedYardIds?: readonly string[];
  readonly duplicatesOnly?: boolean;
  readonly incompleteOnly?: boolean;
};

export type ListCommissionBasisEventsInput = ListCommissionsInput & {
  readonly allowedPayeeIds?: readonly string[];
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly status?: CommissionBasisEventStatus;
};

export const COMMISSION_BUCKETS = ["to_receive", "forecast", "paid", "no_rule", "review"] as const;
export type CommissionBucket = (typeof COMMISSION_BUCKETS)[number];

export type ListCommissionCalculationsInput = ListCommissionsInput & {
  readonly allowedPayeeIds?: readonly string[];
  readonly status?: CommissionCalculationStatus;
  readonly payeeId?: string;
  readonly from?: Date;
  readonly to?: Date;
  readonly bucket?: CommissionBucket;
  readonly serviceCatalogId?: string;
  readonly month?: string;
};

export type CommissionOverviewMonthBucket = {
  readonly month: string;
  readonly calculatedCents: string;
  readonly paidCents: string;
};

export type CommissionOverviewServiceBucket = {
  readonly serviceCatalogId: string | null;
  readonly totalCents: string;
  readonly count: number;
};

export type CommissionOverviewTopPayee = {
  readonly payeeId: string;
  readonly totalCents: string;
  readonly toReceiveCents: string;
  readonly paidCents: string;
  readonly count: number;
};

export type CommissionOverviewInput = {
  readonly allowedPayeeIds?: readonly string[];
  readonly tenantId: string;
  readonly from?: Date;
  readonly to?: Date;
};

export type CommissionOverviewResult = {
  readonly toReceiveCents: string;
  readonly forecastCents: string;
  readonly paidInPeriodCents: string;
  readonly paidThisMonthCents: string;
  readonly noRuleCount: number;
  readonly reviewCount: number;
  readonly rejectedCount: number;
  readonly byMonth: readonly CommissionOverviewMonthBucket[];
  readonly byServiceType: readonly CommissionOverviewServiceBucket[];
  readonly topPayees: readonly CommissionOverviewTopPayee[];
  readonly changeCents: string;
  readonly changeDirection: "up" | "down" | "flat";
  readonly from?: Date;
  readonly to?: Date;
};

export type ListCommissionPayeesInput = ListCommissionsInput & {
  readonly allowedPayeeIds?: readonly string[];
  readonly from?: Date;
  readonly to?: Date;
  readonly bucket?: CommissionBucket;
  readonly serviceCatalogId?: string;
};

export type CommissionPayeeRow = {
  readonly payeeId: string;
  readonly toReceiveCents: string;
  readonly paidThisMonthCents: string;
  readonly paidInPeriodCents: string;
  readonly forecastCents: string;
  readonly count: number;
  readonly currentRate: CommissionPayeeRateRecord | null;
};

export type CommissionPayeeOverviewInput = {
  readonly tenantId: string;
  readonly payeeUserId: string;
  readonly months: 3 | 6 | 12;
  readonly isMine: boolean;
};

export type CommissionPayeeOverviewResult = {
  readonly payeeId: string;
  readonly toReceiveCents: string;
  readonly paidThisMonthCents: string;
  readonly forecastCents: string;
  readonly count: number;
  readonly currentRate: CommissionPayeeRateRecord | null;
  readonly isMine: boolean;
  readonly byMonth: readonly CommissionOverviewMonthBucket[];
  readonly byServiceType: readonly CommissionOverviewServiceBucket[];
  readonly recentCalculations: readonly CommissionCalculation[];
};

export type ListCommissionStatementsInput = ListCommissionsInput & {
  readonly allowedPayeeIds?: readonly string[];
  readonly status?: CommissionStatementStatus;
  readonly payeeId?: string;
};

export type SummarizeCalculationsByPayeeInput = {
  readonly allowedPayeeIds?: readonly string[];
  readonly tenantId: string;
  readonly payeeId?: string;
  readonly from?: Date;
  readonly to?: Date;
};

export type CommissionPayeeSummaryItem = {
  readonly payeeId: string;
  readonly total: number;
  // B-APP-ORG-2S (S2e) — os centavos exatos da soma do beneficiário, em texto (commission-money.ts).
  readonly totalCents: string;
  readonly count: number;
};

export type CommissionPayeeSummary = {
  readonly items: readonly CommissionPayeeSummaryItem[];
  readonly total: number;
  // B-APP-ORG-2S (S2e) — a soma exata de todos os beneficiários, arredondada uma vez, em texto.
  readonly totalCents: string;
};

export type CommissionSummaryResult = CommissionPayeeSummary & {
  readonly from?: Date;
  readonly to?: Date;
};

export type ListResult<T> = {
  readonly items: readonly T[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateCommissionPolicyRuleInput = {
  readonly tenantId: string;
  readonly policyId: string;
  readonly ruleType: string;
  readonly basisType: string;
  readonly rateType: string;
  readonly rateValue: number;
  readonly conditions: CommissionJsonRecord;
  readonly priority: number;
  readonly active: boolean;
};

export type CreateCommissionPolicyInput = {
  readonly tenantId: string;
  readonly name: string;
  readonly scope: string;
  readonly yardId?: string;
  readonly vertical: string;
  readonly status: CommissionPolicyStatus;
  readonly effectiveFrom: Date;
  readonly effectiveTo?: Date;
  readonly version: number;
  readonly createdBy?: string;
  readonly rules: readonly Omit<CreateCommissionPolicyRuleInput, "tenantId" | "policyId">[];
};

export type CreateCommissionBasisEventInput = {
  readonly tenantId: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly sourceEventName: string;
  readonly idempotencyKey: string;
  readonly payload: CommissionJsonRecord;
  readonly occurredAt: Date;
  readonly status: CommissionBasisEventStatus;
  readonly policyId?: string;
};

// Ω4C PR-10 (D-Ω4C-REM-SETTLE-RAIL) — liquidação em lote das linhas de remuneração já existentes. PR-10 NÃO
// computa/fabrica percentual (parada honesta D-Ω4C-REM-COMPUTE-DEFER): o valor de cada linha É
// `CommissionCalculation.amount` (NUNCA a tarifa de venda). O settle apenas CONFERE + CREDITA no extrato do
// profissional + marca o calculation como liquidado.
export type SettleCalculationsInput = {
  readonly calculationIds: readonly string[];
  readonly settlementDate: Date;
  readonly description?: string;
};

// Disposição por linha da liquidação. `settled` = crédito lançado + marcado; `already_settled` = idempotente
// (settled_at já definido, nada re-lançado); `skipped_zero` = amount ≤ 0 (não cria crédito vazio);
// `not_released` = situação diferente de `approved`; `blocked` = o gate de cancelamento não diz "elegível";
// `stale_base` = soma atual dos itens difere da base do retrato; `not_commission` = classe diferente de `commission`.
export const SETTLEMENT_OUTCOMES = [
  "settled",
  "already_settled",
  "skipped_zero",
  "not_released",
  "blocked",
  "stale_base",
  "not_commission",
] as const;
export type SettlementOutcome = (typeof SETTLEMENT_OUTCOMES)[number];

export type SettlementLineResult = {
  readonly calculationId: string;
  readonly outcome: SettlementOutcome;
  // group_id do lançamento de crédito no extrato (deep-link "Ver no extrato"); presente em settled/already_settled.
  readonly statementGroupId?: string;
  // operator_profile creditado (para o deep-link /fleet/statement/:operatorProfileId no front).
  readonly operatorProfileId?: string;
};

export type SettlementPayeeResult = {
  readonly payeeId: string;
  readonly netCents: string;
  readonly lines: readonly SettlementLineResult[];
};

export type SettleCalculationsResult = {
  readonly lines: readonly SettlementLineResult[];
  readonly settledCount: number;
  readonly settledTotal: number;
  readonly settledTotalCents?: string;
  readonly payees?: readonly SettlementPayeeResult[];
  readonly settlementDate: Date;
};

// D-Ω4C-REM-SETTLE-RAIL — seam de colaboradores (forward, sem ciclo: commissions → professional-statements /
// operator-profiles). Injetados via factory: nunca importados invertidamente pelos módulos-fonte.
export type CommissionStatementCreditInput = {
  readonly operatorProfileId: string;
  readonly sourceId: string; // = o calculationId (idempotência de origem do extrato)
  readonly amount: number; // já arredondado a Decimal(12,2) no seam
  readonly firstDueDate: Date;
  readonly description?: string;
};

// Posta o CRÉDITO no extrato (createForSource — entry_type/direction/source_type TIPADOS e FIXADOS; amount
// travado ao calc.amount; single-profissional; installmentTotal=1). Devolve o group_id do lançamento.
export type CommissionStatementCreditPoster = (
  actor: CommissionActorContext,
  input: CommissionStatementCreditInput,
) => Promise<{ readonly groupId: string }>;

// Resolve payee (User) → operator_profile (a folha). undefined → payee não é profissional de campo.
export type CommissionOperatorProfileByUserResolver = (
  tenantId: string,
  userId: string,
) => Promise<{ readonly operatorProfileId: string } | undefined>;

export type CommissionSettlementCollaborators = {
  readonly postStatementCredit: CommissionStatementCreditPoster;
  readonly resolveOperatorProfileByUser: CommissionOperatorProfileByUserResolver;
};

export type CommissionRateType = "percent" | "fixed";

export type CommissionPayeeRateRecord = {
  readonly ruleId: string;
  readonly policyId: string;
  readonly tenantId: string;
  readonly payeeUserId: string;
  readonly rateType: CommissionRateType;
  readonly rateValue: string;
  readonly rateValueCents?: string;
  readonly effectiveFrom: Date;
  readonly effectiveTo?: Date;
  readonly active: boolean;
  readonly reason?: string;
  readonly changedBy?: string;
  readonly selfChange: boolean;
  readonly createdAt: Date;
};

export type UpsertPayeeCommissionRateInput = {
  readonly tenantId: string;
  readonly payeeUserId: string;
  readonly actorUserId: string;
  readonly rateType: CommissionRateType;
  readonly rateValueText: string;
  readonly reason: string;
  readonly expectedRuleId: string | null;
  readonly selfChange: boolean;
};

export type UpsertPayeeCommissionRateResult = {
  readonly changed: boolean;
  readonly previousRule?: CommissionPayeeRateRecord;
  readonly currentRule: CommissionPayeeRateRecord;
};

export type CommissionReconcileCounts = {
  readonly created: number;
  readonly released: number;
  readonly recalculated: number;
  readonly skipped: number;
};

export type EnginePolicyInfo = {
  readonly id: string;
  readonly effectiveFrom: Date;
};

export type EngineWorkOrderCandidate = {
  readonly id: string;
  readonly code: string;
  readonly status: string;
  readonly completedAt: Date;
  readonly financialDecision: string | null;
};

export type EngineWorkOrderSnapshot = {
  readonly id: string;
  readonly code: string;
  readonly status: string;
  readonly assignedUserId: string | null;
  readonly serviceCatalogId: string | null;
  readonly completedAt: Date | null;
  readonly financialDecision: string | null;
};

export type EngineFinancialItemRow = {
  readonly totalAmountText: string;
  readonly currency: string;
};

export type EngineReleaseCandidate = {
  readonly calculationId: string;
  readonly workOrderId: string;
};

export type EngineRecalcCandidate = {
  readonly calculationId: string;
  readonly basisEventId: string;
  readonly policyId: string;
  readonly workOrderId: string;
  readonly eventIdempotencyKey: string;
  readonly status: CommissionCalculationStatus;
  readonly settledAt: Date | null;
  readonly snapshot: CommissionJsonRecord;
};

/**
 * B-COMISSAO-MOTOR (F3/F4, plano §3.4 / §3.6 / §3.7) — o que a volta da varredura lê antes de tocar qualquer OS:
 * as políticas do espaço reservado da organização (`scope = engine`), as OS candidatas a nascer, os cálculos
 * previstos (`calculated`) candidatos a liberar (passo 2) e os cálculos candidatos a conferir a base (passo 3).
 * Lido dentro do contexto da organização (`withTenantRls`), nunca pelo cliente sem contexto (M8).
 */
export type EngineReconcileScope = {
  readonly policies: readonly EnginePolicyInfo[];
  readonly candidates: readonly EngineWorkOrderCandidate[];
  readonly releaseCandidates: readonly EngineReleaseCandidate[];
  readonly recalcCandidates: readonly EngineRecalcCandidate[];
};

export interface CommissionUnit {
  ensureEnginePolicy(tenantId: string, actorUserId: string): Promise<void>;
  lockCommissionRate(tenantId: string): Promise<string>;
  lockCommissionPayee(tenantId: string, payeeUserId: string): Promise<boolean>;
  userExistsInTenant(tenantId: string, userId: string): Promise<boolean>;
  findCurrentPayeeRate(tenantId: string, payeeUserId: string): Promise<CommissionPayeeRateRecord | null>;
  replacePayeeRate(
    policyId: string,
    input: UpsertPayeeCommissionRateInput,
    previousRuleId: string | null,
    now: Date,
  ): Promise<CommissionPayeeRateRecord>;
  findEnginePolicies(tenantId: string): Promise<EnginePolicyInfo[]>;
  listEngineCandidatesForReconcile(tenantId: string, policyEffectiveFrom: Date): Promise<EngineWorkOrderCandidate[]>;
  readReconcileScope(tenantId: string): Promise<EngineReconcileScope>;
  lockAndReadWorkOrderForCommission(tenantId: string, workOrderId: string): Promise<EngineWorkOrderSnapshot | null>;
  hasLiveEngineBasisEvent(tenantId: string, workOrderId: string): Promise<boolean>;
  insertEngineBasisEventIfAbsent(input: {
    readonly tenantId: string;
    readonly policyId: string;
    readonly workOrderId: string;
    readonly sourceEventName: string;
    readonly idempotencyKey: string;
    readonly occurredAt: Date;
    readonly status: CommissionBasisEventStatus;
    readonly payload: CommissionJsonRecord;
  }): Promise<string | null>;
  updateEngineBasisEventOutcome(
    tenantId: string,
    eventId: string,
    status: CommissionBasisEventStatus,
    payload: CommissionJsonRecord,
  ): Promise<void>;
  listActiveWorkOrderFinancialItems(tenantId: string, workOrderId: string): Promise<EngineFinancialItemRow[]>;
  listEngineRulesForPolicy(tenantId: string, policyId: string): Promise<CommissionPolicyRule[]>;
  hasLivePrimaryCalculationForEvent(tenantId: string, basisEventId: string): Promise<boolean>;
  insertEnginePrimaryCalculationIfAbsent(input: {
    readonly tenantId: string;
    readonly basisEventId: string;
    readonly policyId: string;
    readonly payeeUserId: string;
    readonly amountDecimalText: string;
    readonly status: CommissionCalculationStatus;
    readonly calculationSnapshot: CommissionJsonRecord;
    readonly idempotencyKey: string;
  }): Promise<string | null>;
  findLatestWorkOrderApprovalStatus(
    tenantId: string,
    workOrderId: string,
  ): Promise<"pending_approval" | "approved" | "rejected" | null>;
  transitionCalculatedCommissionStatus(
    tenantId: string,
    calculationId: string,
    nextStatus: "approved" | "rejected",
  ): Promise<boolean>;
  lockAndReadEngineCalculationForRecalc(
    tenantId: string,
    calculationId: string,
  ): Promise<EngineRecalcCandidate | null>;
  markEngineBasisEventSuperseded(tenantId: string, basisEventId: string): Promise<boolean>;
  markEngineCalculationReversed(tenantId: string, calculationId: string): Promise<boolean>;
  findOperatorProfileIdByUser(tenantId: string, userId: string): Promise<string | undefined>;
  lockAndReadCalculationsByIds(tenantId: string, ids: readonly string[]): Promise<CommissionCalculation[]>;
  evaluateCalculationWorkOrderEligibility(
    tenantId: string,
    calculation: CommissionCalculation,
  ): Promise<"eligible" | "ineligible" | "pending_review">;
  postStatementCreditInUnit(
    actor: CommissionActorContext,
    input: CommissionStatementCreditInput,
  ): Promise<{ readonly groupId: string }>;
  markCommissionSettled(
    tenantId: string,
    calculationId: string,
    settledAt: Date,
    settlementRef: string,
  ): Promise<CommissionCalculation | undefined>;
}

export class CommissionError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "CommissionError";
  }
}
