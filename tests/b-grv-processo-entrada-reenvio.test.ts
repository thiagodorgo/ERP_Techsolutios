import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { getMemoryBranchRepositoryForTests, resetBranchRuntimeForTests } from "../src/modules/branches/branch.service.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { resolvePermissionsForRoles } from "../src/modules/core-saas/permissions/catalog.js";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { OPEN_REQUEST_FIELDS } from "../src/modules/impound/impound.open-request.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryServiceCatalogRepositoryForTests, resetServiceCatalogRuntimeForTests } from "../src/modules/service-catalog/service-catalog.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { resetVehicleTypeRuntimeForTests } from "../src/modules/vehicle-types/vehicle-types.service.js";
import { memoryVehicleTypeId } from "./helpers/tipo-de-veiculo.js";

// B-GRV-PROCESSO-ENTRADA-REENVIO (F1) — a repetição da abertura em memória, pela rota HTTP e com a página de verdade em
// X-Screen-Path. A corrida e o recorte de verdade estão na suíte com PostgreSQL. Dados sintéticos; preços fictícios.

type Json = Record<string, any>;
type Ctx = { readonly tenantId: string; readonly userId: string; readonly profileId: string; readonly yardId: string; readonly otherYardId: string; readonly item: Json };

let server: Server;
let base = "";
let scopes: readonly PersistedUserAccessScope[] = [];
const service = () => new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, { listByUserForTenant: async () => scopes });

before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createImpoundRouter(async () => service()));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function scenario(): Promise<Ctx> {
  for (const reset of [
    resetImpoundRuntimeForTests, resetBranchRuntimeForTests, resetVehicleTypeRuntimeForTests, resetChargeRuntimeForTests,
    resetPriceTableRuntimeForTests, resetTariffRuntimeForTests, resetServiceCatalogRuntimeForTests,
  ]) reset();
  const tenantId = randomUUID();
  const [profileId, yardId, otherYardId] = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of [yardId, otherYardId]) getMemoryBranchRepositoryForTests().registerYardForTests(tenantId, id);
  const catalog = await getMemoryServiceCatalogRepositoryForTests().create({ tenantId, name: "Remoção", requiresDestination: false, status: "active" });
  getMemoryImpoundRepositoryForTests().linkRemovalCatalogForTests(tenantId, profileId, catalog.id);
  getMemoryImpoundRepositoryForTests().setEntryPricingProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT" });
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
  const tariff = await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId: catalog.id, name: "Remoção", unitPrice: 180, currency: "BRL", origin: "test", status: "active", billingMode: "AMOUNT",
  });
  scopes = [{ scope_type: "ORGANIZATION" }];
  return { tenantId, userId: randomUUID(), profileId, yardId, otherYardId, item: { kind: "REMOVAL", tariff_id: tariff.id, service_catalog_id: catalog.id, quantity: "1" } };
}

