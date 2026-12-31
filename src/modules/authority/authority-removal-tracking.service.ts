import { env } from "../../config/env.js";
import { haversineMeters } from "../telemetry/haversine.js";
import { resolveAuthoritySession } from "./authority-portal.session.js";
import {
  REMOVAL_AWAITING_TOW,
  REMOVAL_UNDER_REVIEW,
  createPrismaAuthorityRemovalTrackingRepository,
  type AuthorityRemovalTrackingRepository,
  type RemovalTrackingRecord,
} from "./authority-removal-tracking.repository.js";

export const AVERAGE_URBAN_SPEED_KMH = 28;
const STALE_THRESHOLD_MS = 15 * 60 * 1000;
const TERMINAL_DISPATCH_STATUSES = new Set(["completed", "cancelled", "failed"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type TowTravelEstimate = {
  readonly distanceKm: number;
  readonly durationMinutes: number;
  readonly distanceLabel: string;
  readonly durationLabel: string;
};

export function estimateTowTravel(distanceKm: number | null): TowTravelEstimate | null {
  if (distanceKm === null || !Number.isFinite(distanceKm) || distanceKm < 0) return null;
  const durationMinutes = Math.max(1, Math.round((distanceKm / AVERAGE_URBAN_SPEED_KMH) * 60));
  const distanceValue = distanceKm < 10 ? distanceKm.toFixed(1) : String(Math.round(distanceKm));
  return {
    distanceKm,
    durationMinutes,
    distanceLabel: `~${distanceValue} km (linha reta)`,
    durationLabel: `~${durationMinutes} min (estimado, sem trânsito)`,
  };
}

export type RemovalTrackingView = {
  readonly status: string;
  readonly terminal: boolean;
  readonly driverLabel: string;
  readonly towVehicleLabel: string | null;
  readonly position: { readonly latitude: number; readonly longitude: number } | null;
  readonly capturedAt: string | null;
  readonly isStale: boolean;
  readonly yardLabel: string | null;
  readonly travel: TowTravelEstimate | null;
};

export type RemovalTrackingResult =
  | { readonly kind: "ok"; readonly value: RemovalTrackingView }
  | { readonly kind: "status_only"; readonly status: string; readonly terminal: boolean }
  | { readonly kind: "under_review" }
  | { readonly kind: "awaiting_tow" }
  | { readonly kind: "session_invalid" }
  | { readonly kind: "not_found" };

export class AuthorityRemovalTrackingService {
  constructor(
    private readonly deps: {
      readonly tenantId: string;
      readonly sessionSecret: string;
      readonly repository: AuthorityRemovalTrackingRepository;
      readonly canShowTracking: (tenantId: string, at: Date) => Promise<boolean>;
      readonly now?: () => number;
    },
  ) {}

  async getRemovalTracking(input: { readonly authorization?: string; readonly requestId: string }): Promise<RemovalTrackingResult> {
    const session = await resolveAuthoritySession(input.authorization, this.deps.sessionSecret);
    if (!session) return { kind: "session_invalid" };
    if (!UUID_PATTERN.test(input.requestId)) return { kind: "not_found" };
    const record = await this.deps.repository.findOwnTracking({
      tenantId: this.deps.tenantId,
      credentialId: session.credentialId,
      requestId: input.requestId,
    });
    if (record === REMOVAL_UNDER_REVIEW) return { kind: "under_review" };
    if (record === REMOVAL_AWAITING_TOW) return { kind: "awaiting_tow" };
    if (!record) return { kind: "not_found" };
    const nowMs = this.deps.now?.() ?? Date.now();
    const dispatchEnded = TERMINAL_DISPATCH_STATUSES.has(record.status);
    const terminal = dispatchEnded || record.yardArrived;
    const status = !dispatchEnded && record.yardArrived ? "arrived" : record.status;
    const allowed = await this.deps.canShowTracking(this.deps.tenantId, new Date(nowMs)).catch(() => false);
    if (!allowed) return { kind: "status_only", status, terminal };
    return { kind: "ok", value: toTrackingView(record, nowMs, status, terminal) };
  }
}

function toTrackingView(record: RemovalTrackingRecord, nowMs: number, status: string, terminal: boolean): RemovalTrackingView {
  const isTracking = status === "on_route" && !terminal;
  const capturedAt = isTracking ? record.capturedAt : null;
  const hasPosition = isTracking && record.latitude !== null && record.longitude !== null;
  const hasYard = record.yardLatitude !== null && record.yardLongitude !== null;
  const distanceKm = hasPosition && hasYard
    ? haversineMeters(
        { lat: record.latitude!, lng: record.longitude! },
        { lat: record.yardLatitude!, lng: record.yardLongitude! },
      ) / 1_000
    : null;
  return {
    status,
    terminal,
    driverLabel: record.driverLabel,
    towVehicleLabel: record.towVehicleLabel,
    position: hasPosition ? { latitude: record.latitude!, longitude: record.longitude! } : null,
    capturedAt: capturedAt?.toISOString() ?? null,
    isStale: isTracking && (capturedAt === null || nowMs - capturedAt.getTime() > STALE_THRESHOLD_MS),
    yardLabel: record.yardLabel,
    travel: estimateTowTravel(distanceKm),
  };
}

let singleton: Promise<AuthorityRemovalTrackingService> | undefined;

export async function createDefaultAuthorityRemovalTrackingService(): Promise<AuthorityRemovalTrackingService> {
  singleton ??= (async () => {
    const repository = env.CORE_SAAS_PERSISTENCE === "prisma"
      ? await createPrismaAuthorityRemovalTrackingRepository()
      : undefined;
    return new AuthorityRemovalTrackingService({
      tenantId: env.PORTAL_TENANT_ID,
      sessionSecret: env.PORTAL_AUTHORITY_SESSION_SECRET,
      repository: repository ?? { findOwnTracking: async () => undefined },
      canShowTracking: (tenantId, at) => repository?.canShowTracking(tenantId, at) ?? Promise.resolve(false),
    });
  })();
  return singleton;
}

export function resetAuthorityRemovalTrackingRuntimeForTests(): void {
  singleton = undefined;
}
