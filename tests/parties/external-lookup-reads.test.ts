import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express, { type Request } from "express";

import { DEFAULT_ROLES, resolvePermissionsForRoles } from "../../src/modules/core-saas/permissions/catalog.js";
import { ExternalLookupController } from "../../src/modules/parties/external-lookup/external-lookup.controller.js";
import { InMemoryExternalLookupRepository } from "../../src/modules/parties/external-lookup/external-lookup.repository.js";
import { ExternalLookupService } from "../../src/modules/parties/external-lookup/external-lookup.service.js";
import { ExternalLookupError, ExternalLookupReservationSettledError } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import type { ExternalLookupRepository, ExternalOwner, VehicleRegistryLookupResult, VehicleRegistryProvider } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import { createPartyRouter } from "../../src/modules/parties/party.routes.js";
import type { PartyServiceResolver } from "../../src/modules/parties/party.controller.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M08-10C · §6.1 do plano (com as Emendas 1 e 2) — leituras L1 e L3 pela ROTA REAL (router, controller e
// tratador de erro reais; serviço real sobre o repositório em memória; provedor dublê), L2 pela rota,
// serviço e controller, e os testes de serviço
// T-U1/T-U2/T-K4m/T-S1/T-Q1. Relógio sempre injetado. Dados só sintéticos (CPF por função com dígito
// verificador, e-mail em example.invalid, placa de teste).
// -----------------------------------------------------------------------------------------------

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

function syntheticCpf(base9: string): string {
  const digits = base9.split("").map(Number);
  for (const length of [9, 10]) {
    const rest = (digits.slice(0, length).reduce((total, digit, index) => total + digit * (length + 1 - index), 0) * 10) % 11;
    digits.push(rest === 10 ? 0 : rest);
  }
  return digits.join("");
}
const CPF_X = syntheticCpf("900000011");
const CPF_Y = syntheticCpf("900000012");
const CPF_Z = syntheticCpf("900000013");
const PLATE = "TST1A23";
const OWNER_NAME = "Pessoa Sintética Externa";
const PHONE = "00000000009";
const EMAIL = "pessoa.externa@example.invalid";
const UNIT_COST = "1.250000";
const PRIVATE = "valor-privado-sintetico";

const organizationWide = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
type Actor = { tenantId: string; userId: string; roles: string[]; permissions: string[] };
type Reservation = Awaited<ReturnType<InMemoryExternalLookupRepository["reserve"]>>;

function owner(documentKey?: string, displayName = OWNER_NAME): ExternalOwner {
  return {
    displayName,
    documentType: documentKey ? "CPF" : "NONE",
    ...(documentKey ? { documentKey } : {}),
    address: { street: "Via Sintética", city: "Cidade Sintética", state: "sp", postalCode: "01001-000" },
    phone: PHONE,
    email: EMAIL,
  };
}
const found = (o: ExternalOwner): VehicleRegistryLookupResult => ({ status: "FOUND", owner: o, opaqueResult: { privateField: PRIVATE } });

/** Dublê do provedor: devolve (ou lança) a próxima resposta da fila; conta as chamadas. */
function scripted(queue: Array<VehicleRegistryLookupResult | Error>, ready = true) {
  const counter = { calls: 0 };
  const provider: VehicleRegistryProvider = {
    ready,
    source: "dublê",
    unitCost: UNIT_COST,
    currency: "BRL",
    async lookupOwnerByPlate(plate) {
      counter.calls += 1;
      assert.equal(plate, PLATE);
      const next = queue.shift() ?? { status: "NOT_FOUND", opaqueResult: { privateField: PRIVATE } };
      if (next instanceof Error) throw next;
      return next;
    },
  };
  return { provider, counter };
}

function setup(input: { now: () => Date; queue?: Array<VehicleRegistryLookupResult | Error>; ready?: boolean }) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = randomUUID();
  const repository = new InMemoryExternalLookupRepository();
  repository.seedUser(tenantId, userId, "Operador Sintético");
  repository.seedProcess({ tenantId, processId, plate: PLATE });
  const { provider, counter } = scripted(input.queue ?? [], input.ready ?? true);
  const service = new ExternalLookupService(repository, provider, organizationWide, input.now);
  const actor: Actor = { tenantId, userId, roles: ["operator"], permissions: ["parties:external_lookup"] };
  return { tenantId, userId, processId, repository, service, actor, counter };
}