async function open(ctx: Ctx, body: Json, userId = ctx.userId): Promise<{ status: number; body: Json; text: string }> {
  const response = await fetch(`${base}/impound-processes`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tenant-id": ctx.tenantId, "x-user-id": userId, "x-role": "manager", "x-screen-path": "/patios/processos" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Json, text };
}

/** Pedido com TODOS os campos preenchidos, menos os vínculos opcionais. */
const entry = (ctx: Ctx, overrides: Json = {}): Json => ({
  client_action_id: randomUUID(), profile_id: ctx.profileId, yard_id: ctx.yardId, vehicle_type_id: memoryVehicleTypeId(ctx.tenantId), vehicle_unidentified: false, unidentified_reason: "Sem motivo", vehicle_plate: "ABC1D23",
  vehicle_chassis: "9BWZZZ377VT004251", vehicle_renavam: "00123456789", vehicle_brand: "Fabricante", vehicle_model: "Modelo", vehicle_color: "Cor", vehicle_year: 2020,
  vehicle_category: "CAR", removal_document_number: "REM-0001", seal_number: "LACRE-1", engine_number: "MOTOR-1", removal_called_time: "08:00", removal_arrival_time: "09:00",
  removal_distance_km: "10.5", removal_origin_city: "Origem", removal_destination_city: "Destino", driver_name: "Motorista", owner_name: "Proprietário", owner_postal_code: "01001000",
  owner_street: "Rua Exemplo", owner_number: "1", owner_complement: "Fundos", owner_neighborhood: "Centro", owner_city: "Cidade", owner_state: "SP", owner_ibge: "3550308",
  origin_authority: "Autoridade Municipal", origin_agent_name: "Agente", authority_case_number: "AUTO-1", incident_report_number: "BO-1", legal_basis: "CTB art. 271",
  entered_at: new Date(Date.now() - 1000).toISOString(), entry_date_reason: "Conferido", charge_items: [ctx.item], ...overrides,
});
const SPECIAL: Json = {
  vehicle_unidentified: true, vehicle_year: 2021, vehicle_category: "MOTORCYCLE", removal_called_time: "08:01", removal_arrival_time: "09:01", removal_distance_km: "10.6",
  owner_postal_code: "01001001", owner_state: "RJ", owner_ibge: "3304557", entered_at: "2026-01-02T10:00:00.000Z", charge_items: [],
};

async function recorded(ctx: Ctx): Promise<{ processes: number; charges: string[]; events: number[] }> {
  const repository = getMemoryImpoundRepositoryForTests();
  const reader: ImpoundActorContext = { tenantId: ctx.tenantId, userId: ctx.userId, roles: ["manager"], permissions: ["impound:read"] };
  const list = await new ImpoundService(repository).list(reader, {});
  const charges: string[] = [];
  const events: number[] = [];
  for (const process of list.items) {
    for (const charge of await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.tenantId, processId: process.id })) charges.push(charge.totalAmount);
    for (const event of await repository.listEvents(ctx.tenantId, process.id)) events.push(event.seq);
  }
  return { processes: list.total, charges, events };
}
const ONCE = { processes: 1, charges: ["180.00"], events: [1, 2] };

test("T-01 reenvio da entrada devolve o processo aberto, em sequência e ao mesmo tempo", async () => {
  const ctx = await scenario();
  const body = entry(ctx);
  const first = await open(ctx, body);
  const again = await open(ctx, body);
  assert.deepEqual(await recorded(ctx), ONCE);
  assert.deepEqual([first.status, again.status, again.body.data?.id, again.body.replayed], [201, 200, first.body.data?.id, true], `${first.text} ${again.text}`);
  const other = await scenario();
  const racing = entry(other);
  const replies = await Promise.all(Array.from({ length: 5 }, () => open(other, racing)));
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 200, 200, 200, 201]);
  assert.deepEqual(await recorded(other), ONCE);
});

test("T-01f cinco envios que chegam juntos à gravação abrem um processo: a chave é conferida e gravada no mesmo passo", async () => {
  // Pela rota, quem chega junto depende da máquina. Aqui a gravação só começa quando os cinco já consultaram a chave e não a acharam.
  const ctx = await scenario();
  const body = entry(ctx);
  const actor: ImpoundActorContext = { tenantId: ctx.tenantId, userId: ctx.userId, roles: ["manager"], permissions: ["impound:create", "charging:read", "charging:create"] };
  const repository = getMemoryImpoundRepositoryForTests();
  let release!: () => void;
  const allArrived = new Promise<void>((resolve) => { release = resolve; });
  let arrived = 0;
  const together = Object.assign(Object.create(repository) as typeof repository, {
    createProcess: async (input: Parameters<typeof repository.createProcess>[0]) => {
      arrived += 1;
      if (arrived === 5) release();
      await allArrived;
      return repository.createProcess(input);
    },
  });
  const racing = new ImpoundService(together, undefined, { listByUserForTenant: async () => scopes });
  const opened = await Promise.all(Array.from({ length: 5 }, () => racing.openOrReplay(actor, body)));
  assert.equal(arrived, 5, "os cinco chegaram à gravação");
  assert.deepEqual(await recorded(ctx), ONCE);
  assert.deepEqual(opened.map((reply) => reply.replayed).sort(), [false, true, true, true, true]);
  assert.equal(new Set(opened.map((reply) => reply.process.id)).size, 1);
});

