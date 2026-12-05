import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { deriveBusinessDate } from "../../src/config/business-time.js";
import { InMemoryExternalLookupRepository } from "../../src/modules/parties/external-lookup/external-lookup.repository.js";
import { ExternalLookupService } from "../../src/modules/parties/external-lookup/external-lookup.service.js";
import type { VehicleRegistryProvider, VehicleRegistryVehicleResult } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import { ExternalLookupError } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import { ExternalVehicleLookupService } from "../../src/modules/parties/external-lookup/external-vehicle-lookup.service.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-13a1 §8.2 — serviço REAL + repositório em memória + provedor dublê (molde da irmã
// tests/parties/external-lookup.test.ts). Prende os 7 portões do §3.2 sem efeito colateral (A1.1),
// a cota única com a consulta de proprietário (A1.2), a idempotência por client_action_id (A1.3),
// NOT_FOUND (A1.7), falha do provedor (A1.8), históricos separados (A1.13) e a prova estática de
// que o módulo não cita as tabelas de identidade (A1.6). Dados só sintéticos.
// -----------------------------------------------------------------------------------------------

const tenantA = randomUUID();
const tenantB = randomUUID();
const userA = randomUUID();
const processA = randomUUID();
const NOW = new Date("2026-12-04T15:00:00.000Z"); // dia de negócio SP 2026-12-04, longe do relógio real
const DAY = deriveBusinessDate(NOW);
const OWNER_COST = "1.250000";
const VEHICLE_COST = "2.750000";

const FOUND_VEHICLE: VehicleRegistryVehicleResult = {
  status: "FOUND",
  vehicle: { chassis: "9BWZZZ3778332011", renavam: "12345678901", brand: "Marca Externa", model: "Modelo Externo", color: "Vermelho", year: 2020, ownerName: "Pessoa Sintética da Base" },
  restrictions: [{ code: "RJ-1" }],
  observedAt: "2026-12-01T10:00:00Z",
};

function actor(tenantId = tenantA, userId = userA) {
  return { tenantId, userId, roles: ["operator"] as const, permissions: ["parties:external_lookup"] as const };
}
function scopeReader(grants: ReadonlyArray<{ scope_type: string; yard_id?: string | null; jurisdiction_profile_id?: string | null }>) {
  return { listByUserForTenant: async () => grants };
}
const organizationWide = scopeReader([{ scope_type: "ORGANIZATION" }]);

