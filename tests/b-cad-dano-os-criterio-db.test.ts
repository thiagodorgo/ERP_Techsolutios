import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryDamageRepository } from "../src/modules/damages/damage.repository.js";
import { DamageService } from "../src/modules/damages/damage.service.js";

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
