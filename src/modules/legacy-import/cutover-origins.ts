import { createHash } from "node:crypto";
import { reconcileLegacySnapshot } from "./reconciliation.engine.js";
import type { LegacyReconciliationSnapshot } from "./reconciliation.types.js";

export const CUTOVER_STAGES = ["T-7", "T0", "opening"] as const;
export type CutoverStage = (typeof CUTOVER_STAGES)[number];

export const CUTOVER_GATE_ORIGINS = {
  gate_01: "legacy_write_freeze_probe",
  gate_02: "final_snapshot_manifest_and_versions",
  gate_03: "reconciliation_money",
  gate_04: "reconciliation_fiscal",
  gate_05: "reconciliation_row_partition",
  gate_06: "required_media_manifest",
  gate_07: "optional_media_formal_requests",
  gate_08: "blocking_and_accepted_issues",
  gate_09: "active_flow_inventory_and_results",
  gate_10: "t5_and_t7_acceptance_results",
  gate_11: "restore_drill_result",
  gate_12: "m14_11_rollback_receipts",
  gate_13: "acceptance_rehearsal_and_capability_receipts",
  gate_14: "rehearsal_phase_timings_and_agreed_window",
  gate_15: "area_roster_and_administrative_approval",
  gate_16: "legacy_key_rotation_confirmation",
  gate_17: "public_evidence_artifacts",
  gate_18: "rehearsal_external_effects_probe",
} as const;
export type CutoverGateId = keyof typeof CUTOVER_GATE_ORIGINS;
type CutoverOrigin = (typeof CUTOVER_GATE_ORIGINS)[CutoverGateId];

export type CutoverGateResult =
  | { readonly passed: true; readonly evidence_sha256: string }
  | { readonly passed: false; readonly reason: `${CutoverOrigin}_${"missing" | "invalid"}` };

export type CutoverGateReport = {
  readonly status: "ready" | "blocked";
  readonly blockers: readonly string[];
  readonly gates: Readonly<Record<CutoverGateId, CutoverGateResult>>;
};

export type CutoverIdentity = {
  readonly batch_ref: string;
  readonly snapshot_sha256: string;
  readonly manifest_sha256: string;
  readonly approved_head: string;
  readonly contract_version: string;
  readonly transformer_version: string;
};

/** Private snapshots obtained by the service from the named origins in the gate catalogue. */
export type CutoverFlowResult = { readonly flow_id: string; readonly outcome: "passed" | "failed" };

export type CutoverApproval = {
  readonly responsible_ref: string;
  readonly accepted: boolean;
  readonly at_utc: string;
};

export type BoundCutoverOrigin<T> = { readonly identity: CutoverIdentity; readonly content: T };

export type CutoverOrigins = {
  readonly identity: CutoverIdentity;
  readonly reconciliation?: LegacyReconciliationSnapshot;
  readonly flowInventory?: BoundCutoverOrigin<readonly string[]>;
  readonly flowResults?: BoundCutoverOrigin<readonly CutoverFlowResult[]>;
  readonly screenAcceptance?: BoundCutoverOrigin<readonly { readonly screen: "T5" | "T7"; readonly response_status: number; readonly accepted_at_utc: string }[]>;
  readonly restoreDrill?: BoundCutoverOrigin<{
    readonly restore_exit_code: number;
    readonly backup_bytes: Uint8Array;
    readonly restored_from_bytes: Uint8Array;
    readonly expected_counts: Readonly<Record<string, string>>;
    readonly restored_counts: Readonly<Record<string, string>>;
  }>;
  readonly rollbackReceipts?: BoundCutoverOrigin<readonly unknown[]>;
  readonly rehearsalTimings?: BoundCutoverOrigin<{
    readonly phase_durations_ms: readonly number[];
    readonly tests_and_acceptance_ms: number;
    readonly agreed_window_ms: number;
  }>;
  readonly areaRoster?: BoundCutoverOrigin<readonly { readonly area: string; readonly responsible_ref: string }[]>;
  readonly approvalRegister?: BoundCutoverOrigin<{
    readonly evaluated_at_utc: string;
    readonly area_approvals: readonly (CutoverApproval & { readonly area: string })[];
    readonly administrator_ref: string;
    readonly administrative_record: CutoverApproval;
  }>;
  readonly publicEvidence?: BoundCutoverOrigin<readonly unknown[]>;
};

