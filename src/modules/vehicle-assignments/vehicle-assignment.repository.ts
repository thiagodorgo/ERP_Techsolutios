import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { FieldDispatchActorContext } from "../field-dispatch/field-dispatch.types.js";
import { FieldDispatchError } from "../field-dispatch/field-dispatch.types.js";

export type VehicleAssignment = {
  id: string; tenantId: string; vehicleId: string; operatorUserId: string;
  startedAt: Date; startedBy: string; endedAt: Date | null; endedBy: string | null;
  endReason: "replaced" | "released" | "user_inactive" | "vehicle_inactive" | null;
  changed?: boolean;
};
export type FixVehicle = { vehicleId: string; operatorUserId: string; replace: boolean };
export type AssignmentCheck = (tx?: Prisma.TransactionClient) => Promise<void>;
export interface VehicleAssignmentRepository {
  activeForVehicles(tenantId: string, vehicleIds: readonly string[]): Promise<VehicleAssignment[]>;
  fixedForOperator(tenantId: string, operatorUserId: string): Promise<VehicleAssignment | undefined>;
  fix(actor: FieldDispatchActorContext, input: FixVehicle, check: AssignmentCheck): Promise<VehicleAssignment>;
  release(actor: FieldDispatchActorContext, vehicleId: string): Promise<boolean>;
  history(actor: FieldDispatchActorContext, vehicleId: string): Promise<VehicleAssignment[]>;
}
export const vehicleAlreadyFixed = () => new FieldDispatchError(409, "VEHICLE_ASSIGNMENT_CONFLICT", "vehicle_already_fixed", "Este carro está com outro técnico. Confirme a troca do responsável.");
export const assignmentConflict = () => new FieldDispatchError(409, "VEHICLE_ASSIGNMENT_CONFLICT", "vehicle_assignment_conflict", "O vínculo mudou. Atualize a lista e tente novamente.");

export class InMemoryVehicleAssignmentRepository implements VehicleAssignmentRepository {
  private readonly rows: VehicleAssignment[] = [];
  private tail: Promise<unknown> = Promise.resolve();
  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
  async activeForVehicles(tenantId: string, vehicleIds: readonly string[]): Promise<VehicleAssignment[]> {
    return this.rows.filter(row => row.tenantId === tenantId && row.endedAt === null && vehicleIds.includes(row.vehicleId)).map(row => ({ ...row }));
  }
  async fixedForOperator(tenantId: string, operatorUserId: string): Promise<VehicleAssignment | undefined> {
    const row = this.rows.find(row => row.tenantId === tenantId && row.operatorUserId === operatorUserId && row.endedAt === null);
    return row ? { ...row } : undefined;
  }
  fix(actor: FieldDispatchActorContext, input: FixVehicle, check: AssignmentCheck): Promise<VehicleAssignment> {
    return this.serialize(async () => {
      await check();
      const current = this.rows.find(row => row.tenantId === actor.tenantId && row.vehicleId === input.vehicleId && row.endedAt === null);
      if (current && current.operatorUserId !== input.operatorUserId && !input.replace) throw vehicleAlreadyFixed();
      if (current?.operatorUserId === input.operatorUserId) return { ...current, changed: false };
      const now = new Date();
      for (const row of this.rows) {
        if (row.tenantId === actor.tenantId && row.endedAt === null && (row.vehicleId === input.vehicleId || row.operatorUserId === input.operatorUserId)) {
          row.endedAt = now; row.endedBy = actor.userId; row.endReason = "replaced";
        }
      }
      const created: VehicleAssignment = { id: randomUUID(), tenantId: actor.tenantId, vehicleId: input.vehicleId,
        operatorUserId: input.operatorUserId, startedAt: now, startedBy: actor.userId, endedAt: null, endedBy: null, endReason: null };
      this.rows.push(created);
      return { ...created, changed: true };
    });
  }
  release(actor: FieldDispatchActorContext, vehicleId: string): Promise<boolean> {
    return this.serialize(async () => {
      let changed = false;
      for (const row of this.rows) if (row.tenantId === actor.tenantId && row.vehicleId === vehicleId && row.endedAt === null) {
        row.endedAt = new Date(); row.endedBy = actor.userId; row.endReason = "released";
        changed = true;
      }
      return changed;
    });
  }
  async history(actor: FieldDispatchActorContext, vehicleId: string): Promise<VehicleAssignment[]> {
    return this.rows.filter(row => row.tenantId === actor.tenantId && row.vehicleId === vehicleId).slice().sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime()).slice(0, 50).map(row => ({ ...row }));
  }
}
