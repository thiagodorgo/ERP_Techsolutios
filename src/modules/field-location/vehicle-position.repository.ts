import type { PrismaClient } from "@prisma/client";
import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { classifyOperatorsAtFixTime } from "../field-dispatch/field-dispatch.repository.js";
import type { FieldLocationActorContext } from "./field-location.types.js";
import { organizationShowsVehicles, vehicleTrackingReleased } from "./vehicle-position-access.js";
import { isVehicleWorkHours, vehicleTechnicianName, type VehicleCalls, type VehicleTechnician } from "./vehicle-position-name.js";

export type OperationalVehiclePosition = {
  vehicleId: string; plate: string; model: string; type: string | null;
  latitude: number; longitude: number; recordedAt: string;
  technician: { userId: string; name: string } | null;
};
type Candidate = VehicleTechnician & { acceptedAt: string | null; operatorAssignedAt: string | null };
type PositionRow = Omit<OperationalVehiclePosition, "recordedAt" | "technician"> & { recordedAt: Date; calls: Candidate[] | null; fixed: VehicleTechnician | null };

export class VehiclePositionRepository {
  constructor(private readonly client: PrismaClient, private readonly clock: () => Date = () => new Date()) {}

  async list(actor: FieldLocationActorContext): Promise<{ enabled: boolean; items: OperationalVehiclePosition[] }> {
    if (!vehicleTrackingReleased()) return { enabled: false, items: [] };
    return withTenantRls(this.client, actor.tenantId, async tx => {
      // Revalida no tx da leitura: encerrar o contrato entre a abertura HTTP e esta consulta fecha a camada.
      if (!(await organizationShowsVehicles(actor.tenantId, { reader: tx }))) return { enabled: false, items: [] };
      const scope = await readEffectiveReachInTx(tx, actor);
      const rows = await tx.$queryRaw<PositionRow[]>`
        SELECT v.id::text AS "vehicleId", v.plate, v.model, v.type,
          p.latitude, p.longitude, p.fix_time AS "recordedAt", calls.items AS calls,
          CASE WHEN fu.id IS NULL THEN NULL ELSE jsonb_build_object('userId', fu.id::text, 'name', fu.name, 'active', true) END AS fixed
        FROM vehicle_last_positions p
        JOIN vehicles v ON v.tenant_id = p.tenant_id AND v.id = p.vehicle_id
        JOIN vehicle_tracking_bindings b ON b.tenant_id = p.tenant_id AND b.id = p.binding_id AND b.vehicle_id = v.id
        LEFT JOIN vehicle_operator_assignments a ON a.tenant_id = p.tenant_id AND a.vehicle_id = p.vehicle_id AND a.ended_at IS NULL AND a.started_at <= now()
        LEFT JOIN users fu ON fu.tenant_id = a.tenant_id AND fu.id = a.operator_user_id AND fu.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM operator_profiles op WHERE op.tenant_id = fu.tenant_id AND op.user_id = fu.id AND NOT op.is_active)
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object('userId', u.id::text, 'name', u.name, 'active', u.status = 'active'
            AND NOT EXISTS (SELECT 1 FROM operator_profiles op WHERE op.tenant_id = u.tenant_id AND op.user_id = u.id AND NOT op.is_active),
            'acceptedAt', d.accepted_at, 'operatorAssignedAt', d.operator_assigned_at)) AS items
          FROM field_dispatches d JOIN users u ON u.tenant_id = d.tenant_id AND u.id = d.operator_user_id
          WHERE d.tenant_id = p.tenant_id AND d.tow_vehicle_id = p.vehicle_id
            AND d.status IN ('assigned', 'reassigned', 'accepted', 'on_route', 'arrived', 'in_service')
            AND (d.accepted_at IS NOT NULL OR d.status = 'reassigned')
        ) calls ON true
        WHERE p.tenant_id = ${actor.tenantId}::uuid AND v.is_active
          AND b.valid_to IS NULL AND p.fix_time > now() - interval '90 days'
          AND b.valid_from <= now()
          AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = p.tenant_id AND t.status = 'active')
          AND (${scope.organizationWide}::boolean OR v.base_yard_id IS NULL OR v.base_yard_id = ANY(${[...scope.yardIds]}::uuid[]))
        ORDER BY v.plate, v.id`;
      const setting = await tx.tenantSetting.findUnique({ where: { tenant_id_key: { tenant_id: actor.tenantId, key: "field_operations.work_hours" } }, select: { value: true } });
      let hours: unknown;
      try { hours = setting ? JSON.parse(setting.value) : null; } catch { hours = null; }
      const reach = await resolveUsersReach({ tenantId: actor.tenantId, actorUserId: actor.userId,
        userIds: rows.flatMap(row => [...(row.calls ?? []).map(call => call.userId), ...(row.fixed ? [row.fixed.userId] : [])]) }, tx);
      const mayName = (tech: VehicleTechnician, fixed = false) => tech.active
        && (!fixed || reach.scopeOf(tech.userId).yardIds.size > 0)
        && canReadUserTarget(reach.actorScope, reach.scopeOf(tech.userId), isSamePerson(actor.userId, tech.userId));
      const now = this.clock();
      const hour = new Date(now);
      hour.setUTCMinutes(0, 0, 0);
      // A mesma pessoa, em vários processos da API, ainda produz só uma linha por hora.
      await acquireNamedLockExclusive(tx, `vehicle-map:${actor.tenantId}:${actor.userId}:${hour.toISOString()}`);
      const viewed = await tx.auditLog.findFirst({ where: {
        tenant_id: actor.tenantId, actor_user_id: actor.userId, action: "vehicle_positions.viewed",
        created_at: { gte: hour, lt: new Date(hour.getTime() + 3_600_000) },
      }, select: { id: true } });
      if (!viewed) {
        const [{ EnterpriseAuditLogService }, { AuditLogRepository }] = await Promise.all([
          import("../core-saas/audit/audit-log.service.js"), import("../core-saas/repositories/audit-log.repository.js"),
        ]);
        await new EnterpriseAuditLogService(new AuditLogRepository(tx)).record({
          tenantId: actor.tenantId, actorId: actor.userId, action: "vehicle_positions.viewed",
          resourceType: "vehicle_position", outcome: "success", severity: "info", metadata: { hour: hour.toISOString() },
        });
      }
      return { enabled: true, items: rows.map(row => {
        const candidates = row.calls ?? [];
        const classified = classifyOperatorsAtFixTime(candidates.map(call => ({
          operatorUserId: call.userId, acceptedAt: new Date(call.acceptedAt ?? 0),
          operatorAssignedAt: call.acceptedAt && call.operatorAssignedAt ? new Date(call.operatorAssignedAt) : null,
          vehicleAssignedAt: new Date(0),
          vehicleAssignedAfterFix: false,
        })));
        const calls: VehicleCalls = classified.kind === "single"
          ? { kind: "single", technician: { ...candidates.find(call => call.userId === classified.operatorUserId)!, active: mayName(candidates.find(call => call.userId === classified.operatorUserId)!) } }
          : classified;
        return {
          vehicleId: row.vehicleId, plate: row.plate, model: row.model, type: row.type,
          latitude: row.latitude, longitude: row.longitude, recordedAt: row.recordedAt.toISOString(),
          technician: vehicleTechnicianName(calls, row.fixed ? { ...row.fixed, active: mayName(row.fixed, true) } : null, isVehicleWorkHours(hours) ? hours : null, now),
        };
      }) };
    });
  }
}
