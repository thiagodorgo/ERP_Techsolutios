import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { InMemoryExternalLookupRepository } from "../../src/modules/parties/external-lookup/external-lookup.repository.js";
import { planExternalRestrictions } from "../../src/modules/parties/external-lookup/external-vehicle-lookup.apply.js";
import { ExternalVehicleLookupService } from "../../src/modules/parties/external-lookup/external-vehicle-lookup.service.js";
import { ExternalLookupService } from "../../src/modules/parties/external-lookup/external-lookup.service.js";
import { ExternalLookupError } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import type { VehicleRegistryProvider } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import { deriveBusinessDate } from "../../src/config/business-time.js";

const tenant = randomUUID(), otherTenant = randomUUID(), user = randomUUID(), processId = randomUUID();
const actor = { tenantId: tenant, userId: user, roles: ["operator"] as const, permissions: ["parties:external_lookup"] as const };
const scopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
const plate = "ABC1D23";
function fixture(result: "FOUND" | "NOT_FOUND" | "ERROR" | "TIMEOUT" = "FOUND", ready = true) {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenant, processId, plate });
  const counter = { vehicle: 0, owner: 0 };
  const provider: VehicleRegistryProvider = {
    ready, source: "synthetic", unitCost: "1.000000", vehicleUnitCost: "2.000000", currency: "BRL",
    async lookupOwnerByPlate() { counter.owner++; return { status: "NOT_FOUND", opaqueResult: {} }; },
    async lookupVehicleByPlate() {
      counter.vehicle++;
      if (result === "ERROR") throw new Error("provider down");
      if (result === "TIMEOUT") { const error = new Error("timed out"); error.name = "TimeoutError"; throw error; }
      if (result === "NOT_FOUND") return { status: "NOT_FOUND" };
      return { status: "FOUND", vehicle: { brand: "Marca", model: "Modelo", color: "Azul", year: 2020, chassis: "9BWZZZ377VT004251", renavam: "12345678901" }, restrictions: [], observedAt: new Date("2026-12-07T00:00:00Z") };
    },
  };
  const service = new ExternalVehicleLookupService(repository, provider, scopes);
  const owner = new ExternalLookupService(repository, provider, scopes);
  return { repository, service, owner, counter };
}
const action = () => randomUUID();
const errorIs = (status: number, reason: string) => (error: unknown) => error instanceof ExternalLookupError && error.statusCode === status && error.reason === reason;

