import type { Prisma, PrismaClient } from "@prisma/client";
import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { organizationShowsVehicles } from "../field-location/vehicle-position-access.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";

export type YardFleetActor = { tenantId: string; userId: string; permissions: readonly string[] };
type PositionRow = { vehicle_id: string; latitude: number; longitude: number; recorded_at: Date };
type ReadOptions = {
  readScope?: typeof readEffectiveReachInTx;
  showsVehicles: () => Promise<boolean>;
};

function forbidden(reason: string): never {
  throw new CoreSaasError(403, "FORBIDDEN", reason, "Acesso ao canal do pátio não permitido.");
}

export function assertYardFleetActor(actor: YardFleetActor): void {
  if (!actor.tenantId || !actor.userId || actor.userId === "anonymous"
    || !["impound:read", "impound:receive"].every(key => actor.permissions.includes(key))) {
    forbidden("profile_without_yard_operation");
  }
}

// Same channel predicate as mobile-yard-access on feat/d01-patsrv. Kept in this module
// until integration: that branch owns mobile/*, which this delivery must not edit.
export async function readYardFleetInTx(
  tx: Prisma.TransactionClient,
  actor: YardFleetActor,
  yardId: string | undefined,
  now: Date,
  options: ReadOptions,
) {
  assertYardFleetActor(actor);
  const tenant = await tx.tenant.findUnique({ where: { id: actor.tenantId }, select: { modules: true } });
  const modules = normalizeModuleKeys(tenant?.modules);
  if (!modules.includes("patios")) forbidden("module_not_enabled");
  const scope: EffectiveUserAccessScope = await (options.readScope ?? readEffectiveReachInTx)(tx, actor);
  const yards = await tx.yard.findMany({
    where: { tenant_id: actor.tenantId, active: true, ...(scope.organizationWide ? {} : { id: { in: [...scope.yardIds] } }) },
    select: { id: true, name: true }, orderBy: { id: "asc" },
  });
  if (yards.length === 0) forbidden("yard_not_linked");
  if (yardId && !yards.some(yard => yard.id === yardId)) {
    throw new CoreSaasError(404, "NOT_FOUND", "yard_not_found", "Pátio não encontrado.");
  }

  const hasModules = modules.includes("vehicles") && modules.includes("telemetry");
  // The shared checker preserves legacy tenants without a subscription. This new endpoint
  // additionally requires positive evidence of the tracking contract, in the read transaction.
  const subscription = hasModules ? await tx.tenantSubscription.findFirst({
    where: { tenant_id: actor.tenantId, valid_from: { lte: now }, OR: [{ valid_to: null }, { valid_to: { gt: now } }] },
    orderBy: { valid_from: "desc" },
    select: { addons: { where: {
      tenant_id: actor.tenantId, valid_from: { lte: now }, OR: [{ valid_to: null }, { valid_to: { gt: now } }],
      plan: { kind: "addon_tracking" },
    }, select: { id: true }, take: 1 } },
  }) : null;
  const trackingContracted = (subscription?.addons.length ?? 0) > 0;
  const positionsAvailable = hasModules && trackingContracted && await options.showsVehicles();
  const vehicles = await tx.vehicle.findMany({
    where: {
      tenant_id: actor.tenantId, is_active: true,
      ...(yardId ? { base_yard_id: { in: [yardId] } }
        : scope.organizationWide ? {} : { base_yard_id: { in: yards.map(yard => yard.id) } }),
    },
    select: { id: true, plate: true, model: true, type: true, base_yard_id: true, status: true },
    orderBy: [{ plate: "asc" }, { id: "asc" }], take: 501,
  });
  const visible = vehicles.slice(0, 500);
  const ids = visible.map(vehicle => vehicle.id);
  const [work, dispatches, maintenance] = ids.length ? await Promise.all([
    tx.workOrder.findMany({
      where: { tenant_id: actor.tenantId, vehicle_id: { in: ids }, status: { in: ["open", "assigned", "accepted", "on_route", "on_site", "in_progress", "paused"] } },
      select: { vehicle_id: true }, distinct: ["vehicle_id"],
    }),
    tx.fieldDispatch.findMany({
      where: { tenant_id: actor.tenantId, tow_vehicle_id: { in: ids }, status: { in: ["assigned", "reassigned", "accepted", "on_route", "arrived", "in_service"] } },
      select: { tow_vehicle_id: true }, distinct: ["tow_vehicle_id"],
    }),
    tx.maintenanceOrder.findMany({
      where: { tenant_id: actor.tenantId, vehicle_id: { in: ids }, is_active: true,
        OR: [{ status: { in: ["agendada", "em_execucao"] } }, { workshop_status: { in: ["confirmed", "in_service"] } }] },
      select: { vehicle_id: true }, distinct: ["vehicle_id"],
    }),
  ]) : [[], [], []];
  // Only a receipt of the active vehicle binding may supply coordinates. Never the
  // operator's latest mobile location, even when newer than the tracker sample.
  const positions = positionsAvailable && ids.length ? await tx.$queryRaw<PositionRow[]>`
    SELECT DISTINCT ON (b.vehicle_id) b.vehicle_id::text AS vehicle_id,
      l.latitude, l.longitude, l.recorded_at
    FROM vehicle_tracking_bindings b
    JOIN traccar_ingress_receipts r ON r.tenant_id = b.tenant_id AND r.binding_id = b.id AND r.vehicle_id = b.vehicle_id
    JOIN field_operator_locations l ON l.tenant_id = r.tenant_id AND l.id = r.location_id AND l.source = 'traccar'
    WHERE b.tenant_id = ${actor.tenantId}::uuid AND b.vehicle_id = ANY(${ids}::uuid[])
      AND b.valid_from <= ${now} AND (b.valid_to IS NULL OR b.valid_to > ${now})
      AND r.message_kind = 'position' AND r.fix_time >= b.valid_from AND r.fix_time <= ${now}
      AND l.recorded_at <= ${now}
    ORDER BY b.vehicle_id, l.recorded_at DESC, r.id DESC` : [];
  const positionByVehicle = new Map(positions.map(position => [position.vehicle_id, position]));
  const operating = new Set([...work.map(row => row.vehicle_id), ...dispatches.map(row => row.tow_vehicle_id)]);
  const unavailable = new Set(maintenance.map(row => row.vehicle_id));
  return {
    positions_available: positionsAvailable,
    positions_reason: !hasModules ? "module_off" as const : positionsAvailable ? "ok" as const : "tracking_off" as const,
    yards,
    vehicles: visible.map(vehicle => {
      const point = positionByVehicle.get(vehicle.id);
      return {
        id: vehicle.id, plate: vehicle.plate, model: vehicle.model, type: vehicle.type, base_yard_id: vehicle.base_yard_id,
        status: operating.has(vehicle.id) ? "in_operation" as const
          : unavailable.has(vehicle.id) || ["maintenance", "inactive"].includes(vehicle.status) ? "unavailable" as const : "available" as const,
        position: positionsAvailable && point ? { latitude: point.latitude, longitude: point.longitude,
          recorded_at: point.recorded_at.toISOString(), stale: now.getTime() - point.recorded_at.getTime() > 15 * 60_000 } : null,
      };
    }),
    generated_at: now.toISOString(), truncated: vehicles.length > 500,
  };
}

export async function readYardFleet(actor: YardFleetActor, yardId?: string, client?: PrismaClient) {
  assertYardFleetActor(actor);
  if (!client && env.CORE_SAAS_PERSISTENCE !== "prisma") forbidden("yard_not_linked");
  const prisma = client ?? (await import("../../database/prisma.js")).prisma;
  const now = new Date();
  const showsVehicles = () => organizationShowsVehicles(actor.tenantId, { prisma, now });
  return withTenantRls(prisma, actor.tenantId,
    tx => readYardFleetInTx(tx, actor, yardId, now, { showsVehicles }),
    { isolationLevel: "RepeatableRead" });
}