type Counters = { ownerCalls: number; vehicleCalls: number };
function provider(counters: Counters, options: { ready?: boolean; vehicle?: () => VehicleRegistryVehicleResult } = {}): VehicleRegistryProvider {
  return {
    ready: options.ready ?? true,
    source: "fake-registry",
    unitCost: OWNER_COST,
    vehicleUnitCost: VEHICLE_COST,
    currency: "BRL",
    async lookupOwnerByPlate() {
      counters.ownerCalls += 1;
      return { status: "NOT_FOUND", opaqueResult: {} };
    },
    async lookupVehicleByPlate() {
      counters.vehicleCalls += 1;
      const value = options.vehicle ? options.vehicle() : FOUND_VEHICLE;
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

function world(overrides: { status?: string; plate?: string; yardId?: string | null } = {}) {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: overrides.plate ?? "ABC1D23", status: overrides.status ?? "ACTIVE_CUSTODY", yardId: overrides.yardId ?? null });
  repository.seedUser(tenantA, userA, "Operador Sintético");
  return repository;
}
function services(repository: InMemoryExternalLookupRepository, counters: Counters, options: { ready?: boolean; vehicle?: () => VehicleRegistryVehicleResult; scopes?: ReturnType<typeof scopeReader> } = {}) {
  const dublê = provider(counters, options);
  const scopes = options.scopes ?? organizationWide;
  return {
    vehicle: new ExternalVehicleLookupService(repository, dublê, scopes, () => NOW),
    owner: new ExternalLookupService(repository, dublê, scopes, () => NOW),
  };
}
const isLookupError = (statusCode: number, reason?: string) => (error: unknown) =>
  error instanceof ExternalLookupError && error.statusCode === statusCode && (reason === undefined || error.reason === reason);
function assertNoEffect(repository: InMemoryExternalLookupRepository, counters: Counters, label: string) {
  assert.equal(counters.vehicleCalls, 0, `${label}: provedor não é chamado`);
  assert.equal(repository.reservations.size, 0, `${label}: nenhuma reserva nasce`);
  assert.equal(repository.calls.length, 0, `${label}: nenhuma linha de chamada nasce`);
}

test("[S1] portões: processId e client_action_id inválidos → 422; outra organização → 404; sem placa → 422 (A1.1)", async () => {
  const repository = world();
  const counters = { ownerCalls: 0, vehicleCalls: 0 };
  const { vehicle } = services(repository, counters);
  await repository.setDailyLimit(tenantA, userA, 5, userA);
  await assert.rejects(() => vehicle.lookupVehicle(actor(), "não-é-uuid", randomUUID()), isLookupError(422, "invalid_processId"));
  assertNoEffect(repository, counters, "[S1] processId");
  await assert.rejects(() => vehicle.lookupVehicle(actor(), processA, undefined), isLookupError(422, "invalid_client_action_id"));
  await assert.rejects(() => vehicle.lookupVehicle(actor(), processA, "123e4567-e89b-12d3-a456-42661417400"), isLookupError(422, "invalid_client_action_id"));
  assertNoEffect(repository, counters, "[S1] client_action_id");
  await assert.rejects(() => vehicle.lookupVehicle(actor(tenantB), processA, randomUUID()), isLookupError(404, "not_found"));
  assertNoEffect(repository, counters, "[S1] outra organização");
  const semPlaca = world({ plate: "inválida" });
  const contadoresSemPlaca = { ownerCalls: 0, vehicleCalls: 0 };
  const servicoSemPlaca = services(semPlaca, contadoresSemPlaca).vehicle;
  await assert.rejects(() => servicoSemPlaca.lookupVehicle(actor(), processA, randomUUID()), isLookupError(422, "plate_required"));
  assertNoEffect(semPlaca, contadoresSemPlaca, "[S1] sem placa");
});

test("[S2] portão de escopo → 403 scope_forbidden, 0 reserva, 0 chamada ao provedor (A1.1, A1.12)", async () => {
  const yardDoProcesso = randomUUID();
  const repository = world({ yardId: yardDoProcesso });
  const counters = { ownerCalls: 0, vehicleCalls: 0 };
  const { vehicle } = services(repository, counters, { scopes: scopeReader([{ scope_type: "YARD", yard_id: randomUUID() }]) });
  await repository.setDailyLimit(tenantA, userA, 5, userA);
  await assert.rejects(() => vehicle.lookupVehicle(actor(), processA, randomUUID()), isLookupError(403, "scope_forbidden"));
  assertNoEffect(repository, counters, "[S2] POST");
  await assert.rejects(() => vehicle.listProcessVehicleCalls(actor(), processA, undefined, undefined), isLookupError(403, "scope_forbidden"));
  assert.equal(counters.vehicleCalls, 0, "[S2] GET também não chama o provedor");
  // controle: com o pátio certo, passa do portão
  const liberado = services(repository, counters, { scopes: scopeReader([{ scope_type: "YARD", yard_id: yardDoProcesso }]) }).vehicle;
  const resultado = await liberado.lookupVehicle(actor(), processA, randomUUID());
  assert.equal(resultado.status, "FOUND");
  assert.equal(counters.vehicleCalls, 1);
});

test("[S3] portão de processo não confirmado → 409, 0 reserva, 0 chamada (A1.1)", async () => {
  const repository = world({ status: "IN_REMOVAL" });
  const counters = { ownerCalls: 0, vehicleCalls: 0 };
  const { vehicle } = services(repository, counters);
  await repository.setDailyLimit(tenantA, userA, 5, userA);
  await assert.rejects(() => vehicle.lookupVehicle(actor(), processA, randomUUID()), isLookupError(409, "process_not_confirmed"));
  assertNoEffect(repository, counters, "[S3]");
});

test("[S4] portão de provedor não pronto → 503 antes de gastar: 0 reserva, 0 linha (A1.1)", async () => {
  const repository = world();
  const counters = { ownerCalls: 0, vehicleCalls: 0 };
  const { vehicle } = services(repository, counters, { ready: false });
  await repository.setDailyLimit(tenantA, userA, 5, userA);
  await assert.rejects(() => vehicle.lookupVehicle(actor(), processA, randomUUID()), isLookupError(503, "provider_unavailable"));
  assertNoEffect(repository, counters, "[S4]");
});

test("[S5] cota única com a consulta de proprietário; sem teto → 403; teto → 429 (A1.2)", async () => {
  const semTeto = world();
  const contadores = { ownerCalls: 0, vehicleCalls: 0 };
  const semTetoServices = services(semTeto, contadores);
  await assert.rejects(() => semTetoServices.vehicle.lookupVehicle(actor(), processA, randomUUID()), isLookupError(403, "daily_limit_not_configured"));
  assertNoEffect(semTeto, contadores, "[S5] sem teto");

  const repository = world();
  const counters = { ownerCalls: 0, vehicleCalls: 0 };
  const { vehicle, owner } = services(repository, counters);
  await repository.setDailyLimit(tenantA, userA, 2, userA);
  const dono = await owner.lookupOwner(actor(), processA);
  assert.equal(dono.remainingToday, 1, "a consulta de proprietário consome a MESMA cota");
  assert.equal(repository.usageCount(tenantA, userA, DAY), 1);
  const veiculo = await vehicle.lookupVehicle(actor(), processA, randomUUID());
  assert.equal(veiculo.remainingToday, 0);
  assert.equal(repository.usageCount(tenantA, userA, DAY), 2);
  await assert.rejects(() => vehicle.lookupVehicle(actor(), processA, randomUUID()), isLookupError(429, "daily_limit_reached"));
  await assert.rejects(() => owner.lookupOwner(actor(), processA), isLookupError(429, "daily_limit_reached"));
  assert.equal(counters.ownerCalls, 1, "a terceira tentativa de qualquer tipo não alcança o provedor");
  assert.equal(counters.vehicleCalls, 1);
});

test("[S6] mesmo client_action_id: provedor chamado 1 vez; 409 duplicate_client_action_id; uso sobe 1 (A1.3)", async () => {
  const repository = world();
  const counters = { ownerCalls: 0, vehicleCalls: 0 };
  const { vehicle } = services(repository, counters);
  await repository.setDailyLimit(tenantA, userA, 5, userA);
  const clientActionId = randomUUID();
  const primeira = await vehicle.lookupVehicle(actor(), processA, clientActionId);
  assert.equal(primeira.status, "FOUND");
  await assert.rejects(() => vehicle.lookupVehicle(actor(), processA, clientActionId), isLookupError(409, "duplicate_client_action_id"));
  assert.equal(counters.vehicleCalls, 1, "a repetição cai ANTES do provedor — nunca se paga duas vezes pela mesma ação");
  assert.equal(repository.usageCount(tenantA, userA, DAY), 1, "a tentativa repetida não incrementa o uso do dia");
  assert.equal(repository.calls.length, 1);
  const segunda = await vehicle.lookupVehicle(actor(), processA, randomUUID());
  assert.equal(segunda.status, "FOUND");
  assert.equal(counters.vehicleCalls, 2, "outra ação, de propósito, paga de novo");
  assert.equal(repository.usageCount(tenantA, userA, DAY), 2);
});

test("[S7] NOT_FOUND consome cota, grava custo de veículo, não toca a ficha (A1.7, A1.10)", async () => {
  const repository = world();
  const counters = { ownerCalls: 0, vehicleCalls: 0 };
  const { vehicle } = services(repository, counters, { vehicle: () => ({ status: "NOT_FOUND" }) });
  await repository.setDailyLimit(tenantA, userA, 1, userA);
  const custosVistos: string[] = [];
  const original = repository.recordVehicleResult.bind(repository);
  repository.recordVehicleResult = async (input) => { custosVistos.push(input.unitCost, input.currency); return original(input); };
  const resultado = await vehicle.lookupVehicle(actor(), processA, randomUUID());
  assert.equal(resultado.status, "NOT_FOUND");
  assert.equal(resultado.vehicleApplication, null);
  assert.deepEqual(resultado.filledFields, []);
  assert.equal(resultado.vehicle, null, "desconhecido, nunca inventado");
  assert.equal(resultado.restrictions, null);
  assert.equal(resultado.observedAt, null);
  assert.deepEqual(custosVistos, [VEHICLE_COST, "BRL"], "a linha privada grava o custo de VEÍCULO, não o de proprietário");
  assert.deepEqual(repository.readVehicleFicha(processA), { vehicleUnidentified: false, vehicleChassis: null, vehicleRenavam: null, vehicleBrand: null, vehicleModel: null, vehicleColor: null, vehicleYear: null }, "a ficha não é tocada");
  assert.equal(repository.usageCount(tenantA, userA, DAY), 1, "a cota é consumida");
  assert.equal([...repository.reservations.values()][0]?.status, "CONSUMED");
  assert.equal(repository.calls[0]?.lookupKind, "VEHICLE");
  assert.equal(repository.calls[0]?.vehicleApplication, null);
});

test("[S8] falha do provedor devolve a cota no dia congelado e grava FAILED; a ficha não muda (A1.8)", async () => {
  const repository = world();
  const counters = { ownerCalls: 0, vehicleCalls: 0 };
  const { vehicle } = services(repository, counters, { vehicle: () => new Error("falha-sintetica-do-provedor") as unknown as VehicleRegistryVehicleResult });
  await repository.setDailyLimit(tenantA, userA, 1, userA);
  await assert.rejects(() => vehicle.lookupVehicle(actor(), processA, randomUUID()), (error: unknown) => {
    assert.ok(error instanceof ExternalLookupError);
    assert.equal(error.statusCode, 503);
    assert.equal(error.reason, "provider_unavailable");
    assert.equal(error.message.includes("falha-sintetica"), false, "o erro público é sanitizado");
    return true;
  });
  assert.equal([...repository.reservations.values()][0]?.status, "RELEASED", "a reserva volta");
  assert.equal(repository.usageCount(tenantA, userA, DAY), 0, "a cota é devolvida no dia congelado da reserva");
  assert.equal(repository.calls[0]?.status, "FAILED");
  assert.equal(repository.calls[0]?.failureReason, "provider_unavailable");
  assert.equal(repository.calls[0]?.lookupKind, "VEHICLE");
  assert.equal(repository.fichaEvents.length, 0);
});

test("[S9] tempo esgotado guarda o marcador privado timeout (A1.8)", async () => {
  const repository = world();
  const counters = { ownerCalls: 0, vehicleCalls: 0 };
  const tempoEsgotado = () => {
    const error = new Error("tempo esgotado no provedor");
    error.name = "TimeoutError";
    return error as unknown as VehicleRegistryVehicleResult;
  };
  const { vehicle } = services(repository, counters, { vehicle: tempoEsgotado });
  await repository.setDailyLimit(tenantA, userA, 1, userA);
  await assert.rejects(() => vehicle.lookupVehicle(actor(), processA, randomUUID()), isLookupError(503, "provider_unavailable"));
  assert.equal(repository.calls[0]?.failureReason, "timeout", "o registro PRIVADO guarda o marcador de conferência com a fatura (decisão de 04/12)");
  assert.equal([...repository.reservations.values()][0]?.status, "RELEASED");
  assert.equal(repository.usageCount(tenantA, userA, DAY), 0);
});

test("[S10] históricos separados por tipo, com paginação de ordem estável (A1.13)", async () => {
  const repository = world();
  const counters = { ownerCalls: 0, vehicleCalls: 0 };
  const { vehicle, owner } = services(repository, counters);
  await repository.setDailyLimit(tenantA, userA, 5, userA);
  const dono = await owner.lookupOwner(actor(), processA);
  const veiculo1 = await vehicle.lookupVehicle(actor(), processA, randomUUID());
  const veiculo2 = await vehicle.lookupVehicle(actor(), processA, randomUUID());

  const historicoVeiculo = await vehicle.listProcessVehicleCalls(actor(), processA, undefined, undefined);
  assert.deepEqual(historicoVeiculo.items.map((item) => item.id).sort(), [veiculo1.id, veiculo2.id].sort(), "o histórico de veículo lista SÓ chamadas de veículo");
  assert.equal(historicoVeiculo.items.some((item) => item.id === dono.id), false);
  const historicoDono = await owner.listProcessCalls(actor(), processA, undefined, undefined);
  assert.deepEqual(historicoDono.items.map((item) => item.id), [dono.id], "o histórico de proprietário lista SÓ chamadas de proprietário");

  for (const item of historicoVeiculo.items) {
    assert.deepEqual(Object.keys(item).sort(), ["failureReason", "filledFields", "id", "observedAt", "occurredAt", "performedBy", "restrictions", "source", "status", "vehicle", "vehicleApplication"], "allowlist exata do item (§3.7)");
    assert.deepEqual(item.performedBy, { userId: userA, name: "Operador Sintético" });
  }

  // paginação de ordem estável: occurred_at DESC, id DESC — duas leituras dão a mesma sequência
  const pagina1 = await vehicle.listProcessVehicleCalls(actor(), processA, 1, undefined);
  assert.equal(pagina1.items.length, 1);
  assert.ok(pagina1.nextCursor, "tem próxima página");
  const pagina2 = await vehicle.listProcessVehicleCalls(actor(), processA, 1, pagina1.nextCursor);
  assert.equal(pagina2.items.length, 1);
  assert.equal(pagina2.nextCursor, null);
  assert.notEqual(pagina1.items[0]?.id, pagina2.items[0]?.id, "páginas disjointes");
  const releitura1 = await vehicle.listProcessVehicleCalls(actor(), processA, 1, undefined);
  const releitura2 = await vehicle.listProcessVehicleCalls(actor(), processA, 1, pagina1.nextCursor);
  assert.equal(releitura1.items[0]?.id, pagina1.items[0]?.id, "ordem estável entre leituras");
  assert.equal(releitura2.items[0]?.id, pagina2.items[0]?.id);
  assert.equal(counters.vehicleCalls, 2, "a leitura não chama o provedor nem reserva");
});

test("[S11] estático: nenhum arquivo do módulo cita as tabelas de identidade nem importa o módulo de identidades (A1.6)", () => {
  const moduleDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/modules/parties/external-lookup");
  const files = readdirSync(moduleDir).filter((file) => file.endsWith(".ts"));
  assert.ok(files.length >= 12, "o diretório do módulo existe e tem os arquivos");
  for (const file of files) {
    const text = readFileSync(path.join(moduleDir, file), "utf8");
    assert.equal(text.includes("thirdPartyVehicleIdentity"), false, `${file} não pode citar o modelo Prisma de identidade`);
    assert.equal(text.includes("third_party_vehicle_identit"), false, `${file} não pode citar a tabela de identidade/mescla`);
    assert.equal(text.includes("vehicle-identities"), false, `${file} não pode importar o módulo de identidades`);
  }
});