test("T-01d o mesmo pedido escrito de outro jeito (espaço, maiúscula, camelCase, vazio contra ausente) é o mesmo envio", async () => {
  const ctx = await scenario();
  const body = entry(ctx, { service_order_id: undefined });
  const first = await open(ctx, body);
  assert.equal(first.status, 201, first.text);
  const { vehicle_brand, client_action_id, vehicle_unidentified: _omitted, ...rest } = body;
  const rewritten = {
    ...rest, clientActionId: String(client_action_id).toUpperCase(), vehicleBrand: ` ${vehicle_brand} `, vehicle_plate: "abc-1d23", owner_state: "sp", owner_postal_code: "01001-000",
    service_order_id: null, removal_distance_km: "10,5", charge_items: [{ ...ctx.item, quantity: "1.00" }],
  };
  const again = await open(ctx, rewritten);
  assert.deepEqual([again.status, again.body.data?.id], [200, first.body.data.id], again.text);
});

test("T-01g abertura gravada antes dos campos novos reconhece o próprio reenvio; com campo novo preenchido, é outro pedido", async () => {
  const ctx = await scenario();
  const body = entry(ctx, { service_order_id: undefined });
  const first = await open(ctx, body);
  assert.equal(first.status, 201, first.text);
  // O resumo que a versão anterior gravou: a lista fechada dela, escrita aqui valor a valor, com `null` no que faltava.
  const old = [
    ["vehicle_unidentified", false], ["vehicle_plate", "ABC1D23"], ["vehicle_chassis", "9BWZZZ377VT004251"], ["vehicle_renavam", "00123456789"], ["unidentified_reason", "Sem motivo"],
    ["vehicle_brand", "Fabricante"], ["vehicle_model", "Modelo"], ["vehicle_color", "Cor"], ["vehicle_year", 2020], ["vehicle_category", "CAR"], ["vehicle_type_id", body.vehicle_type_id],
    ["profile_id", ctx.profileId], ["yard_id", ctx.yardId], ["branch_id", null], ["uop_id", null], ["removal_document_number", "REM-0001"], ["seal_number", "LACRE-1"], ["engine_number", "MOTOR-1"],
    ["removal_called_time", "08:00"], ["removal_arrival_time", "09:00"], ["removal_distance_km", "10.5"], ["removal_origin_city", "Origem"], ["removal_destination_city", "Destino"],
    ["driver_name", "Motorista"], ["owner_name", "Proprietário"], ["owner_postal_code", "01001000"], ["owner_street", "Rua Exemplo"], ["owner_number", "1"], ["owner_complement", "Fundos"],
    ["owner_neighborhood", "Centro"], ["owner_city", "Cidade"], ["owner_state", "SP"], ["owner_ibge", "3550308"], ["origin_authority", "Autoridade Municipal"], ["origin_agent_name", "Agente"],
    ["authority_case_number", "AUTO-1"], ["incident_report_number", "BO-1"], ["legal_basis", "CTB art. 271"], ["service_order_id", null], ["financial_institution_id", null],
    ["entered_at", body.entered_at], ["entry_date_reason", "Conferido"],
  ];
  const stored = (getMemoryImpoundRepositoryForTests() as unknown as { openActions: Map<string, { openActionId: string; openRequestHash: string }> }).openActions;
  const action = stored.get(first.body.data.id)!;
  const charges = [{ kind: "REMOVAL", tariffId: ctx.item.tariff_id, serviceCatalogId: ctx.item.service_catalog_id, quantity: "1.00" }];
  stored.set(first.body.data.id, { ...action, openRequestHash: createHash("sha256").update(JSON.stringify([...old, ["charge_items", charges]])).digest("hex") });
  const again = await open(ctx, body);
  assert.deepEqual([again.status, again.body.data?.id, again.body.replayed], [200, first.body.data.id, true], again.text);
  for (const field of ["supplier_id", "tow_driver_id", "authority_credential_id"]) {
    assert.equal((await open(ctx, { ...body, [field]: null })).status, 200, `${field} vazio é o mesmo pedido`);
    const changed = await open(ctx, { ...body, [field]: randomUUID() });
    assert.deepEqual([changed.status, changed.body.error?.reason], [409, "client_action_conflict"], field);
  }
  assert.deepEqual(await recorded(ctx), ONCE);
});

