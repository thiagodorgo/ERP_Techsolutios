import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { FieldDispatch, FieldDispatchStatus } from "../src/modules/field-dispatch/field-dispatch.types.js";

process.env.LOG_LEVEL = "silent";

test("B-VIATURA-TRAVA servidor", async t => {
  const fd = await import("../src/modules/field-dispatch/index.js");
  const wo = await import("../src/modules/work-orders/index.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { getMemoryVehicleRepositoryForTests } = await import("../src/modules/vehicles/vehicle.service.js");
  const { getVehicleAssignmentRepository } = await import("../src/modules/vehicle-assignments/index.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const org = core.createTenant({ name: "Viatura", modules: ["work_orders", "field_operations"] });
  const person = (role: "manager" | "technician") => core.createUser({ tenantId: org.id, name: role, email: `${randomUUID()}@example.invalid`, roles: [role] });
  const manager = person("manager"), a = person("technician"), b = person("technician");
  const actor = { tenantId: org.id, userId: manager.id, roles: ["manager"] as const,
    permissions: ["field_dispatch:read", "field_dispatch:create", "field_dispatch:update", "field_dispatch:cancel", "field_dispatch:reassign", "work_orders:read", "work_orders:create", "work_orders:update", "work_orders:assign"] as const };
  const vehicles = getMemoryVehicleRepositoryForTests();
  const carA = await vehicles.create({ tenantId: org.id, plate: "AAA1A11", model: "Viatura A", baseYardId: randomUUID(), status: "active", isActive: true });
  const carB = await vehicles.create({ tenantId: org.id, plate: "BBB2B22", model: "Viatura B", baseYardId: randomUUID(), status: "active", isActive: true });
  const orders = wo.createMemoryWorkOrderService();
  const dispatches = fd.createMemoryFieldDispatchService(new MemoryCoreSaasAdapter(core));
  const repository = fd.getMemoryFieldDispatchRepositoryForTests();
  const ordersRepo = wo.getMemoryWorkOrderRepositoryForTests();
  const create = async (vehicle: string | null = carA.id, status: "draft" | "assigned" = "assigned") => {
    const order = await orders.create(actor, { title: "Viatura", serviceDetails: { is_vehicle: false } });
    const dispatch = await dispatches.create(actor, { workOrderId: order.id, operatorUserId: a.id, towVehicleId: vehicle, status });
    return { order, dispatch };
  };
  const setOrder = (id: string, patch: object) => Object.assign(ordersRepo.liveWorkOrder(org.id, id)!, patch);
  const setDispatch = async (dispatch: FieldDispatch, status: FieldDispatchStatus) => {
    const result = await repository.transitionWithEvent({ tenantId: org.id, dispatchId: dispatch.id,
      expected: { status: dispatch.status, operatorUserId: dispatch.operatorUserId },
      patch: { kind: "status", status, actorUserId: manager.id },
      event: { eventType: "field_dispatch_status_changed", message: "Fixture de estado" } });
    assert.equal(result.kind, "ok");
    return (await repository.findById(org.id, dispatch.id))!;
  };
  const snapshot = async (orderId: string) => structuredClone({
    order: await ordersRepo.findById(org.id, orderId),
    dispatches: await repository.list({ tenantId: org.id, workOrderId: orderId, limit: 1000, offset: 0 }),
    events: await Promise.all((await repository.list({ tenantId: org.id, workOrderId: orderId, limit: 1000, offset: 0 })).items.map(row => repository.listTimeline(org.id, row.id))),
  });
  const refused = (reason = "vehicle_change_after_arrival") => ({ statusCode: 409, code: "WORK_ORDER_VEHICLE_CHANGE_NOT_ALLOWED", reason });
  const arrive = async (dispatch: FieldDispatch) => {
    await dispatches.changeStatus(actor, dispatch.id, { status: "on_route" });
    return dispatches.changeStatus(actor, dispatch.id, { status: "arrived" });
  };
  const close = (dispatch: FieldDispatch, status: "failed" | "cancelled") =>
    dispatches.changeStatus(actor, dispatch.id, { status, reason: "Tentativa encerrada" });
  try {
    await t.test("viatura travada nos 5 estados de atendimento, sem gravar nada", async () => {
      for (const status of ["on_site", "in_progress", "paused", "arrived", "in_service"] as const) {
        const f = await create();
        if (status === "arrived" || status === "in_service") await setDispatch(f.dispatch, status);
        else setOrder(f.order.id, { status });
        const before = await snapshot(f.order.id);
        await assert.rejects(dispatches.changeVehicle(actor, f.dispatch.id, { towVehicleId: carB.id }), refused());
        assert.deepEqual(await snapshot(f.order.id), before);
      }
    });
    await t.test("viatura troca antes de No local nos 5 estados", async () => {
      for (const status of ["draft", "assigned", "accepted", "on_route", "reassigned"] as const) {
        const f = await create(carA.id, status === "draft" ? "draft" : "assigned");
        if (status !== f.dispatch.status) await setDispatch(f.dispatch, status);
        assert.equal((await dispatches.changeVehicle(actor, f.dispatch.id, { towVehicleId: carB.id })).dispatch.towVehicleId, carB.id);
      }
    });
    await t.test("null recusa, mesma não grava, primeira é aceita", async () => {
      const f = await create(); setOrder(f.order.id, { status: "on_site" });
      const before = await snapshot(f.order.id);
      await assert.rejects(dispatches.changeVehicle(actor, f.dispatch.id, { towVehicleId: null }), refused());
      assert.equal((await dispatches.changeVehicle(actor, f.dispatch.id, { towVehicleId: carA.id })).changed, false);
      assert.deepEqual(await snapshot(f.order.id), before);
      const empty = await create(null); setOrder(empty.order.id, { status: "on_site" });
      assert.equal((await dispatches.changeVehicle(actor, empty.dispatch.id, { towVehicleId: carA.id })).dispatch.towVehicleId, carA.id);
    });
    await t.test("sem permissão 403, com atendimento iniciado", async () => {
      const f = await create(); setOrder(f.order.id, { status: "on_site" });
      const before = await snapshot(f.order.id);
      await assert.rejects(dispatches.changeVehicle({ ...actor, permissions: ["field_dispatch:read"] }, f.dispatch.id, { towVehicleId: carB.id }), { statusCode: 403, reason: "permission_required" });
      assert.deepEqual(await snapshot(f.order.id), before);
    });
    await t.test("OS em on_site com despacho accepted também trava", async () => {
      const f = await create(); await setDispatch(f.dispatch, "accepted");
      setOrder(f.order.id, { status: "on_site" });
      const order = (await ordersRepo.findById(org.id, f.order.id))!;
      await assert.rejects(orders.assertVehicleChangeAllowed(actor, order,
        { currentVehicleId: carA.id, nextVehicleId: carB.id, reason: "vehicle_change_after_arrival" }, async () => false), refused());
    });
    await t.test("sem resolvedor recusa e erro de leitura propaga", async () => {
      const f = await create();
      const order = (await ordersRepo.findById(org.id, f.order.id))!;
      const isolated = new wo.WorkOrderService(ordersRepo);
      const change = { currentVehicleId: carA.id, nextVehicleId: carB.id, reason: "vehicle_change_after_arrival" as const };
      await assert.rejects(isolated.assertVehicleChangeAllowed(actor, order, change), refused());
      const failure = new Error("Leitura indisponível");
      await assert.rejects(isolated.assertVehicleChangeAllowed(actor, order, change, async () => { throw failure; }), error => error === failure);
    });
    await t.test("despacho novo com outra viatura ou null é recusado", async () => {
      for (const status of ["failed", "cancelled"] as const) {
        const f = await create(); const arrived = await arrive(f.dispatch);
        await close(arrived, status);
        const before = await snapshot(f.order.id);
        for (const towVehicleId of [carB.id, null]) {
          await assert.rejects(dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id, towVehicleId }), refused("previous_vehicle_required"));
          assert.deepEqual(await snapshot(f.order.id), before);
        }
      }
    });
    await t.test("despacho novo com a mesma viatura ou omitida herda a anterior", async () => {
      const assignments = await getVehicleAssignmentRepository();
      await assignments.fix(actor, { vehicleId: carB.id, operatorUserId: a.id, replace: true }, async () => {});
      for (const explicit of [true, false]) {
        const f = await create(); const arrived = await arrive(f.dispatch);
        await close(arrived, "failed");
        setOrder(f.order.id, { vehicleId: carB.id });
        const result = await dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id, ...(explicit ? { towVehicleId: carA.id } : {}) });
        assert.equal(result.towVehicleId, carA.id);
      }
    });
    await t.test("rascunho novo com outra viatura é recusado", async () => {
      const f = await create(); const arrived = await arrive(f.dispatch);
      await close(arrived, "cancelled");
      const before = await snapshot(f.order.id);
      await assert.rejects(dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id, towVehicleId: carB.id, status: "draft" }), refused("previous_vehicle_required"));
      assert.deepEqual(await snapshot(f.order.id), before);
    });
    await t.test("rascunho criado antes da chegada não ativa com outra viatura", async () => {
      const f = await create(carB.id, "draft");
      const active = await dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id, towVehicleId: carA.id });
      const arrived = await arrive(active); await close(arrived, "failed");
      const before = await snapshot(f.order.id);
      await assert.rejects(dispatches.changeStatus(actor, f.dispatch.id, { status: "assigned" }), refused("previous_vehicle_required"));
      assert.deepEqual(await snapshot(f.order.id), before);
      assert.equal((await repository.findById(org.id, f.dispatch.id))!.status, "draft");
    });
    await t.test("G-1 atribuição pela OS e fila conserva a viatura da chegada encerrada", async () => {
      for (const status of ["failed", "cancelled"] as const) {
        const f = await create(); await close(await arrive(f.dispatch), status);
        const operatorId = randomUUID();
        setOrder(f.order.id, { assignedUserId: undefined, assignedOperatorId: operatorId });
        const before = await snapshot(f.order.id);
        await assert.rejects(orders.assign(actor, f.order.id, { operatorId, vehicleId: carB.id }), refused("previous_vehicle_required"));
        assert.deepEqual(await snapshot(f.order.id), before);
        const { syncMobileWorkOrderActions } = await import("../src/modules/mobile/mobile-work-order-sync.js");
        const result = await syncMobileWorkOrderActions({ ...actor, explicitPermissions: true }, {
          actions: [{ client_action_id: randomUUID(), type: "work_order.assign", payload: { work_order_id: f.order.id, operator_id: operatorId, vehicle_id: carB.id, expected_technician_id: operatorId } }],
        }, async () => orders);
        assert.equal(result.accepted.length, 0);
        assert.equal(result.conflicts[0]?.error?.reason, "previous_vehicle_required");
        assert.deepEqual(await snapshot(f.order.id), before);
        assert.equal((await orders.assign(actor, f.order.id, { operatorId, vehicleId: carA.id })).vehicleId, carA.id);
      }
    });
    await t.test("G-1 chegada em página posterior mantém a referência histórica", async () => {
      const f = await create(); await close(await arrive(f.dispatch), "failed");
      for (let i = 0; i < 101; i++) {
        const attempt = await dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id, towVehicleId: carA.id });
        await close(attempt, "failed");
      }
      const first = await repository.list({ tenantId: org.id, workOrderId: f.order.id, offset: 0, limit: 100 });
      assert.equal(first.items.length, 100);
      assert.ok(first.items.every(row => !row.arrivedAt));
      const before = await snapshot(f.order.id);
      await assert.rejects(dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id, towVehicleId: carB.id }), refused("previous_vehicle_required"));
      assert.deepEqual(await snapshot(f.order.id), before);
    });
    await t.test("G-1 falha e cancelamento sem chegada permitem outra viatura", async () => {
      for (const status of ["failed", "cancelled"] as const) {
        const f = await create(); await close(f.dispatch, status);
        assert.equal((await dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id, towVehicleId: carB.id })).towVehicleId, carB.id);
      }
    });
    await t.test("G-1 OS on_site continua travada após encerrar e ao ativar rascunho", async () => {
      for (const status of ["failed", "cancelled"] as const) {
        const f = await create(); await close(await arrive(f.dispatch), status);
        setOrder(f.order.id, { status: "on_site", vehicleId: carB.id });
        const before = await snapshot(f.order.id);
        for (const towVehicleId of [carB.id, null]) {
          await assert.rejects(dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id, towVehicleId }), refused("previous_vehicle_required"));
        }
        await assert.rejects(dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id, towVehicleId: carB.id, status: "draft" }), refused("previous_vehicle_required"));
        assert.deepEqual(await snapshot(f.order.id), before);
        assert.equal((await dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id })).towVehicleId, carA.id);
      }
      const f = await create(carB.id, "draft");
      const active = await dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id, towVehicleId: carA.id });
      await close(await arrive(active), "failed");
      setOrder(f.order.id, { status: "on_site" });
      const before = await snapshot(f.order.id);
      await assert.rejects(dispatches.changeStatus(actor, f.dispatch.id, { status: "assigned" }), refused("previous_vehicle_required"));
      assert.deepEqual(await snapshot(f.order.id), before);
    });
    await t.test("G-1 reatribuir mantém arrivedAt e a trava após encerrar", async () => {
      const f = await create(); await arrive(f.dispatch);
      const arrivedAt = (await repository.findById(org.id, f.dispatch.id))!.arrivedAt;
      setOrder(f.order.id, { assignedUserId: b.id, assignedOperatorId: b.id });
      const reassigned = await dispatches.reassign(actor, f.dispatch.id, { operatorUserId: b.id, towVehicleId: carA.id });
      assert.deepEqual(reassigned.arrivedAt, arrivedAt);
      const before = await snapshot(f.order.id);
      await assert.rejects(dispatches.changeVehicle(actor, f.dispatch.id, { towVehicleId: carB.id }), refused());
      await assert.rejects(dispatches.reassign(actor, f.dispatch.id, { operatorUserId: a.id, towVehicleId: carB.id }), refused());
      assert.deepEqual(await snapshot(f.order.id), before);
      await close(reassigned, "failed");
      await assert.rejects(dispatches.create(actor, { workOrderId: f.order.id, operatorUserId: a.id, towVehicleId: carB.id }), refused("previous_vehicle_required"));
    });
    await t.test("a referência ignora rascunho e o próprio despacho e conta falho e cancelado", async () => {
      const f = await create();
      const first = new Date("2027-01-01T10:00:00Z"), later = new Date("2027-01-01T11:00:00Z");
      const row = (id: string, status: FieldDispatchStatus, towVehicleId: string, arrivedAt: Date | undefined, operatorAssignedAt: Date) => ({ ...f.dispatch, id, status, towVehicleId, arrivedAt, operatorAssignedAt });
      const list = (items: FieldDispatch[]) => ({ list: async () => ({ items, total: items.length, limit: 100, offset: 0 }) });
      const excluded = row("f", "assigned", carB.id, later, later);
      const draft = row("e", "draft", carB.id, later, later);
      const failed = row("a", "failed", carA.id, first, first);
      const cancelled = row("b", "cancelled", carB.id, first, later);
      const neverArrived = row("d", "assigned", carB.id, undefined, later);
      assert.equal(await fd.previousAttemptVehicleIn(list([draft, excluded, neverArrived, failed]), org.id, f.order, excluded.id), carA.id);
      assert.equal(await fd.previousAttemptVehicleIn(list([draft, excluded, failed, cancelled]), org.id, f.order, excluded.id), carB.id);
      assert.equal(await fd.previousAttemptVehicleIn(list([failed, { ...cancelled, operatorAssignedAt: first }]), org.id, f.order), carB.id, "id DESC desempata datas iguais");
      assert.equal(await fd.previousAttemptVehicleIn(list([{ ...failed, operatorAssignedAt: null, createdAt: later }, { ...cancelled, operatorAssignedAt: null, createdAt: first }]), org.id, f.order), carA.id, "createdAt substitui atribuição ausente");
    });
    await t.test("G-1 referência prefere atendimento sem carimbo a tentativa posterior sem chegada", async () => {
      const f = await create();
      const first = new Date("2027-01-01T10:00:00Z"), later = new Date("2027-01-01T11:00:00Z");
      for (const status of ["arrived", "in_service"] as const) {
        const atSite = { ...f.dispatch, id: "at-site", status, arrivedAt: undefined, operatorAssignedAt: first };
        const newer = { ...f.dispatch, id: "newer", status: "failed" as const, towVehicleId: carB.id, arrivedAt: undefined, operatorAssignedAt: later };
        const history = { list: async () => ({ items: [newer, atSite], total: 2, limit: 100, offset: 0 }) };
        assert.equal(await fd.hasVehicleDispatchAtSiteIn(history, org.id, f.order.id), true);
        assert.equal(await fd.previousAttemptVehicleIn(history, org.id, f.order), carA.id);
      }
    });
    await t.test("sem tentativa anterior vale a viatura da OS", async () => {
      const f = await create();
      const empty = { list: async () => ({ items: [], total: 0, limit: 100, offset: 0 }) };
      assert.equal(await fd.previousAttemptVehicleIn(empty, org.id, { ...f.order, vehicleId: carA.id }), carA.id);
      assert.equal(await fd.previousAttemptVehicleIn(empty, org.id, f.order), null);
      const noAttempt = await orders.create(actor, { title: "OS sem tentativa", serviceDetails: { is_vehicle: false } });
      setOrder(noAttempt.id, { status: "on_site", vehicleId: carA.id });
      const before = await snapshot(noAttempt.id);
      await assert.rejects(dispatches.create(actor, { workOrderId: noAttempt.id, operatorUserId: a.id, towVehicleId: carB.id }), refused("previous_vehicle_required"));
      assert.deepEqual(await snapshot(noAttempt.id), before);
    });
    await t.test("reatribuir ao técnico da OS não troca a viatura", async () => {
      const f = await create(); await setDispatch(f.dispatch, "arrived");
      setOrder(f.order.id, { assignedUserId: b.id, assignedOperatorId: b.id });
      const before = await snapshot(f.order.id);
      await assert.rejects(dispatches.reassign(actor, f.dispatch.id, { operatorUserId: b.id, towVehicleId: carB.id }), refused());
      assert.deepEqual(await snapshot(f.order.id), before);
    });
    await t.test("atribuir pela OS e pela fila com viatura segue recusado", async () => {
      const f = await create();
      const before = await snapshot(f.order.id);
      await assert.rejects(orders.assign(actor, f.order.id, { userId: a.id, vehicleId: carB.id }), { statusCode: 409, reason: "vehicle_managed_by_dispatch" });
      assert.deepEqual(await snapshot(f.order.id), before);
      const { syncMobileWorkOrderActions } = await import("../src/modules/mobile/mobile-work-order-sync.js");
      const result = await syncMobileWorkOrderActions({ ...actor, explicitPermissions: true }, {
        actions: [{ client_action_id: randomUUID(), type: "work_order.assign", payload: { work_order_id: f.order.id, user_id: a.id, vehicle_id: carB.id, expected_technician_id: a.id } }],
      }, async () => orders);
      assert.equal(result.rejected.length, 0);
      assert.equal(result.accepted.length, 0);
      assert.equal(result.conflicts.length, 1);
      assert.equal(result.conflicts[0]!.error?.reason, "vehicle_managed_by_dispatch");
      assert.deepEqual(await snapshot(f.order.id), before);
    });
  } finally { fd.resetFieldDispatchRuntimeForTests(); wo.resetWorkOrderRuntimeForTests(); }
});
