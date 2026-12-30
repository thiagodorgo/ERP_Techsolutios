import { maskName } from "../parties/party.dto.js";
import { hasRemovalLocation, isRemovalTextBlank } from "./authority-removal-text.js";
import type { AuthorityRemovalStatus, JoinedRemovalEntry } from "./authority-removal.types.js";
import type {
  AuthorityRemovalContent,
  AuthorityRemovalDetail,
  AuthorityRemovalQueueActor,
  AuthorityRemovalQueueItem,
  RemovalPendingField,
} from "./authority-removal-queue.types.js";

export type AuthorityRemovalQueueRow = {
  readonly id: string;
  readonly plate: string | null;
  readonly owner_name: string | null;
  readonly vehicle_model: string | null;
  readonly vehicle_color: string | null;
  readonly status: AuthorityRemovalStatus;
  readonly requested_at: Date;
  readonly received_at: Date | null;
  readonly updated_at: Date;
  readonly new_info_at: Date | null;
  readonly joined_count: number;
  readonly authority_unit_id: string | null;
  readonly authority_unit_name: string | null;
  readonly authority_name: string | null;
  readonly tow_type: string | null;
  readonly occurrence_type: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly address: string | null;
  readonly location_note: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly vehicle_quantity: number | null;
  readonly work_order_id: string | null;
  readonly tow_km_to_delivery?: { toString(): string } | null;
  readonly yard_id: string | null;
  readonly yard_name: string | null;
  readonly yard_ready: boolean;
  readonly service_ready: boolean;
};

export type AuthorityRemovalDetailRow = AuthorityRemovalQueueRow & {
  readonly legal_basis: string | null;
  readonly service_catalog_id: string | null;
  readonly service_name: string | null;
  readonly merged_into_id: string | null;
  readonly agent_name: string | null;
  readonly registration_number: string | null;
  readonly raw_input: { readonly fields?: Readonly<Record<string, string>>; readonly truncated?: readonly string[] } | null;
  readonly joined_entries: readonly JoinedRemovalEntry[]; // só os que quem pede alcança
  readonly credential_id: string;
};

export type RemovalCompleteness = {
  readonly status: string;
  readonly workOrderId: string | null;
  readonly ownerName: string | null;
  readonly plate: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly yardReady: boolean; // pátio escolhido e ativo
  readonly serviceReady: boolean; // serviço escolhido, ativo e ligado à custódia
  readonly hasLocation: boolean;
};

/** O que falta ao pedido, calculado na hora e nunca gravado. A fila, o detalhe e o aceite usam esta função. */
export function pendingFieldsOf(removal: RemovalCompleteness): readonly RemovalPendingField[] {
  // Pedido que já tem OS nasceu antes da triagem: é aceito como está.
  if (removal.status !== "OPEN" || removal.workOrderId !== null) return [];
  const pending: RemovalPendingField[] = [];
  if (isRemovalTextBlank(removal.ownerName)) pending.push("owner_name"); // TRI:m-03a
  if (isRemovalTextBlank(removal.plate)) pending.push("plate"); // TRI:m-03b
  if (isRemovalTextBlank(removal.vehicleModel)) pending.push("vehicle_model"); // TRI:m-03c
  if (isRemovalTextBlank(removal.vehicleColor)) pending.push("vehicle_color"); // TRI:m-03d
  if (!removal.yardReady) pending.push("yard"); // TRI:m-03e
  if (!removal.serviceReady) pending.push("service"); // TRI:m-03f
  if (!removal.hasLocation) pending.push("location");
  return pending;
}

function seesWholeName(actor: AuthorityRemovalQueueActor): boolean {
  return actor.canReceive || actor.canReadPersonal;
}

function personName(actor: AuthorityRemovalQueueActor, name: string | null): string | null {
  if (name === null) return null;
  return seesWholeName(actor) ? name : maskName(name);
}

// A distância é a que já está gravada na ordem de serviço do pedido; sem ordem ou sem valor, fica nula (nada é calculado aqui).
export function toAuthorityRemovalQueueItem(row: AuthorityRemovalQueueRow, actor: AuthorityRemovalQueueActor): AuthorityRemovalQueueItem {
  return { ...toCallItem(row, actor), towKmToDelivery: row.tow_km_to_delivery?.toString() ?? null };
}