test("T-01e reenviar a chave de um processo anulado diz que ele foi anulado e não grava nada; com chave nova, abre outro", async () => {
  const ctx = await scenario();
  const body = entry(ctx);
  const first = await open(ctx, body);
  const processId = first.body.data.id as string;
  const actor: ImpoundActorContext = { tenantId: ctx.tenantId, userId: ctx.userId, roles: ["legacy_unit_manager"], permissions: ["impound:read", "impound:void"] };
  await service().voidProcess(actor, processId, { reason: "Aberto por engano", client_action_id: randomUUID() });
  const before = await recorded(ctx);
  for (const again of [body, { ...body, vehicle_color: "Outra" }]) {
    const reply = await open(ctx, again);
    assert.deepEqual([reply.status, reply.body.error?.reason, reply.body.error?.details], [409, "open_process_voided", undefined], reply.text);
    assert.equal(reply.body.error.message, "O processo aberto por este envio foi anulado. Para registrar a entrada, abra outro processo.");
  }
  const byOther = await open(ctx, body, randomUUID());
  assert.equal(byOther.body.error?.reason, "client_action_conflict", "outra pessoa não fica sabendo da anulação");
  assert.deepEqual(await recorded(ctx), before, "nada criado nem cobrado");
  const other = await open(ctx, { ...body, client_action_id: randomUUID(), warn_open_process: true });
  assert.equal(other.status, 201, other.text);
  assert.notEqual(other.body.data.id, processId);
});

test("T-03 mesma chave com outro dado é recusada, campo a campo", async () => {
  const ctx = await scenario();
  const body = entry(ctx);
  const first = await open(ctx, body);
  assert.equal(first.status, 201, first.text);
  const accepted: string[] = [];
  // Lista do TESTE (o pedido completo mais os vínculos), não a do código: campo tirado da impressão digital aparece aqui.
  const fields = [...Object.keys(body).filter((field) => field !== "client_action_id"), "branch_id", "uop_id", "service_order_id", "financial_institution_id", "supplier_id", "tow_driver_id", "authority_credential_id"];
  for (const field of fields) {
    const value = field === "yard_id" ? ctx.otherYardId : field in SPECIAL ? SPECIAL[field] : field.endsWith("_id") ? randomUUID() : field === "vehicle_plate" ? "ZZZ9Z99" : "Outro valor";
    const reply = await open(ctx, { ...body, [field]: value });
    if (reply.status !== 409 || reply.body.error?.reason !== "client_action_conflict" || reply.body.error?.details?.processId !== first.body.data.id) accepted.push(`${field}: ${reply.status} ${reply.body.error?.reason ?? ""}`);
    else assert.equal(reply.body.error.message, "Este envio já abriu um processo, com outros dados.");
  }
  assert.deepEqual(accepted, []);
  assert.deepEqual([...fields].sort(), Object.keys(OPEN_REQUEST_FIELDS).sort(), "as duas listas são a mesma");
  // Item a item da cobrança: descrição, quantidade e valor mostrado também contam.
  for (const patch of [{ quantity: "2" }, { description: "Outra" }, { unit_amount: "180.00" }]) {
    assert.equal((await open(ctx, { ...body, charge_items: [{ ...ctx.item, ...patch }] })).status, 409, JSON.stringify(patch));
  }
  assert.deepEqual(await recorded(ctx), ONCE);
});

