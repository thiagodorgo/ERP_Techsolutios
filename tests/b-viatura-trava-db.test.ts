import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import { garantirPatioDaOs, gravarAlcance } from "./helpers/work-order-yard.js";
import type { FieldDispatchActorContext } from "../src/modules/field-dispatch/field-dispatch.types.js";

const base = process.env.DATABASE_URL;
const APP = buildApplicationName("b-viatura-trava");

if (!base) {
  test("B-VIATURA-TRAVA exige DATABASE_URL", { skip: "backend-postgres fornece o banco de testes" });
} else {
  const admin = createPrismaClient(base);
  let role: EphemeralRole;
  let fd: typeof import("../src/modules/field-dispatch/field-dispatch.service.js");
  let wo: typeof import("../src/modules/work-orders/work-order.service.js");
  let permissions: typeof import("../src/modules/core-saas/permissions/catalog.js");

  before(async () => {
    role = await createEphemeralRole(admin, base, url => createPrismaClient(withApplicationName(url, APP)), { sweepOrphans: false });
    const flags = await admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${role.roleName}`;
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
    (globalThis as unknown as { prisma: PrismaClient }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    fd = await import("../src/modules/field-dispatch/field-dispatch.service.js");
    wo = await import("../src/modules/work-orders/work-order.service.js");
    permissions = await import("../src/modules/core-saas/permissions/catalog.js");
    assert.equal((await import("../src/database/prisma.js")).prisma, role.client);
  });

  after(async () => {
    await role?.drop();
    await admin.$disconnect();
  });

  async function fixture(status: "draft" | "assigned" = "assigned") {
    fd.resetFieldDispatchRuntimeForTests(); wo.resetWorkOrderRuntimeForTests();
    const suffix = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: "Viatura sintética", slug: `viatura-${suffix}` } });
    const user = async (name: string) => admin.user.create({ data: { tenant_id: tenant.id, name, email: `${name}-${suffix}@example.invalid` } });
    const manager = await user("manager"), a = await user("a"), b = await user("b");
    const yard = await garantirPatioDaOs(admin, tenant.id, { userId: manager.id });
    const actor: FieldDispatchActorContext & { explicitPermissions: true } = { tenantId: tenant.id, userId: manager.id, roles: ["manager"], permissions: permissions.resolvePermissionsForRoles(["manager"]), explicitPermissions: true };
    const car = async (plate: string) => admin.vehicle.create({ data: { tenant_id: tenant.id, plate, model: "Guincho", base_yard_id: yard.yardId, is_active: true } });
    const carA = await car(`A${suffix.slice(0, 7)}`), carB = await car(`B${suffix.slice(0, 7)}`);
    const orders = await wo.createDefaultWorkOrderService();
    const dispatches = await fd.createDefaultFieldDispatchService({ getUserForTenant: async (id: string, tenantId: string) => ({ id, tenantId, roles: ["field_technician"] }) } as never);
    const order = await orders.create(actor, { title: "Viatura sintética", serviceDetails: { is_vehicle: false } });
    const dispatch = await dispatches.create(actor, { workOrderId: order.id, operatorUserId: a.id, towVehicleId: carA.id, status });
    return { actor, a, b, carA, carB, orders, dispatches, order, dispatch, yard };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;
  async function snapshot(f: Fixture) {
    const where = { tenant_id: f.actor.tenantId, work_order_id: f.order.id };
    return {
      order: await admin.workOrder.findUniqueOrThrow({ where: { id: f.order.id } }),
      dispatches: await admin.fieldDispatch.findMany({ where, orderBy: { id: "asc" } }),
      events: await admin.fieldDispatchEvent.findMany({ where, orderBy: { id: "asc" } }),
      assignments: await admin.workOrderAssignment.findMany({ where, orderBy: { id: "asc" } }),
      orderEvents: await admin.workOrderEvent.findMany({ where, orderBy: { id: "asc" } }),
    };
  }

  async function simultaneousStart(kind: "trocar" | "criar" | "ativar" | "reatribuir") {
    const f = await fixture(kind === "ativar" ? "draft" : "assigned");
    if (kind === "ativar") {
      await admin.workOrder.update({ where: { id: f.order.id }, data: { vehicle_id: f.carB.id } });
    }
    if (kind === "criar") {
      await admin.fieldDispatch.update({ where: { id: f.dispatch.id }, data: { status: "failed" } });
    }
    if (kind === "reatribuir") {
      await admin.workOrder.update({ where: { id: f.order.id }, data: { assigned_user_id: f.b.id, assigned_operator_id: f.b.id } });
    }
    const before = await snapshot(f);
    let release!: () => void, ready!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const locked = new Promise<void>(resolve => { ready = resolve; });
    const external = admin.$transaction(async tx => {
      if (kind !== "criar") await tx.$queryRaw`SELECT id FROM field_dispatches WHERE id = ${f.dispatch.id}::uuid FOR UPDATE`;
      await tx.$executeRaw`UPDATE work_orders SET status = 'on_site' WHERE id = ${f.order.id}::uuid`;
      ready();
      await gate;
    }, { timeout: 40_000 });
    void external.catch(() => ready());
    await locked;
    const operation = kind === "trocar" ? f.dispatches.changeVehicle(f.actor, f.dispatch.id, { towVehicleId: f.carB.id })
      : kind === "criar" ? f.dispatches.create(f.actor, { workOrderId: f.order.id, operatorUserId: f.a.id, towVehicleId: f.carB.id })
      : kind === "ativar" ? f.dispatches.changeStatus(f.actor, f.dispatch.id, { status: "assigned" })
      : f.dispatches.reassign(f.actor, f.dispatch.id, { operatorUserId: f.b.id, towVehicleId: f.carB.id });
    const result = operation.then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
    try {
      await waitForOwnBlockedStatement(admin, { applicationName: APP, fragment: kind === "criar" ? "work_orders" : "field_dispatches", label: `VIATURA-TRAVA ${kind}`, timeoutMs: 20_000 });
    } finally {
      release();
      await external;
    }
    const outcome = await result;
    assert.equal(outcome.error?.statusCode, 409);
    assert.equal(outcome.error?.code, "WORK_ORDER_VEHICLE_CHANGE_NOT_ALLOWED");
    assert.equal(outcome.error?.reason, kind === "criar" || kind === "ativar" ? "previous_vehicle_required" : "vehicle_change_after_arrival");
    before.order.status = "on_site";
    assert.deepEqual(await snapshot(f), before, "apenas o início externo do atendimento pode ficar gravado");
  }

  test("corrida ao trocar", { timeout: 60_000 }, () => simultaneousStart("trocar"));
  test("corrida ao criar", { timeout: 60_000 }, () => simultaneousStart("criar"));
  test("corrida ao ativar", { timeout: 60_000 }, () => simultaneousStart("ativar"));
  test("corrida ao reatribuir", { timeout: 60_000 }, () => simultaneousStart("reatribuir"));

  test("G-1 chegada pelo produto persiste depois de falha/cancelamento em todas as vias", { timeout: 120_000 }, async t => {
    for (const status of ["failed", "cancelled"] as const) {
      for (const via of ["B", "null", "rascunho B", "omitida", "OS B"] as const) {
        await t.test(`${status} / ${via}`, async () => {
          const f = await fixture();
          await f.dispatches.changeStatus(f.actor, f.dispatch.id, { status: "on_route" });
          await f.dispatches.changeStatus(f.actor, f.dispatch.id, { status: "arrived" });
          await f.dispatches.changeStatus(f.actor, f.dispatch.id, { status, reason: "Tentativa encerrada" });
          const historical = await admin.fieldDispatch.findUniqueOrThrow({ where: { id: f.dispatch.id } });
          assert.ok(historical.arrived_at);
          assert.equal((await admin.workOrder.findUniqueOrThrow({ where: { id: f.order.id } })).status, "assigned");
          await admin.workOrder.update({ where: { id: f.order.id }, data: { vehicle_id: f.carB.id } });
          const before = await snapshot(f);
          const action = () => via === "OS B"
            ? f.orders.assign(f.actor, f.order.id, { userId: f.a.id, vehicleId: f.carB.id })
            : f.dispatches.create(f.actor, { workOrderId: f.order.id, operatorUserId: f.a.id,
              ...(via === "omitida" ? {} : { towVehicleId: via === "null" ? null : f.carB.id }),
              ...(via === "rascunho B" ? { status: "draft" } : {}) });
          if (via === "omitida") {
            assert.equal((await action() as { towVehicleId: string | null }).towVehicleId, f.carA.id);
          } else {
            await assert.rejects(action(), { statusCode: 409, reason: "previous_vehicle_required" });
            assert.deepEqual(await snapshot(f), before);
          }
        });
      }
      await t.test(`${status} sem chegada permite B`, async () => {
        const f = await fixture();
        await f.dispatches.changeStatus(f.actor, f.dispatch.id, { status, reason: "Sem chegada" });
        assert.equal((await f.dispatches.create(f.actor, { workOrderId: f.order.id, operatorUserId: f.a.id, towVehicleId: f.carB.id })).towVehicleId, f.carB.id);
      });
    }
  });

  test("operador de outro pátio e outra organização recebem 404", { timeout: 60_000 }, async () => {
    const f = await fixture();
    const outside = await garantirPatioDaOs(admin, f.actor.tenantId);
    await gravarAlcance(admin, f.actor.tenantId, f.a.id, { patios: [outside.yardId] });
    // Campo atribuído lê o despacho; operador aloca só no próprio pátio. Todas as proteções ficam ativas.
    const actor: FieldDispatchActorContext = { ...f.actor, userId: f.a.id, roles: ["operator", "field_technician"], permissions: permissions.resolvePermissionsForRoles(["operator", "field_technician"]) };
    const other = await fixture();
    for (const status of ["assigned", "on_site"]) {
      await admin.workOrder.update({ where: { id: f.order.id }, data: { status } });
      assert.equal((await f.dispatches.getForRead(actor, f.dispatch.id)).id, f.dispatch.id, "a leitura passa antes de conferir alcance de alocação");
      const before = await snapshot(f);
      const capture = async (who: FieldDispatchActorContext, id: string) => {
        let captured: { statusCode: number; reason: string } | undefined;
        await assert.rejects(f.dispatches.changeVehicle(who, id, { towVehicleId: f.carB.id }), error => {
          const result = error as { statusCode: number; reason: string };
          captured = { statusCode: result.statusCode, reason: result.reason };
          return true;
        });
        return captured!;
      };
      const absent = await capture(actor, randomUUID());
      assert.equal(absent.statusCode, 404);
      assert.deepEqual(await capture(actor, f.dispatch.id), absent);
      assert.deepEqual(await capture(other.actor, f.dispatch.id), absent);
      assert.deepEqual(await snapshot(f), before);
    }
  });
}