async function http(service: ExternalLookupService, partyResolver?: PartyServiceResolver) {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createPartyRouter(partyResolver ?? (() => { throw new Error("party-service-not-used"); }), async () => service));
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const call = async (method: "GET" | "POST", path: string, tenantId: string, userId: string, role: string) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, { method, headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role } });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  return {
    get: (path: string, tenantId: string, userId: string, role = "operator") => call("GET", path, tenantId, userId, role),
    post: (path: string, tenantId: string, userId: string, role = "operator") => call("POST", path, tenantId, userId, role),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Requisição para os casos que exercitam o controller diretamente. */
function l2Request(actor: Actor, processId: string, query: Record<string, string> = {}) {
  return { tenantContext: actor, params: { processId }, query } as unknown as Request;
}

const L1_KEYS = ["availability", "businessDate", "dailyLimit", "remainingToday", "resetsAt", "unsettledToday", "usedToday"];
const L3_ITEM_KEYS = ["dailyLimit", "name", "remainingToday", "unsettledToday", "updatedAt", "usedToday", "userId"];
const L2_ITEM_KEYS = ["application", "contactsAdded", "failureReason", "id", "occurredAt", "partyId", "performedBy", "source", "status"];

function snapshotCounts(repository: InMemoryExternalLookupRepository, tenantId: string, userId: string, day: string) {
  return { calls: repository.calls.length, outcomes: repository.outcomes.length, reservations: repository.reservations.size, parties: repository.parties.size, used: repository.usageCount(tenantId, userId, day) };
}

test("T-L1a · L1 pela rota: chaves exatas, ordem da disponibilidade, provedor pendente vence, leitura não escreve (A1)", async () => {
  const now = new Date("2026-12-04T15:00:00.000Z");
  const pending = setup({ now: () => now, ready: false });
  await pending.service.configureDailyLimit(pending.actor, pending.userId, 2);
  const server = await http(pending.service);
  try {
    const before = snapshotCounts(pending.repository, pending.tenantId, pending.userId, "2026-12-04");
    const response = await server.get("/parties/external-lookups/me", pending.tenantId, pending.userId);
    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys(response.body.data).sort(), L1_KEYS);
    assert.deepEqual(response.body.data, { availability: "PROVIDER_UNAVAILABLE", dailyLimit: 2, usedToday: 0, unsettledToday: 0, remainingToday: 2, businessDate: "2026-12-04", resetsAt: "2026-12-05T03:00:00.000Z" });
    assert.deepEqual(snapshotCounts(pending.repository, pending.tenantId, pending.userId, "2026-12-04"), before, "leitura não cria reserva, chamada, pessoa nem uso");
    assert.equal(pending.counter.calls, 0, "leitura não chama o provedor");
  } finally { await server.close(); }

  const ready = setup({ now: () => now, queue: [found(owner(CPF_X))] });
  const server2 = await http(ready.service);
  try {
    const noLimit = await server2.get("/parties/external-lookups/me", ready.tenantId, ready.userId);
    assert.deepEqual([noLimit.body.data.availability, noLimit.body.data.dailyLimit, noLimit.body.data.remainingToday], ["NO_DAILY_LIMIT", null, 0]);
    await ready.service.configureDailyLimit(ready.actor, ready.userId, 1);
    assert.equal((await server2.get("/parties/external-lookups/me", ready.tenantId, ready.userId)).body.data.availability, "AVAILABLE");
    await ready.service.lookupOwner(ready.actor, ready.processId);
    assert.equal((await server2.get("/parties/external-lookups/me", ready.tenantId, ready.userId)).body.data.availability, "LIMIT_REACHED");
  } finally { await server2.close(); }
});

test("T-L1b · usedToday/remainingToday sobem 1 na busca respondida e não mudam na busca que falhou (A2)", async () => {
  const now = new Date("2026-12-04T15:00:00.000Z");
  const s = setup({ now: () => now, queue: [found(owner(CPF_X)), new Error("falha-sintetica"), { status: "NOT_FOUND", opaqueResult: {} }] });
  await s.service.configureDailyLimit(s.actor, s.userId, 3);
  const state = async () => { const r = await s.service.getMyState(s.actor); return [r.usedToday, r.remainingToday, r.unsettledToday]; };
  assert.deepEqual(await state(), [0, 3, 0]);
  await s.service.lookupOwner(s.actor, s.processId);
  assert.deepEqual(await state(), [1, 2, 0], "busca respondida conta 1");
  await assert.rejects(s.service.lookupOwner(s.actor, s.processId), (e: unknown) => e instanceof ExternalLookupError && e.statusCode === 503);
  assert.deepEqual(await state(), [1, 2, 0], "busca que falhou devolve a cota");
  await s.service.lookupOwner(s.actor, s.processId);
  assert.deepEqual(await state(), [2, 1, 0]);
});

test("T-L1c · teto baixado abaixo do uso: remainingToday 0, nunca negativo, em L1 e L3 (A2; M8)", async () => {
  const now = new Date("2026-12-04T15:00:00.000Z");
  const s = setup({ now: () => now, queue: [found(owner(CPF_X)), found(owner(CPF_X))] });
  await s.service.configureDailyLimit(s.actor, s.userId, 3);
  await s.service.lookupOwner(s.actor, s.processId);
  await s.service.lookupOwner(s.actor, s.processId);
  await s.service.configureDailyLimit(s.actor, s.userId, 1);
  const me = await s.service.getMyState(s.actor);
  assert.deepEqual([me.dailyLimit, me.usedToday, me.remainingToday, me.availability], [1, 2, 0, "LIMIT_REACHED"]);
  const limits = await s.service.listLimits(s.actor, undefined, undefined);
  assert.equal(limits.items[0]?.remainingToday, 0);
});