test("T-03b a lista da impressão digital é a mesma que a abertura lê do pedido", async () => {
  const ctx = await scenario();
  const read = new Set<string>();
  const { client_action_id: _key, ...body } = entry(ctx, { entered_at: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString() });
  const spy = new Proxy(body, { get: (target, field) => (typeof field === "string" && read.add(field), Reflect.get(target, field)) });
  const actor: ImpoundActorContext = { tenantId: ctx.tenantId, userId: ctx.userId, roles: ["manager"], permissions: ["impound:create", "charging:read", "charging:create"] };
  await getMemoryImpoundRepositoryForTests().createLateEntryGrant({
    tenantId: ctx.tenantId, requesterUserId: ctx.userId, approverUserId: randomUUID(), scope: "impound_entry", reason: "Teste",
    validOn: (await import("../src/config/business-time.js")).deriveBusinessDate(new Date()),
  });
  await service().create(actor, spy);
  const control = new Set(["client_action_id", "warn_open_process", "confirm_open_process", "entry_mode"]);
  assert.deepEqual([...read].filter((field) => !/[A-Z]/.test(field) && !control.has(field)).sort(), Object.keys(OPEN_REQUEST_FIELDS).sort());
});

test("T-04 outra pessoa com a mesma chave recebe 409 sem detalhes; chave malformada é 400", async () => {
  const ctx = await scenario();
  const body = entry(ctx);
  const first = await open(ctx, body);
  const byOther = await open(ctx, body, randomUUID());
  assert.deepEqual([byOther.status, byOther.body.error?.reason, byOther.body.error?.details], [409, "client_action_conflict", undefined], byOther.text);
  assert.ok(!byOther.text.includes(first.body.data.id));
  assert.equal((await open(ctx, entry(ctx, { client_action_id: "nao-e-uuid" }))).status, 400);
  assert.deepEqual(await recorded(ctx), ONCE);
});

test("T-05 placa já aberta no pátio avisa e só grava com confirmação", async () => {
  const ctx = await scenario();
  const first = await open(ctx, entry(ctx, { warn_open_process: true }));
  assert.equal(first.status, 201, first.text);
  const again = entry(ctx, { warn_open_process: true, vehicle_plate: "abc1d23" });
  const warned = await open(ctx, again);
  assert.deepEqual([warned.status, warned.body.error?.reason, warned.body.error?.details?.processes?.map((item: Json) => item.id)], [409, "open_process_same_plate", [first.body.data.id]], warned.text);
  assert.deepEqual(await recorded(ctx), ONCE);
  assert.equal((await open(ctx, entry(ctx, { warn_open_process: true, yard_id: ctx.otherYardId }))).status, 201, "outro pátio");
  assert.equal((await open(ctx, { ...again, confirm_open_process: true })).status, 201);
  assert.equal((await open(ctx, entry(ctx))).status, 201, "quem não pede o aviso não vê diferença");
  for (let n = 0; n < 5; n += 1) assert.equal((await open(ctx, entry(ctx))).status, 201);
  assert.equal((await open(ctx, entry(ctx, { warn_open_process: true }))).body.error.details.processes.length, 5, "cita no máximo cinco");
});

test("T-09 o portal ignora anulado e prefere quem chegou ao pátio", async () => {
  const ctx = await scenario();
  const repository = getMemoryImpoundRepositoryForTests();
  const older = (await open(ctx, entry(ctx))).body.data.id as string;
  await new Promise((resolve) => setImmediate(resolve));
  const newer = (await open(ctx, entry(ctx))).body.data.id as string;
  const processes = (repository as unknown as { processes: Map<string, Json> }).processes;
  const put = (id: string, patch: Json) => processes.set(id, { ...processes.get(id), ...patch });
  put(older, { createdAt: new Date(Date.now() - 60_000) });
  const seen = async () => (await service().findByIdentity(ctx.tenantId, "ABC1D23"))?.id;
  assert.equal(await seen(), newer);
  put(older, { status: "ACTIVE_CUSTODY", enteredAt: new Date() });
  assert.equal(await seen(), older, "o que chegou ao pátio");
  put(older, { status: "RELEASED" });
  assert.equal(await seen(), newer, "reentrada legítima: a passagem nova");
  put(newer, { status: "CANCELLED", voidedAt: new Date() });
  assert.equal(await seen(), older, "anulado não aparece");
});

