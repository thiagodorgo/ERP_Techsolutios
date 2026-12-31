import { apiRequest } from "../../../services/api/client";

export type VehicleRate = Readonly<{
  id: string;
  rate_percent: string;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  version: number;
  effective_from: string | null;
  contract_approval_present: boolean;
}>;

export type VehicleEnvironment = "test" | "live";

export type VehicleConfiguration = Readonly<{
  environment: VehicleEnvironment;
  active_rate: VehicleRate | null;
  rate_versions: readonly VehicleRate[];
  credential: { mask: string; installed_at: string } | null;
  binding: { status: "confirmed" | "revoked"; version: number; account_mask: string; verified_with_current_credential: boolean } | null;
  methods: readonly { method: "pix" | "boleto" | "credit" | "debit"; capable: boolean; enabled: boolean }[];
  owner_release: boolean;
  connection_test_available: boolean;
}>;

export type VehicleMarginReportRow = Readonly<{
  month: string;
  yardId: string | null;
  yardName?: string;
  count: number;
  receivedCents?: number;
  estimatedMarginCents?: number | null;
  rateVersion?: number | null;
  charged: false;
}>;

export type VehicleDirectMarginReportRow = Readonly<{
  receiptRef: string;
  month: string;
  yardId: string;
  yardName: string;
  serviceCents: number;
  processingFeeCents: number | null;
  ratePercent: string;
  originalMarginCents: number;
  adjustmentCents: number;
  receivedMarginCents: number;
  state: "reconciling" | "received" | "disputed";
}>;

export type VehicleMarginReport = Readonly<{
  rows: readonly VehicleMarginReportRow[];
  directRows?: readonly VehicleDirectMarginReportRow[];
  emptyScopeTotal?: Readonly<{ receivedCents: number; estimatedMarginCents: number }>;
  directScopeTotals?: readonly Readonly<{
    month: string | null;
    yardId: string | null;
    originalMarginCents: number;
    netMarginCents: number;
    receivedMarginCents: number;
    pendingMarginCents: number;
    disputedMarginCents: number;
  }>[];
  scopeTotals?: readonly Readonly<{
    month: string | null;
    yardId: string | null;
    receivedCents: number;
    estimatedMarginCents: number | null;
  }>[];
}>;

const configurationPath = (tenantId: string, environment: VehicleEnvironment) =>
  `/platform/tenants/${encodeURIComponent(tenantId)}/vehicle-connect/${environment}`;
const ratePath = (tenantId: string) => `/platform/tenants/${encodeURIComponent(tenantId)}/payout-share-rate/versions`;

export async function readVehicleConfiguration(tenantId: string, environment: VehicleEnvironment, signal?: AbortSignal) {
  const { data } = await apiRequest<{ data: VehicleConfiguration }>(configurationPath(tenantId, environment), { method: "GET", signal });
  return data;
}

export async function readVehicleMarginReport(tenantId: string | null, signal?: AbortSignal) {
  const path = tenantId ? `/platform/vehicle-margins?tenantId=${encodeURIComponent(tenantId)}` : "/me/vehicle-margins";
  const { data } = await apiRequest<{ data: VehicleMarginReport }>(path, { method: "GET", signal });
  return data;
}

export async function saveVehicleRate(tenantId: string, rate: { percent: string; reason: string; actionId: string }) {
  const { data } = await apiRequest<{ data: VehicleRate }>(ratePath(tenantId), {
    method: "POST",
    body: { rate_percent: rate.percent, reason: rate.reason, client_action_id: rate.actionId },
  });
  return data;
}

export async function approveVehicleRate(tenantId: string, id: string, values: { reason: string; reference: string; actionId: string }) {
  const { data } = await apiRequest<{ data: VehicleRate }>(`${ratePath(tenantId)}/${encodeURIComponent(id)}/contract-approval`, {
    method: "POST",
    body: { reason: values.reason, approval_reference: values.reference, client_action_id: values.actionId },
  });
  return data;
}

export async function publishVehicleRate(tenantId: string, id: string, values: { reason: string; actionId: string }) {
  const { data } = await apiRequest<{ data: VehicleRate }>(`${ratePath(tenantId)}/${encodeURIComponent(id)}/activate`, {
    method: "POST",
    body: { reason: values.reason, client_action_id: values.actionId },
  });
  return data;
}

export async function probeVehicleConfiguration(tenantId: string, environment: VehicleEnvironment) {
  const { data } = await apiRequest<{ data: { ok: boolean } }>(`${configurationPath(tenantId, environment)}/test-connection`, { method: "POST" });
  return data;
}