test("[S1] UUIDs inválidos e processo de outra organização param antes da cota", async () => {
  const { service, repository, counter } = fixture();
  await assert.rejects(() => service.lookupVehicle(actor, "bad", action()), errorIs(422, "invalid_processId"));
  await assert.rejects(() => service.lookupVehicle(actor, processId, "bad"), errorIs(422, "invalid_client_action_id"));
  await assert.rejects(() => service.lookupVehicle({ ...actor, tenantId: otherTenant }, processId, action()), errorIs(404, "not_found"));
  assert.equal(repository.reservations.size, 0); assert.equal(counter.vehicle, 0);
});
test("[S2] escopo recusa antes de reservar e chamar", async () => {
  const { repository, counter } = fixture();
  repository.seedProcess({ tenantId: tenant, processId, plate, yardId: randomUUID() });
  const service = new ExternalVehicleLookupService(repository, { ready: true, source: "synthetic", unitCost: "1", vehicleUnitCost: "2", currency: "BRL", lookupOwnerByPlate: async () => ({ status: "NOT_FOUND", opaqueResult: {} }), lookupVehicleByPlate: async () => { counter.vehicle++; return { status: "NOT_FOUND" }; } }, { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: randomUUID() }] });
  await assert.rejects(() => service.lookupVehicle(actor, processId, action()), errorIs(403, "scope_forbidden"));
  assert.equal(repository.reservations.size, 0); assert.equal(counter.vehicle, 0);
});
test("[S3] processo em remoção não reserva nem chama", async () => {
  const { service, repository, counter } = fixture(); repository.seedProcess({ tenantId: tenant, processId, plate, status: "IN_REMOVAL" });
  await assert.rejects(() => service.lookupVehicle(actor, processId, action()), errorIs(409, "process_not_confirmed"));
  assert.equal(repository.reservations.size, 0); assert.equal(counter.vehicle, 0);
});
test("[S4] provedor Pending retorna 503 sem reserva e sem chamada", async () => {
  const { repository, counter } = fixture();
  const provider: VehicleRegistryProvider = { ready: false, source: "pending", unitCost: "0", vehicleUnitCost: "0", currency: "BRL", lookupOwnerByPlate: async () => ({ status: "NOT_FOUND", opaqueResult: {} }), lookupVehicleByPlate: async () => { counter.vehicle++; return { status: "NOT_FOUND" }; } };
  const service = new ExternalVehicleLookupService(repository, provider, scopes);
  await assert.rejects(() => service.lookupVehicle(actor, processId, action()), errorIs(503, "provider_unavailable"));
  assert.equal(repository.reservations.size, 0); assert.equal(repository.calls.length, 0); assert.equal(counter.vehicle, 0);
});
test("[S5] proprietário e veículo compartilham cota diária", async () => {
  const { repository, service, owner, counter } = fixture("NOT_FOUND");
  await assert.rejects(() => service.lookupVehicle(actor, processId, action()), errorIs(403, "daily_limit_not_configured"));
  await repository.setDailyLimit(tenant, user, 2, user);
  await owner.lookupOwner(actor, processId);
  await service.lookupVehicle(actor, processId, action());
  await assert.rejects(() => service.lookupVehicle(actor, processId, action()), errorIs(429, "daily_limit_reached"));
  assert.equal(counter.owner, 1); assert.equal(counter.vehicle, 1);
});
test("[S6] client_action_id repetido chama o provedor uma vez", async () => {
  const { repository, service, counter } = fixture("NOT_FOUND"); await repository.setDailyLimit(tenant, user, 3, user);
  const id = action(); await service.lookupVehicle(actor, processId, id);
  await assert.rejects(() => service.lookupVehicle(actor, processId, id), errorIs(409, "duplicate_client_action_id"));
  assert.equal(counter.vehicle, 1); assert.equal(repository.usageCount(tenant, user, deriveBusinessDate(new Date())), 1);
});
test("[S7] NOT_FOUND consome cota e guarda custo sem alterar ficha", async () => {
  const { repository, service } = fixture("NOT_FOUND"); await repository.setDailyLimit(tenant, user, 1, user);
  const before = structuredClone(repository.getSeededProcess(processId)); const result = await service.lookupVehicle(actor, processId, action());
  assert.equal(result.status, "NOT_FOUND"); assert.equal(result.vehicle, null); assert.equal(result.restrictions, null);
  assert.deepEqual(repository.getSeededProcess(processId), before); assert.equal(repository.reservations.values().next().value?.status, "CONSUMED");
});
test("[S8] falha do provedor devolve a cota e grava FAILED", async () => {
  const { repository, service } = fixture("ERROR"); await repository.setDailyLimit(tenant, user, 1, user);
  await assert.rejects(() => service.lookupVehicle(actor, processId, action()), errorIs(503, "provider_unavailable"));
  assert.equal(repository.reservations.values().next().value?.status, "RELEASED");
  assert.equal(repository.usageCount(tenant, user, deriveBusinessDate(new Date())), 0);
  assert.equal(repository.calls[0]?.status, "FAILED");
});
test("[S9] timeout guarda marcador privado timeout", async () => {
  const { repository, service } = fixture("TIMEOUT"); await repository.setDailyLimit(tenant, user, 1, user);
  await assert.rejects(() => service.lookupVehicle(actor, processId, action()), errorIs(503, "provider_unavailable"));
  assert.equal(repository.calls[0]?.failureReason, "timeout");
});
test("[S10] históricos de veículo e proprietário ficam separados", async () => {
  const { repository, service, owner } = fixture("NOT_FOUND"); await repository.setDailyLimit(tenant, user, 2, user);
  await owner.lookupOwner(actor, processId); await service.lookupVehicle(actor, processId, action());
  assert.equal((await repository.listCallsByProcess(tenant, processId, { limit: 20 })).items.length, 1);
  assert.equal((await service.listVehicleCalls(actor, processId, undefined, undefined)).items.length, 1);
});
const observedAt = new Date("2026-12-07T00:00:00Z"), now = new Date("2026-12-08T00:00:00Z");
const found = (restrictions: { code: string; description?: string }[], at = observedAt) =>
  ({ status: "FOUND" as const, vehicle: { brand: null, model: null, color: null, year: null, chassis: null, renavam: null }, restrictions, observedAt: at });
