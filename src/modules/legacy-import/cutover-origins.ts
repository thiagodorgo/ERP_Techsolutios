import type { LegacyImportIssueSeverity, LegacyImportIssueState } from "./legacy-import-issues.types.js";
import type { LegacyCutoverReadinessReport, LegacyReconciliationReport, LegacyReconciliationSnapshot, LegacyReconciliationVersion, M10Counts, M10ParityDimension, M10ParityStatus } from "./reconciliation.types.js";

export const CUTOVER_STAGES = ["T-7", "T0", "opening"] as const;
export type CutoverStage = (typeof CUTOVER_STAGES)[number];

export const CUTOVER_GATE_ORIGINS = Object.freeze({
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
} as const);
export type CutoverGateId = keyof typeof CUTOVER_GATE_ORIGINS;
type CutoverOrigin = (typeof CUTOVER_GATE_ORIGINS)[CutoverGateId];

export type CutoverGateResult =
  | { readonly passed: true; readonly evidence_sha256: string }
  | { readonly passed: false; readonly reason: `${CutoverOrigin}_${"missing" | "invalid"}` };

export const CUTOVER_DECISION_REFS = Object.freeze([
  "D-DONO-0612-M14-LOTE1",
  "D-DONO-0712-M14-LOTE2",
  "D-DONO-0712-M14-MIDIA-PRAZO",
] as const);
export const CUTOVER_MEDIA_ACCEPTANCE_FROM_UTC = "2026-12-22T03:00:00.000Z";

export type PublicCutoverCounts = {
  readonly source_count: string;
  readonly target_count: string;
  readonly held_count: string;
  readonly structure_only_count: string;
};

export type PublicCutoverSummary = {
  readonly schema_version: "1";
  readonly stage: CutoverStage;
  readonly status: "ready" | "blocked";
  readonly decision_refs: typeof CUTOVER_DECISION_REFS;
  readonly gates: Readonly<Record<CutoverGateId, CutoverGateResult>>;
} & Partial<PublicCutoverCounts & Omit<CutoverIdentity, "batch_ref">>;

export type CutoverGateReport = LegacyCutoverReadinessReport & {
  readonly summary?: PublicCutoverSummary;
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

export type CutoverFormalAcceptance = {
  readonly issue_id: string;
  readonly written: boolean;
  readonly responsible_ref: string;
  readonly deadline_utc: string;
};

export type BoundCutoverOrigin<T> = { readonly identity: CutoverIdentity; readonly content: T };
export type CutoverReconciliationCounts = Pick<LegacyReconciliationReport, "counts" | "integritySha256">;

export type CutoverOrigins = {
  readonly identity: CutoverIdentity;
  readonly m10Parity?: BoundCutoverOrigin<Readonly<Record<M10ParityDimension, M10ParityStatus>>> & {
    readonly counts?: Readonly<Record<M10ParityDimension, M10Counts>>;
  };
  /** @1 ou @2 fornece os totais públicos. Todas as origens condicionam a virada. */
  readonly reconciliation?: LegacyReconciliationSnapshot | readonly LegacyReconciliationSnapshot[];
  readonly expectedReconciliationVersions?: readonly LegacyReconciliationVersion[];
  readonly combinedReconciliation?: BoundCutoverOrigin<{
    readonly primary: CutoverReconciliationCounts;
    readonly m06: CutoverReconciliationCounts;
  } | null>;
  readonly snapshotFiles?: BoundCutoverOrigin<{
    readonly snapshot: Uint8Array;
    readonly manifest: Uint8Array;
    readonly approved_head: string;
    readonly contract_version: string;
    readonly transformer_version: string;
  }>;
  readonly mediaManifest?: BoundCutoverOrigin<readonly {
    readonly reference_id: string;
    readonly indispensable: boolean;
    readonly status: "stored" | "missing" | "quarantine" | "scan_failed" | "pending_review" | "pending_ingestion";
  }[]>;
  readonly optionalMediaRequests?: BoundCutoverOrigin<{
    readonly evaluated_at_utc: string;
    readonly requests: readonly (CutoverFormalAcceptance & { readonly request_ref: string })[];
  }>;
  readonly issueRegister?: BoundCutoverOrigin<{
    readonly evaluated_at_utc: string;
    readonly issues: readonly { readonly id: string; readonly severity: LegacyImportIssueSeverity; readonly state: LegacyImportIssueState }[];
    readonly approvals: readonly CutoverFormalAcceptance[];
  }>;
  readonly acceptanceRehearsal?: BoundCutoverOrigin<{
    readonly kind: "technical_provisional" | "acceptance";
    readonly started_at_utc: string;
    readonly evaluated_at_utc: string;
    readonly first_rehearsal: { readonly execution_ref: string; readonly [key: string]: unknown };
    readonly second_rehearsal: { readonly execution_ref: string; readonly [key: string]: unknown };
    readonly receipts: readonly unknown[];
  }>;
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
    readonly execution_ref?: string;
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
  /** Tentativas de escrita no sistema antigo congelado, entre duas leituras do conteúdo dele. */
  readonly writeFreezeProbe?: BoundCutoverOrigin<{
    readonly started_at_utc: string;
    readonly finished_at_utc: string;
    readonly write_attempts: number;
    readonly refused_attempts: number;
    readonly content_before_sha256: string;
    readonly content_after_sha256: string;
  }>;
  /** A chave antiga já não abre nada, e isso foi confirmado antes do primeiro ensaio. */
  readonly keyRotation?: BoundCutoverOrigin<{
    readonly old_key_refused: boolean;
    readonly confirmed_at_utc: string;
    readonly responsible_ref: string;
    readonly first_rehearsal: { readonly execution_ref: string; readonly started_at_utc: string };
  }>;
  /** Fase de efeitos externos do ensaio de aceite, pelo recibo selado dele. */
  readonly externalEffectsProbe?: BoundCutoverOrigin<{
    readonly execution_ref: string;
    readonly status: "passed" | "failed";
    readonly receipt_sha256: string;
  }>;
};

export type ReadCutoverOrigins = (stage: CutoverStage) => Promise<CutoverOrigins | undefined>;

export function isCutoverStage(value: unknown): value is CutoverStage {
  return CUTOVER_STAGES.some((stage) => stage === value);
}
