import { provesM10Comparison, type LegacyReconciliationReport } from "./reconciliation.types.js";
import { createHash } from "node:crypto";
import { LEGACY_IMPORT_ISSUE_CODES, LEGACY_IMPORT_ISSUE_SEVERITIES, LEGACY_IMPORT_ISSUE_STATES } from "./legacy-import-issues.types.js";
import {
  CUTOVER_DECISION_REFS,
  CUTOVER_MEDIA_ACCEPTANCE_FROM_UTC,
  CUTOVER_GATE_ORIGINS,
  isCutoverStage,
  type BoundCutoverOrigin,
  type CutoverFlowResult,
  type CutoverGateId,
  type CutoverGateReport,
  type CutoverIdentity,
  type CutoverOrigins,
  type CutoverGateResult,
  type CutoverStage,
  type PublicCutoverCounts,
  type PublicCutoverSummary,
  type ReadCutoverOrigins,
} from "./cutover-origins.js";

import { reconcileLegacySnapshot } from "./reconciliation.engine.js";

export type { CutoverGateReport } from "./cutover-origins.js";

const capabilityIds: readonly string[] = Object.freeze(["M01", "M02", "M03", "M04", "M05", "M06", "M07", "M08", "M09", "M10", "M11", "M12", "M13"]);
const countKeys = ["source_count", "target_count", "held_count", "structure_only_count"] as const;

/** F10a has no runtime readers. A submitted payload cannot provide its own proof. */
export function validateCutoverReadiness(input: unknown): CutoverGateReport {
  if (isRecord(input) && isCutoverStage(input.stage)) return evaluateCutoverOrigins(input.stage);
  const blocked = evaluateCutoverOrigins();
  return { ...blocked, blockers: ["invalid_stage", ...blocked.blockers] };
}

/** Bind a reader at service composition time. Only the stage crosses the request boundary. */
export function createCutoverReadinessVerifier(readOrigins: ReadCutoverOrigins) {
  return async (input: unknown): Promise<CutoverGateReport> => {
    if (!isRecord(input) || !isCutoverStage(input.stage)) return validateCutoverReadiness(input);
    try {
      const origins = await readOrigins(input.stage);
      return evaluateCutoverOrigins(input.stage, origins, origins && collectRehearsalEvidence(origins));
    } catch {
      const blocked = validateCutoverReadiness(input);
      return { ...blocked, blockers: ["origin_read_failed", ...blocked.blockers] };
    }
  };
}

function evidenceDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function isCutoverIdentity(value: unknown): value is CutoverIdentity {
  if (!isRecord(value)) return false;
  return typeof value.batch_ref === "string" && /^[a-zA-Z0-9_-]+$/.test(value.batch_ref) && typeof value.snapshot_sha256 === "string" && /^[a-f0-9]{64}$/.test(value.snapshot_sha256)
    && typeof value.manifest_sha256 === "string" && /^[a-f0-9]{64}$/.test(value.manifest_sha256)
    && typeof value.approved_head === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value.approved_head)
    && [value.contract_version, value.transformer_version].every((version) => typeof version === "string" && /^[a-zA-Z0-9._@-]{1,64}$/.test(version));
}

type GateEvidence = { readonly valid: boolean; readonly material: unknown };

const identityKeys = ["batch_ref", "snapshot_sha256", "manifest_sha256", "approved_head", "contract_version", "transformer_version"] as const;

export function matchesCutoverIdentity(origin: CutoverIdentity, current: CutoverIdentity): boolean {
  return identityKeys.every((key) => origin[key] === current[key]);
}

function evaluateCutoverOrigins(stage?: CutoverStage, origins?: CutoverOrigins, evidence: Partial<Record<CutoverGateId, GateEvidence>> = {}): CutoverGateReport {
  const identity = origins && isCutoverIdentity(origins.identity) ? origins.identity : undefined;
  const counts = identity && origins && reconciliationCounts(identity, origins, evidence);
  const gates = {} as Record<CutoverGateId, CutoverGateResult>;
  const blockers: string[] = [];
  for (const id of Object.keys(CUTOVER_GATE_ORIGINS) as CutoverGateId[]) {
    const measured = evidence[id];
    if (measured?.valid && identity) {
      gates[id] = { passed: true, evidence_sha256: evidenceDigest([stage, id, identityKeys.map((key) => identity[key]), measured.material]) };
    } else {
      const reason = `${CUTOVER_GATE_ORIGINS[id]}_${measured ? "invalid" : "missing"}` as const;
      gates[id] = { passed: false, reason };
      blockers.push(reason);
    }
  }
  const parity = origins?.m10Parity;
  if (!parity) blockers.push("m10_parity_missing");
  else if (!identity || !matchesCutoverIdentity(parity.identity, identity)) blockers.push("m10_parity_invalid");
  else if (parity.content.map_integrity === "blocked" || parity.content.field_parity === "blocked") blockers.push("m10_parity_blocked");
  else if ([parity.content.map_integrity, parity.content.field_parity].includes("nothing_compared") ||
      !provesM10Comparison(parity.counts?.map_integrity) || !provesM10Comparison(parity.counts?.field_parity)) blockers.push("m10_nothing_compared");
  else if (parity.content.map_integrity !== "ok" || parity.content.field_parity !== "ok") blockers.push("m10_parity_blocked");
  const status = blockers.length ? "blocked" : "ready";
  if (!stage) return { status, blockers, gates };
  const summary: PublicCutoverSummary = { schema_version: "1", stage, status, decision_refs: CUTOVER_DECISION_REFS, gates, ...counts, ...publicIdentity(identity) };
  return { status, blockers, gates, summary };
}