// ── F2 — desfazer o processo aberto em dobro. O serviço em memória, com as permissões do catálogo; a trava e a vaga estão no banco.

const VOID = "legacy_complement_void_impound";
const voider = (ctx: Ctx, ...roles: readonly string[]): ImpoundActorContext => ({
  tenantId: ctx.tenantId, userId: ctx.userId, roles: roles as never, permissions: [...resolvePermissionsForRoles(roles as never)],
});
async function twice(ctx: Ctx, overrides: Json = {}, gapMs = 60_000): Promise<{ original: string; repeated: string }> {
  const repository = getMemoryImpoundRepositoryForTests();
  const ids: string[] = [];
  for (const createdAt of [new Date(Date.now() - gapMs), new Date()]) {
    const reply = await open(ctx, entry(ctx, { entered_at: undefined, ...overrides }));
    assert.equal(reply.status, 201, reply.text);
    const found = (await repository.findProcessById(ctx.tenantId, reply.body.data.id))!;
    repository.seedProcessForTests({ ...found, status: "RECEPTION", createdAt });
    ids.push(found.id);
  }
  return { original: ids[0]!, repeated: ids[1]! };
}
const undo = (actor: ImpoundActorContext, id: string, original: string | undefined, clientActionId: string = randomUUID()) =>
  service().voidProcess(actor, id, { reason: "Aberto em dobro", client_action_id: clientActionId, ...(original ? { duplicate_of_process_id: original } : {}) });
const refusal = (promise: Promise<unknown>) => promise.then(() => "passou", (error: { statusCode?: number; reason?: string; code?: string }) => `${error.statusCode} ${error.reason} ${error.code}`);
const due = async (ctx: Ctx, processId: string) =>
  (await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.tenantId, processId })).reduce((sum, line) => sum + Number(line.totalAmount), 0);

test("T-06 em memória: o repetido com cobrança é zerado por ajuste novo, e o que fica não muda", async () => {
  const ctx = await scenario();
  const { original, repeated } = await twice(ctx);
  const actor = voider(ctx, "legacy_unit_manager");
  const key = randomUUID();
  const done = await undo(actor, repeated, original, key);
  assert.deepEqual([done.process.status, done.voidAction.duplicateOfProcessId, await due(ctx, repeated), await due(ctx, original)], ["CANCELLED", original, 0, 180]);
  assert.equal((await undo(actor, repeated, original, key)).voidAction.id, done.voidAction.id, "repetir o ato devolve o mesmo");
  const lines = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.tenantId, processId: repeated });
  assert.deepEqual(lines.map((line) => `${line.kind} ${line.totalAmount}`), ["REMOVAL 180.00", "ADJUSTMENT -180.00"]);
  const plain = await twice(ctx, { vehicle_plate: "ABC1D24" });
  getMemoryImpoundRepositoryForTests().seedVoidFinancialFactsForTests(ctx.tenantId, plain.repeated, { hasIssuedCharge: true });
  assert.match(await refusal(undo(actor, plain.repeated, undefined)), /^409 void_effect_exists/, "sem o campo, cobrança recusa como hoje");
});

