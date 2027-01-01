import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { deriveBusinessDate } from "../src/config/business-time.js";
import { resetBranchRuntimeForTests } from "../src/modules/branches/branch.service.js";
import { toImpoundProcessDto, toImpoundProcessListDto } from "../src/modules/impound/impound.dto.js";
import {
  ENTRY_DATE_MINUTE_MS,
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  isAfterCurrentMinute,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import {
  getMemoryVehicleTypeRepositoryForTests,
  resetVehicleTypeRuntimeForTests,
} from "../src/modules/vehicle-types/vehicle-types.service.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

// B-LEG-M12-12C (fatia 1) — data de entrada declarada na criação do processo e categoria do veículo derivada do tipo.
// Dados sintéticos (nenhum dado real do sistema velho).

const DAY_MS = 86_400_000;

function actor(tenantId = randomUUID()): ImpoundActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:update", "impound:transition", "charging:read", "charging:create"],
  };
}

function minimumEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    profile_id: randomUUID(),
    origin_authority: "Autoridade Municipal",
    vehicle_plate: "ABC1D23",
    vehicle_brand: "Fabricante",
    owner_name: "Proprietario de teste",
    vehicle_model: "Modelo",
    vehicle_color: "Cor",
    removal_document_number: "REM-0001",
    yard_id: randomUUID(),
    ...overrides,
  };
}

function freshService() {
  resetImpoundRuntimeForTests();
  resetBranchRuntimeForTests();
  resetVehicleTypeRuntimeForTests();
  return createMemoryImpoundService();
}

// O minuto corrente, truncado: é sempre "do dia" e nunca futuro.
function currentMinute(): Date {
  return new Date(Math.floor(Date.now() / ENTRY_DATE_MINUTE_MS) * ENTRY_DATE_MINUTE_MS);
}

const isError = (status: number, reason: string, field?: string) => (error: unknown) =>
  error instanceof ImpoundError &&
  error.statusCode === status &&
  error.reason === reason &&
  (field === undefined || error.field === field);

async function seedVehicleType(tenantId: string, category: "MOTORCYCLE" | "CAR" | "TRUCK"): Promise<string> {
  const created = await getMemoryVehicleTypeRepositoryForTests().create({ tenantId, name: `Tipo ${randomUUID().slice(0, 6)}`, category });
  return created.id;
}

test("T-U1: entrada declarada do dia ⇒ declaredEnteredAt igual ao informado, enteredAt vazio e status IN_REMOVAL", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date() });
  const service = freshService();
  const a = actor();
  const declared = currentMinute();
  const created = await service.create(a, withVehicleType(a, minimumEntry({ entered_at: declared.toISOString() })));
  assert.equal(created.declaredEnteredAt?.toISOString(), declared.toISOString());
  assert.equal(created.enteredAt, undefined);
  assert.equal(created.status, "IN_REMOVAL");
});

test("T-U2: sem entered_at ⇒ declaredEnteredAt vazio (comportamento de hoje)", async () => {
  const service = freshService();
  const a = actor();
  const created = await service.create(a, withVehicleType(a, minimumEntry()));
  assert.equal(created.declaredEnteredAt, undefined);
  assert.equal(created.enteredAt, undefined);
});

test("T-U3: entered_at uma hora à frente ⇒ 422 entry_date_in_future no campo enteredAt, e nada é gravado", async () => {
  const service = freshService();
  const a = actor();
  const future = new Date(Date.now() + 60 * 60_000).toISOString();
  await assert.rejects(() => service.create(a, withVehicleType(a, minimumEntry({ entered_at: future }))), isError(422, "entry_date_in_future", "enteredAt"));
  assert.equal((await service.list(a, {})).total, 0);
});