test("T-D1 · dia de São Paulo nas leituras: 20:59/21:00 SP é o mesmo dia; 02:59:59Z é o dia anterior, 03:00Z vira (A3; M6, M7)", async () => {
  let now = new Date("2026-12-03T23:59:59.000Z"); // 20:59:59 SP de 03/12
  const s = setup({ now: () => now, queue: [found(owner(CPF_X))] });
  await s.service.configureDailyLimit(s.actor, s.userId, 2);
  await s.service.lookupOwner(s.actor, s.processId);
  const read = async () => {
    const me = await s.service.getMyState(s.actor);
    const l3 = await s.service.listLimits(s.actor, undefined, undefined);
    return { day: me.businessDate, resetsAt: me.resetsAt.toISOString(), used: me.usedToday, l3Day: l3.businessDate, l3ResetsAt: l3.resetsAt.toISOString(), l3Used: l3.items[0]?.usedToday };
  };
  const sameDay = { day: "2026-12-03", resetsAt: "2026-12-04T03:00:00.000Z", used: 1, l3Day: "2026-12-03", l3ResetsAt: "2026-12-04T03:00:00.000Z", l3Used: 1 };
  assert.deepEqual(await read(), sameDay);
  now = new Date("2026-12-04T00:00:00.000Z"); // 21:00 SP de 03/12 — o MESMO dia de negócio (vira em UTC, não em SP)
  assert.deepEqual(await read(), sameDay);
  now = new Date("2026-12-04T02:59:59.000Z");
  assert.deepEqual(await read(), sameDay);
  now = new Date("2026-12-04T03:00:00.000Z");
  assert.deepEqual(await read(), { day: "2026-12-04", resetsAt: "2026-12-05T03:00:00.000Z", used: 0, l3Day: "2026-12-04", l3ResetsAt: "2026-12-05T03:00:00.000Z", l3Used: 0 });
});

test("T-D2 · virada de mês, de ano e de fevereiro em L1 e L3, nos 6 instantes da §E1.4 (A3′; M6, M27)", async () => {
  const cases = [
    { lookupAt: "2026-11-30T15:00:00.000Z", before: "2026-12-01T02:59:59.999Z", beforeDay: "2026-11-30", beforeResets: "2026-12-01T03:00:00.000Z", after: "2026-12-01T03:00:00.000Z", afterDay: "2026-12-01", afterResets: "2026-12-02T03:00:00.000Z" },
    { lookupAt: "2026-12-31T15:00:00.000Z", before: "2027-01-01T02:59:59.999Z", beforeDay: "2026-12-31", beforeResets: "2027-01-01T03:00:00.000Z", after: "2027-01-01T03:00:00.000Z", afterDay: "2027-01-01", afterResets: "2027-01-02T03:00:00.000Z" },
    { lookupAt: "2027-02-28T15:00:00.000Z", before: "2027-03-01T02:59:59.999Z", beforeDay: "2027-02-28", beforeResets: "2027-03-01T03:00:00.000Z", after: "2027-03-01T03:00:00.000Z", afterDay: "2027-03-01", afterResets: "2027-03-02T03:00:00.000Z" },
  ];
  for (const c of cases) {
    let now = new Date(c.lookupAt);
    const s = setup({ now: () => now, queue: [found(owner(CPF_X))] });
    await s.service.configureDailyLimit(s.actor, s.userId, 2);
    await s.service.lookupOwner(s.actor, s.processId);
    for (const [at, day, resets, used] of [[c.before, c.beforeDay, c.beforeResets, 1], [c.after, c.afterDay, c.afterResets, 0]] as const) {
      now = new Date(at);
      const me = await s.service.getMyState(s.actor);
      const l3 = await s.service.listLimits(s.actor, undefined, undefined);
      assert.deepEqual([me.businessDate, me.resetsAt.toISOString(), me.usedToday], [day, resets, used], `L1 em ${at}`);
      assert.deepEqual([l3.businessDate, l3.resetsAt.toISOString(), l3.items[0]?.usedToday], [day, resets, used], `L3 em ${at}`);
    }
  }
});

