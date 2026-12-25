import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export type TowDriverActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type TowDriver = {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId?: string;
  readonly supplierId?: string;
  readonly fullName?: string;
  readonly userId?: string;
  readonly usualVehicleId?: string;
  readonly yardId?: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListTowDriverInput = {
  readonly tenantId: string;
  // B-LEG-M09-03a-v: ator da sessão; a lista aplica a visibilidade do prestador pai (462 §3).
  readonly actorUserId: string;
  readonly supplierId?: string;
  readonly isActive?: boolean;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListTowDriverResult = {
  readonly items: readonly TowDriver[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateTowDriverInput = Omit<
  TowDriver,
  "id" | "isActive" | "createdAt" | "updatedAt"
> & {
  readonly isActive?: boolean;
};

export type UpdateTowDriverInput = Partial<
  Pick<
    TowDriver,
    | "fullName"
    | "supplierId"
    | "branchId"
    | "usualVehicleId"
    | "yardId"
    | "isActive"
    | "updatedBy"
  >
> & {
  readonly tenantId: string;
  readonly driverId: string;
};

export type LinkUserToTowDriverInput = {
  readonly tenantId: string;
  readonly userId: string;
  readonly supplierId: string;
  readonly fullName: string;
  readonly yardId: string;
  readonly usualVehicleId?: string;
  readonly createdBy: string;
};

export type TowDriverMeInfo = {
  readonly id: string;
  readonly supplierId?: string;
  readonly fullName?: string;
  readonly usualVehicleId?: string;
};

export class TowDriverError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "TowDriverError";
  }
}
