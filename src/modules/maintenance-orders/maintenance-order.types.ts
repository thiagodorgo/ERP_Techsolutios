import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export const MAINTENANCE_TYPES = ["preventiva", "corretiva"] as const;

export type MaintenanceType = (typeof MAINTENANCE_TYPES)[number];

export const MAINTENANCE_STATUSES = [
  "agendada",
  "em_execucao",
  "concluida",
  "cancelada",
] as const;

export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];

export const DEFAULT_MAINTENANCE_STATUS: MaintenanceStatus = "agendada";

export type MaintenanceOrderActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type WorkshopStatus = "scheduled" | "confirmed" | "in_service" | "done" | "canceled";

export type MaintenanceOrder = {
  readonly id: string;
  readonly tenantId: string;
  readonly vehicleId: string;
  readonly damageId?: string;
  readonly expenseItemId?: string;
  readonly accountingPosting?: { readonly incurredPeriod: string; readonly postedPeriod: string };
  readonly workshopStatus?: WorkshopStatus;
  readonly vehicleStoppedAt?: Date;
  readonly vehicleRestoredAt?: Date;
  readonly type: MaintenanceType;
  readonly status: MaintenanceStatus;
  readonly scheduledFor?: Date;
  readonly completedAt?: Date;
  readonly cost?: number;
  readonly budgetDueDate?: Date;
  readonly supplier?: string;
  // B-FROTA-COMPRAS fatia (a) — fornecedor TIPADO (FK composta tenant-first). `supplier` segue como rótulo legado.
  readonly supplierId?: string;
  readonly odometer?: number;
  // Ω4C PR-06 — data prevista da PRÓXIMA manutenção, por TEMPO (D-Ω4C-MANUT-NEXTDUE-NOTIF).
  readonly nextDueAt?: Date;
  /** B-FROTA-TRACCAR-KM — limiar da preventiva por km, independente do alerta por data. */
  readonly nextDueOdometer?: number;
  readonly description: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListMaintenanceOrdersInput = {
  readonly tenantId: string;
  /** Pessoa que lê: recorta pelo pátio de base da viatura. Sem ela, a leitura é interna e vale a organização inteira. */
  readonly visibleTo?: string;
  readonly vehicleId?: string;
  readonly type?: MaintenanceType;
  readonly status?: MaintenanceStatus;
  readonly isActive?: boolean;
  readonly scheduledFrom?: Date;
  readonly scheduledTo?: Date;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListMaintenanceOrdersResult = {
  readonly items: readonly MaintenanceOrder[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateMaintenanceOrderInput = Omit<
  MaintenanceOrder,
  "id" | "isActive" | "createdAt" | "updatedAt" | "accountingPosting"
> & {
  readonly isActive?: boolean;
};

export function maintenanceDamageNotFound() {
  return new MaintenanceOrderError(404, "MAINTENANCE_ORDER_NOT_FOUND", "damage_not_found", "Dano da viatura não encontrado.");
}

export type UpdateMaintenanceOrderInput = Partial<
  Pick<
    MaintenanceOrder,
    | "type"
    | "status"
    | "scheduledFor"
    | "completedAt"
    | "cost"
    | "supplier"
    | "odometer"
    | "nextDueAt"
    | "nextDueOdometer"
    | "description"
    | "isActive"
    | "updatedBy"
  >
> & {
  readonly tenantId: string;
  readonly maintenanceOrderId: string;
  // `null` desfaz o vínculo tipado; ausente = não mexe.
  readonly supplierId?: string | null;
};

export class MaintenanceOrderError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "MaintenanceOrderError";
  }
}
