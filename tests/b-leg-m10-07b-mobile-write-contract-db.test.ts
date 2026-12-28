import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { MobileDispatchSyncResponse } from "../src/modules/mobile/mobile-dispatch-sync.js";
import type { MobileWorkOrderSyncResponse } from "../src/modules/mobile/mobile-work-order-sync.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { dropHarnessObjects, runHarnessDdlTx } from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, novaPessoa, type Pessoa } from "./helpers/work-order-yard.js";

const dispatchRoute = "/api/v1/mobile/sync/dispatch-actions";
const stageRoute = "/api/v1/mobile/sync/work-order-actions";

type Organization = { tenantId: string; yardId: string; technician: Pessoa };

describeContract();

function describeContract() {
  const databaseUrl = process.env.DATABASE_URL ?? "";
  assert.ok(databaseUrl, "DATABASE_URL de Postgres descartável e migrado é obrigatória");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = "b-leg-m10-07b-test-only";
  process.env.JWT_EXPIRES_IN = "15m";

  let h: SessaoRealHarness;
  let primary: Organization;

  before(async () => {
    h = await montarSessaoReal(databaseUrl);
    const role = await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(role, [{ rolsuper: false, rolbypassrls: false }]);
    primary = await organization(h, "principal");
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  test("T-07B-01 aceite concorrente mantém uma atribuição e grava um recibo com replay do resultado", async () => {
    const fixture = await seedDispatch(h, primary, "assigned");
    const before = await snapshot(h, fixture);
    const action = acceptance(fixture.dispatchId);

    const results = await Promise.all([
      decide(h, primary.technician, action),
      decide(h, primary.technician, action),
    ]);
    assert.deepEqual(results.map((result) => result.status).sort(), ["already_applied", "applied"], JSON.stringify(results));
    const applied = results.find((result) => result.status === "applied");
    assert.ok(applied);
    assert.equal(applied.dispatch?.id, fixture.dispatchId);
    assert.equal(applied.dispatch?.work_order_id, fixture.orderId);
    assert.equal(applied.dispatch?.status, "accepted");
    assert.ok(applied.dispatch?.accepted_at);
    const replay = { ...applied, status: "already_applied" };
    assert.deepEqual(results.find((result) => result.status === "already_applied"), replay);
    assert.deepEqual(await decide(h, primary.technician, action), replay);

    const saved = await snapshot(h, fixture);
    assert.equal(saved.dispatch.status, "accepted");
    assert.equal(saved.dispatch.operator_user_id, primary.technician.userId);
    assert.equal(saved.dispatch.accepted_at?.toISOString(), applied.dispatch.accepted_at);
    assert.equal(before.assignments.length, 1);
    assert.deepEqual(saved.assignments, before.assignments);
    assert.equal(saved.events.length, 1);
    assert.equal(saved.events[0].actor_user_id, primary.technician.userId);
    assert.equal(saved.events[0].to_status, "accepted");
    assert.equal((saved.events[0].metadata as Record<string, unknown>).sync_client_action_id, action.client_action_id);
    assert.equal((saved.events[0].metadata as Record<string, unknown>).sync_actor_user_id, primary.technician.userId);
  });

  test("T-07B-02 erro ao gravar o evento do aceite devolve retryable e reverte todas as escritas", async () => {
    const fixture = await seedDispatch(h, primary, "assigned");
    const action = acceptance(fixture.dispatchId);
    const before = await snapshot(h, fixture);

    await withEventFailure(h, fixture.dispatchId, async () => {
      const failed = await decide(h, primary.technician, action);
      assert.equal(failed.status, "retryable", JSON.stringify(failed));
      assert.equal(failed.error?.reason, "temporarily_unavailable");
      assert.equal(failed.dispatch, undefined);
      assert.deepEqual(await snapshot(h, fixture), before);
    });

    assert.equal((await decide(h, primary.technician, action)).status, "applied");
    assert.equal((await snapshot(h, fixture)).events.length, 1);
  });

  test("T-07B-02 erro ao gravar o evento de chegada reverte a etapa e seu recibo e libera o reenvio", async () => {
    const fixture = await seedDispatch(h, primary, "accepted");
    const action = {
      client_action_id: randomUUID(), type: "field_dispatch.status_change",
      payload: { dispatch_id: fixture.dispatchId, status: "arrived" },
    };
    const before = await snapshot(h, fixture);

    await withEventFailure(h, fixture.dispatchId, async () => {
      const failed = await post<MobileWorkOrderSyncResponse>(h, primary.technician, stageRoute, action);
      assert.deepEqual(failed.accepted, []);
      assert.deepEqual(failed.already_applied, []);
      assert.deepEqual(failed.conflicts, []);
      assert.equal(failed.rejected.length, 1, JSON.stringify(failed));
      assert.equal(failed.rejected[0].client_action_id, action.client_action_id);
      assert.equal(failed.rejected[0].status, "rejected");
      assert.deepEqual(await snapshot(h, fixture), before);
    });

    const applied = await post<MobileWorkOrderSyncResponse>(h, primary.technician, stageRoute, action);
    assert.deepEqual(applied.accepted, [{ client_action_id: action.client_action_id, type: action.type, status: "accepted", work_order_id: fixture.orderId }]);
    const saved = await snapshot(h, fixture);
    assert.equal(saved.dispatch.status, "arrived");
    assert.ok(saved.dispatch.arrived_at);
    assert.equal(saved.events.length, 1);
    assert.equal(saved.events[0].to_status, "arrived");
    assert.equal(saved.receipts.length, 1);
    assert.equal(saved.receipts[0].client_action_id, action.client_action_id);
    assert.equal(saved.receipts[0].status, "processed");
    const replay = await post<MobileWorkOrderSyncResponse>(h, primary.technician, stageRoute, action);
    assert.deepEqual(replay.already_applied, [{ ...applied.accepted[0], status: "already_applied" }]);
    assert.deepEqual(await snapshot(h, fixture), saved);
  });

  test("T-07B-02 chegada da OS pela fila do app reverte o estado quando falha o evento", async () => {
    const fixture = await seedDispatch(h, primary, "accepted");
    await h.admin.workOrder.update({
      where: { id: fixture.orderId },
      data: { status: "on_route", service_details: { plate: "BRA2E19" } },
    });
    const action = {
      client_action_id: randomUUID(), type: "work_order.status_change",
      payload: { work_order_id: fixture.orderId, status: "on_site", checkin_confirmation: { last_digits: "19" } },
    };
    const before = await snapshot(h, fixture);

    await withEventFailure(h, fixture.orderId, async () => {
      const failed = await post<MobileWorkOrderSyncResponse>(h, primary.technician, stageRoute, action);
      assert.deepEqual(failed.accepted, []);
      assert.deepEqual(failed.already_applied, []);
      assert.equal(failed.rejected.length, 1, JSON.stringify(failed));
      assert.equal(failed.rejected[0].client_action_id, action.client_action_id);
      assert.deepEqual(await snapshot(h, fixture), before);
    }, "work_order_events");

    const applied = await post<MobileWorkOrderSyncResponse>(h, primary.technician, stageRoute, action);
    assert.equal(applied.accepted.length, 1, JSON.stringify(applied));
    assert.equal(applied.accepted[0].work_order_id, fixture.orderId);
    const saved = await snapshot(h, fixture);
    assert.equal(saved.order.status, "on_site");
    assert.equal(saved.orderEvents.length, 1);
    const replay = await post<MobileWorkOrderSyncResponse>(h, primary.technician, stageRoute, action);
    assert.deepEqual(replay.already_applied, [{ ...applied.accepted[0], status: "already_applied" }]);
    assert.deepEqual(await snapshot(h, fixture), saved);
  });

  test("G-01 chegada da OS sem recibo volátil preserva a primeira hora e o evento em dois reenvios simultâneos", async () => {
    const { resetMobileWorkOrderSyncRuntimeForTests } = await import("../src/modules/mobile/mobile-work-order-sync.js");
    const fixture = await seedDispatch(h, primary, "accepted");
    await h.admin.workOrder.update({
      where: { id: fixture.orderId },
      data: { status: "on_route", service_details: { plate: "BRA2E19" } },
    });
    const action = {
      client_action_id: randomUUID(), type: "work_order.status_change",
      local_created_at: "2026-12-27T12:00:00Z",
      payload: { work_order_id: fixture.orderId, status: "on_site", checkin_confirmation: { last_digits: "19" } },
    };
    const send = (request: typeof action) =>
      post<MobileWorkOrderSyncResponse>(h, primary.technician, stageRoute, request);
    const first = await send(action);
    assert.equal(first.accepted.length, 1, JSON.stringify(first));
    const saved = await snapshot(h, fixture);
    assert.ok(saved.order.arrived_at);
    assert.equal(saved.orderEvents.length, 1);
    assert.equal(saved.orderEvents[0].actor_user_id, primary.technician.userId);

    resetMobileWorkOrderSyncRuntimeForTests();
    const replies = await Promise.all([
      send(action),
      send({ ...action, local_created_at: "2026-12-27T13:00:00Z" }),
    ]);
    const after = await snapshot(h, fixture);
    assert.deepEqual(
      { events: after.orderEvents.length, arrivedAt: after.order.arrived_at },
      { events: 1, arrivedAt: saved.order.arrived_at },
    );
    assert.deepEqual(after, saved);
    for (const reply of replies) {
      assert.deepEqual(reply.accepted, []);
      assert.deepEqual(reply.already_applied, [{ ...first.accepted[0], status: "already_applied" }]);
    }
  });

  test("T-07B-03 aceite é associado à sessão e mantém separados os recibos de três organizações e dois técnicos", async () => {
    const neighbor = await organization(h, "vizinha");
    const third = await organization(h, "terceira");
    const colleague = await novaPessoa(h, primary.tenantId, "field_technician", "empresa");
    const cases = [
      { org: primary, technician: primary.technician },
      { org: primary, technician: colleague },
      { org: neighbor, technician: neighbor.technician },
      { org: third, technician: third.technician },
    ];
    const actionId = randomUUID();
    for (const { org, technician } of cases) {
      const fixture = await seedDispatch(h, { ...org, technician }, "assigned");
      const action = { ...acceptance(fixture.dispatchId), client_action_id: actionId };
      const other = org === primary ? neighbor.technician : primary.technician;
      const before = await snapshot(h, fixture);
      const denied = await decide(h, other, acceptance(fixture.dispatchId));
      assert.equal(denied.status, "rejected");
      assert.equal(denied.error?.reason, "dispatch_not_found");
      assert.equal(denied.dispatch, undefined);
      if (org === primary && technician !== colleague) {
        const unassigned = await decide(h, colleague, acceptance(fixture.dispatchId));
        assert.equal(unassigned.status, "rejected");
        assert.equal(unassigned.error?.reason, "not_assigned_to_actor");
        assert.equal(unassigned.dispatch, undefined);
      }
      assert.deepEqual(await snapshot(h, fixture), before);
      const result = await decide(h, technician, action, { tenant_id: org === primary ? neighbor.tenantId : primary.tenantId });
      assert.equal(result.status, "applied", JSON.stringify(result));
      assert.equal(result.dispatch?.id, fixture.dispatchId);
      const saved = await snapshot(h, fixture);
      assert.equal(saved.dispatch.tenant_id, org.tenantId);
      assert.equal(saved.events.length, 1);
      assert.equal(saved.events[0].tenant_id, org.tenantId);
      assert.equal(saved.events[0].actor_user_id, technician.userId);
      assert.deepEqual(await decide(h, technician, action), { ...result, status: "already_applied" });
      const route = `/api/v1/operations/dispatches/${fixture.dispatchId}`;
      assert.equal((await requestJson(h.baseUrl, route, { headers: technician.headers })).status, 200);
      assert.equal((await requestJson(h.baseUrl, route, { headers: other.headers })).status, 404);
      if (org === primary && technician !== colleague) {
        assert.equal((await requestJson(h.baseUrl, route, { headers: colleague.headers })).status, 404);
      }
    }
  });
}

async function organization(h: SessaoRealHarness, tag: string): Promise<Organization> {
  const org = await novaOrganizacao(h, `m1007b-${tag}`, { roleKey: "field_technician" });
  await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
  for (const key of ["field_dispatch:read", "field_dispatch:update", "work_orders:read", "work_orders:status"]) {
    const permission = await ensurePermission(h.admin, key);
    await h.admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: permission.id } });
  }
  const { yardId } = await garantirPatioDaOs(h.admin, org.tenantId, { userId: org.userId });
  const session = await entrar(h, org);
  return { tenantId: org.tenantId, yardId, technician: { userId: org.userId, headers: portador(session.accessToken) } };
}