test("T-U4: entered_at de ontem sem autorização diária ⇒ 403 late_entry_grant_required", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date() });
  const service = freshService();
  const a = actor();
  const yesterday = new Date(currentMinute().getTime() - DAY_MS).toISOString();
  await assert.rejects(
    () => service.create(a, withVehicleType(a, minimumEntry({ entered_at: yesterday, entry_date_reason: "Chegada registrada com atraso" }))),
    (error: unknown) =>
      error instanceof ImpoundError &&
      error.statusCode === 403 &&
      error.code === "IMPOUND_LATE_ENTRY_FORBIDDEN" &&
      error.reason === "late_entry_grant_required" &&
      error.field === "enteredAt",
  );
  // Sem motivo, a recusa vem antes da autorização: o campo do motivo.
  await assert.rejects(() => service.create(a, withVehicleType(a, minimumEntry({ entered_at: yesterday }))), isError(400, "required_field", "entryDateReason"));
  assert.equal((await service.list(a, {})).total, 0);
});

test("T-U5: entered_at de ontem com autorização do dia e motivo ⇒ criado, e o evento de abertura carrega entryDate", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date() });
  const service = freshService();
  const a = actor();
  const repository = getMemoryImpoundRepositoryForTests();
  const grant = await repository.createLateEntryGrant({
    tenantId: a.tenantId,
    requesterUserId: a.userId,
    approverUserId: randomUUID(),
    scope: "impound_entry",
    reason: "Autorização do supervisor",
    validOn: deriveBusinessDate(new Date()),
  });
  const yesterday = new Date(currentMinute().getTime() - DAY_MS);
  const created = await service.create(a, withVehicleType(a, minimumEntry({ entered_at: yesterday.toISOString(), entry_date_reason: "Chegada registrada com atraso" })));
  assert.equal(created.declaredEnteredAt?.toISOString(), yesterday.toISOString());
  const [opening] = await repository.listEvents(a.tenantId, created.id);
  assert.equal(opening?.seq, 1);
  assert.deepEqual((opening?.payload as Record<string, unknown>).entryDate, {
    declaredAt: yesterday.toISOString(),
    reason: "Chegada registrada com atraso",
    lateEntryGrantId: grant.id,
  });
});

test("T-U6: entered_at ilegível ⇒ 400 invalid_date no campo enteredAt", async () => {
  const service = freshService();
  const a = actor();
  await assert.rejects(() => service.create(a, withVehicleType(a, minimumEntry({ entered_at: "não é data" }))), isError(400, "invalid_date", "enteredAt"));
  assert.equal((await service.list(a, {})).total, 0);
});

test("T-U7: granularidade por minuto — o minuto corrente é aceito, o seguinte é recusado", async () => {
  const now = new Date("2026-12-05T13:40:30.000Z");
  assert.equal(isAfterCurrentMinute(new Date("2026-12-05T13:40:00.000Z"), now), false, "início do minuto corrente");
  assert.equal(isAfterCurrentMinute(new Date("2026-12-05T13:40:59.000Z"), now), false, "59 s dentro do minuto corrente");
  assert.equal(isAfterCurrentMinute(new Date("2026-12-05T13:41:00.000Z"), now), true, "minuto seguinte");
  assert.equal(isAfterCurrentMinute(new Date("2026-12-05T13:39:59.000Z"), now), false, "minuto anterior");

  const service = freshService();
  const a = actor();
  const minute = currentMinute();
  const created = await service.create(a, withVehicleType(a, minimumEntry({ entered_at: minute.toISOString() })));
  assert.equal(created.declaredEnteredAt?.toISOString(), minute.toISOString(), "o minuto corrente é aceito pelo serviço");
  const nextMinute = new Date(minute.getTime() + ENTRY_DATE_MINUTE_MS + 1_000).toISOString();
  await assert.rejects(() => service.create(a, withVehicleType(a, minimumEntry({ entered_at: nextMinute }))), isError(422, "entry_date_in_future", "enteredAt"));
});

