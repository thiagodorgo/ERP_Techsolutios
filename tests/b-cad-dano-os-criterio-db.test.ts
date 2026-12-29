import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Este ensaio é inteiramente em memória mesmo quando o job -db exporta prisma.
process.env.CORE_SAAS_PERSISTENCE = "memory";
const [{ InMemoryDamageRepository }, { DamageService }] = await Promise.all([
  import("../src/modules/damages/damage.repository.js"),
  import("../src/modules/damages/damage.service.js"),
]);

const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"], permissions: [] };
const vehicleId = randomUUID();
const workOrderId = randomUUID();
const body = { vehicle_id: vehicleId, data: "2026-06-01T00:00:00.000Z", gravidade: "moderada", descricao: "Dano sintético", in_garage: true };

function setup() {
  const repo = new InMemoryDamageRepository();
  const service = new DamageService(repo, {
    resolveVehicle: async (_actor, id) => id === vehicleId,
    resolveWorkOrder: async (_actor, id) => id === workOrderId,
  });
  return { repo, service };
}

test("dano sem OS é recusado sem gravar", async () => {
  const { service } = setup();
  await assert.rejects(service.create(actor, body));
  assert.equal((await service.list(actor, {})).total, 0);
});

test("OS válida nos dois aliases cria dano em garagem; referência inexistente é recusada", async () => {
  const { service } = setup();
  for (const key of ["work_order_id", "workOrderId"]) {
    const damage = await service.create(actor, { ...body, [key]: workOrderId });
    assert.equal(damage.workOrderId, workOrderId);
    assert.equal(damage.discountStatus, "no_driver");
  }
  await assert.rejects(service.create(actor, { ...body, work_order_id: randomUUID() }));
  assert.equal((await service.list(actor, {})).total, 2);
});

test("dano antigo sem OS permanece consultável e editável", async () => {
  const { repo, service } = setup();
  const legacy = await repo.create({ tenantId: actor.tenantId, vehicleId, data: new Date(body.data), gravidade: "moderada", descricao: body.descricao, status: "registrado", discountStatus: "legacy", isActive: true });
  assert.equal((await service.get(actor, legacy.id)).workOrderId, undefined);
  assert.equal((await service.update(actor, legacy.id, { descricao: "Atualizado" })).descricao, "Atualizado");
});

test("HTTP: cadastro direto sem OS não grava; OS válida cria", async () => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { grantFleetScreensForRouteTests }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("../src/modules/core-saas/store/core-saas.store.js"),
    import("./helpers/fleet-screen-test-grants.js"),
  ]);
  grantFleetScreensForRouteTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: ["dashboard", "work_orders"] });
  const user = core.createUser({ tenantId: tenant.id, name: "Gestor", email: "gestor-dano@example.com", roles: ["manager"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api/v1`;
  const headers = { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "manager" };
  const request = async (path: string, data?: unknown) => {
    const response = await fetch(base + path, { method: data === undefined ? "GET" : "POST", headers, body: data === undefined ? undefined : JSON.stringify(data) });
    return { status: response.status, body: await response.json() as any };
  };
  try {
    const vehicle = await request("/vehicles", { base_yard_id: "00000000-0000-4000-8000-0000000000b1", plate: "ABC1D23", model: "Guincho" });
    assert.equal(vehicle.status, 201, JSON.stringify(vehicle.body));
    const os = await request("/work-orders", { service_details: { is_vehicle: false }, title: "Atendimento", customerName: "Cliente", serviceAddress: "Rua Exemplo" });
    assert.equal(os.status, 201, JSON.stringify(os.body));
    const payload = { ...body, vehicle_id: vehicle.body.data.id };
    const denied = await request("/damages", payload);
    assert.equal(denied.status, 400, JSON.stringify(denied.body));
    const before = await request("/damages");
    assert.equal(before.body.pagination.total, 0);
    const accepted = await request("/damages", { ...payload, work_order_id: os.body.data.id });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    assert.equal(accepted.body.data.workOrderId, os.body.data.id);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
