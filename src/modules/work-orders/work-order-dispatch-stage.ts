import type { FieldDispatchStatus } from "../field-dispatch/field-dispatch.types.js";
import { matchesAssignedToActor, type WorkOrder, type WorkOrderAssignedToActorScope, type WorkOrderStatus } from "./work-order.types.js";
import type { CreateWorkOrderEventInput } from "./work-order.repository.js";

const stages: Partial<Record<WorkOrderStatus, FieldDispatchStatus>> = {
  on_route: "on_route", on_site: "arrived", in_progress: "in_service", completed: "completed",
};
const rank: Partial<Record<FieldDispatchStatus, number>> = {
  assigned: 0, reassigned: 0, accepted: 1, on_route: 2, arrived: 3, in_service: 4, completed: 5,
};

/** A terminal dispatch is historical. Updating the OS must never revive it or move it backwards. */
export function dispatchStageForWorkOrder(status: WorkOrderStatus, current: FieldDispatchStatus): FieldDispatchStatus | undefined {
  const next = stages[status];
  if (!next || ["draft", "completed", "cancelled", "failed"].includes(current)) return undefined;
  return (rank[next] ?? -1) > (rank[current] ?? -1) ? next : undefined;
}

export function recoveredAcceptanceEvent(tenantId: string, workOrderId: string, actorUserId: string): CreateWorkOrderEventInput {
  return {
    tenantId, workOrderId, actorUserId, eventType: "work_order_status_changed",
    fromStatus: "assigned", toStatus: "accepted", message: "Aceite do despacho reconhecido na ordem de serviço.",
    metadata: { source: "accepted_dispatch_recovery" },
  };
}

/** A missing user is not a change; an identified operator may still name a different technician. */
export function dispatchChangesTechnician(
  current: Pick<WorkOrder, "assignedUserId" | "assignedOperatorId">,
  target: WorkOrderAssignedToActorScope,
): boolean {
  return current.assignedUserId !== undefined
    ? current.assignedUserId !== target.userId
    : current.assignedOperatorId !== undefined && !matchesAssignedToActor(current, target);
}
