import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createPortalApp } from "../src/portal-app.js";
import { InMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { InMemoryAuthorityRemovalCallsRepository } from "../src/modules/authority/authority-removal-calls.repository.js";
import { AuthorityRemovalCallsService } from "../src/modules/authority/authority-removal-calls.service.js";
import { authorityCallEta } from "../src/modules/authority/authority-removal-eta.js";
import { InMemoryAuthorityRemovalRepository } from "../src/modules/authority/authority-removal.repository.js";
import { InMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { InMemoryFieldDispatchRepository } from "../src/modules/field-dispatch/field-dispatch.repository.js";
import type { FieldDispatchStatus } from "../src/modules/field-dispatch/field-dispatch.types.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryPortalAccessLogRepository,
  signAuthoritySession,
} from "../src/modules/portal-shared/index.js";
import { InMemoryWorkOrderRepository } from "../src/modules/work-orders/work-order.repository.js";

// B-LEG-M10-02a — chamados do órgão no portal: escopo, allowlist, previsão e confirmação de chegada, pela porta HTTP real.

const SECRET = "segredo-de-teste-chamados-do-orgao";
const PREFIX = "/portal/v1/authority/removals";
const NOW = new Date("2026-12-28T12:10:00.000Z");

type Reply = { readonly status: number; readonly body: any; readonly text: string };

async function world() {
  const tenantId = randomUUID();
  const clock = { now: NOW.getTime() };
  const credentials = new InMemoryAuthorityCredentialRepository();
  const units = new InMemoryAuthorityUnitRepository();
  const accessLog = new InMemoryPortalAccessLogRepository();
  const workOrders = new InMemoryWorkOrderRepository();
  const removals = new InMemoryAuthorityRemovalRepository(workOrders);
  const dispatches = new InMemoryFieldDispatchRepository();
  const service = new AuthorityRemovalCallsService({
    tenantId,
    credentials,
    units,
    calls: new InMemoryAuthorityRemovalCallsRepository(removals, workOrders, dispatches, accessLog),
    accessLog,
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
    logSecret: "log",
    sessionSecret: SECRET,
    minLatencyMs: 0,
    now: () => clock.now,
  });
  const router = createAuthorityPortalRouter(
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    async () => service,
  );
  const server: Server = createPortalApp({ authorityRouter: router }).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const unit = async (parentUnitId: string | null = null) =>
    (await units.create({ tenantId, kind: "ORGAO", name: "Órgão de teste", parentUnitId, defaultYardId: null, createdBy: null })).id;
  const credential = async (authorityUnitId: string) => {
    const created = await credentials.create({
      tenantId, authorityName: "Órgão de teste", username: `u-${randomUUID()}`, passwordHash: "sintetico", createdBy: null, authorityUnitId,
    });
    return { id: created.id, session: await signAuthoritySession({ credentialId: created.id }, { secret: SECRET }) };
  };
  const call = async (credentialId: string, authorityUnitId: string | null, plate: string, minutesAgo = 60) =>
    removals.createRemoval({
      tenantId, credentialId, authorityUnitId, plate, removalServiceCatalogId: randomUUID(),
      requestedAt: new Date(NOW.getTime() - minutesAgo * 60_000),
      address: "Rua Reservada, 10", latitude: -23.5, longitude: -46.6, locationNote: "nota reservada", ownerName: "Proprietário Reservado",
    });
  const dispatch = async (requestId: string, status: FieldDispatchStatus, acceptedAt?: Date) => {
    const workOrderId = removals.readForTests().find((row) => row.id === requestId)?.workOrderId ?? (await removals.acceptForTests(tenantId, requestId));
    const { dispatch: created } = await dispatches.createWithEvent({
      dispatch: {
        tenantId, workOrderId, operatorUserId: randomUUID(), status, acceptedAt, observation: "observação interna",
        metadata: { estimatedMinutes: 30, towDriverName: "Motorista Reservado", phone: "11999990000", latitude: -23.5 },
      },
      event: { eventType: "field_dispatch_created", toStatus: status, message: "mensagem interna", metadata: {} },
    });
    return { workOrderId, dispatch: created };
  };
  const send = async (method: "GET" | "POST", path: string, session?: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { ...(session ? { authorization: `Bearer ${session}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    return { status: response.status, text, body: text ? JSON.parse(text) : undefined };
  };
  return {
    tenantId, clock, credentials, accessLog, workOrders, removals, dispatches, unit, credential, call, dispatch,
    list: (session?: string, query = "") => send("GET", `${PREFIX}${query}`, session),
    confirm: (session: string | undefined, callId: string, body?: unknown, query = "", headers?: Record<string, string>) =>
      send("POST", `${PREFIX}/${callId}/arrival-confirmation${query}`, session, body, headers),
    row: (requestId: string) => removals.readForTests().find((item) => item.id === requestId)!,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

async function withWorld(run: (w: Awaited<ReturnType<typeof world>>) => Promise<void>): Promise<void> {
  const w = await world();
  try {
    await run(w);
  } finally {
    await w.close();
  }
}

const platesOf = (reply: Reply): string[] => reply.body.data.items.map((item: { plate: string }) => item.plate);

test("T-02A-01 previsão: aceite + minutos, piso zero, estados finais e ausência de base", () => {
  const accepted = new Date("2026-12-28T12:00:00Z");
  const none = { estimatedArrivalAt: null, etaMinutes: null };
  assert.deepEqual(authorityCallEta("on_route", accepted, 30, NOW), { estimatedArrivalAt: "2026-12-28T12:30:00.000Z", etaMinutes: 20 });
  assert.equal(authorityCallEta("accepted", accepted, 30, new Date("2026-12-28T13:00:00Z")).etaMinutes, 0);
  for (const status of ["arrived", "in_service", "completed"]) assert.equal(authorityCallEta(status, accepted, 30, accepted).etaMinutes, 0);
  for (const status of ["assigned", "reassigned", "cancelled", "failed"]) assert.deepEqual(authorityCallEta(status, accepted, 30, NOW), none);
  assert.deepEqual(authorityCallEta("accepted", null, 30, NOW), none);
  for (const minutes of [null, -1, Number.NaN, 1e300]) assert.deepEqual(authorityCallEta("accepted", accepted, minutes, NOW), none);
  assert.deepEqual(authorityCallEta("accepted", accepted, 30, new Date(Number.NaN)), none);
});

test("T-02A-01 a resposta tem exatamente a allowlist, sem posição, pessoa, telefone nem id interno", () => withWorld(async (w) => {
  const unitId = await w.unit();
  const author = await w.credential(unitId);
  const created = await w.call(author.id, unitId, "AAA1A11");
  const { workOrderId, dispatch } = await w.dispatch(created.requestId, "accepted", new Date("2026-12-28T12:00:00Z"));

  const reply = await w.list(author.session);
  assert.equal(reply.status, 200, reply.text);
  assert.deepEqual(reply.body, {
    data: {
      items: [{
        callId: created.photoTargetRef,
        plate: "AAA1A11",
        requestedAt: "2026-12-28T11:10:00.000Z",
        callStatus: "DISPATCHED",
        situation: "on_the_way",
        dispatch: {
          status: "accepted", estimatedMinutes: 30, estimatedArrivalAt: "2026-12-28T12:30:00.000Z", etaMinutes: 20,
          updatedAt: dispatch.updatedAt.toISOString(), arrivedAt: null, completedAt: null,
        },
        timeline: [{ status: "accepted", occurredAt: dispatch.createdAt.toISOString() }],
        authorityArrival: { confirmed: false, confirmedAt: null, canConfirm: true },
      }],
      total: 1, limit: 20, offset: 0,
      summary: { waiting: 0, on_the_way: 1, arrived: 0, closed: 0 },
    },
  });
  for (const secret of [w.tenantId, author.id, unitId, created.requestId, workOrderId, dispatch.id, "Reservad", "11999990000", "-23.5", "interna"]) {
    assert.ok(!reply.text.includes(secret), `a resposta não pode trazer ${secret}`);
  }
}));

test("T-02A-02 raiz vê as subordinadas; irmã, unidade sem chamados e outra organização não veem nem confirmam", () => withWorld(async (w) => {
  const root = await w.unit();
  const child = await w.unit(root);
  const sibling = await w.unit();
  // F13 (credential_unit_not_null): "credencial sem unidade" vira credencial de uma unidade da MESMA organização
  // SEM chamado algum — o escopo do tracking lê a unidade; sem chamados nela nem em filhas, lista vazia e 404.
  const alone = await w.unit();
  const [boss, agent, neighbour, noCalls] = [await w.credential(root), await w.credential(child), await w.credential(sibling), await w.credential(alone)];
  const fromRoot = await w.call(boss.id, root, "ROO1A11", 30);
  const fromChild = await w.call(agent.id, child, "CHI1A11", 20);
  await w.call(neighbour.id, sibling, "SIB1A11", 10);
  await w.dispatch(fromRoot.requestId, "accepted", NOW);
  await w.dispatch(fromChild.requestId, "accepted", NOW);

  assert.deepEqual(platesOf(await w.list(boss.session)), ["CHI1A11", "ROO1A11"]);
  assert.deepEqual(platesOf(await w.list(agent.session)), ["CHI1A11"]);
  assert.deepEqual(platesOf(await w.list(neighbour.session)), ["SIB1A11"]);
  const empty = await w.list(noCalls.session);
  assert.deepEqual([empty.status, empty.body.data.items, empty.body.data.total], [200, [], 0]);

  const unknown = await w.confirm(neighbour.session, randomUUID());
  for (const refused of [
    await w.confirm(agent.session, fromRoot.photoTargetRef),
    await w.confirm(neighbour.session, fromChild.photoTargetRef),
    await w.confirm(noCalls.session, fromChild.photoTargetRef),
    await w.confirm(boss.session, fromRoot.requestId),
    await w.confirm(boss.session, "nao-e-uuid"),
  ]) assert.deepEqual([refused.status, refused.text], [404, unknown.text]);
  assert.equal(w.row(fromRoot.requestId).authorityArrivalConfirmedAt, null);
  assert.equal(w.row(fromChild.requestId).authorityArrivalConfirmedAt, null);
  assert.equal((await w.confirm(boss.session, fromChild.photoTargetRef)).status, 200, "a unidade superior confirma pela subordinada");
}));

test("T-02A-03 corpo, query e cabeçalho não escolhem organização, credencial nem horário", () => withWorld(async (w) => {
  const unitId = await w.unit();
  const [author, other] = [await w.credential(unitId), await w.credential(unitId)];
  const created = await w.call(author.id, unitId, "AAA1A11");
  await w.dispatch(created.requestId, "on_route", NOW);
  const hostile = {
    tenantId: randomUUID(), tenant_id: randomUUID(), credentialId: other.id, authority_arrival_confirmed_by: other.id,
    confirmedAt: "2001-01-01T00:00:00Z", userId: randomUUID(),
  };
  const reply = await w.confirm(author.session, created.photoTargetRef, hostile, `?credentialId=${other.id}&confirmedAt=2001-01-01`, { "x-tenant-id": randomUUID() });
  assert.deepEqual([reply.status, reply.body], [200, {
    data: {
      callId: created.photoTargetRef, alreadyConfirmed: false,
      authorityArrival: { confirmed: true, confirmedAt: NOW.toISOString(), canConfirm: false },
    },
  }]);
  assert.equal(w.row(created.requestId).authorityArrivalConfirmedBy, author.id);
  assert.deepEqual(platesOf(await w.list(author.session, `?tenant_id=${randomUUID()}&unitIds=${randomUUID()}`)), ["AAA1A11"]);
}));

test("T-02A-05/06/07 confirma antes e depois do motorista, sem mexer no despacho; a repetição não sobrescreve", () => withWorld(async (w) => {
  const unitId = await w.unit();
  const [author, colleague] = [await w.credential(unitId), await w.credential(unitId)];
  for (const status of ["assigned", "on_route", "arrived", "completed"] as const) {
    w.clock.now = NOW.getTime();
    const created = await w.call(author.id, unitId, `P${status.slice(0, 6).toUpperCase()}`);
    const { workOrderId, dispatch } = await w.dispatch(created.requestId, status, NOW);
    const order = await w.workOrders.findById(w.tenantId, workOrderId);
    assert.equal((await w.confirm(author.session, created.photoTargetRef)).body.data.alreadyConfirmed, false, status);
    assert.deepEqual(await w.dispatches.findById(w.tenantId, dispatch.id), dispatch);
    assert.deepEqual(await w.workOrders.findById(w.tenantId, workOrderId), order);

    w.clock.now += 60_000;
    const again = await w.confirm(colleague.session, created.photoTargetRef.toUpperCase());
    assert.deepEqual([again.status, again.body.data.alreadyConfirmed, again.body.data.authorityArrival.confirmedAt], [200, true, NOW.toISOString()]);
    assert.equal(w.row(created.requestId).authorityArrivalConfirmedBy, author.id);
  }
}));

test("T-02A-08 dois confirmadores juntos: uma só confirmação", () => withWorld(async (w) => {
  const unitId = await w.unit();
  const people = [await w.credential(unitId), await w.credential(unitId)];
  const created = await w.call(people[0]!.id, unitId, "AAA1A11");
  await w.dispatch(created.requestId, "on_route", NOW);
  const replies = await Promise.all(people.map((person) => w.confirm(person.session, created.photoTargetRef)));
  assert.deepEqual(replies.map((reply) => reply.status), [200, 200]);
  assert.deepEqual(replies.map((reply) => reply.body.data.alreadyConfirmed).sort(), [false, true]);
  const winner = people[replies.findIndex((reply) => !reply.body.data.alreadyConfirmed)]!;
  assert.equal(w.row(created.requestId).authorityArrivalConfirmedBy, winner.id);
}));

test("T-02A-10 sem guincho e chamado encerrado recusam com 409 e nada é gravado", () => withWorld(async (w) => {
  const unitId = await w.unit();
  const author = await w.credential(unitId);
  const open = await w.call(author.id, unitId, "OPE1A11", 50);
  const draft = await w.call(author.id, unitId, "DRA1A11", 40);
  await w.dispatch(draft.requestId, "draft");
  const failed = await w.call(author.id, unitId, "FAI1A11", 30);
  await w.dispatch(failed.requestId, "failed", NOW);
  const closed = await w.call(author.id, unitId, "CLO1A11", 20);
  const { workOrderId } = await w.dispatch(closed.requestId, "on_route", NOW);
  await w.workOrders.changeStatus({ tenantId: w.tenantId, workOrderId, expectedStatus: "open", status: "rejected", message: "recusada" });

  for (const [created, reason] of [[open, "call_not_dispatched"], [draft, "call_not_dispatched"], [failed, "call_not_dispatched"], [closed, "call_cancelled"]] as const) {
    const reply = await w.confirm(author.session, created.photoTargetRef);
    assert.deepEqual([reply.status, reply.body.error.reason], [409, reason]);
    assert.equal(w.row(created.requestId).authorityArrivalConfirmedAt, null);
  }
  const { items } = (await w.list(author.session)).body.data;
  assert.deepEqual(items.map((item: any) => [item.plate, item.callStatus, item.situation, item.authorityArrival.canConfirm]), [
    ["CLO1A11", "CANCELLED", "closed", false],
    ["FAI1A11", "DISPATCHED", "waiting", false],
    ["DRA1A11", "RECEIVED", "waiting", false],
    ["OPE1A11", "OPEN", "waiting", false],
  ]);
}));

test("filtro por situação: total do filtro, contagem geral e página conferem", () => withWorld(async (w) => {
  const unitId = await w.unit();
  const author = await w.credential(unitId);
  await w.call(author.id, unitId, "WAI1A11", 50);
  for (const [plate, status, minutesAgo] of [["ROU1A11", "on_route", 40], ["ROU2A22", "accepted", 30], ["ARR1A11", "arrived", 20], ["END1A11", "completed", 10]] as const) {
    await w.dispatch((await w.call(author.id, unitId, plate, minutesAgo)).requestId, status, NOW);
  }
  const summary = { waiting: 1, on_the_way: 2, arrived: 1, closed: 1 };
  const all = (await w.list(author.session, "?limit=2&offset=1")).body.data;
  assert.deepEqual([all.items.map((item: any) => item.plate), all.total, all.limit, all.offset, all.summary], [["ARR1A11", "ROU2A22"], 5, 2, 1, summary]);
  const onTheWay = (await w.list(author.session, "?situation=on_the_way")).body.data;
  assert.deepEqual([onTheWay.items.map((item: any) => item.plate), onTheWay.total, onTheWay.summary], [["ROU2A22", "ROU1A11"], 2, summary]);
  for (const query of ["?situation=todas", "?situation=closed&situation=waiting", "?limit=0", "?limit=101", "?offset=-1"]) {
    assert.equal((await w.list(author.session, query)).status, 400, query);
  }
}));

test("pedido juntado ao de outro órgão mostra o andamento, sem revelar o outro, e confirma só a própria linha", () => withWorld(async (w) => {
  const [unitA, unitB] = [await w.unit(), await w.unit()];
  const [first, second] = [await w.credential(unitA), await w.credential(unitB)];
  const principal = await w.call(first.id, unitA, "JUN1A11", 30);
  const joined = await w.call(second.id, unitB, "JUN1A11", 20);
  assert.equal(joined.principalId, principal.requestId);
  await w.dispatch(principal.requestId, "on_route", NOW);

  const seen = await w.list(second.session);
  assert.deepEqual([seen.body.data.items[0].situation, seen.body.data.items[0].callId], ["on_the_way", joined.photoTargetRef]);
  for (const other of [principal.requestId, principal.photoTargetRef, first.id, unitA]) assert.ok(!seen.text.includes(other));
  assert.equal((await w.confirm(second.session, joined.photoTargetRef)).status, 200);
  assert.ok(w.row(joined.requestId).authorityArrivalConfirmedAt);
  assert.equal(w.row(principal.requestId).authorityArrivalConfirmedAt, null);
}));

test("sessão ausente ou credencial suspensa: 401 igual, e a trilha do portal não guarda placa nem unidade", () => withWorld(async (w) => {
  const unitId = await w.unit();
  const author = await w.credential(unitId);
  const created = await w.call(author.id, unitId, "AAA1A11");
  await w.dispatch(created.requestId, "on_route", NOW);
  assert.equal((await w.confirm(author.session, created.photoTargetRef)).status, 200);
  const missing = await w.list();
  await w.credentials.updateStatus(w.tenantId, author.id, "SUSPENDED");
  for (const reply of [missing, await w.list(author.session), await w.confirm(undefined, created.photoTargetRef), await w.confirm(author.session, created.photoTargetRef)]) {
    assert.deepEqual([reply.status, reply.text], [401, missing.text]);
  }
  const rows = w.accessLog.readForTests();
  assert.deepEqual(rows.map((row) => [row.action, row.outcome]), [
    ["REMOVAL_ARRIVAL_CONFIRMED", "AUTHORIZED"],
    ["REMOVAL_CALLS_LISTED", "SESSION_INVALID"], ["REMOVAL_CALLS_LISTED", "SESSION_INVALID"],
    ["REMOVAL_ARRIVAL_CONFIRMED", "SESSION_INVALID"], ["REMOVAL_ARRIVAL_CONFIRMED", "SESSION_INVALID"],
  ]);
  for (const secret of ["AAA1A11", unitId, author.id, created.requestId]) assert.ok(!JSON.stringify(rows).includes(secret));
}));

test("T-02A-17 lista de chamados registra a ação própria, sem identificador de processo", () => withWorld(async (w) => {
  const unitId = await w.unit();
  const actor = await w.credential(unitId);
  const created = await w.call(actor.id, unitId, "AAA1A11");
  assert.equal((await w.list(actor.session)).status, 200);
  const rows = w.accessLog.readForTests();
  assert.deepEqual(rows.map(({ action, outcome, processId }) => ({ action, outcome, processId })), [
    { action: "REMOVAL_CALLS_LISTED", outcome: "AUTHORIZED", processId: undefined },
  ]);
  assert.ok(!JSON.stringify(rows).includes(created.requestId));
}));

test("J1-01 / CA-02-06 falha no registro de acesso reverte a confirmação; reenvio grava uma vez", () => withWorld(async (w) => {
  const unitId = await w.unit();
  const actor = await w.credential(unitId);
  const call = await w.call(actor.id, unitId, "ABC1D23");
  await w.dispatch(call.requestId, "on_route", NOW);
  const append = w.accessLog.append.bind(w.accessLog);
  let fail = true;
  w.accessLog.append = async (entry) => {
    if (fail && entry.action === "REMOVAL_ARRIVAL_CONFIRMED") throw new Error("Falha controlada no registro");
    await append(entry);
  };
  const logs = () => w.accessLog.readForTests().filter((entry) => entry.action === "REMOVAL_ARRIVAL_CONFIRMED");

  const rejection = await w.confirm(actor.session, call.photoTargetRef);
  const row = w.row(call.requestId);
  assert.deepEqual([rejection.status, row.authorityArrivalConfirmedAt, row.authorityArrivalConfirmedBy, logs().length], [500, null, null, 0]);

  fail = false;
  const attempts = await Promise.all([w.confirm(actor.session, call.photoTargetRef), w.confirm(actor.session, call.photoTargetRef)]);
  assert.deepEqual(attempts.map((response) => response.status), [200, 200]);
  assert.deepEqual(attempts.map((response) => response.body.data.alreadyConfirmed).sort(), [false, true]);
  assert.equal(w.row(call.requestId).authorityArrivalConfirmedBy, actor.id);
  assert.deepEqual(logs().map((entry) => entry.outcome), ["AUTHORIZED"]);
}));