function publicIdentity(identity: CutoverIdentity | undefined): Omit<CutoverIdentity, "batch_ref"> | undefined {
  if (!identity) return;
  const { snapshot_sha256, manifest_sha256, approved_head, contract_version, transformer_version } = identity;
  return { snapshot_sha256, manifest_sha256, approved_head, contract_version, transformer_version };
}

function reconciliationCounts(
  identity: CutoverIdentity, origins: CutoverOrigins, evidence: Partial<Record<CutoverGateId, GateEvidence>>,
): PublicCutoverCounts | undefined {
  const combined = origins.combinedReconciliation;
  if (!combined) {
    return origins.reconciliation || origins.expectedReconciliationVersions
      ? collectReconciliation(identity, origins, evidence) : undefined;
  }
  // Os relatórios de apresentações e leilão não fornecem prova monetária ou fiscal.
  const invalid = { valid: false, material: null };
  evidence.gate_03 = evidence.gate_04 = evidence.gate_05 = invalid;
  if (!matchesCutoverIdentity(combined.identity, identity) || !combined.content) return;
  const { primary, m06 } = combined.content;
  const counts = publicReconciliationCounts(primary.counts.tables);
  // Dinheiro e fiscal vêm da conciliação própria, recalculada aqui. A partição continua a da carga.
  if (origins.reconciliation) collectReconciliation(identity, origins, evidence);
  evidence.gate_05 = { valid: true, material: [primary.integritySha256, m06.integritySha256] };
  return counts;
}

function collectReconciliation(
  identity: CutoverIdentity,
  { reconciliation, expectedReconciliationVersions }: CutoverOrigins,
  evidence: Partial<Record<CutoverGateId, GateEvidence>>,
): PublicCutoverCounts | undefined {
  const invalid = { valid: false, material: null };
  evidence.gate_03 = evidence.gate_04 = evidence.gate_05 = invalid;

  if (!reconciliation) return;
  const snapshots = "batchId" in reconciliation ? [reconciliation] : reconciliation;
  if (!snapshots.length || snapshots.some((snapshot) => snapshot.batchId !== identity.batch_ref)) return;
  try {
    const versions = snapshots.map((snapshot) => ({ snapshot, report: reconcileLegacySnapshot(snapshot) }));
    const received = new Set(versions.map(({ report }) => report.version));
    if (received.size !== versions.length) return;
    if (expectedReconciliationVersions !== undefined) {
      const expected = new Set(expectedReconciliationVersions);
      if (expected.size !== expectedReconciliationVersions.length || expected.size !== received.size ||
          ![...received].every((version) => expected.has(version))) return;
    }

    const money = versions.filter(({ snapshot }) => snapshot.money.length > 0);
    const fiscal = versions.filter(({ snapshot }) => snapshot.fiscal.length > 0);
    const single = versions.length === 1;
    const first = versions[0]!.report;
    evidence.gate_03 = {
      valid: money.length > 0 && money.every(({ report }) => !report.blockers.some(({ code }) => code === "MONEY_UNEXPLAINED")),
      material: single ? first.money : money.map(({ report }) => [report.version, report.money]),
    };
    evidence.gate_04 = {
      valid: fiscal.length > 0 && fiscal.every(({ report, snapshot }) =>
        !report.blockers.some(({ code }) => code === "FISCAL_UNEXPLAINED") &&
        snapshot.fiscal.every(({ sourceCount, targetCount }) => sourceCount === targetCount && targetCount <= 1)),
      material: single ? first.fiscal : fiscal.map(({ report }) => [report.version, report.fiscal]),
    };
    evidence.gate_05 = {
      valid: versions.every(({ report }) => report.counts.tables.length > 0 && report.status === "ready"),
      material: single ? first.counts : versions.map(({ report }) => [report.version, report.integritySha256]),
    };

    // A origem histórica tem precedência quando o lote também inclui geografia.
    const primary = versions.find(({ report }) => report.version === "legacy_reconciliation@1")
      ?? versions.find(({ report }) => report.version === "legacy_reconciliation@2");
    if (!primary) return;
    return publicReconciliationCounts(primary.report.counts.tables);
  } catch {
    // Origem inválida ou inconsistente mantém os portões de conciliação bloqueados.
  }
}