// Allowlist positiva: nenhum identificador de organização, credencial ou sessão atravessa.
function toCallItem(row: AuthorityRemovalQueueRow, actor: AuthorityRemovalQueueActor): Omit<AuthorityRemovalQueueItem, "towKmToDelivery"> {
  return {
    id: row.id,
    plate: row.plate,
    ownerName: personName(actor, row.owner_name),
    vehicleModel: row.vehicle_model,
    vehicleColor: row.vehicle_color,
    status: row.status,
    pendingFields: pendingFieldsOf({
      status: row.status,
      workOrderId: row.work_order_id,
      ownerName: row.owner_name,
      plate: row.plate,
      vehicleModel: row.vehicle_model,
      vehicleColor: row.vehicle_color,
      yardReady: row.yard_ready,
      serviceReady: row.service_ready,
      hasLocation: hasRemovalLocation(row.address, row.location_note, row.latitude, row.longitude),
    }),
    hasNewInfo: row.new_info_at !== null,
    joinedCount: row.joined_count,
    requestedAt: row.requested_at,
    receivedAt: row.received_at,
    updatedAt: row.updated_at,
    authorityUnitId: row.authority_unit_id,
    authorityUnitName: row.authority_unit_name,
    authorityName: row.authority_name,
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

function toContent(
  source: { readonly fields?: Readonly<Record<string, string>>; readonly truncated?: readonly string[] },
  actor: AuthorityRemovalQueueActor,
): AuthorityRemovalContent {
  const fields = { ...source.fields };
  if (fields.ownerName !== undefined) fields.ownerName = personName(actor, fields.ownerName) ?? "";
  return { fields, truncatedFields: source.truncated ?? [] };
}

export function toAuthorityRemovalDetail(
  row: AuthorityRemovalDetailRow,
  authorityNames: ReadonlyMap<string, string>,
  actor: AuthorityRemovalQueueActor,
): AuthorityRemovalDetail {
  return {
    ...toAuthorityRemovalQueueItem(row, actor),
    latitude: row.latitude,
    longitude: row.longitude,
    locationNote: row.location_note,
    legalBasis: row.legal_basis,
    serviceCatalogId: row.service_catalog_id,
    serviceName: row.service_name,
    mergedIntoId: row.merged_into_id,
    requester: {
      authorityName: row.authority_name,
      agentName: personName(actor, row.agent_name),
      registrationNumber: row.registration_number,
    },
    original: row.raw_input ? toContent(row.raw_input, actor) : null,
    joinedHiddenCount: Math.max(0, row.joined_count - row.joined_entries.length),
    joined: row.joined_entries.map((entry) => ({
      ...toContent(entry, actor),
      id: entry.id,
      receivedAt: entry.receivedAt,
      authorityName: authorityNames.get(entry.credentialId) ?? null,
    })),
  };
}

// Contrato de entrega: cada campo é copiado explicitamente; eventos nunca expõem metadata ou mensagem livre.
export type HandoffWorkOrderRow = {
  id: string; status: string; mileage_start: { toString(): string } | null; mileage_end: { toString(): string } | null;
  tow_km_to_delivery: { toString(): string } | null; arrived_at: Date | null; completed_at: Date | null;
};
export type HandoffDispatchRow = {
  id: string; status: string; operator_user_id: string; accepted_at: Date | null; on_route_at: Date | null;
  arrived_at: Date | null; in_service_at: Date | null; completed_at: Date | null;
};
export type HandoffEventRow = {
  id: string; event_type: string; from_status: string | null; to_status: string | null;
  actor_user_id: string | null; created_at: Date;
};
export type HandoffCallRow = AuthorityRemovalQueueRow & {
  legal_basis: string | null; service_catalog_id: string | null; service_name: string | null;
  vehicle_kind: string | null; vehicle_make: string | null; vehicle_note: string | null;
};
export function toAuthorityRemovalHandoff(
  call: HandoffCallRow, actor: AuthorityRemovalQueueActor, workOrder: HandoffWorkOrderRow | null,
  dispatch: HandoffDispatchRow | null, events: readonly HandoffEventRow[],
) {
  return {
    call: {
      ...toCallItem(call, actor), latitude: call.latitude, longitude: call.longitude,
      locationNote: call.location_note, legalBasis: call.legal_basis,
      serviceCatalogId: call.service_catalog_id, serviceName: call.service_name,
      vehicle: { kind: call.vehicle_kind, make: call.vehicle_make, model: call.vehicle_model, note: call.vehicle_note },
    },
    workOrder: workOrder ? {
      id: workOrder.id, status: workOrder.status, mileageStart: workOrder.mileage_start?.toString() ?? null,
      mileageEnd: workOrder.mileage_end?.toString() ?? null, towKmToDelivery: workOrder.tow_km_to_delivery?.toString() ?? null,
      arrivedAt: workOrder.arrived_at, completedAt: workOrder.completed_at,
    } : null,
    dispatch: dispatch ? {
      id: dispatch.id, status: dispatch.status, operatorUserId: dispatch.operator_user_id,
      acceptedAt: dispatch.accepted_at, onRouteAt: dispatch.on_route_at, arrivedAt: dispatch.arrived_at,
      inServiceAt: dispatch.in_service_at, completedAt: dispatch.completed_at,
    } : null,
    timeline: events.map((event) => ({
      id: event.id, eventType: event.event_type, fromStatus: event.from_status, toStatus: event.to_status,
      actorUserId: event.actor_user_id, createdAt: event.created_at,
    })),
  };
}
