import { apiRequest } from "../../services/api/client";
import type {
  ProviderAssignment,
  ProviderAssignmentBatch,
  ProviderAssignmentFilters,
  ProviderChangeInput,
  ProviderChangeReceipt,
  ProviderChangeRequest,
  ProviderChangeStatus,
  ProviderConnection,
  ProviderConnectionInput,
  ProviderCredentialKind,
  ProviderCredentialSummary,
} from "./provider-connections.types";

export type ProviderApiContext = {
  readonly tenantId: string;
  readonly token: string;
  readonly signal?: AbortSignal;
};

const connections = "/provider-connections";
const assignments = "/provider-assignments";
const changeRequests = "/provider-change-requests";
type LifecycleResult = Pick<ProviderConnection, "id" | "status" | "isDefault">;

export function listProviderConnections(context: ProviderApiContext) {
  return apiRequest<ProviderConnection[]>(connections, context);
}

export async function readProviderConnectionCatalog(context: ProviderApiContext) {
  const result = await apiRequest<ProviderConnection[] | { items: ProviderConnection[]; manageYardIds: readonly string[] | null }>(
    connections + "?includeAuthority=1", context,
  );
  return Array.isArray(result) ? { items: result, manageYardIds: [] } : result;
}

export function createProviderConnection(context: ProviderApiContext, body: ProviderConnectionInput) {
  return apiRequest<ProviderConnectionInput & { id: string; status: "draft" }>(
    connections, { ...context, method: "POST", body },
  );
}

export function saveProviderCredential(
  context: ProviderApiContext, id: string, kind: ProviderCredentialKind, value: string,
) {
  return apiRequest<ProviderCredentialSummary>(`${connections}/${encodeURIComponent(id)}/credentials`, {
    ...context, method: "PUT", body: { kind, value },
  });
}

export function generateProviderWebhookKey(context: ProviderApiContext, id: string) {
  return apiRequest<ProviderWebhookKeyProposal>(`${connections}/${encodeURIComponent(id)}/webhook-key`, {
    ...context, method: "POST",
  });
}

export type ProviderWebhookKeyProposal = { readonly webhookKey: string; readonly confirmationId: string };

export function confirmProviderWebhookKey(context: ProviderApiContext, id: string, confirmationId: string) {
  return apiRequest<{ confirmed: true }>(`${connections}/${encodeURIComponent(id)}/webhook-key`, {
    ...context, method: "POST", body: { confirmationId },
  });
}

export function activateProviderConnection(context: ProviderApiContext, id: string) {
  return apiRequest<LifecycleResult>(`${connections}/${encodeURIComponent(id)}/activate`, { ...context, method: "POST" });
}

export function setDefaultProviderConnection(context: ProviderApiContext, id: string) {
  return apiRequest<LifecycleResult>(`${connections}/${encodeURIComponent(id)}/default`, { ...context, method: "POST" });
}

export function retireProviderConnection(context: ProviderApiContext, id: string, reason: string) {
  return apiRequest<LifecycleResult>(`${connections}/${encodeURIComponent(id)}/retire`, {
    ...context, method: "POST", body: { reason },
  });
}

export function listProviderAssignments(context: ProviderApiContext, filters: ProviderAssignmentFilters) {
  const query = new URLSearchParams({ kind: filters.kind, environment: filters.environment });
  return apiRequest<ProviderAssignment[]>(`${assignments}?${query}`, context);
}

export function assignProviderToYards(context: ProviderApiContext, body: ProviderAssignmentBatch & { connectionId: string }) {
  return apiRequest<{ changed: number }>(assignments, { ...context, method: "POST", body });
}

export function endProviderAssignments(context: ProviderApiContext, body: ProviderAssignmentBatch & ProviderAssignmentFilters) {
  return apiRequest<{ changed: number }>(`${assignments}/end`, { ...context, method: "POST", body });
}

export function listProviderChangeRequests(context: ProviderApiContext, status?: ProviderChangeStatus) {
  const path = status ? `${changeRequests}?${new URLSearchParams({ status })}` : changeRequests;
  return apiRequest<ProviderChangeRequest[]>(path, context);
}

export function proposeProviderChange(context: ProviderApiContext, body: ProviderChangeInput) {
  return apiRequest<ProviderChangeReceipt>(changeRequests, { ...context, method: "POST", body });
}

export function confirmProviderChange(context: ProviderApiContext, request: Pick<ProviderChangeRequest, "id" | "stateHash">, reason: string) {
  return apiRequest<{ id: string; status: "applied" }>(`${changeRequests}/${encodeURIComponent(request.id)}/confirm`, {
    ...context, method: "POST", body: { reason, stateHash: request.stateHash },
  });
}

export function cancelProviderChange(context: ProviderApiContext, id: string, reason: string) {
  return apiRequest<{ id: string; status: "cancelled" }>(`${changeRequests}/${encodeURIComponent(id)}/cancel`, {
    ...context, method: "POST", body: { reason },
  });
}
