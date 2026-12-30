import { createHash } from "node:crypto";

import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import type { LegacyCloseoutRepository } from "./closeout.repository.js";
import {
  CLOSEOUT_FINAL_CONFIRMATION_ROLES,
  CLOSEOUT_POST_CUTOVER_DOMAINS,
  CLOSEOUT_PROOF_KINDS,
  type CloseoutAccessProbeKind,
  type CloseoutBlockCode,
  type CloseoutDomainState,
  type CloseoutProof,
  type LegacyCloseoutChecklistInput,
  type LegacyCloseoutEvaluation,
  type LegacyCloseoutReceipt,
} from "./closeout.types.js";

export const FOLLOWUP_REQUIRED_DAYS = 5;
export const ACTIVE_FLOW_COUNT = 89;
export const REQUIRED_POST_CUTOVER_DOMAINS = CLOSEOUT_POST_CUTOVER_DOMAINS;
export const REQUIRED_FINAL_CONFIRMATIONS = CLOSEOUT_FINAL_CONFIRMATION_ROLES;
export const REQUIRED_PROOFS = CLOSEOUT_PROOF_KINDS;

/** Allowlist positiva da auditoria do fechamento: só agregados e códigos. */
export const CLOSEOUT_AUDIT_METADATA_KEYS = [
  "evidenceSha256",
  "cutoverReceiptSha256",
  "approvedHead",
  "openedAt",
  "businessDayCount",
  "confirmationRoles",
  "proofKinds",
  "activeFlowCount",
  "acceptedPendingCodes",
  "retentionMode",
] as const;

