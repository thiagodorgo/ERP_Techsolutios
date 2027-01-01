import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import type { FieldDispatchActorContext } from "../field-dispatch/field-dispatch.types.js";
import { vehicleNotFound, vehicleUnavailable, technicianNotFound } from "./vehicle-assignment.service.js";
import { assignmentConflict, vehicleAlreadyFixed, type AssignmentCheck, type FixVehicle, type VehicleAssignment, type VehicleAssignmentRepository } from "./vehicle-assignment.repository.js";

type AssignmentRow = { id: string; tenant_id: string; vehicle_id: string; operator_user_id: string; started_at: Date; started_by: string; ended_at: Date | null; ended_by: string | null; end_reason: VehicleAssignment["endReason"] };
const map = (row: AssignmentRow): VehicleAssignment => ({ id: row.id, tenantId: row.tenant_id, vehicleId: row.vehicle_id,
  operatorUserId: row.operator_user_id, startedAt: row.started_at, startedBy: row.started_by,
  endedAt: row.ended_at, endedBy: row.ended_by, endReason: row.end_reason });

export class PrismaVehicleAssignmentRepository implements VehicleAssignmentRepository {
  async responsibilityHistory(actor: FieldDispatchActorContext, vehicleId: string): Promise<{ fixed: VehicleAssignment[]; calls: import("../field-dispatch/field-dispatch.types.js").VehicleCallHistory }> {
    return withTenantRls(this.client, actor.tenantId, async tx => {
      await this.lockVehicle(tx, actor, vehicleId, false);
      const fixed = (await tx.$queryRaw<AssignmentRow[]>`SELECT * FROM vehicle_operator_assignments
        WHERE tenant_id = ${actor.tenantId}::uuid AND vehicle_id = ${vehicleId}::uuid ORDER BY started_at ASC, id ASC`).map(map);
      const { PrismaFieldDispatchRepository } = await import("../field-dispatch/field-dispatch-prisma.repository.js");
      return { fixed, calls: await new PrismaFieldDispatchRepository(tx).vehicleHistory(actor.tenantId, vehicleId) };
    }, { isolationLevel: "RepeatableRead" });
  }
  constructor(private readonly client: PrismaClient) {}

