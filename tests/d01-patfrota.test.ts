import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { readYardFleetInTx } from "../src/modules/mobile-yard-fleet/yard-fleet.repository.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";

const actor = { tenantId: "org-a", userId: "user-a", permissions: ["impound:read", "impound:receive"] };
const now = new Date("2027-01-01T12:00:00Z");
const vehicle = (id: string, yard: string | null = "yard-a", tenant = "org-a") => ({ id, plate: id, model: "Guincho", type: "tow", base_yard_id: yard, tenant_id: tenant, is_active: true, status: "active" });

function fixture() {
  const f = {
    modules: ["patios", "vehicles", "telemetry"], tracking: true, subscription: true, whole: false,
    yards: [{ id: "yard-a", name: "A" }, { id: "yard-b", name: "B" }],
    vehicles: [vehicle("a"), vehicle("b", "yard-b"), vehicle("other", "yard-a", "org-b"), vehicle("legacy", null), { ...vehicle("disabled"), is_active: false }],
    work: [] as { vehicle_id: string }[], dispatch: [] as { tow_vehicle_id: string }[], maintenance: [] as { vehicle_id: string }[],
    positions: [{ vehicle_id: "a", latitude: -23, longitude: -46, recorded_at: new Date(now.getTime() - 16 * 60_000) }],
    positionReads: 0, vehicleReads: 0,
  };
  // Applies the production query's tenant/base-yard predicates to independent fixture rows.
  const tx = {
    tenant: { findUnique: async () => ({ modules: f.modules }) },
    yard: { findMany: async ({ where }: { where: { id?: { in: string[] } } }) => f.yards.filter(y => !where.id || where.id.in.includes(y.id)) },
    tenantSubscription: { findFirst: async () => f.subscription ? { addons: f.tracking ? [{ id: "addon" }] : [] } : null },
    vehicle: { findMany: async ({ where, take }: { where: { tenant_id: string; is_active: boolean; base_yard_id?: { in: string[] } }; take: number }) => {
      f.vehicleReads++;
      return f.vehicles.filter(v => v.tenant_id === where.tenant_id && v.is_active === where.is_active
        && (!where.base_yard_id || (v.base_yard_id !== null && where.base_yard_id.in.includes(v.base_yard_id)))).slice(0, take);
    } },
    workOrder: { findMany: async () => f.work },
    fieldDispatch: { findMany: async () => f.dispatch },
    maintenanceOrder: { findMany: async () => f.maintenance },
    $queryRaw: async () => { f.positionReads++; return f.positions; },
  } as unknown as Prisma.TransactionClient;
  const run = (yardId?: string, who = actor) => readYardFleetInTx(tx, who, yardId, now, {
    readScope: async () => resolveUserAccessScope(f.whole ? [{ type: "ORGANIZATION", resourceId: null }] : [{ type: "YARD", resourceId: "yard-a" }]),
    showsVehicles: async () => true,
  });
  return { f, run };
}

test("T-1 pátio A não recebe B nem outra organização", async () => {
  const { run } = fixture();
  const data = await run();
  assert.deepEqual(data.vehicles.map(v => v.id), ["a"]);
  assert.deepEqual(data.yards, [{ id: "yard-a", name: "A" }]);
});

test("T-2 recusa cada permissão ausente, módulo e concessão ausentes; filtro fora dá 404", async () => {
  for (const permissions of [[], ["impound:read"], ["impound:receive"]]) {
    await assert.rejects(fixture().run(undefined, { ...actor, permissions }), { statusCode: 403 });
  }
  const { f, run } = fixture();
  await assert.rejects(run("yard-b"), { statusCode: 404 });
  f.modules = ["vehicles", "telemetry"];
  await assert.rejects(run(), { statusCode: 403 });
  f.modules = ["patios"]; f.yards = [];
  await assert.rejects(run(), { statusCode: 403 });
});

test("T-3 Frota e rastreamento desligados preservam lista e não leem posições", async () => {
  const { f, run } = fixture();
  for (const modules of [["patios"], ["patios", "vehicles"]]) {
    f.modules = modules;
    const data = await run();
    assert.equal(data.positions_available, false);
    assert.equal(data.positions_reason, "module_off");
    assert.equal(data.vehicles[0].position, null);
  }
  f.modules = ["patios", "vehicles", "telemetry"]; f.tracking = false;
  let data = await run();
  assert.equal(data.positions_reason, "tracking_off");
  assert.equal(data.positions_available, false);
  assert.equal(data.vehicles[0].position, null);
  f.subscription = false; f.tracking = true;
  data = await run();
  assert.equal(data.positions_reason, "tracking_off");
  assert.equal(f.positionReads, 0);
});

test("T-4 posição antiga é stale; posição ausente é null; projeção não vaza dados", async () => {
  const { f, run } = fixture();
  let data = await run();
  assert.equal(data.positions_available, true);
  assert.equal(data.positions_reason, "ok");
  assert.equal(data.vehicles[0].position?.stale, true);
  assert.deepEqual(Object.keys(data.vehicles[0]).sort(), ["id", "plate", "model", "type", "base_yard_id", "status", "position"].sort());
  f.positions[0].recorded_at = now;
  assert.equal((await run()).vehicles[0].position?.stale, false);
  f.positions = [];
  data = await run();
  assert.equal(data.vehicles[0].position, null);
});

test("T-5 situações por OS, despacho, manutenção e cadastro; operação prevalece", async () => {
  const { f, run } = fixture();
  assert.equal((await run()).vehicles[0].status, "available");
  for (const status of ["maintenance", "inactive"]) {
    f.vehicles[0].status = status;
    assert.equal((await run()).vehicles[0].status, "unavailable");
  }
  f.vehicles[0].status = "active"; f.maintenance = [{ vehicle_id: "a" }];
  assert.equal((await run()).vehicles[0].status, "unavailable");
  f.work = [{ vehicle_id: "a" }];
  assert.equal((await run()).vehicles[0].status, "in_operation");
  f.work = []; f.dispatch = [{ tow_vehicle_id: "a" }];
  assert.equal((await run()).vehicles[0].status, "in_operation");
});

test("T-6 alcance total, filtro permitido, teto 500 e aviso truncated", async () => {
  const { f, run } = fixture(); f.whole = true;
  assert.deepEqual((await run()).vehicles.map(v => v.id), ["a", "b", "legacy"]);
  assert.deepEqual((await run("yard-b")).vehicles.map(v => v.id), ["b"]);
  f.vehicles = Array.from({ length: 501 }, (_, n) => vehicle(String(n)));
  const data = await run();
  assert.equal(data.vehicles.length, 500);
  assert.equal(data.truncated, true);
  assert.equal(data.generated_at, now.toISOString());
});
