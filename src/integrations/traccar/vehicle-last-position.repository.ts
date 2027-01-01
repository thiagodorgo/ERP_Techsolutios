import type { Prisma } from "@prisma/client";
import { organizationShowsVehicles, vehicleTrackingReleased } from "../../modules/field-location/vehicle-position-access.js";
import type { TraccarActiveBinding } from "./traccar-ingestion.repository.js";
import type { TraccarPositionCommand } from "./traccar-position.adapter.js";

export class VehicleLastPositionRepository {
  async saveIfNewer(tx: Prisma.TransactionClient, tenantId: string, binding: TraccarActiveBinding, command: TraccarPositionCommand): Promise<void> {
    if (!vehicleTrackingReleased()) return;
    if (binding.tenantId !== tenantId) throw new Error("vehicle_position_tenant_mismatch");
    if (!(await organizationShowsVehicles(tenantId, { reader: tx }))) return;
    await tx.$executeRaw`
      INSERT INTO vehicle_last_positions (tenant_id, vehicle_id, binding_id, latitude, longitude, accuracy_meters, fix_time, received_at)
      VALUES (${tenantId}::uuid, ${binding.vehicleId}::uuid, ${binding.id}::uuid,
        ${command.latitude}, ${command.longitude}, ${command.accuracyMeters ?? null}, ${command.fixedAt}, ${command.receivedAt})
      ON CONFLICT (tenant_id, vehicle_id) DO UPDATE SET
        binding_id = EXCLUDED.binding_id, latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude,
        accuracy_meters = EXCLUDED.accuracy_meters, fix_time = EXCLUDED.fix_time, received_at = EXCLUDED.received_at
      WHERE EXCLUDED.fix_time > vehicle_last_positions.fix_time`;
  }
}