test("T-U8: IN_REMOVAL→RECEPTION usa a data declarada; sem declaração, o horário do evento", async (t) => {
  // À meia-noite civil, o início do minuto ainda pertence ao mesmo dia.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T03:00:30.000Z") });
  const service = freshService();
  const a = actor();
  const declared = currentMinute();
  const comDeclaracao = await service.create(a, withVehicleType(a, minimumEntry({ entered_at: declared.toISOString() })));
  const recebido = await service.transition(a, comDeclaracao.id, { to: "RECEPTION" });
  assert.equal(recebido.enteredAt?.toISOString(), declared.toISOString());

  const semDeclaracao = await service.create(a, withVehicleType(a, minimumEntry({ vehicle_plate: "XYZ9K87" })));
  const horarioDaRecepcao = new Date("2026-12-05T03:01:15.000Z");
  t.mock.timers.setTime(horarioDaRecepcao.getTime());
  const recebido2 = await service.transition(a, semDeclaracao.id, { to: "RECEPTION" });
  assert.equal(recebido2.enteredAt?.toISOString(), horarioDaRecepcao.toISOString(), "sem declaração, a entrada é o horário do evento de recepção");
  const events = await getMemoryImpoundRepositoryForTests().listEvents(a.tenantId, semDeclaracao.id);
  assert.equal(recebido2.enteredAt.toISOString(), events.at(-1)?.occurredAt.toISOString());
});

test("T-U9: sem entered_at o payload do evento de abertura NÃO tem a chave entryDate (hash de hoje preservado)", async () => {
  const service = freshService();
  const a = actor();
  const created = await service.create(a, withVehicleType(a, minimumEntry()));
  const [opening] = await getMemoryImpoundRepositoryForTests().listEvents(a.tenantId, created.id);
  assert.deepEqual(opening?.payload, { from: null, to: "IN_REMOVAL", reason: "process_opened" });
  assert.equal(Object.hasOwn(opening?.payload as object, "entryDate"), false);
});

test("T-U31: vehicle_type_id de categoria TRUCK sem vehicle_category ⇒ o processo grava TRUCK", async () => {
  const service = freshService();
  const a = actor();
  const truck = await seedVehicleType(a.tenantId, "TRUCK");
  const created = await service.create(a, withVehicleType(a, minimumEntry({ vehicle_type_id: truck })));
  assert.equal(created.vehicleCategory, "TRUCK");
  assert.equal(created.vehicleTypeId, truck);
});

test("T-U32: vehicle_category explícito vence a categoria do tipo", async () => {
  const service = freshService();
  const a = actor();
  const truck = await seedVehicleType(a.tenantId, "TRUCK");
  const created = await service.create(a, withVehicleType(a, minimumEntry({ vehicle_type_id: truck, vehicle_category: "MOTORCYCLE" })));
  assert.equal(created.vehicleCategory, "MOTORCYCLE");
});

test("T-U33: vehicle_type_id inexistente (ou de outra organização) ⇒ 404 not_found e nada gravado", async () => {
  const service = freshService();
  const a = actor();
  const b = actor();
  const alheio = await seedVehicleType(b.tenantId, "CAR");
  await assert.rejects(() => service.create(a, withVehicleType(a, minimumEntry({ vehicle_type_id: randomUUID() }))), isError(404, "not_found"));
  await assert.rejects(() => service.create(a, withVehicleType(a, minimumEntry({ vehicle_type_id: alheio }))), isError(404, "not_found"));
  assert.equal((await service.list(a, {})).total, 0);
});

test("T-U34: DTO de detalhe e de lista expõem declaredEnteredAt (ISO ou null)", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date() });
  const service = freshService();
  const a = actor();
  const declared = currentMinute();
  const com = await service.create(a, withVehicleType(a, minimumEntry({ entered_at: declared.toISOString() })));
  const sem = await service.create(a, withVehicleType(a, minimumEntry({ vehicle_plate: "XYZ9K87" })));
  assert.equal(toImpoundProcessDto(com).declaredEnteredAt, declared.toISOString());
  assert.equal(toImpoundProcessDto(sem).declaredEnteredAt, null);
  const lista = toImpoundProcessListDto(await service.list(a, {}));
  const porId = new Map(lista.items.map((item) => [item.id, item.declaredEnteredAt]));
  assert.equal(porId.get(com.id), declared.toISOString());
  assert.equal(porId.get(sem.id), null);
});

