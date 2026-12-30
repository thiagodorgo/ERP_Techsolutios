import type { LegacyImportIssue } from "@prisma/client";

import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";

import type { LegacyImportIssueCode, LegacyImportIssueState } from "./legacy-import-issues.types.js";

export type LegacyImportIssueListFilters = {
  readonly batchId?: string;
  readonly issueCode?: LegacyImportIssueCode;
  readonly state?: LegacyImportIssueState;
  readonly origin?: "all" | "patios" | "usuarios" | "others";
  readonly situation?: "open" | "blocking" | "review" | "decided";
};

export type LegacyImportIssueScope = {
  readonly access: EffectiveUserAccessScope;
  readonly readableBranchIds: ReadonlySet<string>;
  readonly includeCompletion?: boolean;
  readonly userCompletionActor?: AuthenticatedActor;
};

export type LegacyImportIssueSummary = {
  readonly total: number;
  readonly byCode: readonly { readonly issueCode: string; readonly count: number }[];
  readonly unidentifiedVehicles: number;
  readonly lastLoad: { readonly batchId: string; readonly processes: number; readonly waiting: number; readonly excluded: number } | null;
};

export type ResolveLegacyImportIssueInput = {
  readonly permissionReview?: import("./legacy-user-reconciliation.js").LegacyUserPermissionReview;
  readonly state: Extract<LegacyImportIssueState, "resolved" | "accepted">;
  readonly resolutionNote: string;
  readonly actorUserId: string;
  /** `payouts:reconcile` do ator, lido das claims pelo serviço; quem decide é o repositório, dentro da transação. */
  readonly canReconcilePayouts: boolean;
};

export type LegacyImportYardCompletionAnswers = {
  readonly answers: Readonly<Record<string, unknown>>;
  readonly confirmSharedAccount?: boolean;
};

export type LegacyImportUserCompletionAnswers = {
  readonly name?: string;
  readonly email?: string;
  readonly legacyProfileKey?: string;
  readonly yardLegacyIds?: readonly string[];
};

export type LegacyImportYardCompletionResult =
  | { readonly kind: "completed"; readonly yardId: string }
  | { readonly kind: "already_decided"; readonly yardId: string | null };

export interface LegacyImportIssueRepository {
  completeUser?(
    actor: AuthenticatedActor,
    issueId: string,
    answers: LegacyImportUserCompletionAnswers,
    scope: LegacyImportIssueScope,
  ): Promise<string | null>;
  completeYard?(
    actor: AuthenticatedActor,
    issueId: string,
    input: LegacyImportYardCompletionAnswers,
    scope: LegacyImportIssueScope,
  ): Promise<LegacyImportYardCompletionResult>;
  list(tenantId: string, filters: LegacyImportIssueListFilters, scope?: LegacyImportIssueScope): Promise<readonly LegacyImportIssue[]>;
  listWithSummary(tenantId: string, filters: LegacyImportIssueListFilters, scope?: LegacyImportIssueScope): Promise<{ data: readonly LegacyImportIssue[]; summary: LegacyImportIssueSummary }>;
  summary(tenantId: string, filters: LegacyImportIssueListFilters, scope?: LegacyImportIssueScope): Promise<LegacyImportIssueSummary>;
  countOpenBlockingIssues(tenantId: string, batchId: string): Promise<number>;
  resolveIssue(
    tenantId: string,
    issueId: string,
    input: ResolveLegacyImportIssueInput,
    scope?: LegacyImportIssueScope,
  ): Promise<LegacyImportIssue>;
}

export class LegacyImportIssueRepositoryError extends Error {
  constructor(readonly reason:
    | "issue_not_found"
    | "issue_already_decided"
    | "permission_review_not_applicable"
    | "money_unexplained_cannot_be_accepted"
    | "payouts_reconcile_required"
    | "test_recipient_archive_proof_required"
    | "payout_profile_missing"
    | "payout_profile_yard_unresolved") {
    super(reason);
    this.name = "LegacyImportIssueRepositoryError";
  }
}

export function assertLegacyImportIssueDecision(
  issueCode: LegacyImportIssueCode,
  state: ResolveLegacyImportIssueInput["state"],
): void {
  if (issueCode === "MONEY_UNEXPLAINED" && state === "accepted") {
    throw new LegacyImportIssueRepositoryError("money_unexplained_cannot_be_accepted");
  }
}

// B-LEG-M05-05 F2a (EM-1130): decisão financeira que depende do perfil de repasse do pátio.
export const PAYOUT_PROFILE_GATED_ISSUE_CODES: readonly LegacyImportIssueCode[] = ["M05_E07"];
export const PAYOUT_PERMISSION_GATED_ISSUE_CODES: readonly LegacyImportIssueCode[] = [
  "M05_E01", "M05_E02", "M05_E03", "M05_E05", "M05_E06",
];

export async function assertLegacyImportIssuePayoutGate(
  issueCode: LegacyImportIssueCode,
  canReconcilePayouts: boolean,
  hasValidActiveProfile: () => Promise<boolean>,
): Promise<void> {
  const requiresProfile = PAYOUT_PROFILE_GATED_ISSUE_CODES.includes(issueCode);
  if (!requiresProfile && !PAYOUT_PERMISSION_GATED_ISSUE_CODES.includes(issueCode)) return;
  if (!canReconcilePayouts) throw new LegacyImportIssueRepositoryError("payouts_reconcile_required");
  if (requiresProfile && !(await hasValidActiveProfile())) throw new LegacyImportIssueRepositoryError("payout_profile_missing");
}