test("T-L2a · L2 (serviço + controller, sem rota): application certo nas 6 situações, ordem decrescente e paginação estável (A4; M20)", async () => {
  const now = new Date("2026-12-04T15:00:00.000Z");
  const tenantId = randomUUID();
  const userId = randomUUID();
  const repository = new InMemoryExternalLookupRepository();
  repository.seedUser(tenantId, userId, "Operador Sintético");
  const actor: Actor = { tenantId, userId, roles: ["operator"], permissions: ["parties:external_lookup"] };
  const linked = randomUUID();
  const owned = randomUUID();
  const ownedNone = randomUUID();
  repository.seedParty({ id: linked, tenantId, displayName: "Pessoa Cadastrada", documentType: "CPF", documentKey: CPF_X, contacts: [] });
  repository.seedParty({ id: owned, tenantId, displayName: "Proprietário Cadastrado", documentType: "CPF", documentKey: CPF_Y, contacts: [] });
  repository.seedParty({ id: ownedNone, tenantId, displayName: "Proprietário Provisório", documentType: "NONE", contacts: [] });
  const situations: Array<{ name: string; ownerPartyId?: string; result: VehicleRegistryLookupResult | Error; status: string; application: string | null; contactsAdded: number | null }> = [
    { name: "OWNER_CREATED", result: found(owner(CPF_Z)), status: "FOUND", application: "OWNER_CREATED", contactsAdded: 3 },
    { name: "OWNER_LINKED", result: found(owner(`${CPF_X.slice(0, 3)}.${CPF_X.slice(3, 6)}.${CPF_X.slice(6, 9)}-${CPF_X.slice(9)}`)), status: "FOUND", application: "OWNER_LINKED", contactsAdded: 3 },
    { name: "CONTACTS_MERGED", ownerPartyId: owned, result: found(owner(CPF_Y)), status: "FOUND", application: "CONTACTS_MERGED", contactsAdded: 3 },
    { name: "SUGGESTION_MISMATCH", ownerPartyId: owned, result: found(owner(CPF_Z)), status: "FOUND", application: "SUGGESTION_MISMATCH", contactsAdded: 0 },
    { name: "SUGGESTION_UNCONFIRMED", ownerPartyId: ownedNone, result: found(owner(CPF_Z)), status: "FOUND", application: "SUGGESTION_UNCONFIRMED", contactsAdded: 0 },
    { name: "NOT_APPLIED", result: found(owner(CPF_Z, "   ")), status: "FOUND", application: "NOT_APPLIED", contactsAdded: null },
    { name: "NOT_FOUND", result: { status: "NOT_FOUND", opaqueResult: {} }, status: "NOT_FOUND", application: null, contactsAdded: null },
    { name: "FAILED", result: new Error("falha-sintetica"), status: "FAILED", application: null, contactsAdded: null },
  ];
  const service = new ExternalLookupService(repository, scripted(situations.map((s) => s.result)).provider, organizationWide, () => now);
  const controller = new ExternalLookupController(async () => service);
  await service.configureDailyLimit(actor, userId, 100);
  for (const situation of situations) {
    const processId = randomUUID();
    repository.seedProcess({ tenantId, processId, plate: PLATE, ...(situation.ownerPartyId ? { ownerPartyId: situation.ownerPartyId } : {}) });
    await service.lookupOwner(actor, processId).catch((error: unknown) => assert.ok(error instanceof ExternalLookupError && error.statusCode === 503, situation.name));
    const response = await controller.processCalls(l2Request(actor, processId));
    assert.equal(response.data.items.length, 1, situation.name);
    const [item] = response.data.items;
    assert.deepEqual([item!.status, item!.application, item!.contactsAdded], [situation.status, situation.application, situation.contactsAdded], situation.name);
    assert.equal(item!.failureReason, situation.status === "FAILED" ? "provider_unavailable" : null, situation.name);
    assert.deepEqual(item!.performedBy, { userId, name: "Operador Sintético" });
  }

  // paginação estável com instantes iguais: 5 chamadas no mesmo processo, todas no mesmo milissegundo
  const processId = randomUUID();
  repository.seedProcess({ tenantId, processId, plate: PLATE });
  const fixed = new Date("2026-12-04T15:00:00.000Z");
  for (let index = 0; index < 5; index += 1) {
    repository.calls.push({ id: randomUUID(), status: "NOT_FOUND", source: "dublê", occurredAt: fixed, partyCreated: false, contactsAdded: null, application: null, tenantId, userId, processId, reservationId: randomUUID(), failureReason: null });
  }
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await controller.processCalls(l2Request(actor, processId, { limit: "2", ...(cursor ? { cursor } : {}) }));
    seen.push(...page.data.items.map((item) => item.id));
    cursor = page.data.nextCursor ?? undefined;
  } while (cursor);
  const expected = repository.calls.filter((call) => call.processId === processId).map((call) => call.id).sort().reverse();
  assert.deepEqual(seen, expected, "ordem occurred_at DESC, id DESC; nenhuma repetida, nenhuma perdida");
});

test("T-L2b · L2: outra organização 404 e fora do escopo 403 SEM ler chamadas (espião); id e limite inválidos 422 (A5; M11)", async () => {
  const now = new Date("2026-12-04T15:00:00.000Z");
  const repository = new InMemoryExternalLookupRepository();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = randomUUID();
  const yard = randomUUID();
  repository.seedProcess({ tenantId, processId, plate: PLATE, yardId: yard, authorityId: randomUUID() });
  let reads = 0;
  const spy = Object.assign(Object.create(repository) as ExternalLookupRepository, {
    listCallsByProcess: (t: string, p: string, page: { limit: number; cursor?: string }) => { reads += 1; return repository.listCallsByProcess(t, p, page); },
  });
  const scope = (grants: Array<Record<string, unknown>>) => ({ listByUserForTenant: async () => grants });
  const { provider } = scripted([]);
  const outside = new ExternalLookupService(spy, provider, scope([{ scope_type: "YARD", yard_id: randomUUID() }]), () => now);
  const actor: Actor = { tenantId, userId, roles: ["operator"], permissions: ["parties:external_lookup"] };
  await assert.rejects(outside.listProcessCalls(actor, processId, undefined, undefined), (e: unknown) => e instanceof ExternalLookupError && e.statusCode === 403 && e.reason === "scope_forbidden");
  await assert.rejects(outside.listProcessCalls({ ...actor, tenantId: randomUUID() }, processId, undefined, undefined), (e: unknown) => e instanceof ExternalLookupError && e.statusCode === 404);
  await assert.rejects(outside.listProcessCalls(actor, "nao-e-uuid", undefined, undefined), (e: unknown) => e instanceof ExternalLookupError && e.statusCode === 422);
  await assert.rejects(outside.listProcessCalls(actor, processId, "0", undefined), (e: unknown) => e instanceof ExternalLookupError && e.statusCode === 422);
  assert.equal(reads, 0, "nenhuma chamada lida antes da decisão de escopo");
  const inside = new ExternalLookupService(spy, provider, scope([{ scope_type: "YARD", yard_id: yard }]), () => now);
  assert.deepEqual((await inside.listProcessCalls(actor, processId, undefined, undefined)).items, []);
  assert.equal(reads, 1);
});