  async activeForVehicles(tenantId: string, vehicleIds: readonly string[]): Promise<VehicleAssignment[]> {
    if (!vehicleIds.length) return [];
    return withTenantRls(this.client, tenantId, async tx => (await tx.$queryRaw<AssignmentRow[]>`
      SELECT a.* FROM vehicle_operator_assignments a
      JOIN users u ON u.tenant_id = a.tenant_id AND u.id = a.operator_user_id
      JOIN vehicles v ON v.tenant_id = a.tenant_id AND v.id = a.vehicle_id
      WHERE a.tenant_id = ${tenantId}::uuid AND a.vehicle_id = ANY(${[...vehicleIds]}::uuid[]) AND a.ended_at IS NULL
        AND u.status = 'active' AND v.is_active = true -- OPEN_ASSIGNMENT
    `).map(map));
  }
  async fixedForOperator(tenantId: string, operatorUserId: string): Promise<VehicleAssignment | undefined> {
    return withTenantRls(this.client, tenantId, async tx => {
      const rows = await tx.$queryRaw<AssignmentRow[]>`
        SELECT a.* FROM vehicle_operator_assignments a
        JOIN users u ON u.tenant_id = a.tenant_id AND u.id = a.operator_user_id
        JOIN vehicles v ON v.tenant_id = a.tenant_id AND v.id = a.vehicle_id
        WHERE a.tenant_id = ${tenantId}::uuid AND a.operator_user_id = ${operatorUserId}::uuid
          AND a.ended_at IS NULL AND u.status = 'active' AND v.is_active = true
          AND NOT EXISTS (SELECT 1 FROM operator_profiles op WHERE op.tenant_id = a.tenant_id AND op.user_id = a.operator_user_id AND NOT op.is_active)
        LIMIT 1`;
      return rows[0] ? map(rows[0]) : undefined;
    });
  }
  async fix(actor: FieldDispatchActorContext, requested: FixVehicle, check: AssignmentCheck): Promise<VehicleAssignment> {
    const input = { ...requested, tenantId: actor.tenantId, actorUserId: actor.userId, at: new Date(0) };
    try {
      return await withTenantRls(this.client, actor.tenantId, async tx => {
        await this.lockVehicle(tx, actor, input.vehicleId, true);
        const users = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT u.id FROM users u WHERE u.tenant_id = ${actor.tenantId}::uuid AND u.id = ${input.operatorUserId}::uuid AND u.status = 'active'
            AND EXISTS (SELECT 1 FROM user_role_assignments ra JOIN roles r ON r.id = ra.role_id
              WHERE ra.tenant_id = u.tenant_id AND ra.user_id = u.id AND r.key IN ('technician', 'field_technician'))
            AND NOT EXISTS (SELECT 1 FROM operator_profiles op WHERE op.tenant_id = u.tenant_id AND op.user_id = u.id AND NOT op.is_active)
          FOR UPDATE OF u`;
        if (!users.length) throw technicianNotFound();
        await check(tx);
        const current = (await tx.$queryRaw<AssignmentRow[]>`SELECT * FROM vehicle_operator_assignments
          WHERE tenant_id = ${actor.tenantId}::uuid AND vehicle_id = ${input.vehicleId}::uuid AND ended_at IS NULL FOR UPDATE`)[0];
        if (current && current.operator_user_id !== input.operatorUserId && !input.replace) throw vehicleAlreadyFixed();
        if (current?.operator_user_id === input.operatorUserId) return { ...map(current), changed: false };
        input.at = (await tx.$queryRaw<Array<{ at: Date }>>`SELECT clock_timestamp() AS at`)[0]!.at;
        await this.closeOpenByOperator(tx, input, "replaced");
        await tx.$executeRaw`UPDATE vehicle_operator_assignments SET ended_at = ${input.at}, ended_by = ${actor.userId}::uuid, end_reason = 'replaced'
          WHERE tenant_id = ${actor.tenantId}::uuid AND vehicle_id = ${input.vehicleId}::uuid AND ended_at IS NULL`;
        const rows = await tx.$queryRaw<AssignmentRow[]>`INSERT INTO vehicle_operator_assignments
          (tenant_id, vehicle_id, operator_user_id, started_by, started_at) VALUES (${actor.tenantId}::uuid, ${input.vehicleId}::uuid, ${input.operatorUserId}::uuid, ${actor.userId}::uuid, ${input.at}) RETURNING *`;
        return { ...map(rows[0]!), changed: true };
      });
    } catch (error) {
      const failure = error as { code?: string; meta?: { code?: string } };
      if ([failure.code, failure.meta?.code].some(code => code && ["P2002", "23505", "40P01", "40001"].includes(code))) throw assignmentConflict();
      throw error;
    }
  }
  private async closeOpenByOperator(tx: Prisma.TransactionClient, input: FixVehicle & { tenantId: string; actorUserId: string; at: Date }, reason: "replaced"): Promise<void> {
    await tx.$executeRaw`UPDATE vehicle_operator_assignments SET ended_at = ${input.at}, ended_by = ${input.actorUserId}::uuid, end_reason = ${reason}
      WHERE tenant_id = ${input.tenantId}::uuid AND operator_user_id = ${input.operatorUserId}::uuid AND ended_at IS NULL`;
  }
  async release(actor: FieldDispatchActorContext, vehicleId: string): Promise<boolean> {
    return withTenantRls(this.client, actor.tenantId, async tx => {
      await this.lockVehicle(tx, actor, vehicleId, false);
      const count = await tx.$executeRaw`UPDATE vehicle_operator_assignments SET ended_at = GREATEST(clock_timestamp(), started_at), ended_by = ${actor.userId}::uuid, end_reason = 'released'
        WHERE tenant_id = ${actor.tenantId}::uuid AND vehicle_id = ${vehicleId}::uuid AND ended_at IS NULL`;
      return count > 0;
    });
  }
  async history(actor: FieldDispatchActorContext, vehicleId: string): Promise<VehicleAssignment[]> {
    return withTenantRls(this.client, actor.tenantId, async tx => {
      await this.lockVehicle(tx, actor, vehicleId, false);
      return (await tx.$queryRaw<AssignmentRow[]>`SELECT * FROM vehicle_operator_assignments WHERE tenant_id = ${actor.tenantId}::uuid
        AND vehicle_id = ${vehicleId}::uuid ORDER BY started_at DESC, id DESC LIMIT 50`).map(map);
    });
  }
  private async lockVehicle(tx: Prisma.TransactionClient, actor: FieldDispatchActorContext, vehicleId: string, available: boolean): Promise<void> {
    const scope = await readEffectiveReachInTx(tx, actor);
    const rows = await tx.$queryRaw<Array<{ is_active: boolean }>>`SELECT v.is_active FROM vehicles v
      WHERE v.tenant_id = ${actor.tenantId}::uuid AND v.id = ${vehicleId}::uuid
        AND (${scope.organizationWide}::boolean OR v.base_yard_id IS NULL OR v.base_yard_id = ANY(${[...scope.yardIds]}::uuid[]))
      FOR UPDATE OF v`;
    if (!rows.length) throw vehicleNotFound();
    if (!available) return;
    if (!rows[0]!.is_active) throw vehicleUnavailable();
    const maintenance = await tx.$queryRaw<Array<{ active: boolean }>>`SELECT EXISTS (SELECT 1 FROM maintenance_orders
      WHERE tenant_id = ${actor.tenantId}::uuid AND vehicle_id = ${vehicleId}::uuid AND is_active
        AND (status = 'em_execucao' OR workshop_status IN ('confirmed', 'in_service'))) AS active`;
    if (maintenance[0]?.active) throw vehicleUnavailable();
  }
}
