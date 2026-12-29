import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import type { ConfirmAuthorityArrivalOutcome } from "../src/modules/authority/authority-removal-calls.types.js";
import { openCallsWorld, type SeededCall } from "./helpers/authority-calls-mundo.js";

const connectionString = process.env.DATABASE_URL;
const at = (time: string) => new Date(`2026-12-28T${time}:00.000Z`);

if (!connectionString) {
  test("B-LEG-M10-02a chamados do órgão exigem DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  const inWorld = (run: (w: Awaited<ReturnType<typeof openCallsWorld>>) => Promise<void>) => async () => {
    const w = await openCallsWorld(connectionString);
    try {
      await run(w);
    } finally {
      await w.close();
    }
  };

  test("T-02A-02/09 raiz lê e confirma pelas subordinadas; irmã, sem unidade e outra organização, nada", inWorld(async (w) => {
    const root = await w.a.unit();
    const child = await w.a.unit(root);
    const sibling = await w.a.unit();
    const foreign = await w.b.unit();
    const credential = await w.a.credential(root);
    const foreignCredential = await w.b.credential(foreign);
    const dispatch = { status: "on_route", acceptedAt: at("12:00") };
    const own = await w.a.call({ unitId: root, credentialId: credential, requestedAt: at("11:00"), dispatch });
    const sub = await w.a.call({ unitId: child, credentialId: credential, requestedAt: at("11:30"), dispatch });
    const other = await w.a.call({ unitId: sibling, credentialId: credential, dispatch });
    const loose = await w.a.call({ unitId: null, credentialId: credential, dispatch });
    const abroad = await w.b.call({ unitId: foreign, credentialId: foreignCredential, dispatch });

    const unitIds = await w.units.descendantUnitIds(w.a.tenantId, root);
    const query = { tenantId: w.a.tenantId, unitIds, limit: 20, offset: 0 };
    const page = await w.calls.listPortalCalls(query);
    assert.deepEqual([page.items.map((item) => item.callRef), page.total], [[sub.callRef, own.callRef], 2]);
    const second = await w.calls.listPortalCalls({ ...query, limit: 1, offset: 1 });
    assert.deepEqual([second.items.map((item) => item.callRef), second.total], [[own.callRef], 2]);
    const nothing = { items: [], total: 0, summary: { waiting: 0, on_the_way: 0, arrived: 0, closed: 0 } };
    assert.deepEqual(await w.calls.listPortalCalls({ ...query, unitIds: [] }), nothing);
    assert.deepEqual(await w.calls.listPortalCalls({ ...query, unitIds: [foreign] }), nothing);

    const confirm = (callRef: string, scope: readonly string[] = unitIds) =>
      w.calls.confirmArrivalAtomic({ tenantId: w.a.tenantId, unitIds: scope, callRef, credentialId: credential, confirmedAt: at("12:20") });
    for (const refused of [
      confirm(other.callRef), confirm(loose.callRef), confirm(abroad.callRef), confirm(abroad.callRef, [foreign]),
      confirm(own.callRef, []), confirm(own.id), confirm(randomUUID()),
    ]) assert.deepEqual(await refused, { kind: "not_found" });
    for (const call of [own, sub, other, loose]) assert.equal((await w.a.stored(call.id)).authority_arrival_confirmed_at, null);
    assert.equal((await w.b.stored(abroad.id)).authority_arrival_confirmed_at, null);
    assert.deepEqual(await confirm(sub.callRef), { kind: "confirmed", confirmedAt: at("12:20") });
  }));

  test("T-02A-04/15 andamento e linha do tempo em ordem; a posição do motorista não muda nem entra na leitura", inWorld(async (w) => {
    const unitId = await w.a.unit();
    const credentialId = await w.a.credential(unitId);
    const call = await w.a.call({
      unitId, credentialId, requestedAt: at("11:00"),
      dispatch: { status: "arrived", acceptedAt: at("12:00"), arrivedAt: at("12:25"), metadata: { estimatedMinutes: 30, towDriverName: "Reservado", latitude: -23.5 } },
    });
    await w.a.event(call, "on_route", "arrived", at("12:25"));
    await w.a.event(call, "assigned", "accepted", at("12:00"));
    await w.a.event(call, "accepted", "on_route", at("12:05"));
    await w.a.event(call, "on_route", "on_route", at("12:06"));

    const read = async () => (await w.calls.listPortalCalls({ tenantId: w.a.tenantId, unitIds: [unitId], limit: 20, offset: 0 })).items[0]!;
    const before = await read();
    assert.deepEqual(Object.keys(before).sort(), [
      "authorityArrivalConfirmedAt", "callRef", "callStatus", "dispatch", "plate", "requestedAt", "situation", "timeline",
    ]);
    assert.deepEqual([before.callStatus, before.situation], ["DISPATCHED", "arrived"]);
    const { updatedAt, ...dispatch } = before.dispatch!;
    assert.ok(updatedAt instanceof Date);
    assert.deepEqual(dispatch, { status: "arrived", estimatedMinutes: 30, acceptedAt: at("12:00"), arrivedAt: at("12:25"), completedAt: null });
    assert.deepEqual(before.timeline, [
      { status: "accepted", occurredAt: at("12:00") },
      { status: "on_route", occurredAt: at("12:05") },
      { status: "arrived", occurredAt: at("12:25") },
    ]);

    await w.admin.fieldOperatorLocation.create({
      data: { tenant_id: w.a.tenantId, operator_user_id: w.a.operatorId, source: "mobile", latitude: -22.9123, longitude: -43.1987, recorded_at: at("12:10"), metadata: {} },
    });
    assert.deepEqual(await read(), before);
    for (const secret of ["-22.9123", "-43.1987", "Reservad", "interna", call.id, call.dispatchId!, call.workOrderId!, credentialId, unitId, w.a.tenantId]) {
      assert.ok(!JSON.stringify(before).includes(secret), secret);
    }
  }));

  test("previsão só com número: texto, objeto e ausência viram nulo", inWorld(async (w) => {
    const unitId = await w.a.unit();
    const credentialId = await w.a.credential(unitId);
    for (const metadata of [{ estimatedMinutes: "30" }, { estimatedMinutes: { valor: 30 } }, {}]) {
      await w.a.call({ unitId, credentialId, dispatch: { status: "accepted", acceptedAt: at("12:00"), metadata } });
    }
    const page = await w.calls.listPortalCalls({ tenantId: w.a.tenantId, unitIds: [unitId], limit: 20, offset: 0 });
    assert.deepEqual(page.items.map((item) => item.dispatch?.estimatedMinutes), [null, null, null]);
  }));

  test("T-02A-05/06/07 confirma antes e depois do motorista; repetir preserva autor, hora e uma só auditoria", inWorld(async (w) => {
    const unitId = await w.a.unit();
    const [first, second] = [await w.a.credential(unitId), await w.a.credential(unitId)];
    for (const dispatch of [
      { status: "on_route", acceptedAt: at("12:00") },
      { status: "arrived", acceptedAt: at("12:00"), arrivedAt: at("12:15") },
    ]) {
      const call = await w.a.call({ unitId, credentialId: first, dispatch });
      const operation = () => Promise.all([
        w.admin.fieldDispatch.findFirstOrThrow({ where: { tenant_id: w.a.tenantId, id: call.dispatchId! } }),
        w.admin.workOrder.findFirstOrThrow({ where: { tenant_id: w.a.tenantId, id: call.workOrderId! } }),
      ]);
      const before = await operation();
      const input = { tenantId: w.a.tenantId, unitIds: [unitId], callRef: call.callRef };
      assert.deepEqual(await w.calls.confirmArrivalAtomic({ ...input, credentialId: first, confirmedAt: at("12:20") }), { kind: "confirmed", confirmedAt: at("12:20") });
      assert.deepEqual(await w.calls.confirmArrivalAtomic({ ...input, credentialId: second, confirmedAt: at("12:40") }), { kind: "already_confirmed", confirmedAt: at("12:20") });
      assert.deepEqual(await w.a.stored(call.id), {
        status: "DISPATCHED", authority_arrival_confirmed_at: at("12:20"), authority_arrival_confirmed_by: first,
      });
      assert.deepEqual(await operation(), before);
      const audits = await w.a.audits(call.id);
      assert.deepEqual(audits.map((audit) => [audit.actor_user_id, audit.metadata]), [[null, { confirmedAt: at("12:20").toISOString() }]]);
    }
  }));

  test("J1-01 / CA-02-06 PostgreSQL: falha no registro pela rota reverte confirmacao e auditoria", inWorld(async (w) => {
    const [
      { createPortalApp }, { createAuthorityPortalRouter }, { AuthorityRemovalCallsService },
      { PrismaAuthorityRemovalCallsRepository }, { PrismaAuthorityCredentialRepository }, portal,
    ] = await Promise.all([
      import("../src/portal-app.js"),
      import("../src/modules/authority/authority-portal.routes.js"),
      import("../src/modules/authority/authority-removal-calls.service.js"),
      import("../src/modules/authority/authority-removal-calls.repository.js"),
      import("../src/modules/authority/authority-credential.repository.js"),
      import("../src/modules/portal-shared/index.js"),
    ]);
    const unitId = await w.a.unit();
    const credentialId = await w.a.credential(unitId);
    const call = await w.a.call({ unitId, credentialId, dispatch: { status: "on_route", acceptedAt: at("12:00") } });
    let failWrite = true;
    let rejectedWrites = 0;
    const client = w.client.$extends({
      query: {
        portalAccessLog: {
          async create({ args, query }) {
            if (failWrite && args.data.action === "REMOVAL_ARRIVAL_CONFIRMED") {
              try {
                return await query({ ...args, data: { ...args.data, action: "TEST_INVALID_PORTAL_ACTION" } });
              } catch (error) {
                if (String(error).includes("portal_access_logs_action_chk")) rejectedWrites += 1;
                throw error;
              }
            }
            return query(args);
          },
        },
      },
    }) as unknown as PrismaClient;

    const sessionSecret = "segredo-sintetico-para-teste-do-portal";
    const service = new AuthorityRemovalCallsService({
      tenantId: w.a.tenantId, credentials: new PrismaAuthorityCredentialRepository(w.client),
      units: w.units, calls: new PrismaAuthorityRemovalCallsRepository(client),
      accessLog: new portal.PrismaPortalAccessLogRepository(client),
      antiAbuse: new portal.AntiAbuse(portal.AUTHORITY_ANTI_ABUSE_DEFAULTS),
      logSecret: "log-sintetico", sessionSecret, minLatencyMs: 0, now: () => at("12:20").getTime(),
    });
    const router = createAuthorityPortalRouter(
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      async () => service,
    );
    const session = await portal.signAuthoritySession({ credentialId }, { secret: sessionSecret });
    const server = createPortalApp({ authorityRouter: router }).listen(0, "127.0.0.1");
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/portal/v1/authority/removals/${call.callRef}/arrival-confirmation`;
      const confirm = async () => {
        const response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${session}` } });
        return { status: response.status, body: await response.json() };
      };
      const accessTrail = () => w.admin.portalAccessLog.findMany({
        where: { tenant_id: w.a.tenantId, action: "REMOVAL_ARRIVAL_CONFIRMED" },
      });
      const before = await w.a.stored(call.id);
      const error = await confirm();
      assert.equal(error.status, 500);
      assert.equal(rejectedWrites, 1, "o CHECK rejeitou o INSERT real");
      assert.deepEqual(await w.a.stored(call.id), before);
      assert.deepEqual(await w.a.audits(call.id), []);
      assert.deepEqual(await accessTrail(), []);

      failWrite = false;
      const success = await confirm();
      const replay = await confirm();
      assert.deepEqual([success.status, replay.status], [200, 200]);
      assert.deepEqual([success.body.data.alreadyConfirmed, replay.body.data.alreadyConfirmed], [false, true]);
      assert.deepEqual(await w.a.stored(call.id), {
        status: "DISPATCHED", authority_arrival_confirmed_at: at("12:20"), authority_arrival_confirmed_by: credentialId,
      });
      assert.equal((await w.a.audits(call.id)).length, 1);
      assert.deepEqual((await accessTrail()).map((entry) => entry.outcome), ["AUTHORIZED"]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }));

  test("T-02A-10 sem guincho designado ou encerrado: recusa explicada e nenhum campo muda", inWorld(async (w) => {
    const unitId = await w.a.unit();
    const credentialId = await w.a.credential(unitId);
    const seed = { unitId, credentialId };
    const cancelledOrder = await w.a.call({ ...seed, dispatch: { status: "on_route", acceptedAt: at("12:00") } });
    await w.admin.workOrder.update({
      where: { tenant_id_id: { tenant_id: w.a.tenantId, id: cancelledOrder.workOrderId! } },
      data: { status: "cancelled", financial_cancellation_decision: "keep" },
    });
    const cases: ReadonlyArray<readonly [SeededCall, ConfirmAuthorityArrivalOutcome["kind"]]> = [
      [await w.a.call(seed), "call_not_dispatched"],
      [await w.a.call({ ...seed, status: "RECEIVED" }), "call_not_dispatched"],
      [await w.a.call({ ...seed, status: "RECEIVED", dispatch: { status: "on_route", acceptedAt: at("12:00") } }), "call_not_dispatched"],
      [await w.a.call({ ...seed, dispatch: { status: "draft" } }), "call_not_dispatched"],
      [await w.a.call({ ...seed, dispatch: { status: "failed", acceptedAt: at("12:00") } }), "call_not_dispatched"],
      [await w.a.call({ ...seed, status: "CANCELLED" }), "call_cancelled"],
      [cancelledOrder, "call_cancelled"],
    ];
    for (const [call, kind] of cases) {
      const before = await w.a.stored(call.id);
      assert.deepEqual(
        await w.calls.confirmArrivalAtomic({ tenantId: w.a.tenantId, unitIds: [unitId], callRef: call.callRef, credentialId, confirmedAt: at("12:20") }),
        { kind },
      );
      assert.deepEqual(await w.a.stored(call.id), before);
      assert.equal((await w.a.audits(call.id)).length, 0);
    }
  }));

  test("situação da consulta: cada filtro devolve o que a contagem anuncia", inWorld(async (w) => {
    const unitId = await w.a.unit();
    const credentialId = await w.a.credential(unitId);
    const expected = { waiting: 3, on_the_way: 2, arrived: 2, closed: 2 } as const;
    for (const status of ["assigned", "cancelled", "accepted", "on_route", "arrived", "in_service", "completed"]) {
      await w.a.call({ unitId, credentialId, dispatch: { status, acceptedAt: at("12:00") } });
    }
    await w.a.call({ unitId, credentialId });
    await w.a.call({ unitId, credentialId, status: "CANCELLED" });
    for (const situation of ["waiting", "on_the_way", "arrived", "closed"] as const) {
      const page = await w.calls.listPortalCalls({ tenantId: w.a.tenantId, unitIds: [unitId], situation, limit: 20, offset: 0 });
      assert.deepEqual([page.items.length, page.total, page.summary], [expected[situation], expected[situation], expected]);
      assert.ok(page.items.every((item) => item.situation === situation));
    }
  }));

  test("pedido juntado: mostra o guincho do principal e confirma só a linha do próprio órgão", inWorld(async (w) => {
    const [unitA, unitB] = [await w.a.unit(), await w.a.unit()];
    const [first, second] = [await w.a.credential(unitA), await w.a.credential(unitB)];
    const principal = await w.a.call({ unitId: unitA, credentialId: first, dispatch: { status: "on_route", acceptedAt: at("12:00") } });
    const joined = await w.a.call({ unitId: unitB, credentialId: second, mergedIntoId: principal.id });
    const page = await w.calls.listPortalCalls({ tenantId: w.a.tenantId, unitIds: [unitB], limit: 20, offset: 0 });
    assert.deepEqual(page.items.map((item) => [item.callRef, item.callStatus, item.situation]), [[joined.callRef, "DISPATCHED", "on_the_way"]]);
    assert.equal((await w.calls.confirmArrivalAtomic({
      tenantId: w.a.tenantId, unitIds: [unitB], callRef: joined.callRef, credentialId: second, confirmedAt: at("12:20"),
    })).kind, "confirmed");
    assert.equal((await w.a.stored(joined.id)).authority_arrival_confirmed_by, second);
    assert.equal((await w.a.stored(principal.id)).authority_arrival_confirmed_at, null);
  }));
}