test("T-L3a · por papel real do catálogo: L3 só tenant_admin 200; L1 operator, manager e tenant_admin 200; auditor 403 (M12)", async () => {
  const s = setup({ now: () => new Date("2026-12-04T15:00:00.000Z") });
  await s.service.configureDailyLimit(s.actor, s.userId, 2);
  const server = await http(s.service);
  try {
    const l3 = async (role: string) => (await server.get("/parties/external-lookups/limits", s.tenantId, s.userId, role)).status;
    const l1 = async (role: string) => (await server.get("/parties/external-lookups/me", s.tenantId, s.userId, role)).status;
    assert.deepEqual([await l3("operator"), await l3("manager"), await l3("auditor"), await l3("tenant_admin")], [403, 403, 403, 200]);
    assert.deepEqual([await l1("operator"), await l1("tenant_admin"), await l1("manager"), await l1("auditor")], [200, 200, 200, 403]);
    const body = (await server.get("/parties/external-lookups/limits", s.tenantId, s.userId, "tenant_admin")).body;
    assert.deepEqual(Object.keys(body.data).sort(), ["businessDate", "items", "nextCursor", "resetsAt"]);
    assert.deepEqual(Object.keys(body.data.items[0]).sort(), L3_ITEM_KEYS);
  } finally { await server.close(); }
});

test("T-K1 · lista exata de chaves das 3 leituras e do 201, e varredura do corpo pelos valores sintéticos semeados (A6; M13)", async () => {
  const s = setup({ now: () => new Date("2026-12-04T15:00:00.000Z"), queue: [found(owner(CPF_X))] });
  await s.service.configureDailyLimit(s.actor, s.userId, 3);
  const server = await http(s.service);
  try {
    const created = await server.post(`/impound-processes/${s.processId}/external-owner-lookup`, s.tenantId, s.userId);
    assert.equal(created.status, 201);
    assert.deepEqual(Object.keys(created.body.data).sort(), ["application", "contactsAdded", "id", "occurredAt", "ownerSuggestion", "partyCreated", "partyId", "remainingToday", "source", "status"]);
    assert.equal(created.body.data.application, "OWNER_CREATED");
    const me = await server.get("/parties/external-lookups/me", s.tenantId, s.userId);
    const limits = await server.get("/parties/external-lookups/limits", s.tenantId, s.userId, "tenant_admin");
    const l2 = await new ExternalLookupController(async () => s.service).processCalls(l2Request(s.actor, s.processId));
    assert.deepEqual(Object.keys(me.body.data).sort(), L1_KEYS);
    assert.deepEqual(Object.keys(limits.body.data.items[0]).sort(), L3_ITEM_KEYS);
    assert.deepEqual(Object.keys(l2.data).sort(), ["items", "nextCursor"]);
    assert.deepEqual(Object.keys(l2.data.items[0]!).sort(), L2_ITEM_KEYS);
    assert.deepEqual(Object.keys(l2.data.items[0]!.performedBy).sort(), ["name", "userId"]);
    for (const [name, body] of [["201", created.body], ["L1", me.body], ["L3", limits.body], ["L2", l2]] as const) {
      const text = JSON.stringify(body);
      for (const secret of [CPF_X, OWNER_NAME, PHONE, EMAIL, PRIVATE, "privateField", UNIT_COST, "BRL", s.tenantId, "Via Sintética", "01001000", "resultOpaque", "unitCost", "currency", "tenantId"]) {
        assert.equal(text.includes(secret), false, `${name} não pode conter ${secret}`);
      }
    }
  } finally { await server.close(); }
});

test("T-R1 · /parties/external-lookups/me e /limits não caem em /parties/:partyId (espião do serviço de pessoas: 0 chamadas; M14)", async () => {
  const s = setup({ now: () => new Date("2026-12-04T15:00:00.000Z") });
  await s.service.configureDailyLimit(s.actor, s.userId, 2);
  let partyCalls = 0;
  const server = await http(s.service, (() => { partyCalls += 1; throw new Error("party-service-should-not-be-called"); }) as unknown as PartyServiceResolver);
  try {
    for (const path of ["/parties/external-lookups/me", "/parties/external-lookups/limits"]) {
      assert.equal((await server.get(path, s.tenantId, s.userId, "tenant_admin")).status, 200, path);
    }
    assert.equal(partyCalls, 0);
  } finally { await server.close(); }
});