async function seedDispatch(h: SessaoRealHarness, org: Organization, status: "assigned" | "accepted") {
  const { tenantId, yardId, technician } = org;
  const os = await h.admin.workOrder.create({
    data: {
      tenant_id: tenantId, yard_id: yardId, code: `M1007B-${randomUUID()}`, title: "Ordem de teste", status: "assigned",
      assigned_operator_id: technician.userId, assigned_user_id: technician.userId,
    },
  });
  await h.admin.workOrderAssignment.create({
    data: { tenant_id: tenantId, work_order_id: os.id, operator_id: technician.userId, user_id: technician.userId, metadata: {} },
  });
  const dispatch = await h.admin.fieldDispatch.create({
    data: {
      tenant_id: tenantId, work_order_id: os.id, operator_user_id: technician.userId, status, metadata: {},
      accepted_at: status === "accepted" ? new Date() : null,
    },
  });
  return { tenantId, orderId: os.id, dispatchId: dispatch.id };
}

type DispatchFixture = Awaited<ReturnType<typeof seedDispatch>>;

async function snapshot(h: SessaoRealHarness, { tenantId, orderId, dispatchId }: DispatchFixture) {
  const [order, assignments, dispatch, events, orderEvents, receipts] = await Promise.all([
    h.admin.workOrder.findUniqueOrThrow({ where: { id: orderId, tenant_id: tenantId } }),
    h.admin.workOrderAssignment.findMany({ where: { tenant_id: tenantId, work_order_id: orderId }, orderBy: { id: "asc" } }),
    h.admin.fieldDispatch.findUniqueOrThrow({ where: { id: dispatchId, tenant_id: tenantId } }),
    h.admin.fieldDispatchEvent.findMany({ where: { tenant_id: tenantId, dispatch_id: dispatchId }, orderBy: { id: "asc" } }),
    h.admin.workOrderEvent.findMany({ where: { tenant_id: tenantId, work_order_id: orderId }, orderBy: { id: "asc" } }),
    h.admin.mobileActionReceipt.findMany({
      where: { tenant_id: tenantId }, orderBy: { client_action_id: "asc" },
    }),
  ]);
  return { order, assignments, dispatch, events, orderEvents, receipts };
}

