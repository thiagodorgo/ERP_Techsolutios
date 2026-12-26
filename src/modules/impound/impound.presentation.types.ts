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
  readonly voidedAt?: Date;
  readonly voidedBy?: string;
  readonly voidReason?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ImpoundPresentationVersion = {
  readonly id: string;
  readonly tenantId: string;
  readonly presentationId: string;
  readonly previousDueAt: Date;
  readonly dueAt: Date;
  readonly reason: string;
  readonly recordedBy: string;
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
  };
};

export type PresentationListResult = {
  readonly items: readonly PresentationListItem[];
  readonly total: number;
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
  readonly actorId?: string;
};

export type CorrectPresentationInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly presentationId: string;
  readonly dueAt: Date;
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
  readonly occurredAt: Date;
  readonly actorId?: string;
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
