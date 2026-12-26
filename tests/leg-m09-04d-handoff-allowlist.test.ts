import assert from "node:assert/strict";
import test from "node:test";
import { AuthorityRemovalQueueService } from "../src/modules/authority/authority-removal-queue.service.js";

const actor = { tenantId: "org-a", userId: "actor", canReceive: false, canReadPersonal: false };
const now = new Date("2026-01-01T00:00:00Z");
const call = {
  id: "call", plate: "ABC1A23", owner_name: null, vehicle_model: "Modelo", vehicle_color: "Cinza", status: "RECEIVED",
  requested_at: now, received_at: now, updated_at: now, new_info_at: null, joined_count: 0,
  authority_unit_id: null, authority_unit_name: null, authority_name: "Órgão", tow_type: "guincho", occurrence_type: "remoção",
  city: "Cidade", state: "SP", address: "Rua", location_note: null, latitude: -23, longitude: -46, vehicle_quantity: 1,
  work_order_id: "os", yard_id: "yard-a", yard_name: "Pátio", yard_ready: true, service_ready: true,
  legal_basis: null, service_catalog_id: null, service_name: null, vehicle_kind: "carro", vehicle_make: "marca", vehicle_note: null, call_yard_id: "yard-a", process_yard_id: null,
  extra_private_field: "oculto", tenant_id: "oculto", driver_latitude: 98,
};
function serviceFor(yardId: string) {
  const tx = {
    $executeRaw: async () => 1,
    userAccessScope: { findMany: async () => [{ id: "scope", scope_type: "YARD", yard_id: yardId }] },
    $queryRaw: async (sql: { values: unknown[] }) => sql.values.includes("org-a") && sql.values.includes("call") ? [call] : [],
    workOrder: { findFirst: async () => ({ id: "os", status: "completed", mileage_start: 10, mileage_end: 52, tow_km_to_delivery: 42, arrived_at: now, completed_at: now, tenant_id: "oculto" }) },
    fieldDispatch: { findFirst: async () => ({ id: "dispatch", status: "completed", operator_user_id: "operator", accepted_at: now, on_route_at: now, arrived_at: now, in_service_at: now, completed_at: now, metadata: { private: "oculto" } }) },
    fieldDispatchEvent: { findMany: async () => [{ id: "event", event_type: "stage", from_status: "arrived", to_status: "completed", actor_user_id: "operator", created_at: now, metadata: { private: "oculto" }, message: "oculto" }] },
  };
  return new AuthorityRemovalQueueService({ $transaction: async (fn: any) => fn(tx) } as never);
}
const keys = (value: object) => Object.keys(value).sort();

test("T-34 handoff tem conjunto positivo exato em todos os níveis", async () => {
  const data = await serviceFor("yard-a").handoff(actor, "call");
  assert.deepEqual(keys(data), ["call", "dispatch", "timeline", "workOrder"]);
  assert.deepEqual(keys(data.call), ["address", "authorityName", "authorityUnitId", "authorityUnitName", "city", "hasNewInfo", "id", "joinedCount", "latitude", "legalBasis", "locationNote", "longitude", "occurrenceType", "ownerName", "pendingFields", "plate", "receivedAt", "requestedAt", "serviceCatalogId", "serviceName", "state", "status", "towType", "updatedAt", "vehicle", "vehicleColor", "vehicleModel", "vehicleQuantity", "workOrderId", "yardId", "yardName"].sort());
  assert.deepEqual(keys(data.call.vehicle), ["kind", "make", "model", "note"]);
  assert.deepEqual(keys(data.workOrder!), ["arrivedAt", "completedAt", "id", "mileageEnd", "mileageStart", "status", "towKmToDelivery"].sort());
  assert.deepEqual(keys(data.dispatch!), ["acceptedAt", "arrivedAt", "completedAt", "id", "inServiceAt", "onRouteAt", "operatorUserId", "status"].sort());
  assert.equal(data.timeline.length, 1);
  assert.deepEqual(keys(data.timeline[0]), ["actorUserId", "createdAt", "eventType", "fromStatus", "id", "toStatus"].sort());
  assert.equal(JSON.stringify(data).includes("oculto"), false);
});

test("T-34 handoff retorna 404 para pátio fora do alcance e outra organização", async () => {
  await assert.rejects(serviceFor("yard-b").handoff(actor, "call"), { statusCode: 404, reason: "authority_removal_not_found" });
  await assert.rejects(serviceFor("yard-a").handoff({ ...actor, tenantId: "org-b" }, "call"), { statusCode: 404, reason: "authority_removal_not_found" });
});
