import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryMaintenanceOrderRepository } from "../src/modules/maintenance-orders/maintenance-order.repository.js";
import { MaintenanceOrderService } from "../src/modules/maintenance-orders/maintenance-order.service.js";
import type { MaintenanceOrderActorContext } from "../src/modules/maintenance-orders/maintenance-order.types.js";

function setup() {
  const tenantId = randomUUID(), vehicleId = randomUUID(), supplierId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["maintenance_orders:update", "maintenance_orders:workshop"] } as unknown as MaintenanceOrderActorContext;
  const repo = new InMemoryMaintenanceOrderRepository();
  const service = new MaintenanceOrderService(repo, {
    resolveVehicle: async (a, id) => a.tenantId === tenantId && id === vehicleId,
    resolveSupplier: async (a, id) => a.tenantId === tenantId && id === supplierId ? { id, name: "Oficina" } : null,
    resolveWorkshopVehicle: async (a, id) => a.tenantId === tenantId && id === vehicleId,
    resolveWorkshopSupplier: async (a, id) => a.tenantId === tenantId && id === supplierId,
  });
  const creator = { ...actor, userId: randomUUID() };
  return { actor, creator, tenantId, vehicleId, supplierId, repo, service };
}

test("[CA-06] agendamento para o veículo e restaura ao concluir", async () => {
  const { actor, creator, vehicleId, supplierId, service } = setup();
  const order = await service.create(creator, { vehicle_id: vehicleId, budget_due_date: "2027-02-20", supplier_id: supplierId, scheduled_for: "2027-01-10T10:00:00Z", type: "corretiva", description: "Reparo" });
  assert.equal(await service.hasActiveMaintenance(actor, vehicleId), false);
  const confirmed = await service.workshop(actor, order.id, { status: "confirmed" });
  assert.equal(confirmed.workshopStatus, "confirmed");
  assert.ok(confirmed.vehicleStoppedAt instanceof Date);
  assert.equal(await service.hasActiveMaintenance(actor, vehicleId), true);
  const servicing = await service.workshop(actor, order.id, { status: "in_service" });
  assert.equal(servicing.vehicleStoppedAt?.getTime(), confirmed.vehicleStoppedAt?.getTime());
  assert.equal(await service.hasActiveMaintenance(actor, vehicleId), true);
  const done = await service.workshop(actor, order.id, { status: "done" });
  assert.ok(done.vehicleRestoredAt instanceof Date);
  assert.equal(await service.hasActiveMaintenance(actor, vehicleId), false);
});

test("[CA-06] cancelar e ordens simultâneas não restauram antes da última manutenção", async () => {
  const { actor, creator, vehicleId, supplierId, service } = setup();
  const order = await service.create(creator, { vehicle_id: vehicleId, budget_due_date: "2027-02-20", supplier_id: supplierId, scheduled_for: "2027-01-10T10:00:00Z", type: "corretiva", description: "Reparo" });
  await service.workshop(actor, order.id, { status: "confirmed" });
  const other = await service.create(creator, { vehicle_id: vehicleId, type: "corretiva", description: "Outro", budget_due_date: "2027-02-20", supplier: "Oficina de teste" });
  await service.update(actor, other.id, { status: "em_execucao" });
  await service.workshop(actor, order.id, { status: "canceled" });
  assert.equal(await service.hasActiveMaintenance(actor, vehicleId), true);
  await service.update(actor, other.id, { status: "cancelada" });
  assert.equal(await service.hasActiveMaintenance(actor, vehicleId), false);
});

test("[CA-06/08/09] transição, permissão e alcance falham sem alterar ordem", async () => {
  const { actor, creator, vehicleId, supplierId, service } = setup();
  const order = await service.create(creator, { vehicle_id: vehicleId, budget_due_date: "2027-02-20", supplier_id: supplierId, scheduled_for: "2027-01-10T10:00:00Z", type: "corretiva", description: "Reparo" });
  const reason = (status: number) => (e: any) => e.statusCode === status;
  await assert.rejects(() => service.workshop(actor, order.id, { status: "done" }), reason(422));
  await assert.rejects(() => service.workshop({ ...actor, permissions: ["maintenance_orders:update"] }, order.id, { status: "confirmed" }), reason(403));
  await assert.rejects(() => service.workshop({ ...actor, tenantId: randomUUID() }, order.id, { status: "confirmed" }), reason(404));
  assert.equal(await service.hasActiveMaintenance(actor, vehicleId), false);
});