function publicReconciliationCounts(tables: LegacyReconciliationReport["counts"]["tables"]): PublicCutoverCounts {
  return {
    source_count: tables.reduce((sum, table) => sum + BigInt(table.sourceCount), 0n).toString(),
    target_count: tables.reduce((sum, table) => sum + BigInt(table.preservedCount), 0n).toString(),
    held_count: tables.reduce((sum, table) => sum + BigInt(table.heldCount), 0n).toString(),
    structure_only_count: tables.reduce((sum, table) => sum + BigInt(table.structureOnlyCount), 0n).toString(),
  };
}

function collectRehearsalEvidence(origins: CutoverOrigins): Partial<Record<CutoverGateId, GateEvidence>> {
  const { identity, flowInventory, flowResults, screenAcceptance, restoreDrill, rollbackReceipts, rehearsalTimings, areaRoster, approvalRegister, publicEvidence } = origins;
  const evidence = collectIntakeEvidence(origins);
  if (origins.acceptanceRehearsal) evidence.gate_13 = checkOrigin(identity, origins.acceptanceRehearsal, (rehearsal) => {
    if (rehearsal.kind !== "acceptance" || !acceptanceDateValid(rehearsal.started_at_utc, rehearsal.evaluated_at_utc)
      || !isRecord(rehearsal.first_rehearsal) || !isRecord(rehearsal.second_rehearsal)
      || typeof rehearsal.first_rehearsal.execution_ref !== "string" || !rehearsal.first_rehearsal.execution_ref.trim()
      || rehearsal.first_rehearsal.execution_ref !== rehearsal.first_rehearsal.execution_ref.trim()
      || typeof rehearsal.second_rehearsal.execution_ref !== "string" || !rehearsal.second_rehearsal.execution_ref.trim()
      || rehearsal.second_rehearsal.execution_ref !== rehearsal.second_rehearsal.execution_ref.trim()
      || rehearsal.first_rehearsal.execution_ref === rehearsal.second_rehearsal.execution_ref
      || !compareIntegralRehearsals(rehearsal.first_rehearsal, rehearsal.second_rehearsal).consistent
      || !isRecord(rehearsal.second_rehearsal) || !matchesRehearsalSnapshot(rehearsal.second_rehearsal, identity)
      || inspectCapabilityReceipts({ ...identity, receipts: rehearsal.receipts }).length !== 0) return;
    return rehearsal.receipts.map((receipt) => (receipt as Record<string, unknown>).integrity_sha256).sort();
  });
  if (flowInventory && flowResults) evidence.gate_09 = checkOrigin(identity, flowResults, (results) => {
    if (!matchesCutoverIdentity(flowInventory.identity, identity) || !validFlowResults(flowInventory.content, results)) return;
    return [...flowInventory.content].sort();
  });
  if (screenAcceptance) evidence.gate_10 = checkOrigin(identity, screenAcceptance, (checks) => {
    if (checks.length !== 2 || !(["T5", "T7"] as const).every((screen) => checks.some((check) => (
      check.screen === screen && Number.isInteger(check.response_status) && check.response_status >= 200 && check.response_status <= 299 && isUtcTimestamp(check.accepted_at_utc)
    )))) return;
    return checks.map(({ screen, response_status, accepted_at_utc }) => ({ screen, response_status, accepted_at_utc }));
  });
  if (restoreDrill) evidence.gate_11 = checkOrigin(identity, restoreDrill, (drill) => {
    const { backup_bytes, restored_from_bytes, expected_counts, restored_counts } = drill;
    if (drill.restore_exit_code !== 0 || !(backup_bytes instanceof Uint8Array) || !(restored_from_bytes instanceof Uint8Array)
      || !backup_bytes.length || !isAggregate(expected_counts) || !isAggregate(restored_counts) || !["tenants", "users", "rls_policies", "tables"].every((key) => isNonnegativeIntegerString(expected_counts[key]))
      || aggregateKey(expected_counts) !== aggregateKey(restored_counts)) return;
    const digest = createHash("sha256").update(backup_bytes).digest("hex");
    if (digest !== createHash("sha256").update(restored_from_bytes).digest("hex")) return;
    return [digest, aggregateKey(restored_counts)];
  });
  if (rollbackReceipts) evidence.gate_12 = checkOrigin(identity, rollbackReceipts, (proofs) => {
    if (!hasValidRollbackProofs(proofs, identity)) return;
    return proofs.map((proof) => (proof as Record<string, unknown>).integrity_sha256).sort();
  });
  if (rehearsalTimings) evidence.gate_14 = checkOrigin(identity, rehearsalTimings, (timings) => {
    if (origins.acceptanceRehearsal &&
        timings.execution_ref !== origins.acceptanceRehearsal.content.second_rehearsal.execution_ref) return;
    const minimum = computeCutoverWindow(timings.phase_durations_ms, timings.tests_and_acceptance_ms);
    if (Number.isSafeInteger(timings.agreed_window_ms) && timings.agreed_window_ms >= minimum) return [minimum, timings.agreed_window_ms];
  });
  if (areaRoster && approvalRegister) evidence.gate_15 = checkOrigin(identity, approvalRegister, (register) => {
    if (!matchesCutoverIdentity(areaRoster.identity, identity)) return;
    const { content: roster } = areaRoster;
    const { area_approvals, administrative_record, administrator_ref, evaluated_at_utc } = register;
    if (!validAreaApprovals({ expected_areas: roster.map(({ area }) => area), area_approvals, evaluated_at_utc })
      || !validAdministrativeRecord(administrative_record, evaluated_at_utc)
      || administrative_record.responsible_ref !== administrator_ref
      || !roster.every(({ area, responsible_ref }) => area_approvals.some((approval) => approval.area === area
        && approval.responsible_ref === responsible_ref && Date.parse(approval.at_utc) <= Date.parse(administrative_record.at_utc)))) return;
    return { areas: area_approvals, administrative: administrative_record };
  });
  if (publicEvidence) evidence.gate_17 = checkOrigin(identity, publicEvidence, (artifacts) => {
    const sanitized = artifacts.map(sanitizeCutoverEvidence);
    const snapshots = sanitized.flatMap((artifact) => typeof artifact.snapshot_sha256 === "string" ? [artifact.snapshot_sha256] : []);
    const manifests = sanitized.flatMap((artifact) => typeof artifact.manifest_sha256 === "string" ? [artifact.manifest_sha256] : []);
    if (snapshots.length && snapshots.every((snapshot) => snapshot === identity.snapshot_sha256)
      && manifests.every((manifest) => manifest === identity.manifest_sha256)) return sanitized;
  });
  const { writeFreezeProbe, keyRotation, externalEffectsProbe, acceptanceRehearsal } = origins;
  if (writeFreezeProbe) evidence.gate_01 = checkOrigin(identity, writeFreezeProbe, (probe) => {
    const { started_at_utc, finished_at_utc, write_attempts, refused_attempts, content_before_sha256, content_after_sha256 } = probe;
    if (!isUtcTimestamp(started_at_utc) || !isUtcTimestamp(finished_at_utc) || Date.parse(started_at_utc) >= Date.parse(finished_at_utc)
      || !Number.isSafeInteger(write_attempts) || write_attempts < 1 || refused_attempts !== write_attempts
      || !isSha256(content_before_sha256) || content_after_sha256 !== content_before_sha256) return;
    return [started_at_utc, finished_at_utc, write_attempts, content_after_sha256];
  });
  if (keyRotation) evidence.gate_16 = checkOrigin(identity, keyRotation, (rotation) => {
    const { old_key_refused, confirmed_at_utc, responsible_ref, first_rehearsal } = rotation;
    if (old_key_refused !== true || !validOpaqueCode(responsible_ref) || !isUtcTimestamp(confirmed_at_utc)
      || !isUtcTimestamp(first_rehearsal.started_at_utc) || Date.parse(confirmed_at_utc) >= Date.parse(first_rehearsal.started_at_utc)
      || first_rehearsal.execution_ref !== acceptanceRehearsal?.content.first_rehearsal.execution_ref) return;
    return [confirmed_at_utc, responsible_ref, first_rehearsal.started_at_utc];
  });
  if (externalEffectsProbe) evidence.gate_18 = checkOrigin(identity, externalEffectsProbe, (probe) => {
    if (probe.status !== "passed" || !isSha256(probe.receipt_sha256)
      || probe.execution_ref !== acceptanceRehearsal?.content.second_rehearsal.execution_ref) return;
    return [probe.execution_ref, probe.receipt_sha256];
  });
  return evidence;
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function collectIntakeEvidence(origins: CutoverOrigins): Partial<Record<CutoverGateId, GateEvidence>> {
  const { identity, snapshotFiles, mediaManifest, optionalMediaRequests, issueRegister } = origins;
  const evidence: Partial<Record<CutoverGateId, GateEvidence>> = {};
  if (snapshotFiles) evidence.gate_02 = checkOrigin(identity, snapshotFiles, (files) => {
    if (!(files.snapshot instanceof Uint8Array) || !files.snapshot.length || !(files.manifest instanceof Uint8Array) || !files.manifest.length
      || files.approved_head !== identity.approved_head || files.contract_version !== identity.contract_version || files.transformer_version !== identity.transformer_version) return;
    const snapshot = createHash("sha256").update(files.snapshot).digest("hex");
    const manifest = createHash("sha256").update(files.manifest).digest("hex");
    if (snapshot === identity.snapshot_sha256 && manifest === identity.manifest_sha256) return [snapshot, manifest];
  });
  if (mediaManifest) evidence.gate_06 = checkOrigin(identity, mediaManifest, (media) => {
    if (!validMediaManifest(media) || media.some(({ indispensable, status }) => indispensable && status !== "stored")) return;
    return media.map(({ reference_id, status }) => [reference_id, status]);
  });
  if (mediaManifest && optionalMediaRequests) evidence.gate_07 = checkOrigin(identity, optionalMediaRequests, (register) => {
    const media = mediaManifest.content;
    if (!matchesCutoverIdentity(mediaManifest.identity, identity) || !validMediaManifest(media) || !isUtcTimestamp(register.evaluated_at_utc)) return;
    const pending = media.filter(({ indispensable, status }) => !indispensable && status !== "stored").map(({ reference_id }) => reference_id);
    if (!hasAcceptedPending({ count: pending.length, ids: pending, approvals: register.requests, evaluated_at_utc: register.evaluated_at_utc }, "count", "ids", "approvals")
      || register.requests.length !== pending.length || !register.requests.every(({ request_ref }) => validOpaqueCode(request_ref))) return;
    return [pending, register.requests];
  });
  if (issueRegister) evidence.gate_08 = checkOrigin(identity, issueRegister, (register) => {
    const { issues, approvals, evaluated_at_utc } = register;
    if (!isUtcTimestamp(evaluated_at_utc) || new Set(issues.map(({ id }) => id)).size !== issues.length || !issues.every(({ id, severity, state }) => (
      validOpaqueCode(id) && LEGACY_IMPORT_ISSUE_SEVERITIES.includes(severity) && LEGACY_IMPORT_ISSUE_STATES.includes(state)
    )) || issues.some(({ severity, state }) => severity === "blocking" && (state === "open" || state === "accepted"))) return;
    const pending = issues.filter(({ severity, state }) => severity !== "blocking" && (state === "open" || state === "accepted")).map(({ id }) => id);
    if (approvals.length !== pending.length || !hasAcceptedPending({ count: pending.length, ids: pending, approvals, evaluated_at_utc }, "count", "ids", "approvals")) return;
    return [issues.map(({ id, severity, state }) => [id, severity, state]), approvals];
  });
  return evidence;
}

function validMediaManifest(media: NonNullable<CutoverOrigins["mediaManifest"]>["content"]): boolean {
  const statuses = new Set(["stored", "missing", "quarantine", "scan_failed", "pending_review", "pending_ingestion"]);
  return new Set(media.map(({ reference_id }) => reference_id)).size === media.length
    && media.every(({ reference_id, indispensable, status }) => validOpaqueCode(reference_id) && typeof indispensable === "boolean" && statuses.has(status));
}

function validOpaqueCode(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
}

function matchesRehearsalSnapshot(record: Record<string, unknown>, identity: CutoverIdentity): boolean {
  return record.snapshot_sha256 === identity.snapshot_sha256 && record.contract_version === identity.contract_version && record.transformer_version === identity.transformer_version;
}

function checkOrigin<T>(identity: CutoverIdentity, origin: BoundCutoverOrigin<T>, measure: (content: T) => unknown): GateEvidence {
  try {
    if (matchesCutoverIdentity(origin.identity, identity)) {
      const material = measure(origin.content);
      if (material !== undefined) return { valid: true, material };
    }
  } catch {
    // Malformed evidence blocks its own gate without exposing source data.
  }
  return { valid: false, material: null };
}

function validFlowResults(expected: readonly string[], results: readonly CutoverFlowResult[]): boolean {
  const roster = new Set(expected);
  if (expected.length < 89 || roster.size !== expected.length || results.length !== roster.size
    || !expected.every((id) => typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id))) return false;
  const seen = new Set(results.map(({ flow_id }) => flow_id));
  return seen.size === roster.size && results.every(({ flow_id, outcome }) => outcome === "passed" && roster.has(flow_id));
}

