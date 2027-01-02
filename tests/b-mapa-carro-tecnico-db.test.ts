import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { EventEmitter, once } from "node:events";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { createMapaDb } from "./helpers/b-mapa-db.js";

test("B-MAPA F2 — alocação e carro do chamado por HTTP/JWT", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async t => {
  const h = await createMapaDb();
  const { db, org, request } = h;
  try {
    const [a, b, carA, carB] = await Promise.all([h.user("Técnico A"), h.user("Técnico B"), h.vehicle(), h.vehicle()]);
    const fix = (car: string, tech: string, replace = false) => request("PUT", `/operations/vehicle-assignments/${car}`, { operatorUserId: tech, replace });
    const create = async (operatorUserId: string, extra: Record<string, unknown> = {}, planned?: string) => {
      const wo = await h.workOrder(planned);
      const response = await request("POST", "/operations/dispatches", { workOrderId: wo.id, operatorUserId, ...extra });
      assert.equal(response.status, 201, JSON.stringify(response.json));
      return { wo, dispatch: response.json.data };
    };
    await t.test("T-08 um carro e um técnico por vez, com histórico", async () => {
      const { PrismaVehicleAssignmentRepository } = await import("../src/modules/vehicle-assignments/vehicle-assignment-prisma.repository.js");
      const concurrentCar = await h.vehicle();
      const actor = { tenantId: org.tenantId, userId: org.userId, roles: ["manager"] as const, permissions: ["field_dispatch:create"] as const };
      const signals = new EventEmitter();
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      const firstLocked = once(signals, "locked", { signal: AbortSignal.timeout(10_000) });
      const first = new PrismaVehicleAssignmentRepository(db).fix(actor, { vehicleId: concurrentCar.id, operatorUserId: a, replace: false }, async () => {
        signals.emit("locked"); await held;
      });
      // Envolve só a observação da consulta; executa o SQL e a transação reais, com o mesmo isolamento.
      const secondClient = new Proxy(db, { get(target, property) {
        if (property !== "$transaction") { const value = Reflect.get(target, property, target); return typeof value === "function" ? value.bind(target) : value; }
        return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: { maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel }) => target.$transaction(tx => work(new Proxy(tx, { get(executor, key) {
          if (key === "$queryRaw") return (...args: unknown[]) => {
            const sql = Array.isArray(args[0]) ? args[0].join("") : "";
            if (sql.includes("FROM vehicles v") && sql.includes("FOR UPDATE")) signals.emit("second-at-lock");
            return (executor.$queryRaw as (...input: unknown[]) => Promise<unknown>)(...args);
          };
          const value = Reflect.get(executor, key, executor); return typeof value === "function" ? value.bind(executor) : value;
        } })), options);
      } }) as PrismaClient;
      let second: Promise<unknown> | undefined;
      try {
        await firstLocked;
        const secondAtLock = once(signals, "second-at-lock", { signal: AbortSignal.timeout(10_000) });
        second = new PrismaVehicleAssignmentRepository(secondClient).fix(actor, { vehicleId: concurrentCar.id, operatorUserId: b, replace: false }, async () => {});
        await secondAtLock;
      } finally { release(); }
      const outcomes = await Promise.allSettled([first, second!]);
      assert.equal(outcomes.filter(outcome => outcome.status === "fulfilled").length, 1);
      const loser = outcomes.find(outcome => outcome.status === "rejected");
      assert.equal(loser?.status === "rejected" ? loser.reason.reason : undefined, "vehicle_already_fixed");
      assert.equal((await db.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM vehicle_operator_assignments WHERE tenant_id=${org.tenantId}::uuid AND vehicle_id=${concurrentCar.id}::uuid AND ended_at IS NULL`)[0]?.n, 1);
      assert.equal((await fix(carA.id, a)).status, 200);
      assert.equal((await fix(carA.id, b)).status, 409);
      assert.equal((await fix(carA.id, b, true)).status, 200);
      assert.equal((await fix(carB.id, b)).status, 200);
      const active = await db.$queryRaw<Array<{ vehicle_id: string }>>`SELECT vehicle_id::text FROM vehicle_operator_assignments WHERE tenant_id=${org.tenantId}::uuid AND ended_at IS NULL`;
      assert.deepEqual(active, [{ vehicle_id: carB.id }]);
      const history = await request("GET", `/operations/vehicle-assignments/${carA.id}/history`);
      assert.equal(history.status, 200); assert.equal(history.json.items.length, 2);
      assert.equal((await request("DELETE", `/operations/vehicle-assignments/${carB.id}`)).status, 200);
      assert.equal((await request("DELETE", `/operations/vehicle-assignments/${carB.id}`)).status, 200);
    });
    await t.test("T-09 o chamado nasce com o carro fixo e trocar nele não muda o fixo", async () => {
      assert.equal((await fix(carA.id, a)).status, 200);
      const { dispatch } = await create(a);
      assert.equal(dispatch.towVehicleId, carA.id);
      const changed = await request("PATCH", `/operations/dispatches/${dispatch.id}/vehicle`, { towVehicleId: carB.id });
      assert.equal(changed.status, 200); assert.equal(changed.json.data.towVehicleId, carB.id);
      const list = await request("GET", "/operations/vehicle-assignments");
      assert.equal(list.json.items.find((row: { id: string }) => row.id === carA.id).holder.operatorUserId, a);
      assert.equal((await create(a, { towVehicleId: null })).dispatch.towVehicleId, null);
    });
    await t.test("T-10 carro sem rastreador pode; indisponível ou alheio não", async () => {
      assert.equal((await create(a, { towVehicleId: carB.id })).dispatch.towVehicleId, carB.id);
      await db.vehicle.update({ where: { id: carB.id }, data: { is_active: false } });
      const wo = await h.workOrder();
      const denied = await request("POST", "/operations/dispatches", { workOrderId: wo.id, operatorUserId: a, towVehicleId: carB.id });
      const absent = await request("POST", "/operations/dispatches", { workOrderId: wo.id, operatorUserId: a, towVehicleId: randomUUID() });
      assert.equal(denied.status, 422); assert.deepEqual(absent.json, denied.json);
      assert.equal(await db.fieldDispatch.count({ where: { tenant_id: org.tenantId, work_order_id: wo.id } }), 0);
      await db.vehicle.update({ where: { id: carB.id }, data: { is_active: true } });
      const branch = await db.branch.create({ data: { tenant_id: org.tenantId, name: "Outra base", code: randomUUID() } });
      const yard = await db.yard.create({ data: { tenant_id: org.tenantId, branch_id: branch.id, name: "Outra base", address: "Local teste" } });
      const outside = await h.vehicle();
      await db.vehicle.update({ where: { id: outside.id }, data: { base_yard_id: yard.id } });
      const inactive = await h.vehicle();
      await db.vehicle.update({ where: { id: inactive.id }, data: { is_active: false } });
      const workshop = await h.vehicle();
      await db.$executeRaw`INSERT INTO maintenance_orders (tenant_id,vehicle_id,type,status,description)
        VALUES (${org.tenantId}::uuid,${workshop.id}::uuid,'corretiva','em_execucao','Oficina teste')`;
      const foreignOrg = await db.tenant.create({ data: { name: "Organização distinta", slug: `mapa-${randomUUID()}` } });
      const foreignCar = await db.vehicle.create({ data: { tenant_id: foreignOrg.id, plate: "OTH1B22", model: "Guincho" } });
      await db.$executeRaw`UPDATE user_access_scopes SET scope_type='YARD',yard_id=${h.yard.id}::uuid WHERE tenant_id=${org.tenantId}::uuid AND user_id=${org.userId}::uuid`;
      const current = await create(a, { towVehicleId: carA.id });
      for (const towVehicleId of [outside.id, inactive.id, workshop.id, foreignCar.id, randomUUID()]) {
        const empty = await h.workOrder();
        const first = await request("POST", "/operations/dispatches", { workOrderId: empty.id, operatorUserId: a, towVehicleId });
        const swap = await request("PATCH", `/operations/dispatches/${current.dispatch.id}/vehicle`, { towVehicleId });
        const reassign = await request("PATCH", `/operations/dispatches/${current.dispatch.id}/reassign`, { operatorUserId: b, towVehicleId });
        for (const failure of [first, swap, reassign]) { assert.equal(failure.status, 422); assert.deepEqual(failure.json, denied.json); }
        assert.equal(await db.fieldDispatch.count({ where: { tenant_id: org.tenantId, work_order_id: empty.id } }), 0);
        const unchanged = await db.fieldDispatch.findUniqueOrThrow({ where: { id: current.dispatch.id } });
        assert.equal(unchanged.operator_user_id, a); assert.equal(unchanged.tow_vehicle_id, carA.id);
      }
      await db.$executeRaw`UPDATE user_access_scopes SET scope_type='ORGANIZATION',yard_id=NULL WHERE tenant_id=${org.tenantId}::uuid AND user_id=${org.userId}::uuid`;
    });
    await t.test("T-11 só quem aloca fixa, e só no próprio alcance", async () => {
      const denied = await request("PUT", `/operations/vehicle-assignments/${carA.id}`, { operatorUserId: a }, a, "field_technician");
      assert.equal(denied.status, 403);
      const absent = await fix(carA.id, randomUUID(), true);
      assert.equal(absent.status, 404); assert.equal(absent.json.error.reason, "technician_not_found");
      const list = await request("GET", "/operations/vehicle-assignments");
      assert.deepEqual(Object.keys(list.json.items[0]).sort(), ["holder", "id", "model", "plate", "type"]);
      const branch = await db.branch.create({ data: { tenant_id: org.tenantId, name: "Filial distante", code: randomUUID() } });
      const yard = await db.yard.create({ data: { tenant_id: org.tenantId, branch_id: branch.id, name: "Pátio distante", address: "Local teste" } });
      const distant = await h.user("Técnico distante");
      await db.$executeRaw`UPDATE user_access_scopes SET yard_id=${yard.id}::uuid WHERE tenant_id=${org.tenantId}::uuid AND user_id=${distant}::uuid`;
      assert.equal((await fix(carB.id, distant)).status, 200);
      await db.$executeRaw`UPDATE user_access_scopes SET scope_type='YARD',yard_id=${h.yard.id}::uuid WHERE tenant_id=${org.tenantId}::uuid AND user_id=${org.userId}::uuid`;
      const outOfReach = await fix(carA.id, distant, true);
      assert.equal(outOfReach.status, 404); assert.deepEqual(outOfReach.json, absent.json);
      const masked = await request("GET", "/operations/vehicle-assignments");
      assert.deepEqual(masked.json.items.find((row: { id: string }) => row.id === carB.id).holder, { hidden: true });
      const periods = await request("GET", `/operations/vehicle-assignments/${carB.id}/history`);
      assert.equal(periods.status, 200); assert.ok(periods.json.items.some((row: { holder: { hidden?: boolean } }) => row.holder.hidden));
      assert.doesNotMatch(JSON.stringify(periods.json), /Técnico distante/);
      await db.vehicle.update({ where: { id: carB.id }, data: { base_yard_id: yard.id } });
      for (const method of ["DELETE", "GET"] as const) {
        const suffix = method === "GET" ? "/history" : "";
        const otherYard = await request(method, `/operations/vehicle-assignments/${carB.id}${suffix}`);
        const missing = await request(method, `/operations/vehicle-assignments/${randomUUID()}${suffix}`);
        assert.equal(otherYard.status, 404); assert.deepEqual(otherYard.json, missing.json);
      }
      await db.vehicle.update({ where: { id: carB.id }, data: { base_yard_id: h.yard.id } });
      await db.$executeRaw`UPDATE user_access_scopes SET scope_type='ORGANIZATION',yard_id=NULL WHERE tenant_id=${org.tenantId}::uuid AND user_id=${org.userId}::uuid`;
      for (const role of ["viewer", "auditor", "finance", "inventory"] as const) {
        const reader = await h.user(`Perfil ${role}`, role);
        assert.equal((await request("PUT", `/operations/vehicle-assignments/${carA.id}`, { operatorUserId: a, replace: true }, reader, role)).status, 403, role);
        assert.equal((await request("GET", "/operations/vehicle-assignments", undefined, reader, role)).status, 403, role);
      }
      for (const role of ["operator", "field_dispatcher", "tenant_admin"] as const) {
        const allocator = await h.user(`Perfil ${role}`, role);
        assert.equal((await request("GET", "/operations/vehicle-assignments", undefined, allocator, role)).status, 200, role);
        assert.equal((await request("PUT", `/operations/vehicle-assignments/${carA.id}`, { operatorUserId: a, replace: true }, allocator, role)).status, 200, role);
        if (role === "operator") assert.equal((await request("GET", "/vehicles", undefined, allocator, role)).status, 200, "D-DONO-0101: escritório consulta Veículos");
      }
    });
    await t.test("T-12 desativar o técnico ou o carro encerra o vínculo", async () => {
      // O T-11 deixa o carro B com o técnico distante: sem a troca explícita o pedido é 409 e não há vínculo a encerrar.
      assert.equal((await fix(carB.id, b, true)).status, 200);
      await db.user.update({ where: { id: b }, data: { status: "inactive" } });
      const rows = await db.$queryRaw<Array<{ end_reason: string }>>`SELECT end_reason FROM vehicle_operator_assignments WHERE tenant_id=${org.tenantId}::uuid AND vehicle_id=${carB.id}::uuid ORDER BY started_at DESC LIMIT 1`;
      assert.equal(rows[0]?.end_reason, "user_inactive");
      await db.user.update({ where: { id: b }, data: { status: "active" } });
      assert.equal((await fix(carB.id, b)).status, 200);
      await db.vehicle.update({ where: { id: carB.id }, data: { is_active: false } });
      assert.equal((await db.$queryRaw<Array<{ end_reason: string }>>`SELECT end_reason FROM vehicle_operator_assignments WHERE tenant_id=${org.tenantId}::uuid AND vehicle_id=${carB.id}::uuid ORDER BY started_at DESC LIMIT 1`)[0]?.end_reason, "vehicle_inactive");
      await db.vehicle.update({ where: { id: carB.id }, data: { is_active: true } });
    });
    await t.test("T-12b sem contexto de organização e sem bypass, desativar encerra o vínculo e devolve o contexto vazio", async () => {
      const role = await createEphemeralRole(db, process.env.DATABASE_URL!);
      const rollback = new Error("rollback da fixture");
      try {
        await fix(carB.id, b);
        for (const target of ["user", "vehicle"] as const) {
          await assert.rejects(db.$transaction(async tx => {
            const deactivate = () => target === "user"
              ? tx.$executeRaw`UPDATE users SET status='inactive' WHERE id=${b}::uuid`
              : tx.$executeRaw`UPDATE vehicles SET is_active=false WHERE id=${carB.id}::uuid`;
            const open = async () => (await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM vehicle_operator_assignments WHERE vehicle_id=${carB.id}::uuid AND ended_at IS NULL`)[0]?.n;
            const context = async () => (await tx.$queryRaw<Array<{ value: string | null }>>`SELECT current_setting('app.current_tenant_id', true) AS value`)[0]?.value ?? "";
            assert.equal(await open(), 1);
            await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role.roleName}"`);
            assert.deepEqual(await tx.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`, [{ rolsuper: false, rolbypassrls: false }]);
            assert.equal(await context(), "");
            assert.equal(await deactivate(), 0, "sem contexto, a política da tabela esconde a linha");
            await tx.$executeRawUnsafe("RESET ROLE");
            // Porta só para a linha desativada, só deste papel e desfeita no fim; o vínculo segue na política estrita.
            await tx.$executeRawUnsafe(`CREATE POLICY mapa_t12b ON ${target === "user" ? "users" : "vehicles"} TO "${role.roleName}" USING (true) WITH CHECK (true)`);
            await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role.roleName}"`);
            assert.equal(await open(), 0, "o vínculo continua invisível sem contexto");
            assert.equal(await deactivate(), 1);
            assert.equal(await context(), "");
            assert.equal(await open(), 0);
            await tx.$executeRawUnsafe("RESET ROLE");
            const rows = await tx.$queryRaw<Array<{ end_reason: string | null }>>`SELECT end_reason FROM vehicle_operator_assignments
              WHERE tenant_id=${org.tenantId}::uuid AND vehicle_id=${carB.id}::uuid ORDER BY started_at DESC LIMIT 1`;
            assert.equal(rows[0]?.end_reason, `${target}_inactive`);
            throw rollback;
          }), (error: unknown) => { if (error !== rollback) throw error; return true; });
        }
        assert.ok((await request("DELETE", `/operations/vehicle-assignments/${carB.id}`)).status < 300);
      } finally { await role.drop(); }
    });
    await t.test("T-13 trocar o carro no chamado guarda o aceite e o registro", async () => {
      const { dispatch } = await create(a, { towVehicleId: carA.id });
      const accepted = await request("PATCH", `/operations/dispatches/${dispatch.id}/status`, { status: "accepted" }, a, "field_technician");
      assert.equal(accepted.status, 200);
      const changed = await request("PATCH", `/operations/dispatches/${dispatch.id}/vehicle`, { towVehicleId: carB.id });
      assert.equal(changed.status, 200); assert.equal(changed.json.data.status, "accepted");
      assert.equal(changed.json.data.acceptedAt, accepted.json.data.acceptedAt);
      const events = await db.fieldDispatchEvent.findMany({ where: { tenant_id: org.tenantId, dispatch_id: dispatch.id, event_type: "field_dispatch_vehicle_changed" } });
      assert.equal(events.length, 1);
      assert.equal((events[0]?.metadata as Record<string, unknown>).previousTowVehicleId, carA.id);
      // Relógio lógico da fixture: testa o predicado temporal sem sleep nem depender do milissegundo do HTTP.
      const anchor = Date.now();
      const acceptance = new Date(anchor + 86_400_000), changeAt = new Date(anchor + 3 * 86_400_000);
      await db.fieldDispatch.update({ where: { id: dispatch.id }, data: { accepted_at: acceptance } });
      await db.fieldDispatchEvent.create({ data: { tenant_id: org.tenantId, dispatch_id: dispatch.id, work_order_id: dispatch.workOrderId,
        event_type: "field_dispatch_vehicle_changed", from_status: "accepted", to_status: "accepted", actor_user_id: org.userId,
        message: "Troca na linha do tempo de teste", created_at: changeAt, metadata: { previousTowVehicleId: carA.id, towVehicleId: carB.id } } });
      const { withTenantRls } = await import("../src/database/rls.js");
      const { findOperatorsForVehicleAt } = await import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js");
      const beforeChange = await withTenantRls(db, org.tenantId, tx => findOperatorsForVehicleAt(tx, { tenantId: org.tenantId, vehicleId: carB.id, at: new Date(anchor + 2 * 86_400_000) }));
      assert.deepEqual(beforeChange, { kind: "history_ambiguous" });
      const afterChange = await withTenantRls(db, org.tenantId, tx => findOperatorsForVehicleAt(tx, { tenantId: org.tenantId, vehicleId: carB.id, at: new Date(anchor + 4 * 86_400_000) }));
      assert.deepEqual(afterChange, { kind: "single", operatorUserId: a });
    });
    await t.test("T-14 reenviar o chamado sem carro escrito devolve o mesmo", async () => {
      const key = `mapa-${randomUUID()}`;
      const { wo, dispatch } = await create(a, { idempotencyKey: key });
      await fix(carB.id, a);
      const replay = await request("POST", "/operations/dispatches", { workOrderId: wo.id, operatorUserId: a, idempotencyKey: key });
      assert.ok([200, 201].includes(replay.status)); assert.equal(replay.json.data.id, dispatch.id);
      assert.equal(await db.fieldDispatch.count({ where: { tenant_id: org.tenantId, work_order_id: wo.id } }), 1);
    });
    await t.test("T-23 passar o chamado de A para B leva o carro certo", async () => {
      await fix(carA.id, a); await fix(carB.id, b);
      const fixed = await create(a);
      const reassigned = await request("PATCH", `/operations/dispatches/${fixed.dispatch.id}/reassign`, { operatorUserId: b });
      assert.equal(reassigned.status, 200); assert.equal(reassigned.json.data.towVehicleId, carB.id);
      const chosen = await create(a, { towVehicleId: carA.id });
      const before = await db.fieldDispatchEvent.count({ where: { dispatch_id: chosen.dispatch.id, tenant_id: org.tenantId } });
      const conflict = await request("PATCH", `/operations/dispatches/${chosen.dispatch.id}/reassign`, { operatorUserId: b });
      assert.equal(conflict.status, 409); assert.equal(conflict.json.error.reason, "vehicle_choice_required");
      assert.equal(await db.fieldDispatchEvent.count({ where: { dispatch_id: chosen.dispatch.id, tenant_id: org.tenantId } }), before);
      const explicit = await request("PATCH", `/operations/dispatches/${chosen.dispatch.id}/reassign`, { operatorUserId: b, towVehicleId: null });
      assert.equal(explicit.status, 200); assert.equal(explicit.json.data.towVehicleId, null);
    });
    await t.test("T-24 o carro da OS é o do chamado", async () => {
      // A tela da OS é de outro módulo: a organização da fixture só tem operação de campo, frota e telemetria.
      await db.$executeRaw`UPDATE tenants SET modules = array_append(modules, 'work_orders') WHERE id = ${org.tenantId}::uuid`;
      const { wo, dispatch } = await create(a, {}, carA.id);
      assert.equal(dispatch.towVehicleId, carA.id);
      assert.equal((await request("PATCH", `/operations/dispatches/${dispatch.id}/vehicle`, { towVehicleId: carB.id })).status, 200);
      const detail = await request("GET", `/work-orders/${wo.id}`);
      assert.equal(detail.json.data.vehicleId, carB.id);
      const list = await request("GET", "/work-orders?limit=100");
      assert.equal(list.json.items.find((row: { id: string }) => row.id === wo.id).vehicleId, carB.id);
      const refusal = await request("PATCH", `/work-orders/${wo.id}`, { vehicleId: carA.id });
      assert.equal(refusal.status, 409); assert.equal(refusal.json.error.reason, "vehicle_managed_by_dispatch");
      assert.equal((await db.workOrder.findUniqueOrThrow({ where: { id: wo.id } })).vehicle_id, carA.id);
    });
  } finally { await h.close(); }
});