test("[CA-06] conflito não duplica parada e erro não altera o agendamento", async () => {
  const { actor, creator, vehicleId, supplierId, service } = setup();
  const body = { vehicle_id: vehicleId, budget_due_date: "2027-02-20", supplier_id: supplierId, scheduled_for: "2027-01-10T10:00:00Z", type: "corretiva", description: "Reparo" };
  const a = await service.create(creator, body);
  const b = await service.create(creator, body);
  await service.workshop(actor, a.id, { status: "confirmed" });
  await assert.rejects(() => service.workshop(actor, b.id, { status: "confirmed" }), (e: any) => e.statusCode === 409);
  const unchanged = await service.get(actor, b.id);
  assert.equal(unchanged.workshopStatus, "scheduled");
  assert.equal(unchanged.vehicleStoppedAt, undefined);
  await assert.rejects(() => service.update(actor, a.id, { is_active: false }), (e: any) => e.statusCode === 409);
});

test("[CA-08] chave de oficina só chega aos perfis da tabela aprovada", async () => {
  const { PERMISSION_CATALOG, ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  assert.ok((PERMISSION_CATALOG as readonly string[]).includes("maintenance_orders:workshop"));
  // D-DONO-0101-FROTA-TABELA-APROVADA: quem opera Manutenção opera a oficina; nenhum outro perfil a recebe.
  const holders = Object.entries(ROLE_PERMISSIONS).filter(([, permissions]) =>
    (permissions as readonly string[]).includes("maintenance_orders:workshop")).map(([role]) => role).sort();
  assert.deepEqual(holders, ["finance", "inventory", "manager", "tenant_admin"]);
});

test("[CA-09] viatura fora do alcance e oficina não autorizada não mudam nada", async () => {
  const { actor, creator, vehicleId, supplierId, repo } = setup();
  const allowed = new MaintenanceOrderService(repo, { resolveVehicle: async () => true, resolveSupplier: async () => ({ id: supplierId, name: "Oficina" }), resolveWorkshopVehicle: async () => true, resolveWorkshopSupplier: async () => true });
  const order = await allowed.create(creator, { vehicle_id: vehicleId, budget_due_date: "2027-02-20", supplier_id: supplierId, scheduled_for: "2027-01-10T10:00:00Z", type: "corretiva", description: "Reparo" });
  for (const refs of [
    { resolveWorkshopVehicle: async () => false, resolveWorkshopSupplier: async () => true },
    { resolveWorkshopVehicle: async () => true, resolveWorkshopSupplier: async () => false },
  ]) {
    await assert.rejects(() => new MaintenanceOrderService(repo, refs).workshop(actor, order.id, { status: "confirmed" }), (e: any) => e.statusCode === 404);
    assert.equal(await allowed.hasActiveMaintenance(actor, vehicleId), false);
  }
});

test("[CA-06] encerramento da manutenção não impede a restauração pela oficina", async () => {
  const { actor, creator, vehicleId, supplierId, service } = setup();
  const order = await service.create(creator, { vehicle_id: vehicleId, budget_due_date: "2027-02-20", supplier_id: supplierId, scheduled_for: "2027-01-10T10:00:00Z", type: "corretiva", description: "Reparo" });
  await service.workshop(actor, order.id, { status: "confirmed" });
  await service.update(actor, order.id, { status: "cancelada" });
  assert.equal(await service.hasActiveMaintenance(actor, vehicleId), true);
  await service.workshop(actor, order.id, { status: "canceled" });
  assert.equal(await service.hasActiveMaintenance(actor, vehicleId), false);
});

test("[CA-08] autor da manutenção não confirma a própria oficina", async () => {
  const { actor, vehicleId, supplierId, service } = setup();
  const order = await service.create(actor, {
    vehicle_id: vehicleId, budget_due_date: "2027-02-20", supplier_id: supplierId,
    scheduled_for: "2027-01-10T10:00:00Z", type: "corretiva", description: "Reparo",
  });

  await assert.rejects(
    () => service.workshop(actor, order.id, { status: "confirmed" }),
    { statusCode: 403, reason: "self_workshop_confirmation" },
  );
  assert.deepEqual(await service.get(actor, order.id), order);
});