function hasValidRollbackProofs(proofs: unknown, identity: { readonly snapshot_sha256?: unknown; readonly approved_head?: unknown; readonly batch_ref?: unknown; readonly contract_version: unknown }): proofs is unknown[] {
  const requiredRollbackModes = ["pre_open", "post_open"] as const;
  return Array.isArray(proofs) && proofs.length === 2 && requiredRollbackModes.every((mode) => {
    const matches = proofs.filter((proof) => isRecord(proof) && proof.mode === mode);
    const proof = matches[0];
    return matches.length === 1 && isRecord(proof) && validateRollbackProof(proof, mode).status === "passed"
      && proof.snapshot_sha256 === identity.snapshot_sha256 && proof.approved_head === identity.approved_head && proof.batch_ref === identity.batch_ref && proof.contract_version === identity.contract_version;
  });
}

function validAdministrativeRecord(record: unknown, evaluatedAt: unknown): boolean {
  return isRecord(record) && record.accepted === true && typeof record.responsible_ref === "string" && /^[a-zA-Z0-9_-]+$/.test(record.responsible_ref)
    && isUtcTimestamp(record.at_utc) && isUtcTimestamp(evaluatedAt) && Date.parse(record.at_utc) <= Date.parse(evaluatedAt);
}


/** Computes the planned window from measured phase durations and acceptance time, in milliseconds. */
export function computeCutoverWindow(phaseDurationsMs: readonly number[], testsAndAcceptanceMs: number): number {
  if (phaseDurationsMs.length === 0 || !isDuration(testsAndAcceptanceMs) || !phaseDurationsMs.every(isDuration)) {
    throw new Error("legacy_cutover_invalid_duration");
  }

  const maxPhaseMs = phaseDurationsMs.reduce((largest, current) => Math.max(largest, current), 0);
  // Keep the intermediate 1.5 product within the range where half-milliseconds are exact.
  if (maxPhaseMs > Math.floor(Number.MAX_SAFE_INTEGER / 3)) {
    throw new Error("legacy_cutover_duration_overflow");
  }
  const windowMs = Math.ceil(maxPhaseMs * 1.5) + testsAndAcceptanceMs;
  if (!Number.isSafeInteger(windowMs)) throw new Error("legacy_cutover_duration_overflow");
  return windowMs;
}

