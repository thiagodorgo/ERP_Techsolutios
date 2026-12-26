import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { RlsPrismaWorkOrderRepository } from "../src/modules/work-orders/work-order-prisma.repository.js";
import { RlsPrismaFieldDispatchRepository } from "../src/modules/field-dispatch/field-dispatch-prisma.repository.js";

// A convergência HTTP/status offline da OS é coberta em b-leg-m10-03-preentry-db.test.ts; despacho offline é independente.
test("T-29 e T-30: conclusão deriva km apenas para remoção válida e preserva valor anterior", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const suffix = randomUUID();
  let tenantId: string | undefined;
  try {
    const tenant = await db.tenant.create({ data: { name: "Teste km", slug: `km-${suffix}` } });
    tenantId = tenant.id;
    const repo = new RlsPrismaWorkOrderRepository(db);
    const cases = [
      { start: 10, end: 52, old: null, removal: true, expected: "42" },
      { start: null, end: 52, old: null, removal: true, expected: null },
      { start: 52, end: 10, old: null, removal: true, expected: null },
      { start: 10, end: 52, old: 7, removal: true, expected: "7" },
      { start: 10, end: 52, old: null, removal: false, expected: null },
    ];
    for (const [index, sample] of cases.entries()) {
      const os = await db.workOrder.create({ data: { tenant_id: tenantId, code: `KM-${suffix}-${index}`, title: "Teste", status: "in_progress", removal_requested_at: sample.removal ? new Date() : null, mileage_start: sample.start, mileage_end: sample.end, tow_km_to_delivery: sample.old } });
      await repo.changeStatus({ tenantId, workOrderId: os.id, expectedStatus: "in_progress", status: "completed" } as never);
      const saved = await db.workOrder.findUniqueOrThrow({ where: { id: os.id } });
      assert.equal(saved.status, "completed");
      assert.equal(saved.tow_km_to_delivery?.toString() ?? null, sample.expected);
    }
  } finally {
    if (tenantId) {
      await db.workOrder.deleteMany({ where: { tenant_id: tenantId } });
      await db.tenant.delete({ where: { id: tenantId } });
    }
    await db.$disconnect();
  }
});


// A OS está preconcluída nesta prova: não representa nem prova a transição offline da OS.
test("km offline: escrita, derivação, preservação de valor e replay na mesma unidade", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const suffix = randomUUID();
  let tenantId: string | undefined;
  try {
    const tenant = await db.tenant.create({ data: { name: "Teste etapa km", slug: `etapa-km-${suffix}` } });
    tenantId = tenant.id;
    const actor = await db.user.create({ data: { tenant_id: tenantId, name: "Operador", email: `km-${suffix}@example.test` } });
    const repo = new RlsPrismaFieldDispatchRepository(db);
    const samples = [
      { start: null, end: null, old: null, payload: { start: 10, end: 52 }, expected: "42", expectedStart: "10", expectedEnd: "52", events: 1 },
      { start: null, end: null, old: 7, payload: { start: 10, end: 52 }, expected: "7", expectedStart: "10", expectedEnd: "52", events: 1 },
      { start: 100, end: null, old: null, payload: { end: 50 }, expected: null, expectedStart: "100", expectedEnd: null, events: 0 },
      { start: null, end: null, old: null, payload: {}, expected: null, expectedStart: null, expectedEnd: null, events: 0 },
    ];
    for (const [index, sample] of samples.entries()) {
      const os = await db.workOrder.create({ data: { tenant_id: tenantId, code: `OFF-${suffix}-${index}`, title: "Teste", status: "completed", removal_requested_at: new Date(), mileage_start: sample.start, mileage_end: sample.end, tow_km_to_delivery: sample.old } });
      const dispatch = await db.fieldDispatch.create({ data: { tenant_id: tenantId, work_order_id: os.id, operator_user_id: actor.id, status: "in_service", metadata: {} } });
      const receipt = { tenantId, actorUserId: actor.id, clientActionId: `km-${suffix}-${index}`, fingerprint: `payload-${index}`, dispatchId: dispatch.id };
      const input = {
        tenantId, dispatchId: dispatch.id, expected: { status: "in_service", operatorUserId: actor.id },
        patch: { kind: "status", status: "completed", actorUserId: actor.id },
        event: { eventType: "field_dispatch_status_changed", fromStatus: "in_service", toStatus: "completed", actorUserId: actor.id, message: "Entregue" },
        mileage: sample.payload,
      } as const;
      assert.equal((await repo.transitionMobileStage(input as never, receipt, os.id)).kind, "accepted");
      assert.equal((await repo.transitionMobileStage(input as never, receipt, os.id)).kind, "already_applied");
      const saved = await db.workOrder.findUniqueOrThrow({ where: { id: os.id } });
      assert.equal(saved.tow_km_to_delivery?.toString() ?? null, sample.expected);
      assert.equal(saved.mileage_start?.toString() ?? null, sample.expectedStart);
      assert.equal(saved.mileage_end?.toString() ?? null, sample.expectedEnd);
      assert.equal(await db.workOrderEvent.count({ where: { tenant_id: tenantId, work_order_id: os.id, event_type: "work_order_mileage_updated" } }), sample.events);
      assert.equal(await db.fieldDispatchEvent.count({ where: { tenant_id: tenantId, dispatch_id: dispatch.id } }), 1);
    }
  } finally {
    if (tenantId) {
      await db.mobileActionReceipt.deleteMany({ where: { tenant_id: tenantId } });
      await db.fieldDispatchEvent.deleteMany({ where: { tenant_id: tenantId } });
      await db.fieldDispatch.deleteMany({ where: { tenant_id: tenantId } });
      await db.workOrderEvent.deleteMany({ where: { tenant_id: tenantId } });
      await db.workOrder.deleteMany({ where: { tenant_id: tenantId } });
      await db.user.deleteMany({ where: { tenant_id: tenantId } });
      await db.tenant.delete({ where: { id: tenantId } });
    }
    await db.$disconnect();
  }
});