async function withApp<T>(run: (base: string) => Promise<T>): Promise<T> {
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    return await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

const FORBIDDEN_KEYS = /"(tenant_?id|token|path|bucket|storage_?key|base64)"/i;

test("T-U35: create, detalhe, lista, eventos e prévia não expõem tenant_id/token/path/bucket/base64; dinheiro é string", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date() });
  freshService();
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const headers = { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": "manager" };
    const profileId = randomUUID();
    const yardId = randomUUID();
    const criado = await fetch(`${base}/impound-processes`, {
      method: "POST",
      headers,
      body: JSON.stringify(withVehicleType({ tenantId }, minimumEntry({ profile_id: profileId, yard_id: yardId, entered_at: currentMinute().toISOString() }))),
    });
    assert.equal(criado.status, 201);
    const criadoTexto = await criado.text();
    const id = (JSON.parse(criadoTexto) as { data: { id: string } }).data.id;
    const detalhe = await (await fetch(`${base}/impound-processes/${id}`, { headers })).text();
    const lista = await (await fetch(`${base}/impound-processes`, { headers })).text();
    const eventos = await (await fetch(`${base}/impound-processes/${id}/events`, { headers })).text();
    const previa = await fetch(`${base}/impound-processes/entry-charge-preview?profile_id=${profileId}&yard_id=${yardId}`, { headers });
    assert.equal(previa.status, 200);
    const previaTexto = await previa.text();
    for (const [nome, corpo] of [["create", criadoTexto], ["detalhe", detalhe], ["lista", lista], ["eventos", eventos], ["prévia", previaTexto]] as const) {
      assert.doesNotMatch(corpo, FORBIDDEN_KEYS, `${nome}: chave proibida`);
      assert.equal(corpo.includes(tenantId), false, `${nome}: o id da organização não aparece`);
    }
    const previaJson = JSON.parse(previaTexto) as { data: { items: { unitAmount: unknown }[]; daily: { unitAmount: unknown } | null } };
    for (const item of previaJson.data.items) assert.equal(typeof item.unitAmount, "string");
    if (previaJson.data.daily) assert.equal(typeof previaJson.data.daily.unitAmount, "string");
  });
});

test("T-U36: GET /impound-processes/entry-charge-preview responde a prévia, não o detalhe", async () => {
  freshService();
  await withApp(async (base) => {
    const headers = { "x-tenant-id": randomUUID(), "x-user-id": randomUUID(), "x-role": "manager" };
    const response = await fetch(`${base}/impound-processes/entry-charge-preview?profile_id=${randomUUID()}&yard_id=${randomUUID()}`, { headers });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { data: Record<string, unknown> };
    assert.ok(Array.isArray(body.data.items), "a prévia tem items");
    assert.ok("daily" in body.data && "warnings" in body.data && "entryDate" in body.data);
    assert.equal("status" in body.data, false, "não é o detalhe de um processo");
  });
});

test("T-U37: a prévia exige charging:read — ator só com impound:read ⇒ 403", async () => {
  freshService();
  await withApp(async (base) => {
    const headers = { "x-tenant-id": randomUUID(), "x-user-id": randomUUID(), "x-role": "manager", "x-permissions": "impound:read" };
    const url = `${base}/impound-processes/entry-charge-preview?profile_id=${randomUUID()}&yard_id=${randomUUID()}`;
    const negado = await fetch(url, { headers });
    assert.equal(negado.status, 403);
    const permitido = await fetch(url, { headers: { ...headers, "x-permissions": "impound:read,charging:read" } });
    assert.equal(permitido.status, 200, "controle: com charging:read a mesma chamada responde");
  });
});
