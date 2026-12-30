import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryImpoundService, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { memoryVehicleTypeId, withVehicleType } from "./helpers/tipo-de-veiculo.js";

test("preentrada simples rejeita campo financeiro mesmo com valor zero e nao grava", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const body = { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID(), amount: 0 };
  await assert.rejects(() => service.create(actor, withVehicleType(actor, body)), (error: unknown) => error instanceof ImpoundError && error.statusCode === 422 && error.reason === "simple_preentry_money_forbidden");
  assert.equal((await service.list(actor, {})).total, 0);
});

test("recepcao cria preentrada simples sem OS em IN_REMOVAL e evento tecnico", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const process = await service.create(actor, withVehicleType(actor, { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID(), tenant_id: randomUUID() }));
  assert.equal(process.tenantId, actor.tenantId);
  assert.equal(process.status, "IN_REMOVAL");
  assert.equal(process.serviceOrderId, undefined);
  assert.equal(process.enteredAt, undefined);
  const events = await service.listEvents(actor, process.id);
  assert.deepEqual(events[0]?.payload, { from: null, to: "IN_REMOVAL", reason: "simple_preentry_created", source: "RECEPTION_WEB" });
});

test("preentrada simples rejeita campos desconhecidos antes de gravar", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const body = { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID(), extra_field: "x" };
  await assert.rejects(() => service.create(actor, withVehicleType(actor, body)), (error: unknown) => error instanceof ImpoundError && error.statusCode === 400 && error.reason === "unknown_field");
  assert.equal((await service.list(actor, {})).total, 0);
});

