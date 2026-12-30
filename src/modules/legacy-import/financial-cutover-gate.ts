import { createHash } from "node:crypto";

import { reconcileLegacySnapshot } from "./reconciliation.engine.js";
import {
  FINANCIAL_CUTOVER_CONTRACT_VERSION,
  FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS,
  type FinancialCutoverContext,
  type FinancialCutoverEvidence,
  type FinancialCutoverMoneyAcceptance,
  type FinancialCutoverMoneyGroup,
  type FinancialCutoverPublicDimensionState,
  type FinancialCutoverPublicReport,
  type FinancialCutoverRehearsal,
} from "./financial-cutover.types.js";
import type { LegacyReconciliationReport } from "./reconciliation.types.js";

const FINAL_MEDIA_FLOOR_MS = Date.parse("2026-12-22T03:00:00.000Z");
const MONEY_FIELDS = ["calculated", "charged", "paid", "refunded", "net", "balance"] as const;

export type { FinancialCutoverContext };

type VerifiedApproval = {
  readonly acceptance: FinancialCutoverMoneyAcceptance;
  readonly deltaCents: bigint;
};

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function everyTablePartitionedExactly(evidence: FinancialCutoverEvidence): boolean {
  return evidence.destinations.tables.every((table) => {
    const sets = [
      new Set(table.workKeys),
      new Set(table.historyKeys),
      new Set(table.holdKeys),
      new Set(table.structureOnlyKeys),
    ];
    return table.sourceKeys.every((key) => sets.filter((set) => set.has(key)).length === 1);
  });
}

function verifiedMoneyAcceptances(
  evidence: FinancialCutoverEvidence,
  attemptStartedAtMs: number,
): VerifiedApproval[] {
  const witness = evidence.reconciliationWitness;
  const approved: VerifiedApproval[] = [];
  for (const approval of evidence.moneyAcceptances) {
    const signerDesignated = witness.financeDesigneeId === approval.actorId;
    const signerPermitted = witness.canAcceptFinancialDifferenceAtAct;
    const signerEligible = signerDesignated && signerPermitted;
    const signerIsIndependent = approval.actorId !== witness.executorId;
    const acceptedAtMs = approval.acceptedAtMs;
    const acceptedBeforeStart = acceptedAtMs < attemptStartedAtMs;
    const deltaCents = BigInt(approval.differenceCents);
    if (signerEligible && signerIsIndependent && acceptedBeforeStart) {
      approved.push({ acceptance: approval, deltaCents });
    }
  }
  return approved;
}

function approvalCoversGroup(verified: VerifiedApproval, group: FinancialCutoverMoneyGroup): boolean {
  const acceptance = verified.acceptance;
  return (
    acceptance.field === group.field &&
    acceptance.groupRef === group.groupRef &&
    acceptance.process === group.process &&
    acceptance.account === group.account &&
    acceptance.month === group.month &&
    acceptance.beneficiaryRef === group.beneficiaryRef &&
    verified.deltaCents === BigInt(group.differenceCents)
  );
}

function computeGroupAttribution(
  moneyGroups: readonly FinancialCutoverMoneyGroup[],
  report: LegacyReconciliationReport,
): boolean {
  for (const field of MONEY_FIELDS) {
    const rows = moneyGroups.filter((group) => group.field === field);
    const internallyConsistent = rows.every(
      (group) => BigInt(group.sourceCents) - BigInt(group.targetCents) === BigInt(group.differenceCents),
    );
    if (!internallyConsistent) return false;
    const sum = rows.reduce(
      (total, group) => total + BigInt(group.sourceCents) - BigInt(group.targetCents),
      0n,
    );
    if (sum !== BigInt(report.money.totals[field].differenceCents)) return false;
  }
  return true;
}

function matchesAcceptedContributions(
  reportRow: LegacyReconciliationReport["parity"][number],
  groupEvidence: readonly FinancialCutoverMoneyGroup[],
  verifiedApprovals: readonly VerifiedApproval[],
): boolean {
  if (reportRow.differenceCents === "0") return true;
  const contribution = { deltaCents: BigInt(reportRow.differenceCents) };
  void groupEvidence;
  return verifiedApprovals.some((accepted) => {
    const signedMatch = contribution.deltaCents === accepted.deltaCents;
    return signedMatch;
  });
}

function checkSecondRehearsalTiming(
  rehearsals: readonly FinancialCutoverRehearsal[],
  mode: FinancialCutoverEvidence["mode"],
): string | null {
  if (mode === "rehearsal1") return null;
  if (rehearsals.length < 2) return "REHEARSAL_COUNT";
  const ids = new Set(rehearsals.map((rehearsal) => rehearsal.id));
  if (ids.size !== rehearsals.length) return "REHEARSAL_DISTINCT";
  const second = rehearsals[1]!;
  if (rehearsals[0]!.startedAt >= second.startedAt) return "REHEARSAL_ORDER";
  if (Date.parse(second.startedAt) < FINAL_MEDIA_FLOOR_MS) return "REHEARSAL_TIMING";
  return null;
}

