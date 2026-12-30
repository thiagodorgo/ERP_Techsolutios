import type { FinancialTitle, FinancialTitleSourceType } from "../financial-titles/financial-title.types.js";

/** Estado desejado de um custo, sem depender do modelo da origem. */
export type FleetCost = {
  readonly sourceType: FinancialTitleSourceType;
  readonly sourceId: string;
  readonly active: boolean;
  readonly eligible: boolean;
  readonly legacy: boolean;
  readonly amount: number;
  readonly partyId?: string;
  readonly partyName: string;
  readonly incurredAt: Date;
  /** Usa o mês desta data quando a competência original estiver fechada e a obrigação for nova. */
  readonly postLateAt?: Date;
  readonly dueDate: Date;
  readonly description: string;
  readonly launchLegacy?: boolean;
  readonly recreateAfterReactivation?: boolean;
  readonly yardId?: string;
  /** B-FROTA-INTERLIGADA F3 — a conta nova nasce com o pátio de base que esta viatura tinha em `incurredAt`. */
  readonly vehicleId?: string;
  readonly preserveExisting?: {
    readonly amount: boolean;
    readonly dueDate: boolean;
    readonly party: boolean;
    readonly issueDate: boolean;
  };
};

export type FleetCostActor = { readonly tenantId: string; readonly userId: string };
export type FleetCostOutcome =
  | { readonly kind: "unchanged" | "not_required" }
  | { readonly kind: "created" | "updated" | "removed"; readonly title: FinancialTitle };