test("rota web exige permissao e devolve resposta tecnica da preentrada", async () => {
  resetImpoundRuntimeForTests();
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/v1/impound-processes`;
    const tenant = randomUUID();
    const headers = (role: string) => ({ "content-type": "application/json", "x-tenant-id": tenant, "x-user-id": randomUUID(), "x-role": role });
    const body = { vehicle_type_id: memoryVehicleTypeId(tenant), entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID(), tenant_id: randomUUID() };
    const denied = await fetch(url, { method: "POST", headers: headers("viewer"), body: JSON.stringify(body) });
    assert.equal(denied.status, 403);
    const response = await fetch(url, { method: "POST", headers: headers("manager"), body: JSON.stringify(body) });
    assert.equal(response.status, 201);
    const json = await response.json() as { data: Record<string, unknown>; replayed: boolean; warnings: unknown[] };
    assert.equal(json.data.preentrySource, "RECEPTION_WEB");
    assert.equal(json.data.serviceOrderId, null);
    assert.equal(json.data.enteredAt, null);
    assert.equal(json.replayed, false);
    assert.deepEqual(json.warnings, []);
    assert.equal("tenant_id" in json.data, false);
    assert.equal("custodyHashHead" in json.data, false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

// A criação simples deve permanecer independente da cobrança de entrada.

test("preentrada recusa pátio fora do recorte mesmo quando a autoridade coincide", async () => {
  resetImpoundRuntimeForTests();
  const { ImpoundService, getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
  const profileId = randomUUID();
  const allowedYard = randomUUID();
  const otherYard = randomUUID();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const scopes = { async listByUserForTenant() { return [
    { scope_type: "YARD", yard_id: allowedYard },
    { scope_type: "AUTHORITY", jurisdiction_profile_id: profileId },
  ]; } };
  const svc = new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, scopes);
  const body = { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: profileId, origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: otherYard };
  await assert.rejects(() => svc.create(actor, withVehicleType(actor, body)), (error: unknown) => error instanceof ImpoundError && error.statusCode === 404 && error.reason === "not_found");
  assert.equal((await svc.list(actor, {})).total, 0);
});

test("campos de itens de cobrança são proibidos mesmo vazios", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const body = { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID() };
  for (const key of ["charge_items", "chargeItems", "amount", "currency"]) {
    await assert.rejects(() => service.create(actor, withVehicleType(actor, { ...body, [key]: [] })), (error: unknown) => error instanceof ImpoundError && error.statusCode === 422 && error.reason === "simple_preentry_money_forbidden", key);
  }
  assert.equal((await service.list(actor, {})).total, 0);
});

test("T-B09: preentrada sem OS pode seguir para recepcao", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read", "impound:transition"] };
  const process = await service.create(actor, withVehicleType(actor, { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID() }));
  const received = await service.transition(actor, process.id, { to: "RECEPTION" });
  assert.equal(received.status, "RECEPTION");
  assert.ok(received.enteredAt instanceof Date);
  assert.equal(received.serviceOrderId, undefined);
});

test("preentrada so nasce com proprietario, placa, modelo e cor, e diz tudo o que falta", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const full = { entry_mode: "simple_preentry", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_model: "Modelo", vehicle_color: "Preta", owner_name: "Pessoa Teste" };
  for (const field of ["owner_name", "vehicle_plate", "vehicle_model", "vehicle_color"]) {
    await assert.rejects(() => service.create(actor, withVehicleType(actor, { ...full, [field]: "  " })), (error: unknown) =>
      error instanceof ImpoundError && error.statusCode === 422 && error.reason === "creation_requirement_missing" && error.field === field, field);
  }
  await assert.rejects(() => service.create(actor, withVehicleType(actor, { ...full, owner_name: undefined, vehicle_color: undefined })), (error: unknown) =>
    error instanceof ImpoundError && JSON.stringify(error.details) === JSON.stringify({ missing: ["owner_name", "vehicle_color"] }));
  assert.equal((await service.list(actor, {})).total, 0);
});

test("vinculo de OS inexistente retorna not_found", async () => {
  resetImpoundRuntimeForTests();
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const tenant = randomUUID();
    const headers = { "content-type": "application/json", "x-tenant-id": tenant, "x-user-id": randomUUID(), "x-role": "manager" };
    const body = { vehicle_type_id: memoryVehicleTypeId(tenant), entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID() };
    const base = `http://127.0.0.1:${address.port}/api/v1/impound-processes`;
    const created = await fetch(base, { method: "POST", headers, body: JSON.stringify(body) });
    assert.equal(created.status, 201);
    const process = await created.json() as { data: { id: string } };
    assert.ok(process.data.id);
    assert.match(process.data.id, /^[0-9a-f-]{36}$/i);
    const result = await fetch(`${base}/${process.data.id}/service-order-link`, { method: "PUT", headers, body: JSON.stringify({ service_order_id: randomUUID() }) });
    assert.equal(result.status, 404);
    assert.match(result.headers.get("content-type") ?? "", /application\/json/);
    const payload = await result.json() as { error?: { reason?: string } };
    assert.equal(payload.error?.reason, "not_found");
    assert.equal("tenant_id" in (payload.error ?? {}), false);
    assert.equal("tenantId" in (payload.error ?? {}), false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

async function fixtureVinculo() {
  resetImpoundRuntimeForTests();
  const [{ getMemoryWorkOrderRepositoryForTests }, { getMemoryServiceCatalogRepositoryForTests }, { getMemoryJurisdictionRepositoryForTests }, { getMemoryImpoundRepositoryForTests, ImpoundService }] = await Promise.all([
    import("../src/modules/work-orders/work-order.service.js"), import("../src/modules/service-catalog/service-catalog.service.js"),
    import("../src/modules/jurisdiction/jurisdiction.service.js"), import("../src/modules/impound/impound.service.js"),
  ]);
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const actor: ImpoundActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:update", "impound:read"] };
  const profile = await getMemoryJurisdictionRepositoryForTests().createProfile({ tenantId, name: randomUUID(), scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60, auctionEdictBusinessDays: 15, dailyModel: "ROLLING_24H", dailyCap: "SIX_MONTHS", releaseRequirements: [] });
  const catalog = await getMemoryServiceCatalogRepositoryForTests().create({ tenantId, name: randomUUID(), requiresDestination: false, status: "active", custodyProfileId: profile.id });
  const orders = getMemoryWorkOrderRepositoryForTests();
  const repository = getMemoryImpoundRepositoryForTests();
  const order = (yard: string | null = yardId, status: "completed" | "open" = "completed", catalogId: string | undefined = catalog.id, tenant = tenantId) => orders.create({ tenantId: tenant, title: "Remoção", code: randomUUID(), priority: "medium", status, yardId: yard, serviceCatalogId: catalogId });
  const process = (yard: string | undefined = yardId) => repository.createProcess({ tenantId, profileId: profile.id, yardId: yard, vehicleUnidentified: true, originAuthority: "Autoridade", openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL" }, occurredAt: new Date(), actorId: actor.userId } });
  const scoped = (yards: string[]) => new ImpoundService(repository, undefined, { async listByUserForTenant() { return yards.map((id) => ({ scope_type: "YARD", yard_id: id })); } });
  return { actor, profile, catalog, tenantId, yardId, order, process, repository, scoped, service: new ImpoundService(repository) };
}

const isLinkError = (status: number, reason: string) => (error: unknown) => error instanceof ImpoundError && error.statusCode === status && error.reason === reason;

test("T-B07: rota vincula OS, repete sem evento novo e exige impound update", async () => {
  const f = await fixtureVinculo();
  const process = await f.process();
  const os = await f.order();
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/v1/impound-processes/${process.id}/service-order-link`;
    const headers = (role: string) => ({ "content-type": "application/json", "x-tenant-id": f.tenantId, "x-user-id": f.actor.userId, "x-role": role });
    const body = JSON.stringify({ service_order_id: os.id });
    assert.equal((await fetch(url, { method: "PUT", headers: headers("viewer"), body })).status, 403);
    const response = await fetch(url, { method: "PUT", headers: headers("manager"), body });
    assert.equal(response.status, 200);
    const first = await response.json() as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(first.data).sort(), ["linkedAt", "linkedBy", "processId", "serviceOrderId"]);
    assert.equal(first.data.processId, process.id);
    assert.equal(first.data.serviceOrderId, os.id);
    assert.equal(first.data.linkedBy, f.actor.userId);
    assert.equal(typeof first.data.linkedAt, "string");
    const after = await f.repository.findProcessById(f.tenantId, process.id);
    assert.equal(after?.serviceOrderId, os.id);
    assert.equal(after?.yardId, process.yardId);
    const events = await f.repository.listEvents(f.tenantId, process.id);
    assert.equal(events.length, 2);
    assert.deepEqual(events[1]?.payload, { kind: "service_order_linked", serviceOrderId: os.id });
    const repeat = await fetch(url, { method: "PUT", headers: headers("manager"), body });
    assert.equal(repeat.status, 200);
    assert.deepEqual(await repeat.json(), first);
    assert.equal((await f.repository.listEvents(f.tenantId, process.id)).length, 2);
    const injected = await fetch(url, { method: "PUT", headers: headers("manager"), body: JSON.stringify({ service_order_id: os.id, tenant_id: randomUUID() }) });
    assert.equal(injected.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-B08: vinculo diferente, OS ja usada e estado proibido retornam tres 409 sem gravar", async () => {
  const f = await fixtureVinculo();
  const [p1, p2, p3, os1, os2] = await Promise.all([f.process(), f.process(), f.process(), f.order(), f.order()]);
  await f.service.linkServiceOrder(f.actor, p1.id, { service_order_id: os1.id });
  await assert.rejects(() => f.service.linkServiceOrder(f.actor, p1.id, { service_order_id: os2.id }), isLinkError(409, "process_already_linked"));
  await assert.rejects(() => f.service.linkServiceOrder(f.actor, p2.id, { service_order_id: os1.id }), isLinkError(409, "service_order_already_linked"));
  await f.repository.applyTransition({ tenantId: f.tenantId, processId: p3.id, expectedFrom: "IN_REMOVAL", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "ACTIVE_CUSTODY" }, occurredAt: new Date() } });
  const before = (await f.repository.listEvents(f.tenantId, p3.id)).length;
  await assert.rejects(() => f.service.linkServiceOrder(f.actor, p3.id, { service_order_id: os2.id }), isLinkError(409, "process_state_disallows_service_order_link"));
  assert.equal((await f.repository.listEvents(f.tenantId, p1.id)).length, 2);
  assert.equal((await f.repository.listEvents(f.tenantId, p2.id)).length, 1);
  assert.equal((await f.repository.listEvents(f.tenantId, p3.id)).length, before);
  assert.equal((await f.repository.findProcessById(f.tenantId, p1.id))?.serviceOrderId, os1.id);
  assert.equal((await f.repository.findProcessById(f.tenantId, p2.id))?.serviceOrderId, undefined);
});

test("vinculo confere tenant e patios, incluindo nulos, antes dos conflitos", async () => {
  const f = await fixtureVinculo();
  const otherYard = randomUUID();
  const [p, os, outside, noYard, foreign] = await Promise.all([f.process(), f.order(), f.order(otherYard), f.order(null), f.order(f.yardId, "completed", f.catalog.id, randomUUID())]);
  const restricted = f.scoped([f.yardId]);
  await assert.rejects(() => restricted.linkServiceOrder(f.actor, p.id, { service_order_id: foreign.id }), isLinkError(404, "not_found"));
  await assert.rejects(() => restricted.linkServiceOrder(f.actor, p.id, { service_order_id: outside.id }), isLinkError(404, "not_found"));
  await assert.rejects(() => f.scoped([f.yardId, otherYard]).linkServiceOrder(f.actor, p.id, { service_order_id: outside.id }), isLinkError(409, "yard_mismatch"));
  await assert.rejects(() => restricted.linkServiceOrder(f.actor, p.id, { service_order_id: noYard.id }), isLinkError(404, "not_found"));
  const legacy = await f.repository.createProcess({ tenantId: f.tenantId, profileId: f.profile.id, vehicleUnidentified: true, originAuthority: "Autoridade", openingEvent: { type: "STATUS_CHANGE", payload: {}, occurredAt: new Date() } });
  await assert.rejects(() => restricted.linkServiceOrder(f.actor, legacy.id, { service_order_id: os.id }), isLinkError(404, "not_found"));
  assert.equal((await f.repository.listEvents(f.tenantId, p.id)).length, 1);
  const linked = await f.service.linkServiceOrder(f.actor, p.id, { service_order_id: noYard.id });
  assert.equal(linked.serviceOrderId, noYard.id);
});

test("vinculo exige OS concluida, remocao e perfil de custodia igual", async () => {
  const f = await fixtureVinculo();
  const p = await f.process();
  const open = await f.order(f.yardId, "open");
  const noCatalog = await f.order(f.yardId, "completed", "");
  const otherProfile = await f.repository.createProcess({ tenantId: f.tenantId, profileId: randomUUID(), yardId: f.yardId, vehicleUnidentified: true, originAuthority: "Autoridade", openingEvent: { type: "STATUS_CHANGE", payload: {}, occurredAt: new Date() } });
  const valid = await f.order();
  await assert.rejects(() => f.service.linkServiceOrder(f.actor, p.id, { service_order_id: open.id }), isLinkError(422, "work_order_not_completed"));
  await assert.rejects(() => f.service.linkServiceOrder(f.actor, p.id, { service_order_id: noCatalog.id }), isLinkError(422, "work_order_not_removal"));
  await assert.rejects(() => f.service.linkServiceOrder(f.actor, otherProfile.id, { service_order_id: valid.id }), isLinkError(422, "custody_profile_mismatch"));
  assert.equal((await f.repository.listEvents(f.tenantId, p.id)).length, 1);
});

test("corrida em memoria pela mesma OS grava em um unico processo", async () => {
  const f = await fixtureVinculo();
  const [p1, p2, os] = await Promise.all([f.process(), f.process(), f.order()]);
  const attempts = await Promise.allSettled([f.service.linkServiceOrder(f.actor, p1.id, { service_order_id: os.id }), f.service.linkServiceOrder(f.actor, p2.id, { service_order_id: os.id })]);
  assert.equal(attempts.filter((item) => item.status === "fulfilled").length, 1);
  const rejected = attempts.find((item) => item.status === "rejected");
  assert.ok(rejected && rejected.status === "rejected");
  assert.ok(isLinkError(409, "service_order_already_linked")(rejected.reason));
  const events = await Promise.all([f.repository.listEvents(f.tenantId, p1.id), f.repository.listEvents(f.tenantId, p2.id)]);
  assert.deepEqual(events.map((items) => items.length).sort(), [1, 2]);
});

test("preentrada exige placa com conteudo normalizado mesmo com chassi", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const full = { entry_mode: "simple_preentry", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_chassis: "9BWZZZ377VT004251", vehicle_model: "Modelo", vehicle_color: "Preta", owner_name: "Pessoa Teste" };
  for (const plate of ["", "  ", "---", ". / !"]) {
    await assert.rejects(() => service.create(actor, { ...full, vehicle_plate: plate }), (error: unknown) =>
      error instanceof ImpoundError && error.statusCode === 422 && error.reason === "creation_requirement_missing" && error.field === "vehicle_plate", plate);
  }
  await assert.rejects(() => service.create(actor, { ...full, vehicle_plate: "---", vehicle_unidentified: true, unidentified_reason: "Sem identificação" }), (error: unknown) =>
    error instanceof ImpoundError && error.statusCode === 422 && error.reason === "creation_requirement_missing" && error.field === "vehicle_plate");
  assert.equal((await service.list(actor, {})).total, 0);
});

test("abertura comum rejeita cada criterio ausente sem gravar", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const full = { profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Preta", owner_name: "Pessoa Teste", removal_document_number: "123", yard_id: randomUUID() };
  for (const field of ["owner_name", "vehicle_plate", "vehicle_model", "vehicle_color"]) {
    await assert.rejects(() => service.create(actor, { ...full, [field]: "" }), (error: unknown) => error instanceof ImpoundError && error.reason === "creation_requirement_missing", field);
  }
  assert.equal((await service.list(actor, {})).total, 0);
});

test("edicao recebida recusa apagar os quatro criterios", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read", "impound:transition"] };
  const body = { vehicle_type_id: memoryVehicleTypeId(actor.tenantId), entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID() };
  const process = await service.create(actor, body);
  await service.transition(actor, process.id, { to: "RECEPTION" });
  for (const field of ["owner_name", "vehicle_plate", "vehicle_model", "vehicle_color", "ownerName", "vehiclePlate", "vehicleModel", "vehicleColor"]) {
    await assert.rejects(() => service.update(actor, process.id, { [field]: null }), (error: unknown) => error instanceof ImpoundError && error.reason === "creation_requirement_missing", field);
  }
  for (const field of ["vehicle_plate", "vehiclePlate"]) {
    const result = await service.update(actor, process.id, { [field]: "---" }).then(
      (updated) => ({ storedPlate: updated.vehiclePlate ?? null }),
      (error: unknown) => {
        if (!(error instanceof ImpoundError)) throw error;
        return { status: error.statusCode, reason: error.reason, field: error.field };
      },
    );
    assert.deepEqual(result, { status: 422, reason: "creation_requirement_missing", field: "vehicle_plate" }, field);
  }
  assert.equal((await service.get(actor, process.id)).vehiclePlate, "ABC1D23");
});

test("preentrada rejeita invisiveis, registra motivo e aceita reenvio idempotente", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const body = { vehicle_type_id: memoryVehicleTypeId(actor.tenantId), entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID(), client_action_id: randomUUID(), declared_entered_at: new Date().toISOString(), entry_date_reason: "Justificativa" };
  await assert.rejects(() => service.create(actor, { ...body, owner_name: "\u200b" }), (error: unknown) => error instanceof ImpoundError && error.reason === "creation_requirement_missing");
  const first = await service.openOrReplay(actor, body);
  const second = await service.openOrReplay(actor, body);
  assert.equal(second.replayed, true);
  assert.equal(second.process.id, first.process.id);
  assert.equal((await service.list(actor, {})).total, 1);
  const event = (await service.listEvents(actor, first.process.id))[0];
  assert.equal((event?.payload as { entryDate?: { reason?: string } }).entryDate?.reason, "Justificativa");
});
test("T-B-OPTIONS: lista somente OS vinculaveis antes de aplicar busca e limite", async () => {
  const f = await fixtureVinculo();
  const [process, usedProcess, valid, used, open, outside] = await Promise.all([f.process(), f.process(), f.order(), f.order(), f.order(f.yardId, "open"), f.order(randomUUID())]);
  await f.service.linkServiceOrder(f.actor, usedProcess.id, { service_order_id: used.id });
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}/api/v1/impound-processes`;
    const headers = { "x-tenant-id": f.tenantId, "x-user-id": f.actor.userId, "x-role": "manager", "content-type": "application/json" };
    const get = (id: string, query = "") => fetch(`${base}/${id}/service-order-link/options${query}`, { headers });
    const response = await get(process.id, `?search=${encodeURIComponent(valid.code)}&limit=1`);
    assert.equal(response.status, 200);
    const result = await response.json() as { data: Array<Record<string, unknown>> };
    assert.equal(result.data.length, 1);
    assert.deepEqual(Object.keys(result.data[0]!).sort(), ["code", "completedAt", "id", "vehicleLabel"]);
    assert.equal(result.data[0]!.id, valid.id); assert.equal(result.data[0]!.code, valid.code);
    const all = await (await get(process.id)).json() as { data: Array<{ id: string }> };
    assert.deepEqual(all.data.map((item) => item.id), [valid.id]);
    assert.ok(!all.data.some((item) => [used.id, open.id, outside.id].includes(item.id)));
    assert.equal((await get(randomUUID())).status, 404);
    const linked = await fetch(`${base}/${process.id}/service-order-link`, { method: "PUT", headers, body: JSON.stringify({ service_order_id: valid.id }) });
    assert.equal(linked.status, 200);
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});
test("T-B-OPTIONS-PAGINA: a busca pagina e alcanca a OS elegivel atras de centenas de outras", async () => {
  const f = await fixtureVinculo();
  const process = await f.process();
  const { getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
  const eligible = [await f.order(), await f.order(),
    await getMemoryWorkOrderRepositoryForTests().create({ tenantId: f.tenantId, title: "Remoção", code: randomUUID(), priority: "medium", status: "completed", yardId: f.yardId, serviceCatalogId: f.catalog.id, serviceDetails: { plate: "QWE-4R56" } })];
  const plated = eligible[2]!;
  // As três elegíveis ficam mais antigas que 520 concluídas de outro pátio, que nenhuma página pode mostrar.
  await new Promise((resolve) => setTimeout(resolve, 15));
  const otherYard = randomUUID();
  for (let index = 0; index < 520; index += 1) await f.order(otherYard);
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const get = async (query: string, role = "manager") => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/impound-processes/${process.id}/service-order-link/options${query}`,
        { headers: { "x-tenant-id": f.tenantId, "x-user-id": f.actor.userId, "x-role": role } });
      return { status: response.status, body: await response.json() as { data: Array<{ id: string; vehicleLabel: string | null }>; pagination: unknown; error?: { reason?: string } } };
    };
    const seen: string[] = [];
    for (const offset of [0, 1, 2]) {
      const page = await get(`?limit=1&offset=${offset}`);
      assert.equal(page.status, 200);
      assert.deepEqual(page.body.pagination, { limit: 1, offset, total: 3 });
      assert.equal(page.body.data.length, 1);
      seen.push(page.body.data[0]!.id);
    }
    assert.deepEqual([...seen].sort(), eligible.map((order) => order.id).sort());
    const past = await get("?limit=1&offset=3");
    assert.deepEqual([past.body.data, past.body.pagination], [[], { limit: 1, offset: 3, total: 3 }]);
    // Sem paginação pedida, a primeira página de 50 traz todas, e o total acompanha a busca, não a organização.
    assert.deepEqual((await get("")).body.pagination, { limit: 50, offset: 0, total: 3 });
    const byCode = await get(`?search=${encodeURIComponent(eligible[0]!.code)}`);
    assert.deepEqual([byCode.body.data.map((item) => item.id), byCode.body.pagination], [[eligible[0]!.id], { limit: 50, offset: 0, total: 1 }]);
    for (const typed of ["QWE4R56", "qwe-4r56", "QWE 4R"]) {
      const byPlate = await get(`?search=${encodeURIComponent(typed)}`);
      assert.deepEqual(byPlate.body.data.map((item) => item.id), [plated.id], typed);
    }
    // Termo só com pontuação não vira busca vazia que devolve tudo.
    assert.deepEqual((await get(`?search=${encodeURIComponent("//")}`)).body.data, []);
    for (const [query, reason] of [["?offset=-1", "invalid_offset"], ["?offset=x", "invalid_offset"], ["?limit=51", "invalid_limit"], ["?limit=0", "invalid_limit"]] as const) {
      const refused = await get(query);
      assert.deepEqual([refused.status, refused.body.error?.reason], [400, reason], query);
    }
    for (const role of ["viewer", "auditor", "field_technician"]) assert.equal((await get("", role)).status, 403, role);
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});
