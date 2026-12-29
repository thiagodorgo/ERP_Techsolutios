import { env } from "../../config/env.js";
import { haversineMeters } from "../telemetry/haversine.js";
import { resolveAuthoritySession } from "./authority-portal.session.js";
import {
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
  readonly towVehicleLabel: string;
  readonly position: { readonly latitude: number; readonly longitude: number } | null;
  readonly capturedAt: string | null;
  readonly isStale: boolean;
  readonly yardLabel: string | null;
  readonly travel: TowTravelEstimate | null;
};

export type RemovalTrackingResult =
  | { readonly kind: "ok"; readonly value: RemovalTrackingView }
  | { readonly kind: "under_review" }
  | { readonly kind: "session_invalid" }
  | { readonly kind: "not_found" };

export class AuthorityRemovalTrackingService {
  constructor(
    private readonly deps: {
      readonly tenantId: string;
      readonly sessionSecret: string;
      readonly repository: AuthorityRemovalTrackingRepository;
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
    return record ? { kind: "ok", value: toTrackingView(record, this.deps.now?.() ?? Date.now()) } : { kind: "not_found" };
  }
}

function toTrackingView(record: RemovalTrackingRecord, nowMs: number): RemovalTrackingView {
  // A chegada confirmada no pátio encerra o acompanhamento antes da finalização do despacho.
  const dispatchEnded = TERMINAL_DISPATCH_STATUSES.has(record.status);
  const terminal = dispatchEnded || record.yardArrived;
  const capturedAt = terminal ? null : record.capturedAt;
  const hasPosition = !terminal && record.latitude !== null && record.longitude !== null;
  const hasYard = record.yardLatitude !== null && record.yardLongitude !== null;
  const distanceKm = hasPosition && hasYard
    ? haversineMeters(
        { lat: record.latitude!, lng: record.longitude! },
        { lat: record.yardLatitude!, lng: record.yardLongitude! },
      ) / 1_000
    : null;
  return {
    status: !dispatchEnded && record.yardArrived ? "arrived" : record.status,
    terminal,
    driverLabel: record.driverLabel,
    towVehicleLabel: record.towVehicleLabel,
    position: hasPosition ? { latitude: record.latitude!, longitude: record.longitude! } : null,
    capturedAt: capturedAt?.toISOString() ?? null,
    isStale: !terminal && (capturedAt === null || nowMs - capturedAt.getTime() > STALE_THRESHOLD_MS),
    yardLabel: record.yardLabel,
    travel: estimateTowTravel(distanceKm),
  };
}

let singleton: Promise<AuthorityRemovalTrackingService> | undefined;

export async function createDefaultAuthorityRemovalTrackingService(): Promise<AuthorityRemovalTrackingService> {
  singleton ??= (async () => {
    const repository = env.CORE_SAAS_PERSISTENCE === "prisma"
      ? await createPrismaAuthorityRemovalTrackingRepository()
      : ({ findOwnTracking: async () => undefined } satisfies AuthorityRemovalTrackingRepository);
    return new AuthorityRemovalTrackingService({
      tenantId: env.PORTAL_TENANT_ID,
      sessionSecret: env.PORTAL_AUTHORITY_SESSION_SECRET,
      repository,
    });
  })();
  return singleton;
}

export function resetAuthorityRemovalTrackingRuntimeForTests(): void {
  singleton = undefined;
}