test("T-U1 · recordResult rejeita: 1 chamada NOT_APPLIED com o status real, reserva CONSUMED, recordFailure não é chamado, o erro original sobe (A15; M18, M26)", async () => {
  const now = new Date("2026-12-04T15:00:00.000Z");
  for (const result of [found(owner(CPF_X)), { status: "NOT_FOUND", opaqueResult: { privateField: PRIVATE } }] as VehicleRegistryLookupResult[]) {
    const base = setup({ now: () => now });
    let failures = 0;
    const repository = Object.assign(Object.create(base.repository) as ExternalLookupRepository, {
      recordResult: async () => { throw new Error("persistencia-indisponivel"); },
      recordFailure: (input: Parameters<ExternalLookupRepository["recordFailure"]>[0], reason: string) => { failures += 1; return base.repository.recordFailure(input, reason); },
    });
    const service = new ExternalLookupService(repository, scripted([result]).provider, organizationWide, () => now);
    await service.configureDailyLimit(base.actor, base.userId, 2);
    await assert.rejects(service.lookupOwner(base.actor, base.processId), (e: unknown) => e instanceof Error && e.message === "persistencia-indisponivel");
    assert.equal(failures, 0);
    assert.deepEqual(base.repository.calls.map((call) => [call.status, call.application]), [[result.status, result.status === "FOUND" ? "NOT_APPLIED" : null]]);
    assert.deepEqual([...base.repository.reservations.values()].map((r) => r.status), ["CONSUMED"]);
    assert.equal(base.repository.usageCount(base.tenantId, base.userId, "2026-12-04"), 1);
    assert.equal(base.repository.calls[0]!.resultOpaque?.privateField, PRIVATE, "o resultado pago fica guardado");
  }
});

test("T-U1 (commit incerto) · recordResult grava e lança: recordUnappliedResult perde a transição; 1 respondida só; o erro original sobe (A15′)", async () => {
  const now = new Date("2026-12-04T15:00:00.000Z");
  const base = setup({ now: () => now });
  const settled: string[] = [];
  const repository = Object.assign(Object.create(base.repository) as ExternalLookupRepository, {
    recordResult: async (input: Parameters<ExternalLookupRepository["recordResult"]>[0]) => { await base.repository.recordResult(input); throw new Error("ack-perdido"); },
    recordUnappliedResult: async (input: Parameters<ExternalLookupRepository["recordUnappliedResult"]>[0]) => base.repository.recordUnappliedResult(input).catch((error: unknown) => {
      if (error instanceof ExternalLookupReservationSettledError) settled.push(`${error.reason}:${error.settledAs}`);
      throw error;
    }),
  });
  const service = new ExternalLookupService(repository, scripted([found(owner(CPF_X))]).provider, organizationWide, () => now);
  await service.configureDailyLimit(base.actor, base.userId, 2);
  await assert.rejects(service.lookupOwner(base.actor, base.processId), (e: unknown) => e instanceof Error && e.message === "ack-perdido");
  assert.deepEqual(settled, ["reservation_already_settled:CONSUMED"]);
  assert.deepEqual(base.repository.calls.map((call) => call.application), ["OWNER_CREATED"]);
  assert.equal(base.repository.usageCount(base.tenantId, base.userId, "2026-12-04"), 1);
});

test("T-U2 · nome vazio no retorno do provedor → 201 NOT_APPLIED, nenhuma pessoa criada", async () => {
  const s = setup({ now: () => new Date("2026-12-04T15:00:00.000Z"), queue: [found(owner(CPF_X, "   "))] });
  await s.service.configureDailyLimit(s.actor, s.userId, 2);
  const server = await http(s.service);
  try {
    const created = await server.post(`/impound-processes/${s.processId}/external-owner-lookup`, s.tenantId, s.userId);
    assert.equal(created.status, 201);
    assert.deepEqual([created.body.data.status, created.body.data.application, created.body.data.partyId, created.body.data.contactsAdded], ["FOUND", "NOT_APPLIED", null, null]);
    assert.equal(s.repository.parties.size, 0);
    assert.deepEqual([...s.repository.reservations.values()].map((r) => r.status), ["CONSUMED"]);
  } finally { await server.close(); }
});

