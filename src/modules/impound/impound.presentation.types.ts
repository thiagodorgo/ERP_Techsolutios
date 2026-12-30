import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type {
  NotificationChannel,
  NotificationStatus,
} from "./impound.notifications.types.js";

export type PresentationActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type ImpoundPresentation = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly releaseId: string;
  readonly dueAt: Date;
  readonly notificationId?: string;
  readonly version: number;
  readonly presentedAt?: Date;
  readonly presentedBy?: string;
  readonly presentedReason?: string;
  readonly closureProofId?: string;
  readonly voidedAt?: Date;
  readonly voidedBy?: string;
  readonly voidReason?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export const PRESENTATION_SNAPSHOT_FIELDS = [
  "vehiclePlate", "vehicleBrand", "vehicleModel", "vehicleColor", "vehicleChassis", "vehicleRenavam",
  "ownerName", "ownerDocument", "ownerCnh", "ownerPhone", "ownerPostalCode", "ownerStreet",
  "ownerNumber", "ownerComplement", "ownerNeighborhood", "ownerCity", "ownerState",
  "releasedAt", "dueAt", "repair", "note",
] as const;

export type PresentationSnapshotField = (typeof PRESENTATION_SNAPSHOT_FIELDS)[number];
export type PresentationSnapshot = Partial<Record<PresentationSnapshotField, string | null>>;

export const PRESENTATION_PERSONAL_FIELDS: ReadonlySet<PresentationSnapshotField> = new Set([
  "ownerName", "ownerDocument", "ownerCnh", "ownerPhone", "ownerPostalCode", "ownerStreet",
  "ownerNumber", "ownerComplement", "ownerNeighborhood", "ownerCity", "ownerState",
]);

export function presentationSnapshot(source: PresentationSnapshot, allowPersonal = true): PresentationSnapshot {
  const snapshot: PresentationSnapshot = {};
  for (const field of PRESENTATION_SNAPSHOT_FIELDS) {
    snapshot[field] = allowPersonal || !PRESENTATION_PERSONAL_FIELDS.has(field) ? source[field] ?? null : null;
  }
  return snapshot;
}

export type ImpoundPresentationVersion = {
  readonly id: string;
  readonly tenantId: string;
  readonly presentationId: string;
  readonly processId: string;
  readonly version: number;
  readonly kind: "ORIGINAL" | "CORRECTION" | "LEGACY_IMPORT";
  readonly snapshot: PresentationSnapshot;
  readonly previousVersionId?: string;
  readonly reason?: string;
  readonly recordedBy?: string;
  readonly recordedAt: Date;
};

export type PresentationState = "OPEN" | "OVERDUE" | "NOTIFIED" | "PRESENTED" | "VOIDED";

export type PresentationListItem = {
  readonly presentation: ImpoundPresentation;
  readonly state: PresentationState;
  readonly overdue: boolean;
  readonly plate?: string;
  readonly brand?: string;
  readonly model?: string;
  readonly color?: string;
  readonly notification?: {
    readonly id: string;
    readonly status: NotificationStatus;
    readonly issuedAt?: Date;
    readonly channel?: NotificationChannel;
    readonly note?: string;
    readonly issuedBy?: string;
    readonly proofId?: string;
  };
};

export const LEGACY_PRESENTATION_ORIGIN_LABEL = "importado do sistema antigo";

export function readLegacyPresentationNotice(snapshot: unknown): { readonly occurredAt: string | null } | undefined {
  if (snapshot === null || typeof snapshot !== "object" || !("notified" in snapshot) || snapshot.notified !== true) return undefined;
  return { occurredAt: "notifiedAt" in snapshot && typeof snapshot.notifiedAt === "string" ? snapshot.notifiedAt : null };
}

export type LegacyPresentationClosure = {
  readonly kind: "PRESENTED" | "VOIDED";
  readonly occurredAt: string | null;
  readonly actorId: string | null;
  readonly reason: string | null;
};

export function readLegacyPresentationClosure(snapshot: unknown): LegacyPresentationClosure | undefined {
  if (snapshot === null || typeof snapshot !== "object" || !("closure" in snapshot)) return undefined;
  const { closure } = snapshot;
  if (closure !== "PRESENTED" && closure !== "VOIDED") return undefined;
  const fields = snapshot as Record<string, unknown>;
  const [occurredAt, actorId, reason] = closure === "PRESENTED"
    ? [fields.presentedAt, fields.presentedBy, fields.presentedReason]
    : [fields.voidedAt, fields.voidedBy, fields.voidReason];
  return {
    kind: closure,
    occurredAt: typeof occurredAt === "string" ? occurredAt : null,
    actorId: typeof actorId === "string" ? actorId : null,
    reason: typeof reason === "string" ? reason : null,
  };
}

export type PresentationHistory = {
  readonly authorNames?: ReadonlyMap<string, string>;
  readonly presentation: ImpoundPresentation;
  readonly versions: readonly ImpoundPresentationVersion[];
  readonly notification?: PresentationListItem["notification"];
  readonly legacyNotice?: { readonly occurredAt: string | null };
  readonly legacyClosure?: LegacyPresentationClosure;
};

export type PresentationSummary = {
  readonly overdueWithoutNotice: number;
  readonly monthly: readonly { month: string; onTime: number; late: number }[];
};

export type PresentationListResult = {
  readonly items: readonly PresentationListItem[];
  readonly total: number;
  readonly summary: PresentationSummary;
};

export type CreatePresentationInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId?: string;
};

export type CompletePresentationInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly presentationId: string;
  readonly presentedAt: Date;
  readonly reason: string;
  readonly proofId: string;
  readonly expectedVersion: number;
  readonly actorId: string;
};

export type CorrectPresentationInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly presentationId: string;
  readonly patch: PresentationSnapshot;
  readonly reason: string;
  readonly expectedVersion: number;
  readonly actorId: string;
  readonly occurredAt: Date;
};

export type VoidPresentationInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly presentationId: string;
  readonly reason: string;
  readonly proofId: string;
  readonly expectedVersion: number;
  readonly occurredAt: Date;
  readonly actorId: string;
};

export class PresentationError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "PresentationError";
  }
}
