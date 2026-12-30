import type { AuthorityRemovalStatus } from "./authority-removal.types.js";
import type { AuthorityRemovalAlarmCursor } from "./authority-removal-queue-alarm.js";

export type RemovalAssignmentMode = "ASSIGN" | "CLAIM";

export type AuthorityRemovalClaimsFilter = {
  readonly limit: number;
  readonly offset: number;
};

export type AuthorityRemovalClaimsPage = AuthorityRemovalClaimsFilter & {
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly workOrderId: string;
    readonly plate: string | null;
    readonly city: string | null;
    readonly state: string | null;
    readonly address: string | null;
    readonly requestedAt: Date;
  }>;
  readonly total: number;
};

export type AuthorityRemovalClaimReceipt = {
  readonly callId: string;
  readonly workOrderId: string;
  readonly dispatchId: string;
  readonly acceptedAt: Date;
};

export type AuthorityRemovalClaimResult =
  | (AuthorityRemovalClaimReceipt & { readonly kind: "accepted" })
  | (Omit<AuthorityRemovalClaimReceipt, "acceptedAt"> & {
      readonly kind: "already_applied";
      readonly acceptedAt: Date | null;
    });

export type RemovalClaimDriver = {
  readonly id: string;
  readonly name: string | null;
  readonly vehiclePlate: string | null;
  readonly yardIds: readonly string[];
};

export type AuthorityRemovalQueueActor = {
  readonly tenantId: string;
  readonly userId: string;
  // Da sessão: quem aceita o pedido, ou pode ver dado pessoal, lê o nome do proprietário inteiro; os demais, mascarado.
  readonly canReceive: boolean;
  readonly canReadPersonal: boolean;
};

export type AuthorityRemovalQueueFilter = {
  readonly status?: AuthorityRemovalStatus;
  readonly pending?: boolean; // true = só os que ainda têm algo a completar; false = só os completos
  readonly receivedSince?: Date;
  readonly authorityUnitId?: string;
  readonly towType?: string;
  readonly occurrenceType?: string;
  readonly since?: Date;
  readonly alarm?: { readonly cursor?: AuthorityRemovalAlarmCursor };
  readonly limit: number;
  readonly offset: number;
};

// O que falta ao pedido. `location` avisa e não trava o aceite; os outros seis travam.
export type RemovalPendingField = "owner_name" | "plate" | "vehicle_model" | "vehicle_color" | "yard" | "service" | "location";

export type AuthorityRemovalQueueItem = {
  readonly id: string;
  readonly plate: string | null;
  readonly ownerName: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly status: AuthorityRemovalStatus;
  readonly pendingFields: readonly RemovalPendingField[];
  readonly hasNewInfo: boolean;
  readonly joinedCount: number;
  readonly requestedAt: Date;
  readonly receivedAt: Date | null;
  readonly updatedAt: Date;
  readonly authorityUnitId: string | null;
  readonly authorityUnitName: string | null;
  readonly authorityName: string | null;
  readonly towType: string | null;
  readonly occurrenceType: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly address: string | null;
  readonly vehicleQuantity: number | null;
  readonly workOrderId: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly towKmToDelivery: string | null;
};

export type AuthorityRemovalContent = {
  readonly fields: Readonly<Record<string, string>>;
  readonly truncatedFields: readonly string[];
};

export type AuthorityRemovalDetail = AuthorityRemovalQueueItem & {
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly locationNote: string | null;
  readonly legalBasis: string | null;
  readonly serviceCatalogId: string | null;
  readonly serviceName: string | null;
  readonly mergedIntoId: string | null;
  readonly requester: {
    readonly authorityName: string | null;
    readonly agentName: string | null;
    readonly registrationNumber: string | null;
  };
  readonly original: AuthorityRemovalContent | null; // o que o órgão escreveu, sem mudar
  readonly joinedHiddenCount: number; // juntados de outro órgão, em pátio que a pessoa não alcança
  readonly joined: ReadonlyArray<AuthorityRemovalContent & { readonly id: string; readonly receivedAt: string; readonly authorityName: string | null }>;
};

export type AuthorityRemovalOptions = {
  readonly yards: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly services: ReadonlyArray<{ readonly id: string; readonly name: string }>;
};

export type AuthorityRemovalQueuePage = {
  readonly items: readonly AuthorityRemovalQueueItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly alarm?: AuthorityRemovalAlarmPage;
};

export type AuthorityRemovalAlarmPage = {
  readonly newIds: readonly string[];
  readonly cursor: string;
  readonly hasMore: boolean;
};

export type AuthorityRemovalAlarmPreference = {
  readonly alarmSound: boolean;
};

// undefined = não mexe; null = esvazia.
export type AuthorityRemovalTriagePatch = {
  readonly expectedUpdatedAt: Date;
  readonly ownerName?: string | null;
  readonly plate?: string | null;
  readonly vehicleModel?: string | null;
  readonly vehicleColor?: string | null;
  readonly address?: string | null;
  readonly city?: string | null;
  readonly state?: string | null;
  readonly latitude?: number | null;
  readonly longitude?: number | null;
  readonly yardId?: string | null;
  readonly serviceCatalogId?: string | null;
};

export type AuthorityRemovalErrorDetails = {
  readonly pendingFields?: readonly RemovalPendingField[];
  readonly openRequestId?: string;
  readonly current?: AuthorityRemovalDetail;
  readonly operatorName?: string;
};

export class AuthorityRemovalQueueError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    public readonly reason: string,
    message: string,
    public readonly details: AuthorityRemovalErrorDetails = {},
  ) {
    super(message);
    this.name = "AuthorityRemovalQueueError";
  }
}

// O MESMO 404 para pedido inexistente, de outra organização e de outro pátio.
export function removalNotFound(): AuthorityRemovalQueueError {
  return new AuthorityRemovalQueueError(404, "AUTHORITY_REMOVAL_NOT_FOUND", "authority_removal_not_found", "Removal request not found.");
}
