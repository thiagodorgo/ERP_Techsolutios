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