function isDuration(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export type RehearsalComparison = {
  readonly consistent: boolean;
  readonly differences: readonly string[];
};

/** Compare sanitized aggregate measurements without treating missing data as equal. */
export function compareIntegralRehearsals(first: unknown, second: unknown): RehearsalComparison {
  const fields = ["snapshot_sha256", "contract_version", "transformer_version", "counts", "totals", "rejections"] as const;
  const a = isRecord(first) ? first : {};
  const b = isRecord(second) ? second : {};
  const differences = fields.filter((field) => {
    if (field === "snapshot_sha256") {
      return typeof a[field] !== "string" || !/^[a-f0-9]{64}$/.test(a[field]) || a[field] !== b[field];
    }
    if (field === "contract_version" || field === "transformer_version") {
      return typeof a[field] !== "string" || a[field].length === 0 || a[field] !== b[field];
    }
    return !isAggregate(a[field]) || !isAggregate(b[field]) || aggregateKey(a[field]) !== aggregateKey(b[field]);
  });
  return { consistent: differences.length === 0, differences };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isAggregate(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string" && /^-?(0|[1-9][0-9]*)$/.test(item));
}

function aggregateKey(value: Record<string, string>): string {
  return JSON.stringify(Object.keys(value).sort().map((key) => [key, value[key]]));
}

export type PublicCutoverEvidence = Readonly<Record<string, string | readonly number[] | Readonly<Record<string, string>>>>;

const publicCountFields = new Set(["source_count", "target_count", "held_count", "structure_only_count", "media_bytes", "throughput_per_second", "peak_disk_bytes"]);
const publicHashFields = new Set(["snapshot_sha256", "manifest_sha256", "integrity_sha256"]);
const rejectionCodes: ReadonlySet<string> = new Set(LEGACY_IMPORT_ISSUE_CODES);
const forbiddenPublicKeys = new Set(["tenant_id", "token", "path", "bucket", "storage_key", "base64", "binary", "email", "document", "payload", "name"]);

/** Accept only individually validated, public aggregate fields. */
export function sanitizeCutoverEvidence(input: unknown): PublicCutoverEvidence {
  if (!isRecord(input)) throw new Error("legacy_cutover_invalid_public_evidence");
  assertNoPrivateEvidenceKeys(input);
  const result: Record<string, PublicCutoverEvidence[string]> = {};
  for (const [key, value] of Object.entries(input)) {
    if (publicHashFields.has(key) && typeof value === "string" && /^[a-f0-9]{64}$/.test(value)) result[key] = value;
    else if (publicCountFields.has(key) && isNonnegativeIntegerString(value)) result[key] = value;
    else if (key === "status" && (value === "blocked" || value === "ready")) result[key] = value;
    else if (key === "phase_durations_ms" && Array.isArray(value) && value.every(isDuration)) result[key] = [...value];
    else if (key === "rejections" && isRecord(value) && Object.entries(value).every(([code, count]) => rejectionCodes.has(code) && isNonnegativeIntegerString(count))) {
      result[key] = { ...(value as Record<string, string>) };
    } else throw new Error("legacy_cutover_invalid_public_evidence");
  }
  return result;
}

function assertNoPrivateEvidenceKeys(input: Record<string, unknown>): void {
  const pending: object[] = [input];
  const visited = new WeakSet<object>();
  while (pending.length) {
    const item = pending.pop()!;
    if (visited.has(item)) continue;
    visited.add(item);
    for (const [key, value] of Object.entries(item)) {
      const normalizedKey = key.toLowerCase();
      if (forbiddenPublicKeys.has(normalizedKey)) throw new Error("legacy_cutover_forbidden_public_key");
      if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) throw new Error("legacy_cutover_invalid_public_evidence");
      if (value !== null && typeof value === "object") pending.push(value);
    }
  }
}

function isNonnegativeIntegerString(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value);
}

