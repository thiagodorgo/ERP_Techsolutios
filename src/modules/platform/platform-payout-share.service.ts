import { createHash } from "node:crypto";

import { PayoutError } from "../payouts/payout.types.js";
import type {
  parsePlatformPayoutShareActivateBody,
  parsePlatformPayoutShareContractApproveBody,
  parsePlatformPayoutShareVersionCreateBody,
} from "./platform-payout-share.controller.js";

interface ShareState {
  rate_percent: string;
  status: string;
  version: number;
  contract_approved_at: Date | null;
}

interface ShareVersion extends ShareState {
  id: string;
  effective_from: Date | null;
  updated_at: Date;
}

export function serializePlatformPayoutShareVersion(row: ShareVersion) {
  return {
    id: row.id,
    rate_percent: row.rate_percent,
    status: row.status,
    version: row.version,
    effective_from: row.effective_from?.toISOString() ?? null,
    contract_approved_at: row.contract_approved_at?.toISOString() ?? null,
    contract_approval_present: row.contract_approved_at !== null,
    updated_at: row.updated_at.toISOString(),
  };
}

type ShareOperation = {
  after: ShareState;
  reason: string;
} & (
  | { action: "payout_share_rate.create"; before: null }
  | { action: "payout_share_rate.contract_approve" | "payout_share_rate.activate"; before: ShareState }
);

function snapshot(row: ShareState, includeApproval: boolean) {
  const fields = {
    rate_percent: row.rate_percent,
    status: row.status,
    version: row.version,
  };
  if (!includeApproval) return fields;
  return {
    rate_percent: row.rate_percent,
    status: row.status,
    version: row.version,
    contract_approval_present: row.contract_approved_at !== null,
  };
}

export function serializePlatformPayoutShareAudit(operation: ShareOperation) {
  const includeApproval = operation.action === "payout_share_rate.contract_approve";
  return {
    before: operation.before === null ? null : snapshot(operation.before, includeApproval),
    after: snapshot(operation.after, includeApproval),
    outcome: "success" as const,
    reason: operation.reason,
  };
}

type VersionCreateBody = ReturnType<typeof parsePlatformPayoutShareVersionCreateBody>;
type ContractApproveBody = ReturnType<typeof parsePlatformPayoutShareContractApproveBody>;
type ActivateBody = ReturnType<typeof parsePlatformPayoutShareActivateBody>;
type PublicShareVersion = ReturnType<typeof serializePlatformPayoutShareVersion>;
type ShareContext = { tenantId: string; actorUserId: string };
type ShareResult = { status: number; data: PublicShareVersion };

export type PlatformPayoutShareVersionChangeKind = "CONTRACT_APPROVE" | "ACTIVATE";

interface ShareReceipt {
  request_fingerprint: string;
  result_rate_id: string;
  result_version: number;
  result_http_status: number;
  result_public_snapshot: PublicShareVersion;
}

interface ShareWriteTransaction {
  findReceipt(actorUserId: string, clientActionId: string): Promise<ShareReceipt | null>;
  insertReceipt(input: ShareReceipt & { actorUserId: string; clientActionId: string }): Promise<void>;
}

export interface PlatformPayoutShareVersionCreateTransaction extends ShareWriteTransaction {
  findLatestVersionNumber(): Promise<number | null>;
  insertDraft(input: {
    actorUserId: string;
    rate_percent: string;
    reason: string;
    version: number;
  }): Promise<ShareVersion>;
  insertAudit(input: {
    actorUserId: string;
    rateId: string;
    metadata: ReturnType<typeof serializePlatformPayoutShareAudit>;
  }): Promise<void>;
}

export interface PlatformPayoutShareVersionCreateRepository {
  withVersionCreate<T>(
    tenantId: string,
    work: (tx: PlatformPayoutShareVersionCreateTransaction) => Promise<T>,
  ): Promise<T>;
}

interface DraftChange {
  actorUserId: string;
  id: string;
  at: Date;
}

export interface PlatformPayoutShareVersionChangeTransaction extends ShareWriteTransaction {
  findVersion(id: string): Promise<ShareVersion | null>;
  approveDraft(input: DraftChange): Promise<ShareVersion>;
  activateDraft(input: DraftChange & { reason: string }): Promise<ShareVersion>;
  insertAudit(input: {
    actorUserId: string;
    rateId: string;
    action: Exclude<ShareOperation["action"], "payout_share_rate.create">;
    metadata: ReturnType<typeof serializePlatformPayoutShareAudit>;
  }): Promise<void>;
}

export interface PlatformPayoutShareVersionChangeRepository {
  withVersionChange<T>(
    tenantId: string,
    kind: PlatformPayoutShareVersionChangeKind,
    work: (tx: PlatformPayoutShareVersionChangeTransaction) => Promise<T>,
  ): Promise<T>;
}

