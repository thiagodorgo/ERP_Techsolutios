import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryImpoundService, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";

test("preentrada simples rejeita campo financeiro mesmo com valor zero e nao grava", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const body = { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID(), amount: 0 };
  await assert.rejects(() => service.create(actor, body), (error: unknown) => error instanceof ImpoundError && error.statusCode === 422 && error.reason === "simple_preentry_money_forbidden");
  assert.equal((await service.list(actor, {})).total, 0);
});

test("recepcao cria preentrada simples sem OS em IN_REMOVAL e evento tecnico", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const process = await service.create(actor, { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID(), tenant_id: randomUUID() });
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
  await assert.rejects(() => service.create(actor, body), (error: unknown) => error instanceof ImpoundError && error.statusCode === 400 && error.reason === "unknown_field");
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
    const body = { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID(), tenant_id: randomUUID() };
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
  await assert.rejects(() => svc.create(actor, body), (error: unknown) => error instanceof ImpoundError && error.statusCode === 404 && error.reason === "not_found");
  assert.equal((await svc.list(actor, {})).total, 0);
});

test("campos de itens de cobrança são proibidos mesmo vazios", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const body = { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID() };
  for (const key of ["charge_items", "chargeItems", "amount", "currency"]) {
    await assert.rejects(() => service.create(actor, { ...body, [key]: [] }), (error: unknown) => error instanceof ImpoundError && error.statusCode === 422 && error.reason === "simple_preentry_money_forbidden", key);
  }
  assert.equal((await service.list(actor, {})).total, 0);
});

test("T-B09: preentrada sem OS pode seguir para recepcao", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read", "impound:transition"] };
  const process = await service.create(actor, { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID() });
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
    await assert.rejects(() => service.create(actor, { ...full, [field]: "  " }), (error: unknown) =>
      error instanceof ImpoundError && error.statusCode === 422 && error.reason === "creation_requirement_missing" && error.field === field, field);
  }
  await assert.rejects(() => service.create(actor, { ...full, owner_name: undefined, vehicle_color: undefined }), (error: unknown) =>
    error instanceof ImpoundError && JSON.stringify(error.details) === JSON.stringify({ missing: ["owner_name", "vehicle_color"] }));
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
  const body = { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID() };
  const process = await service.create(actor, body);
  await service.transition(actor, process.id, { to: "RECEPTION" });
  for (const field of ["owner_name", "vehicle_plate", "vehicle_model", "vehicle_color", "ownerName", "vehiclePlate", "vehicleModel", "vehicleColor"]) {
    await assert.rejects(() => service.update(actor, process.id, { [field]: null }), (error: unknown) => error instanceof ImpoundError && error.reason === "creation_requirement_missing", field);
  }
});

test("preentrada rejeita invisiveis, registra motivo e aceita reenvio idempotente", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const body = { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID(), client_action_id: randomUUID(), declared_entered_at: new Date().toISOString(), entry_date_reason: "Justificativa" };
  await assert.rejects(() => service.create(actor, { ...body, owner_name: "\u200b" }), (error: unknown) => error instanceof ImpoundError && error.reason === "creation_requirement_missing");
  const first = await service.openOrReplay(actor, body);
  const second = await service.openOrReplay(actor, body);
  assert.equal(second.replayed, true);
  assert.equal(second.process.id, first.process.id);
  assert.equal((await service.list(actor, {})).total, 1);
  const event = (await service.listEvents(actor, first.process.id))[0];
  assert.equal((event?.payload as { entryDate?: { reason?: string } }).entryDate?.reason, "Justificativa");
});