/** Checks the internal rehearsal record for inconsistencies before it is written. */
export function inspectRehearsalMeasurements(input: unknown): { readonly consistent: boolean; readonly blockers: readonly string[] } {
  if (!isRecord(input)) return { consistent: false, blockers: ["invalid_input"] };
  const blockers: string[] = [];
  const requiredTrue = ["source_frozen", "snapshot_matches", "manifest_matches", "versions_match", "optional_media_accepted", "t5_accepted", "t7_accepted", "restore_passed", "pre_open_passed", "post_open_passed", "acceptance_rehearsal", "area_approvals_complete", "administrative_approval", "old_key_rotated", "public_evidence_safe"];
  for (const key of requiredTrue) if (input[key] !== true) blockers.push(key);
  for (const key of ["money_difference_cents", "fiscal_difference_count"]) if (input[key] !== "0") blockers.push(key);
  for (const key of ["indispensable_media_pending", "blocking_issues", "external_effects"]) if (input[key] !== 0) blockers.push(key);
  if (!Number.isSafeInteger(input.approved_flow_count) || (input.approved_flow_count as number) < 89) blockers.push("approved_flow_count");
  if (!hasAcceptedPending(input, "optional_media_pending", "optional_media_ids", "optional_media_approvals")) blockers.push("optional_media_pending");
  if (!hasAcceptedPending(input, "non_blocking_issues", "non_blocking_issue_ids", "non_blocking_approvals")) blockers.push("non_blocking_issues");
  if (!hasValidRollbackProofs(input.rollback_proofs, { snapshot_sha256: input.snapshot_sha256, approved_head: input.approved_head, batch_ref: input.batch_ref, contract_version: input.contract_version })) blockers.push("rollback_proofs");
  if (!countKeys.every((key) => typeof input[key] === "string" && /^(0|[1-9][0-9]*)$/.test(input[key] as string))) {
    blockers.push("invalid_counts");
  } else if (BigInt(input.source_count as string) !== BigInt(input.target_count as string) + BigInt(input.held_count as string) + BigInt(input.structure_only_count as string)) {
    blockers.push("count_partition");
  }
  try {
    if (!Array.isArray(input.phase_durations_ms) || typeof input.tests_and_acceptance_ms !== "number" || typeof input.proposed_window_ms !== "number" || !Number.isSafeInteger(input.proposed_window_ms) || input.proposed_window_ms < computeCutoverWindow(input.phase_durations_ms, input.tests_and_acceptance_ms)) blockers.push("window");
  } catch { blockers.push("window"); }
  if (!validAreaApprovals(input)) blockers.push("area_approvals");
  if (!validAdministrativeRecord(input.administrative_record, input.evaluated_at_utc)) blockers.push("administrative_record");
  if (!acceptanceDateValid(input.acceptance_at_utc, input.evaluated_at_utc)) blockers.push("acceptance_date");
  blockers.push(...inspectCapabilityReceipts(input));
  if (typeof input.snapshot_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(input.snapshot_sha256) || typeof input.approved_head !== "string" || !/^[a-f0-9]{40,64}$/.test(input.approved_head) || typeof input.transformer_version !== "string" || !input.transformer_version) blockers.push("versions");
  return { consistent: blockers.length === 0, blockers };
}

