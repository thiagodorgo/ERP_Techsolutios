import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { describeCheckinMode } from "../src/modules/work-orders/work-order.checkin.js";
import { InMemoryWorkOrderRepository } from "../src/modules/work-orders/work-order.repository.js";
import { WorkOrderService } from "../src/modules/work-orders/work-order.service.js";

function fixture(isVehicleService?: boolean) {
  const serviceCatalogId = randomUUID();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: [] } as const;
  const service = new WorkOrderService(new InMemoryWorkOrderRepository(), {
    resolveServiceCatalog: async (_actor, id) => id === serviceCatalogId,
    resolveServiceCatalogTypeInfo: async () => ({ serviceType: null, requiresDestination: false, isVehicleService }),
  });
  return { service, actor, body: { title: "OS de teste", serviceCatalogId } };
}

test("T-78 criação de OS de veículo exige uma placa válida mesmo com declaração falsa no corpo", async () => {
  const { service, actor, body } = fixture(true);
  for (const plate of [undefined, "SEM PLACA", "ABC1234 XYZ9A87", "placa ABC1234"]) {
    await assert.rejects(service.create(actor, { ...body, serviceDetails: { is_vehicle: false, plate } }), {
      statusCode: 422, reason: "plate_required",
    });
  }
  const created = await service.create(actor, { ...body, serviceDetails: { plate: "abc-1d23" } });
  assert.equal(created.serviceDetails?.plate, "ABC1D23");
  assert.deepEqual(describeCheckinMode({ is_vehicle: false }, { serviceType: null, isVehicleService: true }),
    { mode: "reference_missing", plateTail: null });
});

test("T-78 serviço sem declaração exige resposta booleana e preserva a isenção explícita no check-in", async () => {
  const { service, actor, body } = fixture();
  await assert.rejects(service.create(actor, { ...body, serviceDetails: { is_vehicle: "false" } }), {
    statusCode: 422, reason: "work_order_vehicle_flag_required",
  });
  const created = await service.create(actor, { ...body, serviceDetails: { is_vehicle: false } });
  assert.equal(created.serviceDetails?.is_vehicle, false);
  assert.deepEqual(describeCheckinMode(created.serviceDetails, null), { mode: "exempt", plateTail: null });
  await assert.rejects(service.duplicate(actor, created.id, { serviceDetails: { is_vehicle: true } }), {
    statusCode: 422, reason: "plate_required",
  });
});

test("T-78 tipo não-veicular do catálogo prevalece e não exige placa", async () => {
  const { service, actor, body } = fixture(false);
  const created = await service.create(actor, { ...body, serviceDetails: { is_vehicle: true } });
  assert.equal(created.serviceDetails?.is_vehicle, false);
  assert.deepEqual(describeCheckinMode(created.serviceDetails, null), { mode: "exempt", plateTail: null });
});
