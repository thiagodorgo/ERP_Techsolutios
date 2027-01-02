import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.LOG_LEVEL = "silent";

test("B-MAPA F2 — decisões de viatura exercitam o serviço real em memória", async t => {
  const [{ createMemoryFieldDispatchService, resetFieldDispatchRuntimeForTests }, { createMemoryWorkOrderService, resetWorkOrderRuntimeForTests },
    { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { getMemoryVehicleRepositoryForTests }, { getVehicleAssignmentRepository }] = await Promise.all([
    import("../src/modules/field-dispatch/index.js"), import("../src/modules/work-orders/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"), import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"), import("../src/modules/vehicles/vehicle.service.js"), import("../src/modules/vehicle-assignments/index.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const org = core.createTenant({ name: "Mapa", modules: ["work_orders", "field_operations"] });
  const person = (roles: Array<"manager" | "technician">) => core.createUser({ tenantId: org.id, name: roles[0]!, email: `${randomUUID()}@example.invalid`, roles });
  const manager = person(["manager"]), a = person(["technician"]), b = person(["technician"]);
  const actor = { tenantId: org.id, userId: manager.id, roles: ["manager"] as const,
    permissions: ["field_dispatch:read", "field_dispatch:create", "field_dispatch:update", "field_dispatch:cancel", "field_dispatch:reassign", "work_orders:read", "work_orders:create", "work_orders:update", "work_orders:assign"] as const };
  const vehicles = getMemoryVehicleRepositoryForTests();
  const carA = await vehicles.create({ tenantId: org.id, plate: "AAA1A11", model: "Guincho A", baseYardId: randomUUID(), isActive: true });
  const carB = await vehicles.create({ tenantId: org.id, plate: "BBB2B22", model: "Guincho B", baseYardId: randomUUID(), isActive: true });
  const assignments = await getVehicleAssignmentRepository();
  const fix = (vehicleId: string, operatorUserId: string) => assignments.fix(actor, { vehicleId, operatorUserId, replace: true }, async () => {});
  const orders = createMemoryWorkOrderService();
  const dispatches = createMemoryFieldDispatchService(new MemoryCoreSaasAdapter(core));
  const create = async (extra: Record<string, unknown> = {}, planned?: string) => {
    const order = await orders.create(actor, { title: "OS", serviceDetails: { is_vehicle: false }, ...(planned ? { vehicleId: planned } : {}) });
    return { order, dispatch: await dispatches.create(actor, { workOrderId: order.id, operatorUserId: a.id, ...extra }) };
  };
  try {
    await t.test("T-09 ausente usa fixo, null não usa, explícito sem rastreador pode", async () => {
      await fix(carA.id, a.id);
      assert.equal((await create()).dispatch.towVehicleId, carA.id);
      assert.equal((await create({ towVehicleId: null })).dispatch.towVehicleId, null);
      assert.equal((await create({ towVehicleId: carB.id })).dispatch.towVehicleId, carB.id);
      assert.equal((await assignments.fixedForOperator(org.id, a.id))?.vehicleId, carA.id);
    });
    await t.test("T-13 troca preserva aceite/estado e não altera fixo", async () => {
      const { dispatch } = await create();
      const accepted = await dispatches.changeStatus({ ...actor, userId: a.id }, dispatch.id, { status: "accepted" });
      const changed = await dispatches.changeVehicle(actor, dispatch.id, { towVehicleId: carB.id });
      assert.equal(changed.dispatch.status, "accepted"); assert.equal(changed.dispatch.acceptedAt?.getTime(), accepted.acceptedAt?.getTime());
      assert.equal(changed.dispatch.towVehicleId, carB.id); assert.equal((await assignments.fixedForOperator(org.id, a.id))?.vehicleId, carA.id);
      const events = await dispatches.timeline(actor, dispatch.id);
      assert.equal(events.at(-1)?.eventType, "field_dispatch_vehicle_changed");
      assert.equal(events.at(-1)?.metadata.previousTowVehicleId, carA.id);
      assert.equal((await dispatches.changeVehicle(actor, dispatch.id, { towVehicleId: carB.id })).changed, false);
      assert.equal((await dispatches.timeline(actor, dispatch.id)).length, events.length);
      await dispatches.changeStatus(actor, dispatch.id, { status: "cancelled", reason: "Encerrado pela operação" });
      const closed = await dispatches.timeline(actor, dispatch.id);
      await assert.rejects(dispatches.changeVehicle(actor, dispatch.id, { towVehicleId: carA.id }), { reason: "terminal_dispatch", statusCode: 409 });
      assert.deepEqual(await dispatches.timeline(actor, dispatch.id), closed);
    });
    await t.test("T-14 reenvio omitido conserva criação mesmo depois da troca do fixo", async () => {
      const idempotencyKey = `mapa-${randomUUID()}`;
      const { order, dispatch } = await create({ idempotencyKey });
      await fix(carB.id, a.id);
      const replay = await dispatches.createOrReplay(actor, { workOrderId: order.id, operatorUserId: a.id, idempotencyKey });
      assert.equal(replay.replayed, true); assert.equal(replay.dispatch.id, dispatch.id); assert.equal(replay.dispatch.towVehicleId, carA.id);
      await assert.rejects(dispatches.createOrReplay(actor, { workOrderId: order.id, operatorUserId: a.id, idempotencyKey, towVehicleId: carB.id }), { reason: "idempotency_key_reused" });
      const noneKey = `mapa-${randomUUID()}`;
      const none = await create({ towVehicleId: null, idempotencyKey: noneKey });
      const repeatedNone = await dispatches.createOrReplay(actor, { workOrderId: none.order.id, operatorUserId: a.id, towVehicleId: null, idempotencyKey: noneKey });
      assert.equal(repeatedNone.replayed, true); assert.equal(repeatedNone.dispatch.towVehicleId, null);
    });
    await t.test("T-23 reatribuir usa fixo novo e pede confirmação se o carro era escolhido", async () => {
      await fix(carA.id, a.id); await fix(carB.id, b.id);
      const fixed = await create();
      assert.equal((await dispatches.reassign(actor, fixed.dispatch.id, { operatorUserId: b.id })).towVehicleId, carB.id);
      const chosen = await create({ towVehicleId: carA.id });
      const before = await dispatches.timeline(actor, chosen.dispatch.id);
      await assert.rejects(dispatches.reassign(actor, chosen.dispatch.id, { operatorUserId: b.id }), { reason: "vehicle_choice_required" });
      assert.deepEqual(await dispatches.timeline(actor, chosen.dispatch.id), before);
      assert.equal((await dispatches.reassign(actor, chosen.dispatch.id, { operatorUserId: b.id, towVehicleId: null })).towVehicleId, null);
      assert.equal((await dispatches.get(actor, chosen.dispatch.id)).operatorUserId, b.id);
    });
    await t.test("T-24 OS projeta o carro do chamado e bloqueia edição pela previsão", async () => {
      const { order, dispatch } = await create({ towVehicleId: carA.id });
      await dispatches.changeVehicle(actor, dispatch.id, { towVehicleId: carB.id });
      assert.equal((await orders.getWithLinks(actor, order.id)).workOrder.vehicleId, carB.id);
      await assert.rejects(orders.update(actor, order.id, { vehicleId: carA.id }), { reason: "vehicle_managed_by_dispatch" });
      const noVehicle = await create({ towVehicleId: null }, carA.id);
      assert.equal((await orders.getWithLinks(actor, noVehicle.order.id)).workOrder.vehicleId, undefined);
      assert.equal((await orders.get(actor, noVehicle.order.id)).vehicleId, carA.id, "a previsão permanece armazenada e não ressurge na projeção pública");
    });
  } finally { resetFieldDispatchRuntimeForTests(); resetWorkOrderRuntimeForTests(); }
});
