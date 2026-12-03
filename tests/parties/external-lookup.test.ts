import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryExternalLookupRepository } from "../../src/modules/parties/external-lookup/external-lookup.repository.js";
import { ExternalLookupService } from "../../src/modules/parties/external-lookup/external-lookup.service.js";
import type { VehicleRegistryProvider } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import { ExternalLookupError } from "../../src/modules/parties/external-lookup/external-lookup.types.js";

const tenantA = randomUUID();
const tenantB = randomUUID();
const tenantC = randomUUID();
const userA = randomUUID();
const userB = randomUUID();
const processA = randomUUID();

function actor(tenantId = tenantA, userId = userA) {
  return { tenantId, userId, roles: ["operator"] as const, permissions: ["parties:external_lookup"] as const };
}

function provider(counter: { calls: number }): VehicleRegistryProvider {
  return {
    source: "fake-registry",
    unitCost: "1.250000",
    currency: "BRL",
    async lookupOwnerByPlate(plate) {
      counter.calls += 1;
      assert.equal(plate, "ABC1D23");
      return {
        status: "FOUND",
        owner: {
          displayName: "Pessoa Sintética da Base",
          documentType: "NONE",
          address: { street: "Via Sintética", city: "Cidade Sintética", state: "SP", postalCode: "01001000" },
          phone: "00000000000",
        },
        opaqueResult: { providerReference: "fixture-1", privateField: "never-returned" },
      };
    },
  };
}

test("consulta falha fechada sem teto e não chama o provedor pago", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const counter = { calls: 0 };
  const service = new ExternalLookupService(repository, provider(counter));
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 403 && error.reason === "daily_limit_not_configured");
  assert.equal(counter.calls, 0);
});

test("teto é por organização e usuário, bloqueia no dia e reinicia na data UTC seguinte", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const counter = { calls: 0 };
  let now = new Date("2026-12-03T10:00:00.000Z");
  const service = new ExternalLookupService(repository, provider(counter), () => now);
  await service.configureDailyLimit(actor(), userA, 1);
  await service.configureDailyLimit(actor(), userB, 1);
  assert.equal((await service.lookupOwner(actor(), processA)).remainingToday, 0);
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 429);
  assert.equal((await service.lookupOwner(actor(tenantA, userB), processA)).remainingToday, 0);
  now = new Date("2026-12-04T00:00:00.000Z");
  assert.equal((await service.lookupOwner(actor(), processA)).remainingToday, 0);
  assert.equal(counter.calls, 3);
});

test("resultado externo acrescenta contato sem sobrescrever cadastro do operador e fica privado", async () => {
  const repository = new InMemoryExternalLookupRepository();
  const partyId = randomUUID();
  repository.seedParty({ id: partyId, tenantId: tenantA, displayName: "Pessoa Informada pela Operação", contacts: [{ kind: "PHONE", source: "operator", phone: "11111111111" }] });
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23", ownerPartyId: partyId });
  const service = new ExternalLookupService(repository, provider({ calls: 0 }));
  await service.configureDailyLimit(actor(), userA, 2);
  const result = await service.lookupOwner(actor(), processA);
  const party = repository.parties.get(partyId)!;
  assert.equal(result.partyId, partyId);
  assert.equal(result.partyCreated, false);
  assert.equal(result.contactsAdded, 2);
  assert.equal(party.displayName, "Pessoa Informada pela Operação");
  assert.deepEqual(party.contacts[0], { kind: "PHONE", source: "operator", phone: "11111111111" });
  assert.equal(JSON.stringify(result).includes("privateField"), false);
  assert.equal(repository.privateResults[0]?.privateField, "never-returned");
});

test("processo de outra organização é 404 e não consome nem chama o provedor", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const counter = { calls: 0 };
  const service = new ExternalLookupService(repository, provider(counter));
  await service.configureDailyLimit(actor(tenantB), userA, 1);
  await service.configureDailyLimit(actor(tenantC), userA, 1);
  await assert.rejects(() => service.lookupOwner(actor(tenantB), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 404);
  await assert.rejects(() => service.lookupOwner(actor(tenantC), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 404);
  assert.equal(counter.calls, 0);
});

test("falha do provedor é registrada sem segredo ou payload e devolve 503 sanitizado", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const failing: VehicleRegistryProvider = { source: "fake-registry", unitCost: "1.250000", currency: "BRL", async lookupOwnerByPlate() { throw new Error("secret-value-from-provider"); } };
  const service = new ExternalLookupService(repository, failing);
  await service.configureDailyLimit(actor(), userA, 1);
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 503 && !error.message.includes("secret-value"));
  assert.equal(repository.outcomes[0]?.status, "FAILED");
});