export type ReadCutoverOrigins = (stage: CutoverStage) => Promise<CutoverOrigins | undefined>;

export function isCutoverStage(value: unknown): value is CutoverStage {
  return CUTOVER_STAGES.some((stage) => stage === value);
}

export function evidenceDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function isCutoverIdentity(value: CutoverIdentity): boolean {
  return /^[a-zA-Z0-9_-]+$/.test(value.batch_ref) && /^[a-f0-9]{64}$/.test(value.snapshot_sha256)
    && /^[a-f0-9]{64}$/.test(value.manifest_sha256) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value.approved_head)
    && [value.contract_version, value.transformer_version].every((version) => typeof version === "string" && /^[a-zA-Z0-9._@-]{1,64}$/.test(version));
}

export type GateEvidence = { readonly valid: boolean; readonly material: unknown };

const identityKeys = ["batch_ref", "snapshot_sha256", "manifest_sha256", "approved_head", "contract_version", "transformer_version"] as const;

export function matchesCutoverIdentity(origin: CutoverIdentity, current: CutoverIdentity): boolean {
  return identityKeys.every((key) => origin[key] === current[key]);
}

export function evaluateCutoverOrigins(origins?: CutoverOrigins, evidence: Partial<Record<CutoverGateId, GateEvidence>> = {}): CutoverGateReport {
  if (origins?.reconciliation) collectReconciliation(origins.identity, origins.reconciliation, evidence);
  const gates = {} as Record<CutoverGateId, CutoverGateResult>;
  const blockers: string[] = [];
  for (const id of Object.keys(CUTOVER_GATE_ORIGINS) as CutoverGateId[]) {
    const measured = evidence[id];
    if (measured?.valid && origins && isCutoverIdentity(origins.identity)) {
      gates[id] = { passed: true, evidence_sha256: evidenceDigest([id, identityKeys.map((key) => origins.identity[key]), measured.material]) };
    } else {
      const reason = `${CUTOVER_GATE_ORIGINS[id]}_${measured ? "invalid" : "missing"}` as const;
      gates[id] = { passed: false, reason };
      blockers.push(reason);
    }
  }
  return { status: blockers.length ? "blocked" : "ready", blockers, gates };
}

function collectReconciliation(identity: CutoverIdentity, snapshot: LegacyReconciliationSnapshot, evidence: Partial<Record<CutoverGateId, GateEvidence>>): void {
  const invalid = { valid: false, material: null };
  evidence.gate_03 = evidence.gate_04 = evidence.gate_05 = invalid;
  if (snapshot.batchId !== identity.batch_ref) return;
  try {
    const report = reconcileLegacySnapshot(snapshot);
    const moneyBalanced = !report.blockers.some(({ code }) => code === "MONEY_UNEXPLAINED");
    const fiscalBalanced = !report.blockers.some(({ code }) => code === "FISCAL_UNEXPLAINED")
      && snapshot.fiscal.every(({ sourceCount, targetCount }) => sourceCount === targetCount && targetCount <= 1);
    const countsBalanced = report.counts.tables.length > 0 && report.counts.tables.every(({ closed }) => closed);
    evidence.gate_03 = { valid: snapshot.money.length > 0 && moneyBalanced, material: report.money };
    evidence.gate_04 = { valid: snapshot.fiscal.length > 0 && fiscalBalanced, material: report.fiscal };
    evidence.gate_05 = { valid: countsBalanced, material: report.counts };
  } catch {
    // Invalid or inconsistent origin data leaves the reconciliation gates blocked.
  }
}
