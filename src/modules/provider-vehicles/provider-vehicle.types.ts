import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export const PROVIDER_VEHICLE_KINDS = [
  "PLATAFORMA_HIDRAULICA",
  "RAMPA",
  "LANCA",
  "ASA_DELTA",
  "MUNK",
  "LANCA_CAMINHAO",
  "PLATAFORMA_CAMINHAO",
  "CARRO_MOTOS_SOS",
] as const;

export type ProviderVehicleKind = (typeof PROVIDER_VEHICLE_KINDS)[number];

export type ProviderVehicleActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type ProviderVehicle = {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId?: string;
  readonly supplierId?: string;
  readonly plate: string;
  readonly kind: ProviderVehicleKind;
  readonly isActive: boolean;
  readonly authorizedUntil?: Date;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListProviderVehicleInput = {
  readonly tenantId: string;
  // B-LEG-M09-03a-v: ator da sessão; a lista aplica a visibilidade do prestador pai (462 §3).
  readonly actorUserId: string;
  readonly supplierId?: string;
  readonly isActive?: boolean;
  readonly kind?: ProviderVehicleKind;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListProviderVehicleResult = {
  readonly items: readonly ProviderVehicle[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateProviderVehicleInput = Omit<
  ProviderVehicle,
  "id" | "isActive" | "createdAt" | "updatedAt"
> & {
  readonly isActive?: boolean;
};

export type UpdateProviderVehicleInput = Partial<
  Pick<
    ProviderVehicle,
    | "plate"
    | "kind"
    | "supplierId"
    | "branchId"
    | "authorizedUntil"
    | "isActive"
    | "updatedBy"
  >
> & {
  readonly tenantId: string;
  readonly vehicleId: string;
};

export class ProviderVehicleError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ProviderVehicleError";
  }
}
