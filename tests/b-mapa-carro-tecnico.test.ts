import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { InMemoryVehicleAssignmentRepository } from "../src/modules/vehicle-assignments/vehicle-assignment.repository.js";

process.env.LOG_LEVEL = "silent";

test("CA-11 a lista operacional de veículos está disponível a quem aloca", async () => {
  const { createApp } = await import("../src/app.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Operação" });
  const user = core.createUser({ tenantId: tenant.id, name: "Operador", email: "operacao@example.invalid", roles: ["operator"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/operations/vehicle-assignments`, {
      headers: { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "operator" },
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).items, []);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

const actor = { tenantId: "org", userId: "manager", roles: ["manager"] as const, permissions: ["field_dispatch:create"] as const };
test("T-08 um carro e um técnico por vez, com histórico e confirmação", async () => {
  const repository = new InMemoryVehicleAssignmentRepository();
  const check = async () => {};
  const first = await repository.fix(actor, { vehicleId: "car-a", operatorUserId: "tech-a", replace: false }, check);
  assert.equal((await repository.fix(actor, { vehicleId: "car-a", operatorUserId: "tech-a", replace: false }, check)).id, first.id);
  await assert.rejects(repository.fix(actor, { vehicleId: "car-a", operatorUserId: "tech-b", replace: false }, check), { reason: "vehicle_already_fixed" });
  await repository.fix(actor, { vehicleId: "car-a", operatorUserId: "tech-b", replace: true }, check);
  await repository.fix(actor, { vehicleId: "car-b", operatorUserId: "tech-b", replace: false }, check);
  assert.equal((await repository.activeForVehicles("org", ["car-a", "car-b"])).length, 1);
  assert.equal((await repository.fixedForOperator("org", "tech-b"))?.vehicleId, "car-b");
  const history = await repository.history(actor, "car-a");
  assert.equal(history.length, 2);
  assert.ok(history.every(row => row.endedAt !== null && row.endReason === "replaced"));
  await repository.release(actor, "car-b");
  await repository.release(actor, "car-b");
  assert.equal((await repository.history(actor, "car-b")).length, 1);
  assert.equal(await repository.fixedForOperator("org", "tech-b"), undefined);
});

test("CA-08 duas fixações no mesmo carro têm um vencedor; falha antes da gravação conserva o vínculo", async () => {
  const repository = new InMemoryVehicleAssignmentRepository();
  const outcomes = await Promise.allSettled(["tech-a", "tech-b"].map(operatorUserId => repository.fix(actor, { vehicleId: "car", operatorUserId, replace: false }, async () => {})));
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  const before = await repository.activeForVehicles("org", ["car"]);
  await assert.rejects(repository.fix(actor, { vehicleId: "car", operatorUserId: "tech-c", replace: true }, async () => { throw new Error("validation_failed"); }), /validation_failed/);
  assert.deepEqual(await repository.activeForVehicles("org", ["car"]), before);
  assert.equal((await repository.activeForVehicles("other-org", ["car"])).length, 0);
});
