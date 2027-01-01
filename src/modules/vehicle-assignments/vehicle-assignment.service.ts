import type { Prisma } from "@prisma/client";
import { canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import type { FieldDispatchActorContext } from "../field-dispatch/field-dispatch.types.js";
import { FieldDispatchError, FIELD_DISPATCH_TARGET_ROLES } from "../field-dispatch/field-dispatch.types.js";
import { parseRequiredUuid } from "../field-dispatch/field-dispatch.validators.js";
import { createDefaultVehicleService, type VehicleService } from "../vehicles/vehicle.service.js";
import { createDefaultMaintenanceOrderService } from "../maintenance-orders/maintenance-order.service.js";
import type { VehicleAssignmentRepository } from "./vehicle-assignment.repository.js";
import { effectiveVehicleHistory } from "./vehicle-assignment.repository.js";

export const technicianNotFound = () => new FieldDispatchError(404, "TECHNICIAN_NOT_FOUND", "technician_not_found", "Este técnico não tem pátio cadastrado ou é de outro pátio. Peça ao administrador.");
export const vehicleNotFound = () => new FieldDispatchError(404, "VEHICLE_NOT_FOUND", "vehicle_not_found", "Veículo não encontrado.");
export const vehicleUnavailable = () => new FieldDispatchError(422, "FIELD_DISPATCH_TOW_VEHICLE_UNAVAILABLE", "tow_vehicle_unavailable", "Este veículo não está disponível.");

export class VehicleAssignmentService {
  constructor(private readonly repository: VehicleAssignmentRepository, private readonly core: ICoreSaasService,
    private readonly vehicles: () => Promise<VehicleService> = createDefaultVehicleService,
    private readonly reachUsers: typeof resolveUsersReach = resolveUsersReach) {}

  async list(actor: FieldDispatchActorContext) {
    if (!["work_orders:create", "work_orders:assign", "field_dispatch:create"].some(key => (actor.permissions as readonly string[]).includes(key))) throw new FieldDispatchError(403, "FORBIDDEN", "permission_required", "Acesso não permitido.");
    const service = await this.vehicles();
    const vehicles = [];
    for (let offset = 0;; offset += 100) {
      const page = await service.list(actor, { is_active: "true", limit: "100", offset: String(offset) }, { orderBy: "plate" });
      vehicles.push(...page.items);
      if (!page.items.length || offset + page.items.length >= page.total) break;
    }
    const rows = await this.repository.activeForVehicles(actor.tenantId, vehicles.map(vehicle => vehicle.id));
    const reach = await this.reachUsers({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: rows.map(row => row.operatorUserId) });
    return { items: await Promise.all(vehicles.map(async vehicle => {
      const assignment = rows.find(row => row.vehicleId === vehicle.id);
      let holder: { operatorUserId: string; name: string; since: string } | { hidden: true } | null = null;
      if (assignment) {
        const scope = reach.scopeOf(assignment.operatorUserId);
        holder = { hidden: true };
        if (scope.yardIds.size > 0 && canReadUserTarget(reach.actorScope, scope, isSamePerson(actor.userId, assignment.operatorUserId))) {
          try {
            const user = await this.core.getUserForTenant(assignment.operatorUserId, actor.tenantId);
            if (user.status === "active") holder = { operatorUserId: user.id, name: user.name, since: assignment.startedAt.toISOString() };
            else holder = null;
          } catch { /* O detentor fora do cadastro não revela nome. */ }
        }
      }
      return { id: vehicle.id, plate: vehicle.plate, model: vehicle.model, type: vehicle.type ?? null, holder };
    })) };
  }

  async fix(actor: FieldDispatchActorContext, vehicleId: string, body: Record<string, unknown>) {
    this.requireAllocator(actor);
    const id = parseRequiredUuid(vehicleId, "vehicleId");
    const operatorUserId = parseRequiredUuid(body.operatorUserId, "operatorUserId");
    if (body.replace !== undefined && typeof body.replace !== "boolean") throw new FieldDispatchError(400, "VEHICLE_ASSIGNMENT_INVALID", "invalid_replace", "Confirme a troca do responsável.");
    await this.requireVehicle(actor, id, true);
    await this.assertTechnicianReach(actor, operatorUserId);
    let user;
    try { user = await this.core.getUserForTenant(operatorUserId, actor.tenantId); } catch { throw technicianNotFound(); }
    if (user.status !== "active" || !user.roles.some(role => (FIELD_DISPATCH_TARGET_ROLES as readonly string[]).includes(role))) throw technicianNotFound();
    return this.repository.fix(actor, { vehicleId: id, operatorUserId, replace: body.replace === true }, tx => this.assertTechnicianReach(actor, operatorUserId, tx));
  }

  async release(actor: FieldDispatchActorContext, vehicleId: string): Promise<boolean> {
    this.requireAllocator(actor);
    const id = parseRequiredUuid(vehicleId, "vehicleId");
    await this.requireVehicle(actor, id, false);
    return this.repository.release(actor, id);
  }

  async history(actor: FieldDispatchActorContext, vehicleId: string) {
    this.requireAllocator(actor);
    const id = parseRequiredUuid(vehicleId, "vehicleId");
    await this.requireVehicle(actor, id, false);
    const history = await this.repository.responsibilityHistory(actor, id);
    const rows = effectiveVehicleHistory(id, history.fixed, history.calls);
    const reach = await this.reachUsers({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: rows.map(row => row.operatorUserId).filter((userId): userId is string => userId !== null) });
    return { items: await Promise.all(rows.map(async row => {
      const period = { id: `${row.source}:${row.startedAt.toISOString()}`, source: row.source, startedAt: row.startedAt.toISOString(), endedAt: row.endedAt?.toISOString() ?? null, endReason: row.endReason };
      if (!row.operatorUserId) return { ...period, holder: { unknown: true } };
      const scope = reach.scopeOf(row.operatorUserId);
      if (!scope.yardIds.size || !canReadUserTarget(reach.actorScope, scope, isSamePerson(actor.userId, row.operatorUserId))) return { ...period, holder: { hidden: true } };
      try { const user = await this.core.getUserForTenant(row.operatorUserId, actor.tenantId); return { ...period, holder: { operatorUserId: user.id, name: user.name } }; }
      catch { return { ...period, holder: { hidden: true } }; }
    })) };
  }

  private requireAllocator(actor: FieldDispatchActorContext) {
    if (!actor.permissions.includes("field_dispatch:create")) throw new FieldDispatchError(403, "FORBIDDEN", "permission_required", "Acesso não permitido.");
  }
  private async requireVehicle(actor: FieldDispatchActorContext, id: string, available: boolean) {
    let vehicle;
    try { vehicle = await (await this.vehicles()).getVisible(actor, id); } catch { throw vehicleNotFound(); }
    if (available) {
      if (!vehicle.isActive) throw vehicleUnavailable();
      try { if (await (await createDefaultMaintenanceOrderService()).hasActiveMaintenance(actor, id)) throw vehicleUnavailable(); }
      catch { throw vehicleUnavailable(); }
    }
    return vehicle;
  }
  private async assertTechnicianReach(actor: FieldDispatchActorContext, operatorUserId: string, tx?: Prisma.TransactionClient) {
    const reach = await this.reachUsers({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [operatorUserId] }, tx);
    const targetScope = reach.scopeOf(operatorUserId);
    if (!targetScope.yardIds.size || !canReadUserTarget(reach.actorScope, targetScope, isSamePerson(actor.userId, operatorUserId))) throw technicianNotFound();
  }
}