function acceptanceDateValid(acceptedAt: unknown, evaluatedAt: unknown): boolean {
  return isUtcTimestamp(acceptedAt) && isUtcTimestamp(evaluatedAt)
    && Date.parse(acceptedAt) >= Date.parse(CUTOVER_MEDIA_ACCEPTANCE_FROM_UTC) && Date.parse(acceptedAt) <= Date.parse(evaluatedAt);
}

function inspectCapabilityReceipts(input: Record<string, unknown>): string[] {
  const blockers: string[] = [];
  const receipts = input.receipts;
  if (Object.hasOwn(input, "expected_capabilities") || !Array.isArray(receipts)) {
    blockers.push("capabilities");
  } else {
    const seenCapabilities = new Set<string>();
    const seenDecisions = new Set<string>();
    for (const receipt of receipts) {
      if (!isRecord(receipt) || typeof receipt.capability_id !== "string" || receipt.module !== receipt.capability_id || !capabilityIds.includes(receipt.capability_id) || seenCapabilities.has(receipt.capability_id)) { blockers.push("capability_set"); continue; }
      seenCapabilities.add(receipt.capability_id);
      if (Array.isArray(receipt.decision_refs)) for (const ref of receipt.decision_refs) if (typeof ref === "string") seenDecisions.add(ref);
      const { integrity_sha256, ...payload } = receipt;
      let hash: string;
      try { hash = createHash("sha256").update(JSON.stringify(payload)).digest("hex"); }
      catch { blockers.push("receipt_invalid"); continue; }
      const requiredStrings = ["module", "contract_version", "test_run", "ci_run"];
      if (integrity_sha256 !== hash || requiredStrings.some((key) => typeof receipt[key] !== "string" || (receipt[key] as string).length === 0) || receipt.status !== "passed" || receipt.kind !== "acceptance" || receipt.snapshot_sha256 !== input.snapshot_sha256 || receipt.approved_head !== input.approved_head || receipt.transformer_version !== input.transformer_version || receipt.head_reachable !== true || receipt.current !== true || receipt.blocking_issues !== 0 || receipt.money_difference_cents !== "0" || !Array.isArray(receipt.decision_refs) || receipt.decision_refs.length === 0) blockers.push("receipt_invalid");
      if (!countKeys.every((key) => typeof receipt[key] === "string" && /^(0|[1-9][0-9]*)$/.test(receipt[key] as string))) blockers.push("receipt_counts");
      else if (BigInt(receipt.source_count as string) !== BigInt(receipt.target_count as string) + BigInt(receipt.held_count as string) + BigInt(receipt.structure_only_count as string)) blockers.push("receipt_counts");
    }
    if (seenCapabilities.size !== capabilityIds.length) blockers.push("capabilities_missing");
    for (const ref of CUTOVER_DECISION_REFS) if (!seenDecisions.has(ref)) blockers.push("decision_missing");
  }
  return blockers;
}