test("[13r-1] cada restrição é classificada, a desconhecida vira bloqueio e o texto do provedor não é gravado", () => {
  const drafts = planExternalRestrictions(found([
    { code: "outrasRestricoes1", description: "Restrição RENAJUD - Fulano Sintético" }, { code: "outrasRestricoes2", description: "Alienação fiduciária ao Banco Sintético" },
    { code: "outrasRestricoes3", description: "ROUBO/FURTO" }, { code: "outrasRestricoes4", description: "penhora" },
    { code: "restricaoAdminisrativa", description: "Texto novo do órgão" }, { code: "codigoSemTexto" },
    { code: "comunicacaoVenda", description: "Comunicada em 01/12/2026" },
  ]), now);
  assert.deepEqual(drafts, [
    { type: "RENAJUD", reason: "Informado pela consulta externa: Renajud.", validFrom: observedAt },
    { type: "FINANCING", reason: "Informado pela consulta externa: financiamento.", validFrom: observedAt },
    { type: "THEFT", reason: "Informado pela consulta externa: furto ou roubo.", validFrom: observedAt },
    { type: "JUDICIAL_CASE", reason: "Informado pela consulta externa: processo judicial.", validFrom: observedAt },
    { type: "BLOCK", reason: "Informado pela consulta externa: restrição a conferir.", validFrom: observedAt },
  ]);
  assert.deepEqual(planExternalRestrictions(found([{ code: "RENAJUD TRANSFERENCIA" }, { code: "ALIENACAO FIDUCIARIA" }]), now).map(({ type }) => type), ["RENAJUD", "FINANCING"], "código que já diz a restrição");
  assert.deepEqual(planExternalRestrictions({ status: "NOT_FOUND" }, now), []);
  assert.deepEqual(planExternalRestrictions(found([{ code: "comunicacaoVenda", description: "Comunicada" }]), now), [], "comunicação de venda não é restrição");
  assert.deepEqual(planExternalRestrictions(found([{ code: "outrasRestricoes1", description: "Nada consta de RENAJUD" }, { code: "outrasRestricoes2", description: "Sem restrição de roubo" }]), now), []);
  assert.deepEqual(planExternalRestrictions(found([{ code: "x" }], new Date("2027-01-01T00:00:00Z")), now)[0]?.validFrom, now, "data à frente do relógio não deixa a restrição inativa");
});
test("[13r-2] a consulta grava a restrição uma vez; repetir não duplica e não encontrar não apaga", async () => {
  const { repository } = fixture(); await repository.setDailyLimit(tenant, user, 5, user);
  let answer: Awaited<ReturnType<VehicleRegistryProvider["lookupVehicleByPlate"]>> = found([{ code: "outrasRestricoes1", description: "RENAJUD" }]);
  const service = new ExternalVehicleLookupService(repository, { ready: true, source: "synthetic", unitCost: "1", vehicleUnitCost: "2", currency: "BRL",
    lookupOwnerByPlate: async () => ({ status: "NOT_FOUND", opaqueResult: {} }), lookupVehicleByPlate: async () => answer }, scopes);
  const saved = () => repository.externalRestrictions.map((item) => [item.tenantId, item.processId, item.type]);
  const result = await service.lookupVehicle(actor, processId, action());
  assert.deepEqual(result.restrictions, [{ code: "outrasRestricoes1" }], "a resposta segue só com o código");
  await service.lookupVehicle(actor, processId, action());
  answer = { status: "NOT_FOUND" }; await service.lookupVehicle(actor, processId, action());
  answer = found([]); await service.lookupVehicle(actor, processId, action());
  assert.deepEqual(saved(), [[tenant, processId, "RENAJUD"]]);
});
test("[13r-3] provedor desligado não grava restrição", async () => {
  const { repository, service, counter } = fixture("FOUND", false); await repository.setDailyLimit(tenant, user, 1, user);
  await assert.rejects(() => service.lookupVehicle(actor, processId, action()), errorIs(503, "provider_unavailable"));
  assert.deepEqual([counter.vehicle, repository.externalRestrictions.length], [0, 0]);
});
test("[S11] módulo de consulta não acessa identidade agregadora", () => {
  for (const file of ["external-vehicle-lookup.service.ts", "external-vehicle-lookup.apply.ts", "external-vehicle-lookup.types.ts", "external-lookup-prisma.repository.ts", "external-lookup.repository.ts"]) {
    const source = readFileSync(join(process.cwd(), "src/modules/parties/external-lookup", file), "utf8");
    assert.equal(/thirdPartyVehicleIdentity|third_party_vehicle_identit|vehicle-identities/.test(source), false, file);
  }
});
