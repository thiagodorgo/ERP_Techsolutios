import assert from "node:assert/strict";
import test from "node:test";
import { createMapDispatchActions, canRedispatch, mapDispatchPermissions } from "../src/modules/operations/map/hooks/useMapDispatchActions";
import { dispatchFollowUpModel } from "../src/modules/operations/map/hooks/useDispatchFollowUp";
import { getDispatchFromApi, changeDispatchVehicle } from "../src/modules/operations/dispatches/dispatches.service";
import type { DispatchDetail, DispatchesApiContext } from "../src/modules/operations/dispatches/dispatches.types";
import type { FieldLocationItem, OperationsRouteResult } from "../src/modules/operations/map/operations-map.types";

process.env.VITE_USE_MOCKS = "false";
const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });
const now = "2027-01-02T02:00:00.000Z";
const detail = (patch: Partial<DispatchDetail> = {}): DispatchDetail => ({ id: "d1", workOrderId: "w1", operatorUserId: "u1", status: "assigned", priority: "medium", towVehicleId: null, createdAt: now, updatedAt: now, timeline: [], ...patch });
const permissions = ["field_dispatch:read", "field_dispatch:create", "field_dispatch:update", "field_dispatch:cancel", "field_dispatch:reassign", "field_location:read", "work_orders:read"];
const context: DispatchesApiContext = { tenantId: "org-example", permissions };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const error = (status: number, reason: string, code = "FIELD_DISPATCH_INVALID") => json({ error: { code, reason, message: "texto interno" } }, status);
type Call = { path: string; method: string; body: Record<string, unknown> };
function server(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input, init) => {
    const call = { path: new URL(String(input), "https://example.test").pathname.replace(/^.*\/api\/v1/, ""), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return calls;
}
const actions = (ctx = context, changed: () => void | Promise<void> = () => {}) => createMapDispatchActions({ context: ctx, viewerUserId: "u1", onChanged: changed });

test("T-12 criação: automática ausente, sem viatura nula, escolhida, situação e observação", async () => {
  for (const vehicle of [undefined, null, "v2"]) {
    const calls = server(call => call.method === "POST" ? json({ data: detail({ towVehicleId: vehicle, observation: String(call.body.observation), status: "draft" }) }) : json({ data: [] }));
    const result = await actions().confirmDispatch({ workOrderId: "w1", operatorUserId: "u1", status: "draft", observation: "Recolher", ...(vehicle !== undefined ? { towVehicleId: vehicle } : {}) });
    assert.equal(result.kind, "ok");
    const body = calls.find(call => call.method === "POST")!.body;
    assert.equal(Object.hasOwn(body, "towVehicleId"), vehicle !== undefined);
    assert.equal(body.towVehicleId, vehicle);
    assert.equal(body.status, "draft"); assert.equal(body.observation, "Recolher");
    assert.ok(body.idempotencyKey); assert.equal(Object.hasOwn(body, "tenantId"), false);
  }
});

test("T-12 chave de repetição sobrevive à queda, à observação editada e à seleção de outro chamado", async () => {
  let fail = true;
  const calls = server(call => {
    if (call.method === "GET") return json({ data: [] });
    if (fail) return error(503, "sync_busy");
    return json({ data: detail({ observation: "Original do servidor" }) });
  });
  const writer = actions();
  const request = { workOrderId: "w1", operatorUserId: "u1", observation: "Original" };
  assert.equal((await writer.confirmDispatch(request)).kind, "unconfirmed");
  await writer.confirmDispatch({ ...request, workOrderId: "w2" });
  fail = false;
  const result = await writer.confirmDispatch({ ...request, observation: "Editada" });
  const posts = calls.filter(call => call.method === "POST");
  assert.equal(posts[0]!.body.idempotencyKey, posts[2]!.body.idempotencyKey);
  assert.notEqual(posts[0]!.body.idempotencyKey, posts[1]!.body.idempotencyKey);
  assert.equal(result.kind === "ok" && result.dispatch.observation, "Original do servidor");
  await writer.confirmDispatch(request);
  assert.notEqual(posts[0]!.body.idempotencyKey, calls.filter(call => call.method === "POST").at(-1)!.body.idempotencyKey);
});

test("T-12/T-21 clique duplo tem trava síncrona e falha da lista não cria", async () => {
  let release!: (response: Response) => void;
  let posted!: () => void;
  const reachedPost = new Promise<void>(resolve => { posted = resolve; });
  const calls = server(call => call.method === "POST" ? new Promise(resolve => { release = resolve; posted(); }) : json({ data: [] }));
  const writer = actions();
  const request = { workOrderId: "w1", operatorUserId: "u1" };
  const first = writer.confirmDispatch(request);
  assert.equal((await writer.confirmDispatch(request)).kind, "busy");
  // A chamada aguarda a resposta HTTP, sem depender de relógio ou retry.
  await reachedPost;
  release(json({ data: detail() }));
  assert.equal((await first).kind, "ok");
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
  const denied = server(() => error(403, "permission_required"));
  assert.equal((await actions().confirmDispatch(request)).kind, "refused");
  assert.equal(denied.filter(call => call.method === "POST").length, 0);
});

test("T-13 rascunho: só o mesmo técnico ativa, um PATCH e nenhum POST; mantém viatura", async () => {
  const draft = detail({ status: "draft", towVehicleId: "v1" });
  const calls = server(call => call.method === "PATCH" ? json({ data: detail({ towVehicleId: "v1" }) }) : json({ data: call.path.endsWith("/d1") ? draft : [draft] }));
  const writer = actions();
  assert.equal((await writer.confirmDispatch({ workOrderId: "w1", operatorUserId: "u2" }, draft)).kind, "refused");
  assert.equal(calls.filter(call => call.method !== "GET").length, 0);
  assert.equal((await writer.confirmDispatch({ workOrderId: "w1", operatorUserId: "u1", towVehicleId: "v2" }, draft)).kind, "refused");
  assert.equal((await writer.confirmDispatch({ workOrderId: "w1", operatorUserId: "u1" }, draft)).kind, "ok");
  assert.deepEqual(calls.filter(call => call.method !== "GET").map(call => [call.method, call.path, call.body.status]), [["PATCH", "/operations/dispatches/d1/status", "assigned"]]);
});

test("T-16 cancelar exige motivo; rota recebe texto aparado e retorno continua cancelado", async () => {
  const calls = server(call => json({ data: call.method === "PATCH" ? detail({ status: "cancelled", reason: String(call.body.reason) }) : detail() }));
  const writer = actions();
  assert.deepEqual(await writer.cancel(detail(), "  "), { kind: "refused", message: "Informe o motivo", field: "reason" });
  assert.equal(calls.length, 0);
  const result = await writer.cancel(detail(), "  Desistência  ");
  assert.equal(result.kind === "ok" && result.dispatch.status, "cancelled");
  assert.equal(calls.at(-1)!.body.reason, "Desistência");
});

test("T-17 trocar técnico: oculto no rascunho, travado no local, habilitado em Reatribuído", async () => {
  const calls = server(call => json({ data: call.method === "PATCH" ? detail({ status: "reassigned", operatorUserId: "u2" }) : detail({ status: "reassigned" }) }));
  const writer = actions();
  for (const status of ["draft", "arrived", "in_service", "completed", "cancelled", "failed"] as const) {
    assert.equal(writer.permissions(detail({ status })).canReassign, false);
    assert.equal((await writer.reassign(detail({ status }), { operatorUserId: "u2" })).kind, "refused");
  }
  assert.equal(calls.length, 0);
  assert.equal(writer.permissions(detail({ status: "reassigned" })).canReassign, true);
  assert.equal((await writer.reassign(detail({ status: "reassigned" }), { operatorUserId: "u2" })).kind, "ok");
});

test("T-17 viatura a decidir devolve vehicle-choice e conserva o pedido da janela", async () => {
  const payload = { operatorUserId: "u2", observation: "Manter campos" };
  let refuse = true;
  const calls = server(call => call.method === "PATCH" && refuse ? error(409, "vehicle_choice_required") : json({ data: detail(call.method === "PATCH" ? { operatorUserId: "u2", status: "reassigned", towVehicleId: null } : {}) }));
  const writer = actions();
  assert.deepEqual(await writer.reassign(detail(), payload), { kind: "vehicle-choice" });
  assert.deepEqual(payload, { operatorUserId: "u2", observation: "Manter campos" });
  const before = calls.length;
  const automatic = await writer.reassign(detail(), payload);
  assert.equal(automatic.kind === "refused" && automatic.field, "towVehicleId");
  assert.equal(calls.length, before, "após vehicle-choice não permite repetir Automática");
  refuse = false;
  assert.equal((await writer.reassign(detail(), { ...payload, towVehicleId: null })).kind, "ok");
  assert.equal(calls.filter(call => call.method === "PATCH").at(-1)!.body.towVehicleId, null);
});

test("T-18 viatura igual nunca grava; troca explícita preserva situação e aceite", async () => {
  const acceptedAt = now;
  const seen = detail({ status: "accepted", acceptedAt, towVehicleId: "v1" });
  const calls = server(call => json({ data: call.method === "PATCH" ? { ...seen, towVehicleId: call.body.towVehicleId } : seen }));
  const writer = actions();
  assert.equal((await writer.changeVehicle(seen, "v1")).kind, "refused"); assert.equal(calls.length, 0);
  const result = await writer.changeVehicle(seen, null);
  assert.equal(result.kind === "ok" && result.dispatch.acceptedAt, acceptedAt);
  assert.equal(result.kind === "ok" && result.dispatch.status, "accepted");
  assert.deepEqual(calls.at(-1)!.body, { towVehicleId: null });
});

test("T-17/T-18 decisão nova: técnico e viatura travam no local, em atendimento e com chegada já registrada", async () => {
  const calls = server(() => json({ data: detail() }));
  const writer = actions();
  for (const seen of [detail({ status: "arrived" }), detail({ status: "in_service" }), detail({ status: "reassigned", arrivedAt: now })]) {
    const p = writer.permissions(seen);
    assert.equal(p.canReassign, false); assert.equal(p.canChangeVehicle, false);
    assert.equal((await writer.changeVehicle(seen, "v2")).kind, "refused");
  }
  assert.equal(calls.length, 0);
  assert.equal(writer.permissions(detail({ status: "reassigned" })).canChangeVehicle, true);
});

test("T-19 despachar de novo: cancelado e falhou; concluído não; atendimento iniciado mantém recusa", async () => {
  const calls = server(call => call.method === "POST" ? error(409, "technician_change_requires_authorization") : json({ data: [] }));
  const writer = actions();
  for (const status of ["cancelled", "failed"] as const) {
    assert.equal(canRedispatch(status), true);
    assert.equal(writer.permissions(detail({ status })).redispatch, true);
    const result = await writer.confirmDispatch({ workOrderId: "w1", operatorUserId: "u2" }, detail({ status }));
    assert.equal(result.kind, "refused");
    assert.match(result.kind === "refused" ? result.message! : "", /Atendimento iniciado/);
  }
  assert.equal(canRedispatch("completed"), false);
  const before = calls.length;
  assert.equal((await writer.confirmDispatch({ workOrderId: "w1", operatorUserId: "u2" }, detail({ status: "completed" }))).kind, "refused");
  assert.equal(calls.length, before);
});

test("T-20 permissões: chaves exatas; ativar exige duas; auditor não grava", async () => {
  for (const key of permissions) {
    const p = mapDispatchPermissions({ permissions: [key] }, detail({ status: "draft" }), "u1");
    assert.equal(p.create, key === "field_dispatch:create");
    assert.equal(p.cancel, key === "field_dispatch:cancel");
    assert.equal(p.reassign, key === "field_dispatch:reassign");
    assert.equal(p.vehicle, key === "field_dispatch:create");
    assert.equal(p.activate, false);
    assert.equal(p.follow, false);
  }
  const calls = server(() => json({ data: detail() }));
  const reader = actions({ permissions: ["field_dispatch:read"] });
  assert.equal((await reader.changeStatus(detail(), { status: "on_route" })).kind, "refused");
  assert.equal((await reader.cancel(detail(), "Motivo")).kind, "refused");
  assert.equal((await reader.reassign(detail(), { operatorUserId: "u2" })).kind, "refused");
  assert.equal((await reader.changeVehicle(detail(), "v2")).kind, "refused");
  assert.equal((await reader.confirmDispatch({ workOrderId: "w1", operatorUserId: "u1" })).kind, "refused");
  assert.equal(calls.length, 0);
  assert.equal(mapDispatchPermissions({ permissions: ["field_dispatch:create", "field_dispatch:update"] }).activate, true);
});

test("T-21 releitura barata e service de viatura não carregam lista de ordens", async () => {
  const calls = server(() => json({ data: detail() }));
  assert.ok((await getDispatchFromApi(context, "d1", { enrich: false })).dispatch);
  await changeDispatchVehicle(context, "d1", { towVehicleId: "v2" });
  assert.deepEqual(calls.map(call => [call.method, call.path]), [["GET", "/operations/dispatches/d1"], ["PATCH", "/operations/dispatches/d1/vehicle"]]);
});

test("T-14 acompanhamento só usa horas reais, histórico e posição; chega e esconde distância", () => {
  const assigned = detail();
  const model = dispatchFollowUpModel(assigned, {}, Date.parse(now) + 60_000);
  assert.equal(model.stages.length, 6); assert.equal(model.stages[0]!.time, now);
  assert.ok(model.stages.slice(1).every(stage => stage.time === null));
  assert.equal(model.waitingMs, 60_000); assert.equal(model.distanceKm, null);
  const reassigned = dispatchFollowUpModel(detail({ status: "reassigned" }));
  assert.equal(reassigned.waitingSince, null);
  assert.equal(dispatchFollowUpModel(detail({ status: "arrived" })).routeLabel, null);
});

test("T-12 observação acima de 200 caracteres não envia", async () => {
  const calls = server(() => json({ data: [] }));
  const result = await actions().confirmDispatch({ workOrderId: "w1", operatorUserId: "u1", observation: "x".repeat(201) });
  assert.equal(result.kind === "refused" && result.field, "observation");
  assert.equal(calls.length, 0);
});

test("T-13 ativação do rascunho respeita releitura e recusa Atendimento iniciado", async () => {
  const draft = detail({ status: "draft" });
  const calls = server(call => call.method === "PATCH" ? error(409, "technician_change_requires_authorization") : json({ data: call.path.endsWith("/d1") ? draft : [draft] }));
  const result = await actions().confirmDispatch({ workOrderId: "w1", operatorUserId: "u1" }, draft);
  assert.equal(result.kind, "refused");
  assert.match(result.kind === "refused" ? result.message! : "", /Atendimento iniciado/);
  assert.deepEqual(calls.map(call => call.method), ["GET", "GET", "PATCH", "GET"]);
});

test("T-18 service recusa resposta de sucesso sem despacho válido", async () => {
  server(() => json({ data: null }));
  await assert.rejects(changeDispatchVehicle(context, "d1", { towVehicleId: null }), /invalid_dispatch_response/);
});

test("T-12 criação de rascunho com resposta perdida repete POST com a mesma chave sem ativar", async () => {
  let sent = false;
  let posts = 0;
  const draft = detail({ status: "draft" });
  const calls = server(call => {
    if (call.method === "POST") { sent = true; posts++; return posts === 1 ? error(503, "sync_busy") : json({ data: draft }); }
    return json({ data: sent ? [draft] : [] });
  });
  const writer = actions();
  const request = { workOrderId: "w1", operatorUserId: "u1", status: "draft" as const };
  assert.equal((await writer.confirmDispatch(request)).kind, "unconfirmed");
  const result = await writer.confirmDispatch(request);
  assert.equal(result.kind === "ok" && result.dispatch.status, "draft");
  assert.equal(posts, 2);
  assert.equal(calls.filter(call => call.method === "PATCH").length, 0);
  const attempts = calls.filter(call => call.method === "POST");
  assert.equal(attempts[0]!.body.idempotencyKey, attempts[1]!.body.idempotencyKey);
});

test("T-14 posição antiga, rota e última troca usam os dados do servidor e somem ao chegar", () => {
  const location: FieldLocationItem = { id: "l1", userId: "u1", operatorId: "op1", displayName: "Técnico exemplo", status: "on_route", latitude: -23, longitude: -46, capturedAt: now, isStale: false };
  const route: OperationsRouteResult = { workOrderId: "w1", mode: "road", distanceMeters: 120_000, durationSeconds: 7_200, geometry: [], computedAt: now };
  const seen = detail({ status: "reassigned", timeline: [{ id: "e1", dispatchId: "d1", workOrderId: "w1", eventType: "reassign", toStatus: "reassigned", message: "Troca", createdAt: "2027-01-02T02:10:00.000Z" }] });
  const options = { locations: [location], destination: { lat: -22, lng: -46 }, route };
  const model = dispatchFollowUpModel(seen, options, Date.parse(now) + 30 * 60_000);
  assert.ok(model.distanceKm! > 111 && model.distanceKm! < 112);
  assert.equal(model.positionAgeMs, 30 * 60_000); assert.equal(model.positionStale, true);
  assert.equal(model.route, route); assert.match(model.routeLabel!, /120 km/);
  assert.equal(model.waitingMs, 20 * 60_000); assert.equal(model.timeline, seen.timeline);
  const arrived = dispatchFollowUpModel({ ...seen, status: "arrived", arrivedAt: now }, options);
  assert.equal(arrived.routeLabel, null); assert.equal(arrived.distanceKm, null); assert.equal(arrived.location, null);
  assert.equal(arrived.stages[3]!.time, now);
});
