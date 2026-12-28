import { createHash } from "node:crypto";

import { PayoutError } from "../payouts/payout.types.js";
import type { parsePlatformPayoutShareVersionCreateBody } from "./platform-payout-share.controller.js";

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
type PublicShareVersion = ReturnType<typeof serializePlatformPayoutShareVersion>;

interface VersionCreateReceipt {
  request_fingerprint: string;
  result_rate_id: string;
  result_version: number;
  result_http_status: number;
  result_public_snapshot: PublicShareVersion;
}

export interface PlatformPayoutShareVersionCreateTransaction {
  findReceipt(actorUserId: string, clientActionId: string): Promise<VersionCreateReceipt | null>;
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
  insertReceipt(input: VersionCreateReceipt & { actorUserId: string; clientActionId: string }): Promise<void>;
}

export interface PlatformPayoutShareVersionCreateRepository {
  withVersionCreate<T>(
    tenantId: string,
    work: (tx: PlatformPayoutShareVersionCreateTransaction) => Promise<T>,
  ): Promise<T>;
}

export async function createPlatformPayoutShareVersion(
  repository: PlatformPayoutShareVersionCreateRepository,
  context: { tenantId: string; actorUserId: string },
  body: VersionCreateBody,
): Promise<{ status: number; data: PublicShareVersion }> {
  const tenantId = context.tenantId.toLowerCase();
  const { actorUserId } = context;
  const { rate_percent, reason, client_action_id } = body;
  const fingerprint = createHash("sha256").update(JSON.stringify([
    "VERSION_CREATE", tenantId, rate_percent, reason, client_action_id,
  ])).digest("hex");

  return repository.withVersionCreate(tenantId, async (tx) => {
    const previous = await tx.findReceipt(actorUserId, client_action_id);
    if (previous) {
      if (previous.request_fingerprint !== fingerprint) {
        throw new PayoutError(409, "client_action_conflict", "Client action was already used with different input.");
      }
      return { status: previous.result_http_status, data: previous.result_public_snapshot };
    }

    const lastVersion = await tx.findLatestVersionNumber();
    const draft = await tx.insertDraft({ actorUserId, rate_percent, reason, version: (lastVersion ?? 0) + 1 });
    const data = serializePlatformPayoutShareVersion(draft);
    const status = 201;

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
    await tx.insertReceipt({
      actorUserId,
      clientActionId: client_action_id,
      request_fingerprint: fingerprint,
      result_rate_id: draft.id,
      result_version: draft.version,
      result_http_status: status,
      result_public_snapshot: data,
    });
    return { status, data };
  });
}