test("T-K4m · memória, em sequência: o segundo liquidador rejeita reservation_already_settled e não grava (A13′; M23)", async () => {
  const now = new Date("2026-12-04T15:00:00.000Z");
  const s = setup({ now: () => now });
  await s.service.configureDailyLimit(s.actor, s.userId, 3);
  const common = (reservation: Reservation) => ({ tenantId: s.tenantId, userId: s.userId, processId: s.processId, source: "dublê", unitCost: UNIT_COST, currency: "BRL", reservation });
  const settledAs = (expected: "CONSUMED" | "RELEASED") => (e: unknown) => e instanceof ExternalLookupReservationSettledError && e.statusCode === 409 && e.code === "EXTERNAL_LOOKUP_RESERVATION_SETTLED" && e.reason === "reservation_already_settled" && e.settledAs === expected;

  const first = await s.repository.reserve(s.tenantId, s.userId, now, s.processId);
  await s.repository.recordFailure(common(first), "provider_unavailable");
  const partiesBefore = s.repository.parties.size;
  await assert.rejects(s.repository.recordResult({ ...common(first), result: found(owner(CPF_X)) }), settledAs("RELEASED"));
  await assert.rejects(s.repository.recordUnappliedResult({ ...common(first), result: found(owner(CPF_X)) }), settledAs("RELEASED"));
  assert.equal(s.repository.parties.size, partiesBefore, "o perdedor não cria pessoa");

  const second = await s.repository.reserve(s.tenantId, s.userId, now, s.processId);
  await s.repository.recordResult({ ...common(second), result: { status: "NOT_FOUND", opaqueResult: {} } });
  await assert.rejects(s.repository.recordResult({ ...common(second), result: { status: "NOT_FOUND", opaqueResult: {} } }), settledAs("CONSUMED"));

  assert.deepEqual(s.repository.calls.filter((call) => call.status !== "FAILED").map((call) => call.reservationId), [second.id], "uma respondida, só da reserva consumida");
  assert.deepEqual(s.repository.calls.filter((call) => call.status === "FAILED").map((call) => call.reservationId), [first.id]);
  assert.equal(s.repository.usageCount(s.tenantId, s.userId, "2026-12-04"), 1, "used = RESERVED + CONSUMED");
  assert.deepEqual([s.repository.reservations.get(first.id)!.status, s.repository.reservations.get(second.id)!.status], ["RELEASED", "CONSUMED"]);
});

test("T-S1 · nos 4 caminhos do serviço: no máximo 1 liquidação resolvida por reserva; recordFailure nunca depois de o provedor responder; o id é o de reserve (M26)", async () => {
  const now = new Date("2026-12-04T15:00:00.000Z");
  const paths: Array<{ name: string; result: VehicleRegistryLookupResult | Error; failResult: boolean; failUnapplied: boolean; expected: string[] }> = [
    { name: "sucesso", result: found(owner(CPF_X)), failResult: false, failUnapplied: false, expected: ["recordResult:ok"] },
    { name: "provedor falha", result: new Error("falha-sintetica"), failResult: false, failUnapplied: false, expected: ["recordFailure:ok"] },
    { name: "recordResult falha", result: found(owner(CPF_X)), failResult: true, failUnapplied: false, expected: ["recordResult:erro", "recordUnappliedResult:ok"] },
    { name: "as duas falham", result: found(owner(CPF_X)), failResult: true, failUnapplied: true, expected: ["recordResult:erro", "recordUnappliedResult:erro"] },
  ];
  for (const path of paths) {
    const base = setup({ now: () => now });
    const log: string[] = [];
    const ids = new Set<string>();
    let reserved = "";
    let responded = false;
    const wrap = (name: "recordResult" | "recordUnappliedResult" | "recordFailure", fail: boolean) => async (input: { reservation: { id: string } }, reason?: string) => {
      ids.add(input.reservation.id);
      if (name === "recordFailure") assert.equal(responded, false, `${path.name}: recordFailure depois da resposta`);
      if (fail) { log.push(`${name}:erro`); throw new Error(`${name}-falhou`); }
      const value = await (base.repository[name] as (i: unknown, r?: string) => Promise<unknown>).call(base.repository, input, reason);
      log.push(`${name}:ok`);
      return value;
    };
    const repository = Object.assign(Object.create(base.repository) as ExternalLookupRepository, {
      reserve: async (tenantId: string, userId: string, at: Date, processId: string) => { const r = await base.repository.reserve(tenantId, userId, at, processId); reserved = r.id; return r; },
      recordResult: wrap("recordResult", path.failResult),
      recordUnappliedResult: wrap("recordUnappliedResult", path.failUnapplied),
      recordFailure: wrap("recordFailure", false),
    });
    const inner = scripted([path.result]).provider;
    const provider: VehicleRegistryProvider = { ...inner, lookupOwnerByPlate: async (plate) => { const value = await inner.lookupOwnerByPlate(plate); responded = true; return value; } };
    const service = new ExternalLookupService(repository, provider, organizationWide, () => now);
    await service.configureDailyLimit(base.actor, base.userId, 2);
    await service.lookupOwner(base.actor, base.processId).catch(() => undefined);
    assert.deepEqual(log, path.expected, path.name);
    assert.ok(log.filter((entry) => entry.endsWith(":ok")).length <= 1, `${path.name}: no máximo 1 liquidação resolvida`);
    assert.deepEqual([...ids], [reserved], `${path.name}: o id é o de reserve`);
    if (path.name === "as duas falham") {
      assert.deepEqual([...base.repository.reservations.values()].map((r) => [r.status, r.processId, r.userId]), [["RESERVED", base.processId, base.userId]], "destino (iii)");
      assert.equal(base.repository.calls.length, 0);
    }
  }
});

