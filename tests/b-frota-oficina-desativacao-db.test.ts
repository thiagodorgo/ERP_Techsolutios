import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaMaintenanceOrderRepository } from "../src/modules/maintenance-orders/maintenance-order-prisma.repository.js";
import { MaintenanceOrderError } from "../src/modules/maintenance-orders/maintenance-order.types.js";

async function setup(t: TestContext) {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL deve apontar para o PostgreSQL de teste");
  const db = createPrismaClient(connectionString);
  const tenantId = randomUUID();
  const vehicleId = randomUUID();
  const supplierId = randomUUID();
  const userId = randomUUID();

  t.after(async () => {
    try {
      await withTenantRls(db, tenantId, async (tx) => {
        await tx.maintenanceOrder.deleteMany({ where: { tenant_id: tenantId } });
        await tx.vehicle.deleteMany({ where: { tenant_id: tenantId } });
        await tx.supplier.deleteMany({ where: { tenant_id: tenantId } });
        await tx.user.deleteMany({ where: { tenant_id: tenantId } });
        await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
        await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
        await tx.tenant.deleteMany({ where: { id: tenantId } });
      });
    } finally {
      await db.$disconnect();
    }
  });

  await withTenantRls(db, tenantId, async (tx) => {
    await tx.tenant.create({ data: { id: tenantId, name: "Frota de teste", slug: `oficina-${tenantId}` } });
    const branch = await tx.branch.create({
      data: { tenant_id: tenantId, name: "Filial de teste", code: "OFICINA" },
    });
    const yard = await tx.yard.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio de teste", address: "Endereço sintético" },
    });
    await tx.vehicle.create({
      data: { id: vehicleId, tenant_id: tenantId, base_yard_id: yard.id, plate: "TST0A01", model: "Viatura de teste" },
    });
    await tx.supplier.create({
      data: { id: supplierId, tenant_id: tenantId, name: "Oficina de teste", is_workshop: true },
    });
    await tx.user.create({
      data: { id: userId, tenant_id: tenantId, name: "Operador de teste", email: `oficina-${userId}@example.invalid` },
    });
  });

  const repository = new RlsPrismaMaintenanceOrderRepository(db);
  const order = await repository.create({
    tenantId,
    vehicleId,
    supplierId,
    type: "corretiva",
    status: "agendada",
    scheduledFor: new Date("2027-01-10T10:00:00Z"),
    description: "Reparo em oficina",
  });
  const readOrder = () => withTenantRls(db, tenantId, (tx) =>
    tx.maintenanceOrder.findFirstOrThrow({ where: { tenant_id: tenantId, id: order.id } }),
  );
  const deactivate = () => repository.update({ tenantId, maintenanceOrderId: order.id, isActive: false, updatedBy: userId });
  const vehicleIsStopped = () => repository.hasActiveMaintenance(tenantId, vehicleId);

  const confirmed = await repository.transitionWorkshop(tenantId, order.id, "scheduled", "confirmed", userId, supplierId);
  assert.equal(confirmed?.workshopStatus, "confirmed");
  return { repository, order, tenantId, supplierId, userId, readOrder, deactivate, vehicleIsStopped };
}

for (const workshopStatus of ["confirmed", "in_service"] as const) {
  test(`[CA-06] recusa desativar ordem em ${workshopStatus} e mantém o veículo parado`, async (t) => {
    const { repository, order, tenantId, supplierId, userId, readOrder, deactivate, vehicleIsStopped } = await setup(t);
    if (workshopStatus === "in_service") {
      await repository.transitionWorkshop(tenantId, order.id, "confirmed", "in_service", userId, supplierId);
    }

    const before = await readOrder();
    assert.equal(before.workshop_status, workshopStatus);
    assert.equal(before.is_active, true);
    assert.ok(before.vehicle_stopped_at instanceof Date);
    assert.equal(before.vehicle_restored_at, null);
    assert.equal(await vehicleIsStopped(), true);

    await assert.rejects(deactivate, {
      name: MaintenanceOrderError.name,
      statusCode: 409,
      code: "MAINTENANCE_CONFLICT",
      reason: "workshop_active",
    });

    assert.deepEqual(await readOrder(), before);
    assert.equal(await vehicleIsStopped(), true);
  });
}

for (const workshopStatus of ["done", "canceled"] as const) {
  test(`[CA-06] permite desativar ordem em ${workshopStatus} e preserva a parada e a restauração`, async (t) => {
    const { repository, order, tenantId, supplierId, userId, readOrder, deactivate, vehicleIsStopped } = await setup(t);
    await repository.transitionWorkshop(tenantId, order.id, "confirmed", "in_service", userId, supplierId);
    const stopped = await readOrder();
    assert.equal(stopped.workshop_status, "in_service");
    assert.ok(stopped.vehicle_stopped_at instanceof Date);
    assert.equal(stopped.vehicle_restored_at, null);
    assert.equal(await vehicleIsStopped(), true);

    await repository.transitionWorkshop(tenantId, order.id, "in_service", workshopStatus, userId, supplierId);
    const before = await readOrder();
    assert.equal(before.workshop_status, workshopStatus);
    assert.equal(before.is_active, true);
    assert.deepEqual(before.vehicle_stopped_at, stopped.vehicle_stopped_at);
    assert.ok(before.vehicle_restored_at instanceof Date);
    assert.equal(await vehicleIsStopped(), false);

    const updated = await deactivate();
    assert.equal(updated?.isActive, false);

    const after = await readOrder();
    assert.equal(after.is_active, false);
    assert.equal(after.workshop_status, workshopStatus);
    assert.deepEqual(after.vehicle_stopped_at, before.vehicle_stopped_at);
    assert.deepEqual(after.vehicle_restored_at, before.vehicle_restored_at);
    assert.equal(await vehicleIsStopped(), false);
  });
}