test("T-15 em memória: o repetido já chegou e o que fica ainda não: recusa, sem zerar nada", async () => {
  const ctx = await scenario();
  const repository = getMemoryImpoundRepositoryForTests();
  const actor = voider(ctx, "legacy_unit_manager");
  const { original, repeated } = await twice(ctx);
  const arrive = async (id: string) => repository.seedProcessForTests({ ...(await repository.findProcessById(ctx.tenantId, id))!, enteredAt: new Date(Date.now() - 1000) });
  await arrive(repeated);
  assert.equal(await refusal(undo(actor, repeated, original)), "409 survivor_not_arrived IMPOUND_CONFLICT");
  assert.deepEqual([(await repository.findProcessById(ctx.tenantId, repeated))!.status, await due(ctx, repeated)], ["RECEPTION", 180]);
  await arrive(original);
  assert.equal(await refusal(undo(actor, repeated, original)), "passou", "com a chegada registrada no que fica, anula");
});

test("T-13 em memória: zerar dívida exige as duas chaves; sem cobrança, basta a de anular", async () => {
  const ctx = await scenario();
  for (const [roles, withCharge] of [
    [["legacy_yard_operator", VOID], "403 void_charge_permission_required IMPOUND_FORBIDDEN"],
    [["legacy_release_operator", VOID], "403 void_charge_permission_required IMPOUND_FORBIDDEN"],
    [["legacy_yard_supervisor", VOID], "passou"],
    [["legacy_unit_manager"], "passou"],
    [["legacy_yard_supervisor"], "403 void_forbidden IMPOUND_FORBIDDEN"],
  ] as const) {
    const charged = await twice(ctx);
    assert.equal(await refusal(undo(voider(ctx, ...roles), charged.repeated, charged.original)), withCharge, roles.join("+"));
    assert.equal(await due(ctx, charged.repeated), withCharge === "passou" ? 0 : 180);
    const free = await twice(ctx, { profile_id: randomUUID(), charge_items: [] });
    assert.equal(await refusal(undo(voider(ctx, ...roles), free.repeated, free.original)), roles.includes(VOID as never) || roles[0] === "legacy_unit_manager" ? "passou" : withCharge, `${roles.join("+")} sem cobrança`);
  }
});

test("T-14 em memória: o que fica é aberto, mais antigo, do mesmo pátio, em até 24 h e com a identificação da abertura", async () => {
  const ctx = await scenario();
  const actor = voider(ctx, "legacy_unit_manager");
  const repository = getMemoryImpoundRepositoryForTests();
  const NOT_SAME = "409 duplicate_not_same_fact IMPOUND_CONFLICT";
  const with_ = async (change: Json) => {
    const target = await twice(ctx);
    repository.seedProcessForTests({ ...(await repository.findProcessById(ctx.tenantId, target.original))!, ...change });
    return refusal(undo(actor, target.repeated, target.original));
  };
  for (const change of [{ status: "RELEASED" }, { status: "CANCELLED", voidedAt: new Date() }, { yardId: ctx.otherYardId }, { vehicleChassis: "9BWZZZ377VT004252" }, { vehicleRenavam: "00123456780" }, { vehiclePlate: "ABC1D99" }]) {
    assert.equal(await with_(change), NOT_SAME, JSON.stringify(change));
  }
  const newer = await twice(ctx);
  assert.equal(await refusal(undo(actor, newer.original, newer.repeated)), NOT_SAME, "o mais novo não pode ser o que fica");
  const DAY = 24 * 60 * 60 * 1000;
  const late = await twice(ctx, {}, DAY + 1000);
  assert.equal(await refusal(undo(actor, late.repeated, late.original)), NOT_SAME, "24 h e 1 s");
  const corrected = await twice(ctx);
  await service().update({ ...actor, roles: ["manager"], permissions: resolvePermissionsForRoles(["manager"]) }, corrected.original, { vehicle_chassis: "9BWZZZ377VT004259" });
  await service().update({ ...actor, roles: ["manager"], permissions: resolvePermissionsForRoles(["manager"]) }, corrected.original, { vehicle_chassis: "9BWZZZ377VT004251" });
  assert.equal(await refusal(undo(actor, corrected.repeated, corrected.original)), NOT_SAME, "identificação corrigida, mesmo voltando ao valor de antes");
});
