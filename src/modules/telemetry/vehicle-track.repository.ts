import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { organizationShowsVehicles, vehicleTrackingReleased } from "../field-location/vehicle-position-access.js";
import { TelemetryError, type TelemetryActorContext } from "./telemetry.types.js";

export const trackingNotContracted = () => new TelemetryError(403, "FORBIDDEN", "tracking_not_contracted", "Rastreamento não contratado.");
export class VehicleTrackRepository {
  constructor(private readonly client: PrismaClient) {}
  private async read<T>(actor: TelemetryActorContext, work: (tx: Prisma.TransactionClient, yardIds: readonly string[] | undefined) => Promise<T>): Promise<T> {
    if (!vehicleTrackingReleased()) throw trackingNotContracted();
    return withTenantRls(this.client, actor.tenantId, async tx => {
      if (!(await organizationShowsVehicles(actor.tenantId, { reader: tx }))) throw trackingNotContracted();
      const reach = await readEffectiveReachInTx(tx, actor);
      return work(tx, reach.organizationWide ? undefined : [...reach.yardIds]);
    });
  }
  options(actor: TelemetryActorContext) {
    return this.read(actor, async (tx, yardIds) => tx.vehicle.findMany({
      where: { tenant_id: actor.tenantId, ...(yardIds ? { OR: [{ base_yard_id: null }, { base_yard_id: { in: [...yardIds] } }] } : {}) },
      select: { id: true, plate: true, model: true, type: true }, orderBy: [{ plate: "asc" }, { id: "asc" }],
    }));
  }
  list(actor: TelemetryActorContext, vehicleId: string, from: Date, to: Date) {
    return this.read(actor, async (tx, yardIds) => {
      const vehicle = await tx.vehicle.findFirst({ where: { tenant_id: actor.tenantId, id: vehicleId,
        ...(yardIds ? { OR: [{ base_yard_id: null }, { base_yard_id: { in: [...yardIds] } }] } : {}) }, select: { id: true } });
      if (!vehicle) throw new TelemetryError(404, "VEHICLE_NOT_FOUND", "vehicle_not_found", "Veículo não encontrado.");
      const rows = await tx.$queryRaw<Array<{ capturedAt: Date; lat: number; lng: number; accuracyM: number | null }>>`
        SELECT receipt.fix_time AS "capturedAt", location.latitude AS lat, location.longitude AS lng, location.accuracy_meters AS "accuracyM"
        FROM traccar_ingress_receipts receipt
        JOIN field_operator_locations location ON location.tenant_id = receipt.tenant_id AND location.id = receipt.location_id
        WHERE receipt.tenant_id = ${actor.tenantId}::uuid AND receipt.vehicle_id = ${vehicleId}::uuid
          AND receipt.message_kind = 'position' AND location.source = 'traccar'
          AND receipt.fix_time >= ${from} AND receipt.fix_time <= ${to}
        ORDER BY receipt.fix_time ASC, receipt.id ASC`;
      return rows.map(row => ({ capturedAt: row.capturedAt.toISOString(), lat: row.lat, lng: row.lng, accuracyM: row.accuracyM }));
    });
  }
}