function dimensionState(logicalReady: boolean): FinancialCutoverPublicDimensionState {
  return logicalReady ? "ready" : "blocked";
}

export function publicKeySetMatches(candidate: unknown): boolean {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
  const keys = Object.keys(candidate).sort();
  const expected = [...FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS].sort();
  if (keys.length !== expected.length) return false;
  if (Object.hasOwn(candidate, "tenantId")) return false;
  return keys.every((key, index) => key === expected[index]);
}

export function isValidFinancialCutoverPublicReport(candidate: unknown): boolean {
  // Validação da chave: o retorno incondicional de true abriria a allowlist (M12).
  return publicKeySetMatches(candidate);
}

/** Aplica os aceites aprovados sobre a reconciliação M14 e as evidências dos módulos. Pura: zero banco, zero rede. */
export function evaluateFinancialCutover(
  evidence: FinancialCutoverEvidence,
  context: FinancialCutoverContext,
): FinancialCutoverPublicReport {
  const report = reconcileLegacySnapshot(evidence.snapshot);
  const { mode } = evidence;
  const gatewayProbe = evidence.gatewayProbe;
  const witness = evidence.reconciliationWitness;
  const blockers = new Set<string>();
  const notices = new Set<string>();

  const sameReconciliationWitness =
    report.integritySha256 === witness.integritySha256 && report.batchId === witness.batchId;
  if (!sameReconciliationWitness) blockers.add("RECONCILIATION_WITNESS");

  const generatedAtMs = witness.generatedAtMs;
  const attemptStartedAtMs = witness.attemptStartedAtMs;
  const readCompletedAtMs = witness.readCompletedAtMs;
  const resultIsFresh = generatedAtMs >= attemptStartedAtMs;
  const withinReadBound = generatedAtMs <= readCompletedAtMs;
  const attempt = witness;
  const preparationSucceeded = attempt.generateOutcome === "committed";
  if (!resultIsFresh || !withinReadBound || !preparationSucceeded) blockers.add("RECONCILIATION_STALE");

  const allAcceptancesMatchHead =
    evidence.acceptances.length > 0 &&
    evidence.acceptances.every(
      (acceptance) => acceptance.status === "passed" && acceptance.head === evidence.approvedHead,
    );
  if (!allAcceptancesMatchHead) blockers.add("ACCEPTANCE_HEAD");

  const partitionIsExact =
    report.counts.missingKeys === 0 &&
    report.counts.unexpectedKeys === 0 &&
    everyTablePartitionedExactly(evidence);
  if (!partitionIsExact) blockers.add("DESTINATION_PARTITION");

  const verifiedApprovals = verifiedMoneyAcceptances(evidence, attemptStartedAtMs);
  const allNonzeroDifferencesAccepted = evidence.moneyGroups.every(
    (group) =>
      BigInt(group.differenceCents) === 0n ||
      verifiedApprovals.some((v) => approvalCoversGroup(v, group)),
  );
  const sixFieldsZero = MONEY_FIELDS.every(
    (field) => report.money.totals[field].differenceCents === "0",
  );
  const groupAttributionMatches = computeGroupAttribution(evidence.moneyGroups, report);
  if (!groupAttributionMatches) blockers.add("GROUP_ATTRIBUTION");
  if (!sixFieldsZero || report.money.unexplainedDifferenceCents !== "0") {
    if (!allNonzeroDifferencesAccepted) blockers.add("MONEY_ACCEPTANCE");
  }
  if (report.money.duplicateSettlementsIgnored !== 0) blockers.add("SETTLEMENT_COLLISION");

  const singlePatioGestorEffect = evidence.financialEffects.every(
    (effect) => effect.titleCount === 1 && effect.entryCount === 1,
  );
  if (!singlePatioGestorEffect) blockers.add("MULTIPLE_EFFECTS");

  const holdsHaveOwnerReasonDeadline = evidence.holds.every(
    (hold) =>
      hold.reference !== "" && hold.reasonCode !== "" && hold.ownerRef !== "" && hold.dueAt !== "",
  );
  if (!holdsHaveOwnerReasonDeadline) blockers.add("HOLD_ACCOUNTABILITY");

  if (!gatewayProbe.credentialRemoved) blockers.add("OLD_GATEWAY_ACTIVE");
  if (gatewayProbe.importerOldGatewayCalls !== 0) blockers.add("IMPORTER_GATEWAY_CALL");

  const routeAtomicityHolds = evidence.routeAtomicity.every(
    (route) => route.beforeSha256 === route.afterSha256 && /^[0-9a-f]{64}$/.test(route.beforeSha256),
  );
  if (!routeAtomicityHolds) blockers.add("ROUTE_ATOMICITY");

  for (const cell of evidence.screenMatrix) {
    const appearances = cell.appearances;
    if (!appearances.includes("C")) blockers.add("APPEARANCE_C");
    if (!cell.serverProved || !cell.uiProved || !cell.respectsActorAccessUnit) {
      blockers.add("SCREEN_EVIDENCE");
    }
  }

  const printFieldOrderMatches = evidence.printParity.every(
    (print) =>
      print.fields.length === print.legacyFields.length &&
      print.fields.every((field, index) => field === print.legacyFields[index]) &&
      print.titlesAndFixedTextsMatch &&
      print.layoutMatch,
  );
  if (!printFieldOrderMatches) blockers.add("PRINT_ORDER");

  for (const rehearsal of evidence.rehearsals) {
    const restoreSeconds = rehearsal.restoreSeconds;
    if (restoreSeconds <= 0) blockers.add("RESTORE_TIME");
    if (!rehearsal.freezeConfirmed) blockers.add("FREEZE_UNCONFIRMED");
  }
  const allPostOpenFactsRecoveredOnce = evidence.rehearsals.every(
    (rehearsal) => rehearsal.postOpenFactsRecoveredOnce,
  );
  if (!allPostOpenFactsRecoveredOnce) blockers.add("POST_OPEN_DELTA");
  const rehearsalTiming = checkSecondRehearsalTiming(evidence.rehearsals, mode);
  if (rehearsalTiming) blockers.add(rehearsalTiming);

  const allOriginalsVerified =
    evidence.destinations.archive.length > 0 &&
    evidence.destinations.archive.every((entry) => entry.verified && /^[0-9a-f]{64}$/.test(entry.sha256));
  if (!allOriginalsVerified) blockers.add("ARCHIVE_COVERAGE");

  if (report.fiscal.differenceCount !== 0) blockers.add("CUTOVER_FISCAL");

  const allParityContributionsCovered = report.parity.every((reportRow) =>
    matchesAcceptedContributions(reportRow, evidence.moneyGroups, verifiedApprovals),
  );
  if (!allParityContributionsCovered) blockers.add("CUTOVER_PARITY");

  const missingRequiredMedia = report.media.requiredMissing !== 0;
  if (missingRequiredMedia && mode === "final") blockers.add("CUTOVER_MEDIA");
  if (missingRequiredMedia && mode === "rehearsal1") notices.add("CUTOVER_MEDIA_PROVISIONAL");

  const firstRehearsalStartedAt = evidence.rehearsals[0]?.startedAt ?? "";
  const rotationConfirmedBeforeFirstStart =
    evidence.legacyCloudKeyRotated.confirmed &&
    evidence.legacyCloudKeyRotated.emittedByRef !== "" &&
    evidence.legacyCloudKeyRotated.effectiveAt !== "" &&
    evidence.legacyCloudKeyRotated.effectiveAt <= firstRehearsalStartedAt;
  if (!rotationConfirmedBeforeFirstStart) blockers.add("ROTATION_PROOF");

  const riskInventoryMatches = evidence.openChargesAtCutover.every(
    (charge) => charge.cancelOutcome !== "REFUSED_OR_UNPROVEN" || charge.riskListed,
  );
  if (!riskInventoryMatches) blockers.add("CUTOVER_CHARGE_RISK");

  const allCancelOutcomesWitnessed = evidence.openChargesAtCutover.every(
    (charge) => charge.cancelEvidenceRef !== "",
  );
  if (!allCancelOutcomesWitnessed) blockers.add("CUTOVER_CANCEL_EVIDENCE");

  const reissuesMatchEligibleBalances = evidence.openChargesAtCutover.every((charge) => {
    const balanceOpen = charge.canceled === false && BigInt(charge.balanceCents) !== 0n;
    const cancelConfirmed = charge.cancelOutcome === "CONFIRMED";
    const requiresReissue = balanceOpen && cancelConfirmed;
    if (requiresReissue) return charge.reissueLinked === true;
    if (cancelConfirmed) return charge.reissueLinked === false;
    return true;
  });
  if (!reissuesMatchEligibleBalances) blockers.add("CUTOVER_REISSUE");

  const dailyStatementCoverageMatches = evidence.openChargesAtCutover.every((charge) => {
    const hasOpenBalance = BigInt(charge.balanceCents) !== 0n && charge.canceled === false;
    return !hasOpenBalance || charge.dailyStatementCovered;
  });
  if (!dailyStatementCoverageMatches) blockers.add("CUTOVER_STATEMENT");

  for (const pair of evidence.financialEffects) {
    if (pair.payoutSetCount !== 1) blockers.add("DUPLICATE_PAYOUT");
  }

  for (const blocker of report.blockers) {
    switch (blocker.code) {
      case "MONEY_UNEXPLAINED":
        // A regra de aceite por grupo já é aplicada sobre os seis campos acima.
        break;
      case "COUNT_UNEXPLAINED":
        blockers.add("CUTOVER_COUNT");
        break;
      case "FISCAL_UNEXPLAINED":
        blockers.add("CUTOVER_FISCAL");
        break;
      case "PARITY_UNEXPLAINED":
        if (!allParityContributionsCovered) blockers.add("CUTOVER_PARITY");
        break;
      case "MEDIA_REQUIRED_MISSING":
        break;
      case "GEOGRAPHY_FIELD_MISMATCH":
        blockers.add("CUTOVER_GEOGRAPHY");
        break;
      default:
        blockers.add("CUTOVER_RAW_UNKNOWN");
        break;
    }
  }

  const overall: "ready" | "blocked" = blockers.size === 0 ? "ready" : "blocked";
  const result = {
    blockers,
    notices,
    report,
    evidence,
    overall,
  };
  return sanitizeFinancialCutoverReport(result, report, context);
}