const SHA256 = /^[0-9a-f]{64}$/;
const GIT_SHA = /^[0-9a-f]{40,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = stable((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function computeCloseoutEvidenceSha256(input: LegacyCloseoutChecklistInput): string {
  return createHash("sha256").update(JSON.stringify(stable(input)), "utf8").digest("hex");
}

function assertShape(condition: unknown, code: string): asserts condition {
  if (!condition) throw new CloseoutValidationError(code);
}

export class CloseoutValidationError extends Error {
  constructor(readonly code: string) {
    super(`closeout_validation:${code}`);
    this.name = "CloseoutValidationError";
  }
}

function verifyDailyReceipts(
  input: LegacyCloseoutChecklistInput,
  openedAtMs: number,
  nowMs: number,
  blockers: CloseoutBlockCode[],
) {
  const receipts = input.businessDayReceipts;
  if (receipts.length !== FOLLOWUP_REQUIRED_DAYS
    || !Array.isArray(input.approvedBusinessDaysUtc)
    || input.approvedBusinessDaysUtc.length !== FOLLOWUP_REQUIRED_DAYS) {
    blockers.push("followup_days");
    return;
  }
  let previous = -Infinity;
  for (const [index, receipt] of receipts.entries()) {
    if (receipt.businessDayUtc !== input.approvedBusinessDaysUtc[index]
      || receipt.approvedHead !== input.approvedHead
      || receipt.cutoverReceiptSha256 !== input.cutoverReceiptSha256) {
      blockers.push("followup_days");
      return;
    }
    const dayMs = Date.parse(`${receipt.businessDayUtc}T00:00:00.000Z`);
    if (!ISO_DATE.test(receipt.businessDayUtc) || !Number.isFinite(dayMs)
      || new Date(dayMs).toISOString().slice(0, 10) !== receipt.businessDayUtc
      || dayMs <= openedAtMs || dayMs > nowMs) {
      blockers.push("followup_days");
      return;
    }
    if (dayMs <= previous) {
      blockers.push("followup_days");
      return;
    }
    previous = dayMs;
    for (const domain of REQUIRED_POST_CUTOVER_DOMAINS) {
      const state: CloseoutDomainState | undefined = receipt.domains[domain];
      if (state !== "passed" && state !== "accepted_pending") {
        blockers.push("post_cutover_domain");
        return;
      }
    }
  }
}

function verifyConfirmations(confirmations: readonly LegacyCloseoutChecklistInput["finalConfirmations"][number][], blockers: CloseoutBlockCode[]) {
  const seen = new Set<string>();
  let digest: string | undefined;
  for (const confirmation of confirmations) {
    if (!REQUIRED_FINAL_CONFIRMATIONS.some((role) => role === confirmation.role)) {
      blockers.push("final_confirmation");
      return;
    }
    if (seen.has(confirmation.role) || !confirmation.written || !SHA256.test(confirmation.digestSha256)
      || !Number.isFinite(Date.parse(confirmation.atUtc))) {
      blockers.push("final_confirmation");
      return;
    }
    seen.add(confirmation.role);
    digest ??= confirmation.digestSha256;
    if (confirmation.digestSha256 !== digest) {
      blockers.push("final_confirmation");
      return;
    }
  }
  if (seen.size !== REQUIRED_FINAL_CONFIRMATIONS.length) blockers.push("final_confirmation");
}

function verifyProofs(proofs: readonly CloseoutProof[], blockers: CloseoutBlockCode[]) {
  const seen = new Set<string>();
  for (const requiredProof of proofs) {
    if (!REQUIRED_PROOFS.some((kind) => kind === requiredProof.kind) || seen.has(requiredProof.kind)
      || requiredProof.status !== "passed" || !SHA256.test(requiredProof.digestSha256)) {
      blockers.push("cutover_proof");
      return;
    }
    seen.add(requiredProof.kind);
  }
  if (seen.size !== REQUIRED_PROOFS.length) blockers.push("cutover_proof");
}

function verifyAccessProbes(
  probes: readonly LegacyCloseoutChecklistInput["accessProbes"][number][],
  blockers: CloseoutBlockCode[],
) {
  const seen = new Set<CloseoutAccessProbeKind>();
  for (const probe of probes) {
    if ((probe.kind !== "history_authorized" && probe.kind !== "history_unauthorized") || seen.has(probe.kind)) {
      blockers.push("access_probe");
      return;
    }
    seen.add(probe.kind);
    if (probe.kind === "history_authorized" && probe.outcome !== "passed") {
      blockers.push("access_probe");
      return;
    }
    if (probe.kind === "history_unauthorized") {
      if (probe.outcome !== "denied") {
        blockers.push("access_probe");
        return;
      }
    }
    if (!SHA256.test(probe.digestSha256) || !Number.isFinite(Date.parse(probe.atUtc))) {
      blockers.push("access_probe");
      return;
    }
  }
  if (seen.size !== 2) blockers.push("access_probe");
}

/** Pure evaluator: falha fechada, sem relógio próprio a não ser o `now` recebido. */
export function evaluateLegacyCloseout(input: LegacyCloseoutChecklistInput, now: Date): LegacyCloseoutEvaluation {
  assertShape(input !== null && typeof input === "object", "invalid_input");
  assertShape(UUID.test(input.batchId), "batch_id_invalid");
  assertShape(UUID.test(input.clientActionId), "client_action_id_invalid");
  assertShape(GIT_SHA.test(input.approvedHead), "approved_head_invalid");
  assertShape(SHA256.test(input.cutoverReceiptSha256), "cutover_receipt_invalid");
  assertShape(Number.isFinite(Date.parse(input.openedAt)), "opened_at_invalid");
  assertShape(SHA256.test(input.activeFlowReceiptSha256), "active_flow_receipt_invalid");
  assertShape(SHA256.test(input.temporaryCredentialsDigest), "credentials_digest_invalid");
  assertShape(Array.isArray(input.businessDayReceipts)
    && Array.isArray(input.finalConfirmations) && Array.isArray(input.proofs)
    && Array.isArray(input.accessProbes) && Array.isArray(input.incidents), "invalid_input");
  assertShape(Number.isSafeInteger(input.activeFlowCount) && input.activeFlowCount >= 0, "active_flow_count_invalid");
  const orphans = input.orphanCounts;
  assertShape(Number.isSafeInteger(orphans.orphanProcesses) && Number.isSafeInteger(orphans.orphanTestDatabases)
    && Number.isSafeInteger(orphans.orphanJobs), "orphan_counts_invalid");

  const openedAtMs = Date.parse(input.openedAt);
  const blockers: CloseoutBlockCode[] = [];

  verifyDailyReceipts(input, openedAtMs, now.getTime(), blockers);
  verifyConfirmations(input.finalConfirmations, blockers);
  verifyProofs(input.proofs, blockers);
  verifyAccessProbes(input.accessProbes, blockers);

  if (input.activeFlowCount !== ACTIVE_FLOW_COUNT) blockers.push("active_flow_count");
  if (input.temporaryCredentials !== "revoked"
    || orphans.orphanProcesses !== 0 || orphans.orphanTestDatabases !== 0 || orphans.orphanJobs !== 0) {
    blockers.push("credentials_and_orphans");
  }
  if (input.retentionMode !== "retain_indefinitely") blockers.push("retention_mode");

  for (const incident of input.incidents) {
    if (incident.severity === "grave" && incident.state !== "resolved") {
      if (incident.state !== "accepted_pending" || !incident.responsibleRef?.trim() || !ISO_DATE.test(incident.deadlineUtc ?? "")) {
        blockers.push("grave_incident");
      }
    }
  }

  const acceptedPendingCodes = input.incidents
    .filter((incident) => incident.state === "accepted_pending" && !blockers.includes("grave_incident"))
    .map((incident) => incident.code);

  if (blockers.length > 0) {
    return {
      batchId: input.batchId,
      closed: false,
      blockedBy: [...new Set(blockers)],
      evidenceSha256: computeCloseoutEvidenceSha256(input),
      acceptedPendingCodes,
      closedAt: null,
    };
  }

  return {
    batchId: input.batchId,
    closed: true,
    blockedBy: [],
    evidenceSha256: computeCloseoutEvidenceSha256(input),
    acceptedPendingCodes,
    closedAt: now.toISOString(),
  };
}

/** Metadados da auditoria por allowlist positiva — apenas chaves de CLOSEOUT_AUDIT_METADATA_KEYS. */
export function legacyCloseoutAuditMetadata(evaluation: LegacyCloseoutEvaluation): Record<string, unknown> {
  return {
    evidenceSha256: evaluation.evidenceSha256,
    acceptedPendingCodes: evaluation.acceptedPendingCodes,
  };
}

export class LegacyCloseoutHttpError extends Error {
  readonly code = "LEGACY_CLOSEOUT_ERROR";
  constructor(readonly statusCode: number, readonly reason: string) {
    super("O fechamento do lote não pôde ser concluído.");
    this.name = "LegacyCloseoutHttpError";
  }
}

function requirePermission(actor: AuthenticatedActor, permission: string): void {
  if (!actor.permissions.includes(permission as never)) {
    throw new LegacyCloseoutHttpError(403, "permission_required");
  }
}

export class LegacyCloseoutService {
  constructor(
    private readonly repository: LegacyCloseoutRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async close(actor: AuthenticatedActor, input: LegacyCloseoutChecklistInput): Promise<LegacyCloseoutReceipt> {
    requirePermission(actor, "platform:legacy-import:run");
    const isPlatform = actor.roles.some((role) => role === "platform_admin" || role === "super_admin");
    if (!isPlatform) throw new LegacyCloseoutHttpError(403, "platform_role_required");

    const evaluation = evaluateLegacyCloseout(input, this.now());
    if (!evaluation.closed) {
      throw new LegacyCloseoutHttpError(422, evaluation.blockedBy[0] ?? "closeout_blocked");
    }
    return this.repository.closeAtomically(actor.tenantId, actor.userId, evaluation);
  }
}