async function recordShareOperation(
  tx: ShareWriteTransaction,
  actorUserId: string,
  clientActionId: string,
  fingerprintFields: string[],
  perform: () => Promise<ShareResult>,
): Promise<ShareResult> {
  const fingerprint = createHash("sha256").update(JSON.stringify(fingerprintFields)).digest("hex");
  const previous = await tx.findReceipt(actorUserId, clientActionId);
  if (previous) {
    if (previous.request_fingerprint !== fingerprint) {
      throw new PayoutError(409, "client_action_conflict", "Client action was already used with different input.");
    }
    return { status: previous.result_http_status, data: previous.result_public_snapshot };
  }

  const result = await perform();
  await tx.insertReceipt({
    actorUserId,
    clientActionId,
    request_fingerprint: fingerprint,
    result_rate_id: result.data.id,
    result_version: result.data.version,
    result_http_status: result.status,
    result_public_snapshot: result.data,
  });
  return result;
}

export async function createPlatformPayoutShareVersion(
  repository: PlatformPayoutShareVersionCreateRepository,
  context: ShareContext,
  body: VersionCreateBody,
): Promise<ShareResult> {
  const tenantId = context.tenantId.toLowerCase();
  const { actorUserId } = context;
  const { rate_percent, reason, client_action_id } = body;

  return repository.withVersionCreate(tenantId, (tx) => recordShareOperation(
    tx, actorUserId, client_action_id, ["VERSION_CREATE", tenantId, rate_percent, reason, client_action_id],
    async () => {
      const lastVersion = await tx.findLatestVersionNumber();
      const draft = await tx.insertDraft({ actorUserId, rate_percent, reason, version: (lastVersion ?? 0) + 1 });
      await tx.insertAudit({
        actorUserId,
        rateId: draft.id,
        metadata: serializePlatformPayoutShareAudit({
          action: "payout_share_rate.create",
          before: null,
          after: draft,
          reason,
        }),
      });
      return { status: 201, data: serializePlatformPayoutShareVersion(draft) };
    },
  ));
}

type ShareChange = { kind: "CONTRACT_APPROVE"; body: ContractApproveBody } | { kind: "ACTIVATE"; body: ActivateBody };

function changePlatformPayoutShareVersion(
  repository: PlatformPayoutShareVersionChangeRepository,
  context: ShareContext,
  rateId: string,
  change: ShareChange,
): Promise<ShareResult> {
  const tenantId = context.tenantId.toLowerCase();
  const id = rateId.toLowerCase();
  const { actorUserId } = context;
  const { kind, body } = change;
  const { reason, client_action_id } = body;
  const fingerprintFields = [kind, tenantId, id, reason, client_action_id];
  if (change.kind === "CONTRACT_APPROVE") fingerprintFields.push(change.body.approval_reference);

  return repository.withVersionChange(tenantId, kind, (tx) => recordShareOperation(
    tx, actorUserId, client_action_id, fingerprintFields, async () => {
      const before = await tx.findVersion(id);
      if (!before) {
        throw new PayoutError(404, "rate_not_found", "Platform payout share version was not found.");
      }
      if (before.status !== "DRAFT") {
        throw new PayoutError(422, "not_draft", "Platform payout share version must be a draft.");
      }
      if (kind === "ACTIVATE" && before.rate_percent !== "0.000000" && before.contract_approved_at === null) {
        throw new PayoutError(422, "contract_approval_required", "Contract approval is required for a nonzero rate.");
      }

      const input = { actorUserId, id, at: new Date() };
      const after = kind === "CONTRACT_APPROVE"
        ? await tx.approveDraft(input)
        : await tx.activateDraft({ ...input, reason });
      const action = kind === "CONTRACT_APPROVE" ? "payout_share_rate.contract_approve" : "payout_share_rate.activate";
      await tx.insertAudit({
        actorUserId, rateId: id, action, metadata: serializePlatformPayoutShareAudit({ action, before, after, reason }),
      });
      return { status: 200, data: serializePlatformPayoutShareVersion(after) };
    },
  ));
}

export function approvePlatformPayoutShareContract(
  repository: PlatformPayoutShareVersionChangeRepository,
  context: ShareContext,
  rateId: string,
  body: ContractApproveBody,
): Promise<ShareResult> {
  return changePlatformPayoutShareVersion(repository, context, rateId, { kind: "CONTRACT_APPROVE", body });
}

export function activatePlatformPayoutShareVersion(
  repository: PlatformPayoutShareVersionChangeRepository,
  context: ShareContext,
  rateId: string,
  body: ActivateBody,
): Promise<ShareResult> {
  return changePlatformPayoutShareVersion(repository, context, rateId, { kind: "ACTIVATE", body });
}

export interface PlatformPayoutShareReadRepository {
  findActive(tenantId: string): Promise<ShareVersion | null | undefined>;
  listVersions(tenantId: string): Promise<readonly ShareVersion[] | undefined>;
}

function requireOrganization<T>(result: T | undefined): T {
  if (result === undefined) {
    throw new PayoutError(404, "org_not_found", "Organization was not found.");
  }
  return result;
}

export async function getActivePlatformPayoutShare(
  repository: PlatformPayoutShareReadRepository,
  tenantId: string,
): Promise<PublicShareVersion | null> {
  const version = requireOrganization(await repository.findActive(tenantId.toLowerCase()));
  return version === null ? null : serializePlatformPayoutShareVersion(version);
}

export async function listPlatformPayoutShareVersions(
  repository: PlatformPayoutShareReadRepository,
  tenantId: string,
): Promise<PublicShareVersion[]> {
  const versions = requireOrganization(await repository.listVersions(tenantId.toLowerCase()));
  return versions.map(serializePlatformPayoutShareVersion);
}