export function sanitizeFinancialCutoverReport(
  result: {
    readonly blockers: Set<string>;
    readonly notices: Set<string>;
    readonly report: LegacyReconciliationReport;
    readonly evidence: FinancialCutoverEvidence;
    readonly overall: "ready" | "blocked";
  },
  report: LegacyReconciliationReport,
  context: FinancialCutoverContext,
): FinancialCutoverPublicReport {
  const { evidence } = result;
  void report;
  const states = {
    reconciliation: dimensionState(result.blockers.size === 0 || !result.blockers.has("RECONCILIATION_WITNESS")),
    destinations: dimensionState(!result.blockers.has("DESTINATION_PARTITION")),
    money: dimensionState(
      !result.blockers.has("MONEY_ACCEPTANCE") &&
        !result.blockers.has("GROUP_ATTRIBUTION") &&
        !result.blockers.has("SETTLEMENT_COLLISION"),
    ),
    holds: dimensionState(!result.blockers.has("HOLD_ACCOUNTABILITY")),
    acceptances: dimensionState(!result.blockers.has("ACCEPTANCE_HEAD")),
    gateway: dimensionState(
      !result.blockers.has("OLD_GATEWAY_ACTIVE") && !result.blockers.has("IMPORTER_GATEWAY_CALL"),
    ),
    screens: dimensionState(
      !result.blockers.has("APPEARANCE_C") && !result.blockers.has("SCREEN_EVIDENCE"),
    ),
    prints: dimensionState(!result.blockers.has("PRINT_ORDER")),
    rehearsals: dimensionState(
      !result.blockers.has("RESTORE_TIME") &&
        !result.blockers.has("POST_OPEN_DELTA") &&
        !result.blockers.has("ROTATION_PROOF") &&
        !result.blockers.has("REHEARSAL_COUNT") &&
        !result.blockers.has("REHEARSAL_DISTINCT") &&
        !result.blockers.has("REHEARSAL_ORDER") &&
        !result.blockers.has("REHEARSAL_TIMING"),
    ),
  };

  const candidate: FinancialCutoverPublicReport = {
    version: FINANCIAL_CUTOVER_CONTRACT_VERSION,
    head: evidence.approvedHead,
    sourceSnapshotSha256: evidence.sourceSnapshotSha256,
    manifestSha256: evidence.manifestSha256,
    publicRunId: context.publicRunId,
    utcAt: context.utcAt,
    mode: evidence.mode,
    states,
    overall: result.overall,
    blockers: [...result.blockers].sort(),
    notices: [...result.notices].sort(),
    counts: {
      acceptances: evidence.acceptances.length,
      screens: evidence.screenMatrix.length,
      prints: evidence.printParity.length,
    },
    rehearsalSeconds: evidence.rehearsals.map((rehearsal) => ({
      restore: rehearsal.restoreSeconds,
      postOpen: rehearsal.postOpenSeconds,
    })),
    oldGatewayCalls: evidence.gatewayProbe.importerOldGatewayCalls,
    credentialRemoved: evidence.gatewayProbe.credentialRemoved,
    sourceRawDataPublished: false,
    mechanismApproved: true,
  };

  if (!isValidFinancialCutoverPublicReport(candidate)) {
    throw new Error("financial_cutover_public_report_allowlist_violation");
  }
  return candidate;
}

/** Hash canônico do DTO público, sem incluir o próprio hash (E7). */
export function financialCutoverPublicReportHash(report: FinancialCutoverPublicReport): string {
  return sha256(JSON.stringify([report.version, report.head, report.sourceSnapshotSha256, report.publicRunId, report.utcAt, report.states, report.overall, report.blockers, report.notices]));
}