test("T-Q1 · unsettledToday em L1 e L3 com uma reserva deixada RESERVED; no dia seguinte de SP sai do hoje (Emenda 2; M31, M32, M35)", async () => {
  let now = new Date("2026-12-04T15:00:00.000Z");
  const s = setup({ now: () => now, queue: [found(owner(CPF_X))] });
  await s.service.configureDailyLimit(s.actor, s.userId, 3);
  await s.service.lookupOwner(s.actor, s.processId);
  await s.repository.reserve(s.tenantId, s.userId, now, s.processId); // a órfã: reservada e nunca liquidada
  const read = async () => {
    const me = await s.service.getMyState(s.actor);
    const l3 = await s.service.listLimits(s.actor, undefined, undefined);
    return [me.usedToday, me.unsettledToday, me.remainingToday, l3.items[0]?.usedToday, l3.items[0]?.unsettledToday];
  };
  assert.deepEqual(await read(), [2, 1, 1, 2, 1]);
  now = new Date("2026-12-05T03:00:00.000Z");
  assert.deepEqual(await read(), [0, 0, 3, 0, 0], "a órfã de ontem não entra no hoje");
  assert.equal([...s.repository.reservations.values()].filter((r) => r.status === "RESERVED").length, 1, "e continua RESERVED");
});

test("T-L2c · matriz de permissões efetivas do catálogo pela rota e isolamento de organização", async () => {
  const s = setup({ now: () => new Date("2026-12-04T15:00:00.000Z") });
  let reads = 0;
  let contexts = 0;
  const spy = Object.assign(Object.create(s.repository) as ExternalLookupRepository, {
    listCallsByProcess: (...args: Parameters<ExternalLookupRepository["listCallsByProcess"]>) => { reads++; return s.repository.listCallsByProcess(...args); },
    getContext: (...args: Parameters<ExternalLookupRepository["getContext"]>) => { contexts++; return s.repository.getContext(...args); },
  });
  const service = new ExternalLookupService(spy, scripted([]).provider, organizationWide);
  const server = await http(service);
  try {
    const path = `/impound-processes/${s.processId}/external-owner-lookups`;
    for (const role of DEFAULT_ROLES) {
      const permitted = resolvePermissionsForRoles([role]).includes("parties:external_lookup");
      const before = { reads, contexts };
      const response = await server.get(path, s.tenantId, s.userId, role);
      assert.equal(response.status, permitted ? 200 : 403, role);
      assert.equal(contexts - before.contexts, permitted ? 1 : 0, `${role}: gate de objeto`);
      assert.equal(reads - before.reads, permitted ? 1 : 0, `${role}: leitura`);
    }
    const before = reads;
    const other = await server.get(path, randomUUID(), s.userId, "operator");
    assert.equal(other.status, 404);
    assert.equal(reads, before);
  } finally { await server.close(); }
});

test("T-L2d · rota reduz escopo antes de ler e expõe somente a allowlist", async () => {
  const now = new Date("2026-12-04T15:00:00.000Z");
  const s = setup({ now: () => now, queue: [found(owner(CPF_X))] });
  const yard = randomUUID();
  s.repository.seedProcess({ tenantId: s.tenantId, processId: s.processId, plate: PLATE, yardId: yard, authorityId: randomUUID() });
  await s.service.configureDailyLimit(s.actor, s.userId, 2);
  await s.service.lookupOwner(s.actor, s.processId);
  let reads = 0;
  const spy = Object.assign(Object.create(s.repository) as ExternalLookupRepository, {
    listCallsByProcess: (...args: Parameters<ExternalLookupRepository["listCallsByProcess"]>) => { reads++; return s.repository.listCallsByProcess(...args); },
  });
  const provider = scripted([]).provider;
  const outside = await http(new ExternalLookupService(spy, provider, { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: randomUUID() }] }));
  try {
    const response = await outside.get(`/impound-processes/${s.processId}/external-owner-lookups`, s.tenantId, s.userId);
    assert.equal(response.status, 403);
    assert.equal(response.body.error.reason, "scope_forbidden");
    assert.equal(reads, 0);
  } finally { await outside.close(); }
  const inside = await http(new ExternalLookupService(spy, provider, { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yard }] }));
  try {
    const response = await inside.get(`/impound-processes/${s.processId}/external-owner-lookups`, s.tenantId, s.userId);
    assert.equal(response.status, 200);
    assert.equal(reads, 1);
    assert.deepEqual(Object.keys(response.body.data).sort(), ["items", "nextCursor"]);
    assert.equal(response.body.data.items.length, 1);
    const item = response.body.data.items[0];
    assert.deepEqual(Object.keys(item).sort(), L2_ITEM_KEYS);
    assert.deepEqual(Object.keys(item.performedBy).sort(), ["name", "userId"]);
    const body = JSON.stringify(response.body);
    for (const secret of [PRIVATE, UNIT_COST, "BRL", s.tenantId, CPF_X, OWNER_NAME, PHONE, EMAIL]) assert.equal(body.includes(secret), false, secret);
  } finally { await inside.close(); }
});