export function validateRollbackProof(input: unknown, mode: "pre_open" | "post_open"): { readonly status: "passed" | "blocked" } {
  const blocked = { status: "blocked" } as const;
  if (!isRecord(input) || input.mode !== mode || input.status !== "passed" || typeof input.snapshot_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(input.snapshot_sha256) || typeof input.approved_head !== "string" || !/^[a-f0-9]{40,64}$/.test(input.approved_head) || typeof input.contract_version !== "string" || !input.contract_version || typeof input.batch_ref !== "string" || !/^[a-zA-Z0-9_-]+$/.test(input.batch_ref) || !isUtcTimestamp(input.started_at) || !isUtcTimestamp(input.finished_at) || Date.parse(input.started_at) > Date.parse(input.finished_at) || input.source_frozen !== true || input.other_organizations_unchanged !== true) return blocked;
  for (const key of ["captured_new_events", "replayed_new_events", "missing_events", "money_duplicates", "fiscal_duplicates", "business_data_loss"]) if (typeof input[key] !== "string" || !/^(0|[1-9][0-9]*)$/.test(input[key] as string)) return blocked;
  if (input.captured_new_events !== input.replayed_new_events || input.missing_events !== "0" || input.money_duplicates !== "0" || input.fiscal_duplicates !== "0" || input.business_data_loss !== "0") return blocked;
  const { integrity_sha256, ...payload } = input;
  try { if (integrity_sha256 !== createHash("sha256").update(JSON.stringify(payload)).digest("hex")) return blocked; } catch { return blocked; }
  return { status: "passed" };
}
function hasAcceptedPending(input: Record<string, unknown>, countKey: string, idsKey: string, approvalsKey: string): boolean {
  const count = input[countKey];
  if (!Number.isSafeInteger(count) || (count as number) < 0) return false;
  if (count === 0) return true;
  const ids = input[idsKey];
  const approvals = input[approvalsKey];
  const evaluatedAt = input.evaluated_at_utc;
  if (!Array.isArray(ids) || !Array.isArray(approvals) || ids.length !== count || approvals.length !== count || !ids.every((id) => typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id)) || new Set(ids).size !== count || !isUtcTimestamp(evaluatedAt)) return false;
  return ids.every((id) => {
    const matches = approvals.filter((approval) => isRecord(approval) && approval.issue_id === id);
    if (matches.length !== 1 || !isRecord(matches[0])) return false;
    const approval = matches[0];
    return approval.written === true && typeof approval.responsible_ref === "string" && /^[a-zA-Z0-9_-]+$/.test(approval.responsible_ref) && isUtcTimestamp(approval.deadline_utc) && Date.parse(approval.deadline_utc) >= Date.parse(evaluatedAt);
  });
}

function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function validAreaApprovals(input: Record<string, unknown>): boolean {
  const areas = input.expected_areas;
  const approvals = input.area_approvals;
  if (!Array.isArray(areas) || areas.length === 0 || new Set(areas).size !== areas.length || !areas.every((area) => typeof area === "string" && /^[a-zA-Z0-9_-]+$/.test(area)) || !Array.isArray(approvals) || approvals.length !== areas.length || !isUtcTimestamp(input.evaluated_at_utc)) return false;
  const evaluationTime = Date.parse(input.evaluated_at_utc);
  return areas.every((area) => {
    const matches = approvals.filter((approval) => isRecord(approval) && approval.area === area);
    if (matches.length !== 1 || !isRecord(matches[0])) return false;
    const approval = matches[0];
    return approval.accepted === true && typeof approval.responsible_ref === "string" && /^[a-zA-Z0-9_-]+$/.test(approval.responsible_ref) && isUtcTimestamp(approval.at_utc) && Date.parse(approval.at_utc) <= evaluationTime;
  });
}
