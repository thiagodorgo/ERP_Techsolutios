import {
  FIELD_DISPATCH_PUBLIC_EVENT_METADATA_KEYS,
  type FieldDispatch,
  type FieldDispatchEvent,
  type ListFieldDispatchesResult,
} from "./field-dispatch.types.js";

/** A hora de cada etapa do despacho; `null` = ainda não aconteceu. Igual no detalhe e na lista, que o site lê. */
function stageTimesDto(dispatch: FieldDispatch) {
  return {
    acceptedAt: dispatch.acceptedAt?.toISOString() ?? null,
    onRouteAt: dispatch.onRouteAt?.toISOString() ?? null,
    arrivedAt: dispatch.arrivedAt?.toISOString() ?? null,
    inServiceAt: dispatch.inServiceAt?.toISOString() ?? null,
    completedAt: dispatch.completedAt?.toISOString() ?? null,
    cancelledAt: dispatch.cancelledAt?.toISOString() ?? null,
    failedAt: dispatch.failedAt?.toISOString() ?? null,
  };
}

export function toFieldDispatchDto(dispatch: FieldDispatch) {
  return {
    id: dispatch.id,
    workOrderId: dispatch.workOrderId,
    operatorUserId: dispatch.operatorUserId,
    towVehicleId: dispatch.towVehicleId,
    ...(dispatch.towVehicle !== undefined ? { towVehicle: dispatch.towVehicle } : {}),
    ...(dispatch.metadata.fixedVehicleSkipped === true ? { fixedVehicleSkipped: true } : {}),
    status: dispatch.status,
    observation: dispatch.observation,
    reason: dispatch.reason,
    ...stageTimesDto(dispatch),
    createdBy: dispatch.createdBy,
    updatedBy: dispatch.updatedBy,
    createdAt: dispatch.createdAt.toISOString(),
    updatedAt: dispatch.updatedAt.toISOString(),
  };
}

export function toFieldDispatchListDto(result: ListFieldDispatchesResult, names?: ReadonlyMap<string, string>) {
  return {
    items: result.items.map((dispatch) => ({
      id: dispatch.id,
      workOrderId: dispatch.workOrderId,
      ...(dispatch.workOrder ? {
        workOrderCode: dispatch.workOrder.code,
        workOrderTitle: dispatch.workOrder.title,
        priority: dispatch.workOrder.priority,
        workOrderStatus: dispatch.workOrder.status,
      } : {}),
      operatorUserId: dispatch.operatorUserId,
      operatorName: names?.get(dispatch.operatorUserId) ?? null,
      towVehicleId: dispatch.towVehicleId,
      ...(dispatch.towVehicle !== undefined ? { towVehicle: dispatch.towVehicle } : {}),
      ...(dispatch.metadata.fixedVehicleSkipped === true ? { fixedVehicleSkipped: true } : {}),
      status: dispatch.status,
      observation: dispatch.observation ?? null,
      reason: dispatch.reason ?? null,
      ...stageTimesDto(dispatch),
      createdAt: dispatch.createdAt.toISOString(),
      updatedAt: dispatch.updatedAt.toISOString(),
    })),
    ...(result.summary ? { summary: result.summary } : {}),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}

export function toFieldDispatchEventDto(event: FieldDispatchEvent) {
  return {
    id: event.id,
    dispatchId: event.dispatchId,
    workOrderId: event.workOrderId,
    eventType: event.eventType,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    actorUserId: event.actorUserId,
    message: event.message,
    // B-APP-ACEITE-DESPACHO (CA-10) — projeção por allowlist: o recibo interno da decisão do app
    // (`sync_client_action_id`, `sync_actor_user_id`, `sync_payload_fingerprint`) nunca sai daqui.
    metadata: publicEventMetadata(event.metadata),
    createdAt: event.createdAt.toISOString(),
  };
}

export function toFieldDispatchDetailDto(
  dispatch: FieldDispatch,
  timeline: readonly FieldDispatchEvent[],
  operatorName?: string,
  actorNames?: ReadonlyMap<string, string>,
) {
  return {
    ...toFieldDispatchDto(dispatch),
    operatorName: operatorName ?? null,
    timeline: timeline.map((event) => ({
      ...toFieldDispatchEventDto(event),
      actorName: (event.actorUserId && actorNames?.get(event.actorUserId)) || null,
    })),
  };
}

function publicEventMetadata(metadata: FieldDispatchEvent["metadata"]): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  for (const key of FIELD_DISPATCH_PUBLIC_EVENT_METADATA_KEYS) {
    if (metadata[key] !== undefined) projected[key] = metadata[key];
  }
  return projected;
}
