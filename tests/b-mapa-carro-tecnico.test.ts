import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { randomUUID } from "node:crypto";
import type { ICoreSaasService } from "../src/modules/core-saas/services/core-saas-service.interface.js";
import type { PrismaClient } from "@prisma/client";
import { VehicleAssignmentService } from "../src/modules/vehicle-assignments/vehicle-assignment.service.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { effectiveVehicleHistory, InMemoryVehicleAssignmentRepository, type VehicleAssignment } from "../src/modules/vehicle-assignments/vehicle-assignment.repository.js";
import type { FieldDispatch, FieldDispatchEvent, VehicleCallHistory } from "../src/modules/field-dispatch/field-dispatch.types.js";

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

test("CA-08 histórico tem um responsável por instante; trocar carro não renova o aceite", () => {
  const at = (hour: number) => new Date(Date.UTC(2027, 0, 1) + hour * 3_600_000);
  const fixed: VehicleAssignment = { id: "fixed", tenantId: "org", vehicleId: "car-a", operatorUserId: "fixed-tech", startedAt: at(0), startedBy: "manager", endedAt: null, endedBy: null, endReason: null };
  const entries: VehicleCallHistory["events"][number][] = [];
  const event = (dispatchId: string, hour: number, eventType: FieldDispatchEvent["eventType"], toStatus: FieldDispatchEvent["toStatus"], metadata: Record<string, unknown>) => {
    const sequence = entries.length;
    entries.push({ sequence, atKey: `${at(hour).toISOString()}:${sequence}`, event: { id: `event-${sequence}`, tenantId: "org", dispatchId, workOrderId: `wo-${dispatchId}`, eventType, toStatus, metadata, message: "Histórico", createdAt: at(hour) } });
  };
  event("a", 0, "field_dispatch_created", "assigned", { operatorUserId: "tech-a", towVehicleId: "car-a" });
  event("a", 1, "field_dispatch_status_changed", "accepted", {});
  event("b", 1, "field_dispatch_created", "assigned", { operatorUserId: "tech-b", towVehicleId: "car-a" });
  event("b", 2, "field_dispatch_status_changed", "accepted", {});
  event("a", 2.5, "field_dispatch_vehicle_changed", "accepted", { towVehicleId: "car-b" });
  event("a", 3, "field_dispatch_vehicle_changed", "accepted", { towVehicleId: "car-a" });
  event("b", 4, "field_dispatch_status_changed", "completed", {});
  event("a", 5, "field_dispatch_status_changed", "completed", {});
  const snapshot = (id: string, operatorUserId: string, accepted: number, completed: number): FieldDispatch => ({
    id, tenantId: "org", workOrderId: `wo-${id}`, operatorUserId, towVehicleId: "car-a", status: "completed",
    metadata: {}, createdAt: at(0), updatedAt: at(completed), acceptedAt: at(accepted), completedAt: at(completed),
  });
  const history = { events: [...entries].reverse(), snapshots: [snapshot("a", "tech-a", 1, 5), snapshot("b", "tech-b", 2, 4)] };
  const result = effectiveVehicleHistory("car-a", [fixed], history).reverse();
  assert.deepEqual(result.map(period => [period.operatorUserId, period.startedAt.getUTCHours(), period.endedAt?.getUTCHours() ?? null]), [
    ["fixed-tech", 0, 1], ["tech-a", 1, 2], ["tech-b", 2, 4], ["tech-a", 4, 5], ["fixed-tech", 5, null],
  ]);
  for (let i = 1; i < result.length; i++) assert.equal(result[i - 1]!.endedAt?.getTime(), result[i]!.startedAt.getTime());
});

test("CA-08 histórico antigo sem eventos suficientes não atribui dinheiro a um técnico por suposição", () => {
  const acceptedAt = new Date("2027-01-01T01:00:00Z");
  const snapshot: FieldDispatch = { id: "old", tenantId: "org", workOrderId: "wo", operatorUserId: "tech", towVehicleId: "car", status: "accepted", acceptedAt,
    metadata: {}, createdAt: acceptedAt, updatedAt: acceptedAt };
  const result = effectiveVehicleHistory("car", [], { events: [], snapshots: [snapshot] });
  assert.equal(result.length, 1);
  assert.equal(result[0]!.source, "unknown");
  assert.equal(result[0]!.operatorUserId, null);
});

test("T-11 fixar exige permissão, técnico com pátio e alcance canônico; falha não grava", async () => {
  const { getMemoryVehicleRepositoryForTests } = await import("../src/modules/vehicles/vehicle.service.js");
  const tenantId = randomUUID(), userId = randomUUID(), techId = randomUUID(), yard = randomUUID();
  const vehicle = await getMemoryVehicleRepositoryForTests().create({ tenantId, plate: "AAA1A11", model: "Guincho", baseYardId: yard, isActive: true });
  const actorScope = resolveUserAccessScope([{ type: "YARD", resourceId: yard }]);
  let targetScope = resolveUserAccessScope([{ type: "YARD", resourceId: randomUUID() }]);
  const repository = new InMemoryVehicleAssignmentRepository();
  const core = { getUserForTenant: async () => ({ id: techId, tenantId, name: "Técnico", roles: ["technician"], status: "active" }) } as unknown as ICoreSaasService;
  const service = new VehicleAssignmentService(repository, core, undefined, async () => ({ actorScope, scopeOf: () => targetScope }));
  const context = { tenantId, userId, roles: ["manager"] as const, permissions: ["field_dispatch:create"] as const };
  const request = { operatorUserId: techId };
  await assert.rejects(service.fix({ ...context, permissions: ["field_dispatch:read"] }, vehicle.id, request), { statusCode: 403 });
  await assert.rejects(service.fix(context, vehicle.id, request), { reason: "technician_not_found", statusCode: 404 });
  targetScope = resolveUserAccessScope([]);
  await assert.rejects(service.fix(context, vehicle.id, request), { reason: "technician_not_found", statusCode: 404 });
  assert.equal((await repository.history(context, vehicle.id)).length, 0);
  targetScope = actorScope;
  assert.equal((await service.fix(context, vehicle.id, request)).operatorUserId, techId);
  assert.equal((await repository.history(context, vehicle.id)).length, 1);
});

test("C-09 conflito do Prisma7 aninhado responde409 e erro desconhecido é preservado", async () => {
  const { PrismaVehicleAssignmentRepository } = await import("../src/modules/vehicle-assignments/vehicle-assignment-prisma.repository.js");
  const failures = [
    { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "23505" } } } },
    { code: "P2010", meta: { driverAdapterError: { cause: { code: "40P01" } } } },
    { cause: { originalCode: "40001" } },
    { code: "P2034" },
  ];
  const input = { vehicleId: randomUUID(), operatorUserId: randomUUID(), replace: false };
  for (const failure of failures) {
    const db = { $transaction: async () => { throw failure; } } as unknown as PrismaClient;
    await assert.rejects(new PrismaVehicleAssignmentRepository(db).fix(actor, input, async () => {}), { statusCode: 409, reason: "vehicle_assignment_conflict" });
  }
  const unknown = new Error("unavailable");
  const db = { $transaction: async () => { throw unknown; } } as unknown as PrismaClient;
  await assert.rejects(new PrismaVehicleAssignmentRepository(db).fix(actor, input, async () => {}), error => error === unknown);
});
