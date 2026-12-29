import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
const { createMemoryFieldDispatchService } = await import("../src/modules/field-dispatch/index.js");
const { createMemoryWorkOrderService } = await import("../src/modules/work-orders/index.js");
const { syncMobileWorkOrderActions } = await import("../src/modules/mobile/mobile-work-order-sync.js");
const { TechnicianPerformanceService } = await import("../src/modules/technician-performance/technician-performance.service.js");
const { InMemoryTechnicianPerformanceRepository } = await import("../src/modules/technician-performance/technician-performance.repository.js");

function setup() {
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantId = core.createTenant({ name: "T", modules: ["work_orders", "field_operations"] }).id;
  const user = (role: "manager" | "technician") => core.createUser({
    tenantId, name: role, email: randomUUID() + "@example.com", roles: [role],
  }).id;
  const actor = { tenantId, userId: user("manager"), roles: ["manager"], permissions: ["work_orders:assign", "field_dispatch:create", "field_dispatch:reassign"], explicitPermissions: false } as const;
  const tech = core.getUserForTenant(user("technician"), tenantId);
  const a = randomUUID();
  const b = randomUUID();
  const adapter = new MemoryCoreSaasAdapter(core);
  adapter.getUserForTenant = async (id, org) => {
    if (org !== tenantId || (id !== a && id !== b)) throw new Error("ausente");
    return { ...tech, id };
  };
  const yard = (resourceId: string) => resolveUserAccessScope([{ type: "YARD", resourceId }]);
  let wide = false;
  let unavailable = false;
  const reach = async () => {
    if (unavailable) throw new Error("alcance indisponível");
    return {
      actorScope: wide ? resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]) : yard("A"),
      scopeOf: (id: string) => id === a ? resolveUserAccessScope([
        { type: "YARD", resourceId: "A" }, { type: "YARD", resourceId: "C" },
      ]) : yard("B"),
    };
  };
  const orders = createMemoryWorkOrderService(reach);
  const dispatch = createMemoryFieldDispatchService(adapter, undefined, reach);
  const performance = new TechnicianPerformanceService(new InMemoryTechnicianPerformanceRepository(), async () => ({}), reach);
  const create = () => orders.create(actor, { title: "OS", serviceDetails: { is_vehicle: false } });
  return { actor, a, b, orders, dispatch, performance, create, expand: () => { wide = true; }, restrict: () => { wide = false; }, fail: () => { unavailable = true; } };
}

test("T-USR-70 despacho e troca recusam alvo invisível antes da escrita", async () => {
  const { actor, a, b, dispatch, create, orders } = setup();
  const wo = await create();
  const send = (operatorUserId: string) => dispatch.create(actor, { workOrderId: wo.id, operatorUserId });
  const missing = { statusCode: 404, reason: "not_found", code: "FIELD_OPERATOR_NOT_FOUND" };
  await assert.rejects(send(randomUUID()), missing);
  await assert.rejects(send(b), missing);
  assert.equal((await orders.get(actor, wo.id)).assignedUserId, undefined);
  const current = await send(a);
  await assert.rejects(dispatch.reassign(actor, current.id, { operatorUserId: b }), missing);
  assert.equal((await dispatch.get(actor, current.id)).operatorUserId, a);
});

test("T-USR-70 alcance é relido ao ativar rascunho", async () => {
  const { actor, b, dispatch, create, expand, restrict } = setup();
  const wo = await create();
  expand();
  const draft = await dispatch.create(actor, { workOrderId: wo.id, operatorUserId: b, status: "draft" });
  restrict();
  await assert.rejects(dispatch.changeStatus(actor, draft.id, { status: "assigned" }), { code: "FIELD_OPERATOR_NOT_FOUND" });
  assert.equal((await dispatch.get(actor, draft.id)).status, "draft");
});

test("T-USR-71 OS web e lote do celular recusam alvo invisível", async () => {
  const { actor, a, b, orders, create } = setup();
  const wo = await create();
  const missing = { statusCode: 404, reason: "not_found" };
  await assert.rejects(orders.assign(actor, wo.id, { userId: randomUUID() }), missing);
  await assert.rejects(orders.assign(actor, wo.id, { operatorId: b }), missing);
  await assert.rejects(orders.assign(actor, wo.id, { operatorId: a, userId: b }), missing);
  const { getMemoryOperatorProfileRepositoryForTests } = await import("../src/modules/operator-profiles/operator-profile.service.js");
  const profiles = getMemoryOperatorProfileRepositoryForTests();
  const profile = (userId: string) => profiles.create({ tenantId: actor.tenantId, userId, trackingConsent: false });
  const outside = await profile(b);
  await assert.rejects(orders.assign(actor, wo.id, { operatorId: outside.id, userId: a }), missing);
  const inside = await profile(a);
  const batch = await syncMobileWorkOrderActions(actor, { actions: [{
    client_action_id: randomUUID(), type: "work_order.assign", local_created_at: new Date().toISOString(),
    payload: { work_order_id: wo.id, operator_id: b },
  }] }, async () => orders);
  assert.equal(batch.summary.rejected, 1);
  assert.equal((await orders.assign(actor, wo.id, { operatorId: inside.id, userId: a })).assignedUserId, a);
});

test("T-USR-70/71/72 falha do alcance sobe nas três portas", async () => {
  const { actor, a, dispatch, create, performance, orders, fail } = setup();
  const wo = await create();
  fail();
  await assert.rejects(dispatch.create(actor, { workOrderId: wo.id, operatorUserId: a }), /alcance indisponível/);
  await assert.rejects(orders.assign(actor, wo.id, { userId: a }), /alcance indisponível/);
  await assert.rejects(performance.getPerformance(actor, { operatorUserId: a }), /alcance indisponível/);
});

test("T-USR-72 desempenho restringe lista e devolve a linha zerada", async () => {
  const { actor, a, b, create, performance, expand } = setup();
  const all = createMemoryWorkOrderService();
  for (const userId of [a, b]) await all.assign(actor, (await create()).id, { userId });
  const get = (operatorUserId?: string) => performance.getPerformance(actor, { operatorUserId });
  const unknown = (await get(randomUUID())).items[0];
  assert.deepEqual((await get(b)).items, [{ ...unknown, operatorUserId: b }]);
  assert.deepEqual((await get()).items.map(row => row.operatorUserId), [a]);
  expand();
  assert.equal((await get(b)).items[0].assignedCount, 1);
});
