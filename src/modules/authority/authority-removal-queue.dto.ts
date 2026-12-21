import type { AuthorityRemovalStatus } from "./authority-removal.types.js";
import type { AuthorityRemovalQueueItem } from "./authority-removal-queue.types.js";

export type AuthorityRemovalQueueRow = {
  readonly id: string;
  readonly plate: string;
  readonly status: AuthorityRemovalStatus;
  readonly requested_at: Date;
  readonly received_at: Date | null;
  readonly authority_unit_id: string | null;
  readonly tow_type: string | null;
  readonly occurrence_type: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly address: string | null;
  readonly vehicle_quantity: number | null;
  readonly work_order_id: string | null;
  readonly yard_id: string | null;
  readonly yard_name: string | null;
};

// Allowlist positiva: nenhum identificador de organização/credencial/sessão, coordenada ou detalhe bruto atravessa.
export function toAuthorityRemovalQueueItem(row: AuthorityRemovalQueueRow): AuthorityRemovalQueueItem {
  return {
    id: row.id,
    plate: row.plate,
    status: row.status,
    requestedAt: row.requested_at,
    receivedAt: row.received_at,
    authorityUnitId: row.authority_unit_id,
    towType: row.tow_type,
    occurrenceType: row.occurrence_type,
    city: row.city,
    state: row.state,
    address: row.address,
    vehicleQuantity: row.vehicle_quantity,
    workOrderId: row.work_order_id,
    yardId: row.yard_id,
    yardName: row.yard_name,
  };
}