function acceptance(dispatchId: string) {
  return {
    client_action_id: randomUUID(), type: "field_dispatch_decision",
    payload: { dispatch_id: dispatchId, decision: "accept", expected_status: "assigned" },
  };
}

async function decide(h: SessaoRealHarness, actor: Pessoa, action: ReturnType<typeof acceptance>, batch?: Record<string, unknown>) {
  const data = await post<MobileDispatchSyncResponse>(h, actor, dispatchRoute, action, batch);
  assert.equal(data.results.length, 1);
  assert.equal(data.results[0].client_action_id, action.client_action_id);
  return data.results[0];
}

async function post<T>(h: SessaoRealHarness, actor: Pessoa, route: string, action: unknown, batch?: Record<string, unknown>): Promise<T> {
  const response = await requestJson(h.baseUrl, route, {
    method: "POST", headers: actor.headers,
    body: { ...batch, client_batch_id: randomUUID(), actions: [action] },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.ok(response.body.data, JSON.stringify(response.body));
  return response.body.data as T;
}

async function withEventFailure(
  h: SessaoRealHarness, subjectId: string, action: () => Promise<void>,
  table: "field_dispatch_events" | "work_order_events" = "field_dispatch_events",
) {
  const name = `m1007b_event_${subjectId.replaceAll("-", "")}`;
  const column = table === "field_dispatch_events" ? "dispatch_id" : "work_order_id";
  await runHarnessDdlTx(h.admin, async (tx) => {
    await tx.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION '07b test event insert failure'; END $$`);
    await tx.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON ${table}
      FOR EACH ROW WHEN (NEW.${column} = '${subjectId}'::uuid) EXECUTE FUNCTION ${name}()`);
  });
  let error: unknown;
  try {
    await action();
  } catch (cause) {
    error = cause;
    throw cause;
  } finally {
    await dropHarnessObjects(h.admin, error, [
      `DROP TRIGGER ${name} ON ${table}`, `DROP FUNCTION ${name}()`,
    ]);
  }
}
