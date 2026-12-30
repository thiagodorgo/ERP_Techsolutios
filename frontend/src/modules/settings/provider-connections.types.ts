export type ProviderKind = "payment" | "invoice";
export type ProviderEnvironment = "sandbox" | "production";
export type ProviderCredentialKind = "api_token" | "webhook_secret";
export type ProviderConnectionStatus = "draft" | "active" | "retired";
export type ProviderChangeStatus = "pending" | "applied" | "cancelled" | "expired" | "stale";

export type ProviderConnectionInput = {
  kind: ProviderKind;
  provider: "stripe" | "asaas" | "focusnfe" | "nfeio" | "notagateway" | "plugnotas" | "webmaniabr";
  environment: ProviderEnvironment;
  label: string;
};

export type ProviderCredentialSummary = {
  configured: boolean;
  last4: string | null;
  updatedAt: string | null;
};

export type ProviderConnection = ProviderConnectionInput & {
  id: string;
  status: ProviderConnectionStatus;
  isDefault: boolean;
  adapterAvailable: boolean;
  credentials: Record<ProviderCredentialKind, ProviderCredentialSummary>;
  apiToken: ProviderCredentialSummary;
  webhookSecret: ProviderCredentialSummary;
  createdAt: string;
  updatedAt: string;
};

export type ProviderAssignmentFilters = {
  kind: ProviderKind;
  environment: ProviderEnvironment;
};

export type ProviderAssignment = {
  yardId: string;
  yardName: string;
  kind: ProviderKind;
  connectionId: string;
  assignedAt: string;
  source: "yard";
};

export type ProviderAssignmentBatch = {
  kind: ProviderKind;
  yardIds: readonly string[];
  reason: string;
};

type ProviderChangeTargets =
  | { operation: "activate_connection" | "set_default"; connectionId: string }
  | { operation: "rotate_credential"; connectionId: string; credentialKind: ProviderCredentialKind; value: string }
  | { operation: "assign_yards"; connectionId: string; yardIds: readonly string[] }
  | { operation: "end_assignments"; yardIds: readonly string[] };

export type ProviderChangeInput = ProviderChangeTargets & { clientActionId: string; reason: string };

export type ProviderChangeReceipt = {
  id: string;
  status: ProviderChangeStatus;
  expiresAt: string;
  stateHash: string;
};

export type ProviderChangeRequest = ProviderChangeReceipt & {
  operation: ProviderChangeTargets["operation"];
  kind: "payment";
  environment: "production";
  connectionId: string | null;
  yardIds: readonly string[];
  credentialKind: ProviderCredentialKind | null;
  reason: string;
  approvalBasis: "second_user" | "group_manager" | null;
  proposedBy: string;
  proposedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  confirmationAvailability?: "no_confirmer" | "ready";
  canConfirm: boolean;
};
