import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createMapaDb } from "./helpers/b-mapa-db.js";

test("B-MAPA F2 — alocação e carro do chamado por HTTP/JWT", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async t => {
  const h = await createMapaDb();
  const { db, org, request } = h;
  try {
    const [a, b, carA, carB] = await Promise.all([h.user("Técnico A"), h.user("Técnico B"), h.vehicle(), h.vehicle()]);
    const fix = (car: string, tech: string, replace = false) => request("PUT", `/operations/vehicle-assignments/${car}`, { operatorUserId: tech, replace });
    const create = async (operatorUserId: string, extra: Record<string, unknown> = {}, planned?: string) => {
      const wo = await h.workOrder(planned);
      const response = await request("POST", "/operations/dispatches", { workOrderId: wo.id, operatorUserId, ...extra });
      assert.equal(response.status, 201, JSON.stringify(response.json));
      return { wo, dispatch: response.json.data };
    };
    await t.test("T-08 um carro e um técnico por vez, com histórico", async () => {
      assert.equal((await fix(carA.id, a)).status, 200);
      assert.equal((await fix(carA.id, b)).status, 409);
      assert.equal((await fix(carA.id, b, true)).status, 200);
      assert.equal((await fix(carB.id, b)).status, 200);
      const active = await db.$queryRaw<Array<{ vehicle_id: string }>>`SELECT vehicle_id::text FROM vehicle_operator_assignments WHERE tenant_id=${org.tenantId}::uuid AND ended_at IS NULL`;
      assert.deepEqual(active, [{ vehicle_id: carB.id }]);
      const history = await request("GET", `/operations/vehicle-assignments/${carA.id}/history`);
      assert.equal(history.status, 200); assert.equal(history.json.items.length, 2);
      assert.equal((await request("DELETE", `/operations/vehicle-assignments/${carB.id}`)).status, 200);
      assert.equal((await request("DELETE", `/operations/vehicle-assignments/${carB.id}`)).status, 200);
    });
    await t.test("T-09 o chamado nasce com o carro fixo e trocar nele não muda o fixo", async () => {
      assert.equal((await fix(carA.id, a)).status, 200);
      const { dispatch } = await create(a);
      assert.equal(dispatch.towVehicleId, carA.id);
      const changed = await request("PATCH", `/operations/dispatches/${dispatch.id}/vehicle`, { towVehicleId: carB.id });
      assert.equal(changed.status, 200); assert.equal(changed.json.data.towVehicleId, carB.id);
      const list = await request("GET", "/operations/vehicle-assignments");
      assert.equal(list.json.items.find((row: { id: string }) => row.id === carA.id).holder.operatorUserId, a);
      assert.equal((await create(a, { towVehicleId: null })).dispatch.towVehicleId, null);
    });
    await t.test("T-10 carro sem rastreador pode; indisponível ou alheio não", async () => {
      assert.equal((await create(a, { towVehicleId: carB.id })).dispatch.towVehicleId, carB.id);
      await db.vehicle.update({ where: { id: carB.id }, data: { is_active: false } });
      const wo = await h.workOrder();
      const denied = await request("POST", "/operations/dispatches", { workOrderId: wo.id, operatorUserId: a, towVehicleId: carB.id });
      const absent = await request("POST", "/operations/dispatches", { workOrderId: wo.id, operatorUserId: a, towVehicleId: randomUUID() });
      assert.equal(denied.status, 422); assert.deepEqual(absent.json, denied.json);
      assert.equal(await db.fieldDispatch.count({ where: { tenant_id: org.tenantId, work_order_id: wo.id } }), 0);
      await db.vehicle.update({ where: { id: carB.id }, data: { is_active: true } });
    });
    await t.test("T-11 só quem aloca fixa, e só no próprio alcance", async () => {
      const denied = await request("PUT", `/operations/vehicle-assignments/${carA.id}`, { operatorUserId: a }, a, "field_technician");
      assert.equal(denied.status, 403);
      const absent = await fix(carA.id, randomUUID(), true);
      assert.equal(absent.status, 404); assert.equal(absent.json.error.reason, "technician_not_found");
      const list = await request("GET", "/operations/vehicle-assignments");
      assert.deepEqual(Object.keys(list.json.items[0]).sort(), ["holder", "id", "model", "plate", "type"]);
    });
    await t.test("T-12 desativar o técnico ou o carro encerra o vínculo", async () => {
      await fix(carB.id, b);
      await db.user.update({ where: { id: b }, data: { status: "inactive" } });
      const rows = await db.$queryRaw<Array<{ end_reason: string }>>`SELECT end_reason FROM vehicle_operator_assignments WHERE tenant_id=${org.tenantId}::uuid AND vehicle_id=${carB.id}::uuid ORDER BY started_at DESC LIMIT 1`;
      assert.equal(rows[0]?.end_reason, "user_inactive");
      await db.user.update({ where: { id: b }, data: { status: "active" } });
      await fix(carB.id, b);
      await db.vehicle.update({ where: { id: carB.id }, data: { is_active: false } });
      assert.equal((await db.$queryRaw<Array<{ end_reason: string }>>`SELECT end_reason FROM vehicle_operator_assignments WHERE tenant_id=${org.tenantId}::uuid AND vehicle_id=${carB.id}::uuid ORDER BY started_at DESC LIMIT 1`)[0]?.end_reason, "vehicle_inactive");
      await db.vehicle.update({ where: { id: carB.id }, data: { is_active: true } });
    });
    await t.test("T-13 trocar o carro no chamado guarda o aceite e o registro", async () => {
      const { dispatch } = await create(a, { towVehicleId: carA.id });
      const accepted = await request("PATCH", `/operations/dispatches/${dispatch.id}/status`, { status: "accepted" });
      assert.equal(accepted.status, 200);
      const changed = await request("PATCH", `/operations/dispatches/${dispatch.id}/vehicle`, { towVehicleId: carB.id });
      assert.equal(changed.status, 200); assert.equal(changed.json.data.status, "accepted");
      assert.equal(changed.json.data.acceptedAt, accepted.json.data.acceptedAt);
      const events = await db.fieldDispatchEvent.findMany({ where: { tenant_id: org.tenantId, dispatch_id: dispatch.id, event_type: "field_dispatch_vehicle_changed" } });
      assert.equal(events.length, 1);
      assert.equal((events[0]?.metadata as Record<string, unknown>).previousTowVehicleId, carA.id);
    });
    await t.test("T-14 reenviar o chamado sem carro escrito devolve o mesmo", async () => {
      const key = `mapa-${randomUUID()}`;
      const { wo, dispatch } = await create(a, { idempotencyKey: key });
      await fix(carB.id, a);
      const replay = await request("POST", "/operations/dispatches", { workOrderId: wo.id, operatorUserId: a, idempotencyKey: key });
      assert.ok([200, 201].includes(replay.status)); assert.equal(replay.json.data.id, dispatch.id);
      assert.equal(await db.fieldDispatch.count({ where: { tenant_id: org.tenantId, work_order_id: wo.id } }), 1);
    });
    await t.test("T-23 passar o chamado de A para B leva o carro certo", async () => {
      await fix(carA.id, a); await fix(carB.id, b);
      const fixed = await create(a);
      const reassigned = await request("PATCH", `/operations/dispatches/${fixed.dispatch.id}/reassign`, { operatorUserId: b });
      assert.equal(reassigned.status, 200); assert.equal(reassigned.json.data.towVehicleId, carB.id);
      const chosen = await create(a, { towVehicleId: carA.id });
      const before = await db.fieldDispatchEvent.count({ where: { dispatch_id: chosen.dispatch.id, tenant_id: org.tenantId } });
      const conflict = await request("PATCH", `/operations/dispatches/${chosen.dispatch.id}/reassign`, { operatorUserId: b });
      assert.equal(conflict.status, 409); assert.equal(conflict.json.error.reason, "vehicle_choice_required");
      assert.equal(await db.fieldDispatchEvent.count({ where: { dispatch_id: chosen.dispatch.id, tenant_id: org.tenantId } }), before);
      const explicit = await request("PATCH", `/operations/dispatches/${chosen.dispatch.id}/reassign`, { operatorUserId: b, towVehicleId: null });
      assert.equal(explicit.status, 200); assert.equal(explicit.json.data.towVehicleId, null);
    });
    await t.test("T-24 o carro da OS é o do chamado", async () => {
      const { wo, dispatch } = await create(a, {}, carA.id);
      assert.equal(dispatch.towVehicleId, carA.id);
      assert.equal((await request("PATCH", `/operations/dispatches/${dispatch.id}/vehicle`, { towVehicleId: carB.id })).status, 200);
      const detail = await request("GET", `/work-orders/${wo.id}`);
      assert.equal(detail.json.data.vehicleId, carB.id);
      const list = await request("GET", "/work-orders?limit=100");
      assert.equal(list.json.items.find((row: { id: string }) => row.id === wo.id).vehicleId, carB.id);
      const refusal = await request("PATCH", `/work-orders/${wo.id}`, { vehicleId: carA.id });
      assert.equal(refusal.status, 409); assert.equal(refusal.json.error.reason, "vehicle_managed_by_dispatch");
      assert.equal((await db.workOrder.findUniqueOrThrow({ where: { id: wo.id } })).vehicle_id, carA.id);
    });
  } finally { await h.close(); }
});
