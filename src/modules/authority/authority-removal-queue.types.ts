import type { AuthorityRemovalStatus } from "./authority-removal.types.js";

export type AuthorityRemovalQueueActor = {
  readonly tenantId: string;
  readonly userId: string;
};

export type AuthorityRemovalQueueFilter = {
  readonly status?: AuthorityRemovalStatus;
  readonly authorityUnitId?: string;
  readonly towType?: string;
  readonly occurrenceType?: string;
  readonly since?: Date;
  readonly limit: number;
  readonly offset: number;
};

export type AuthorityRemovalQueueItem = {
  readonly id: string;
  readonly plate: string;
  readonly status: AuthorityRemovalStatus;
  readonly requestedAt: Date;
  readonly receivedAt: Date | null;
  readonly authorityUnitId: string | null;
  readonly towType: string | null;
  readonly occurrenceType: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly address: string | null;
  readonly vehicleQuantity: number | null;
  readonly workOrderId: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
};

export type AuthorityRemovalQueuePage = {
  readonly items: readonly AuthorityRemovalQueueItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type AuthorityRemovalReceiveResult =
  | { readonly kind: "received"; readonly receivedAt: Date }
  | { readonly kind: "already_received" }
  | { readonly kind: "not_found" };

export type AuthorityRemovalAlarmPreference = {
  readonly alarmSound: boolean;
};
