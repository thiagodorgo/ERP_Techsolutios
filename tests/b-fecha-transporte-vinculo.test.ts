import assert from "node:assert/strict";
import test from "node:test";
import { ProviderVehicleService } from "../src/modules/provider-vehicles/provider-vehicle.service.js";
import type { ProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle.repository.js";
import type { ProviderVehicleActorContext } from "../src/modules/provider-vehicles/provider-vehicle.types.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const vehicleId = "22222222-2222-4222-8222-222222222222";
const transporterId = "33333333-3333-4333-8333-333333333333";
const actor: ProviderVehicleActorContext = { tenantId, userId: vehicleId, roles: [], permissions: [] };

// O serviço só atende com o leitor de alcance (B-SEG-RECORTE-PATIO F10a): aqui, a organização inteira.
const organizationReader = {
  readEffectiveReachForTenant: async () => ({
    organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>(),
  }),
} as unknown as ConstructorParameters<typeof ProviderVehicleService>[2];

test("CA-08: PATCH encaminha vínculo e retirada explícita", async () => {
  const received: unknown[] = [];
  const vehicle = { id: vehicleId, tenantId, plate: "ABC1234", kind: "RAMPA", isActive: true, createdAt: new Date(), updatedAt: new Date() };
  const repository = {
    findVisibleById: async () => vehicle,
    update: async (input: unknown) => { received.push(input); return vehicle; },
  } as unknown as ProviderVehicleRepository;
  const service = new ProviderVehicleService(repository, undefined, organizationReader);
  await service.update(actor, vehicleId, { transporterPartyId: transporterId });
  await service.update(actor, vehicleId, { transporterPartyId: null });
  await service.update(actor, vehicleId, {});
  assert.deepEqual(received.map((input) => (input as Record<string, unknown>).transporterPartyId), [transporterId, null, undefined]);
});

test("CA-08: vínculo em memória valida organização e permite limpar sem alterar os demais campos", async () => {
  const { InMemoryProviderVehicleRepository } = await import("../src/modules/provider-vehicles/provider-vehicle.repository.js");
  const { getMemorySupplierRepositoryForTests } = await import("../src/modules/suppliers/supplier.service.js");
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, vehicleId, { type: "ORGANIZATION", resourceId: null });
  const repository = new InMemoryProviderVehicleRepository(async () => () => true, async (tenant, party) => tenant === tenantId && party === transporterId);
  const vehicle = repository.seedLegacyForTests({ tenantId, plate: "ABC1234", kind: "RAMPA" });
  const base = { tenantId, vehicleId: vehicle.id, actorUserId: vehicleId };
  const linked = await repository.update({ ...base, transporterPartyId: transporterId });
  assert.equal(linked?.transporterPartyId, transporterId);
  const untouched = await repository.update({ ...base, kind: "MUNK" });
  assert.equal(untouched?.transporterPartyId, transporterId);
  await assert.rejects(repository.update({ ...base, transporterPartyId: vehicleId }), (error: unknown) =>
    typeof error === "object" && error !== null && "reason" in error && error.reason === "transporter_not_found");
  assert.equal((await repository.findById(tenantId, vehicle.id))?.transporterPartyId, transporterId);
  const cleared = await repository.update({ ...base, transporterPartyId: null });
  assert.equal(cleared?.transporterPartyId, undefined);
});

// d1vinculoreboque-2712 (F3b, contrato de entrada): `transporterPartyId` e `transporter_party_id` são DOIS NOMES
// da MESMA instrução. Com as duas chaves presentes, só instruções equivalentes (depois do parser habitual) são
// aceitas; conflito é recusado com 400 ANTES de persistir, e o vínculo atual permanece no cadastro. A base
// escolhia a chave camelCase e, com `null` nela, removia o vínculo em silêncio.
const previousTransporterId = "44444444-4444-4444-8444-444444444444";
const otherTransporterId = "55555555-5555-4555-8555-555555555555";

function statefulRepository(initialTransporter?: string) {
  let current: Record<string, unknown> = {
    id: vehicleId, tenantId, plate: "ABC1234", kind: "RAMPA", isActive: true,
    transporterPartyId: initialTransporter, createdAt: new Date(), updatedAt: new Date(),
  };
  const received: Array<Record<string, unknown>> = [];
  const repository = {
    findVisibleById: async () => current,
    update: async (input: Record<string, unknown>) => {
      received.push(input);
      if (input.transporterPartyId !== undefined) current = { ...current, transporterPartyId: input.transporterPartyId };
      return current;
    },
  } as unknown as ProviderVehicleRepository;
  return { repository, received };
}

function isConflict400(error: unknown): boolean {
  return typeof error === "object" && error !== null
    && (error as { statusCode?: number }).statusCode === 400
    && (error as { code?: string }).code === "PROVIDER_VEHICLE_INVALID"
    && (error as { reason?: string }).reason === "transporter_conflicting_fields";
}

test("T-REB-VINC-01 · CA-08: PATCH com null num nome e UUID válido no outro → 400, e o vínculo anterior permanece", async () => {
  const { repository, received } = statefulRepository(previousTransporterId);
  const service = new ProviderVehicleService(repository, undefined, organizationReader);
  await assert.rejects(
    service.update(actor, vehicleId, { transporterPartyId: null, transporter_party_id: transporterId }),
    isConflict400,
  );
  assert.equal(received.length, 0, "o conflito tem de ser recusado antes de persistir");
  const after = await service.get(actor, vehicleId);
  assert.equal(after.transporterPartyId, previousTransporterId, "o GET depois do 400 mantém o vínculo anterior");
});

test("CA-08: UUIDs diferentes nos dois nomes → 400; ordem invertida (UUID + null) também", async () => {
  const { repository, received } = statefulRepository(previousTransporterId);
  const service = new ProviderVehicleService(repository, undefined, organizationReader);
  await assert.rejects(
    service.update(actor, vehicleId, { transporterPartyId: transporterId, transporter_party_id: otherTransporterId }),
    isConflict400,
  );
  await assert.rejects(
    service.update(actor, vehicleId, { transporterPartyId: transporterId, transporter_party_id: null }),
    isConflict400,
  );
  assert.equal(received.length, 0, "nenhum conflito pode chegar ao repositório");
  assert.equal((await service.get(actor, vehicleId)).transporterPartyId, previousTransporterId);
});

test("CA-08: os dois nomes com a mesma instrução são aceitos; um alias de cada vez também", async () => {
  const { repository, received } = statefulRepository(undefined);
  const service = new ProviderVehicleService(repository, undefined, organizationReader);
  // Mesmo UUID nos dois nomes: instrução equivalente, aceita.
  await service.update(actor, vehicleId, { transporterPartyId: transporterId, transporter_party_id: transporterId });
  // null nos dois nomes: a mesma instrução de retirada, aceita.
  await service.update(actor, vehicleId, { transporterPartyId: null, transporter_party_id: null });
  // Só o alias snake_case.
  await service.update(actor, vehicleId, { transporter_party_id: transporterId });
  // Só o nome camelCase.
  await service.update(actor, vehicleId, { transporterPartyId: null });
  assert.deepEqual(
    received.map((input) => input.transporterPartyId),
    [transporterId, null, transporterId, null],
  );
});

test("CA-08: POST com instruções conflitantes nos dois nomes → 400 antes de criar", async () => {
  const created: Array<Record<string, unknown>> = [];
  const repository = {
    create: async (input: Record<string, unknown>) => {
      created.push(input);
      return { ...input, id: vehicleId, isActive: true, createdAt: new Date(0), updatedAt: new Date(0) };
    },
  } as unknown as ProviderVehicleRepository;
  const service = new ProviderVehicleService(repository, undefined, organizationReader);
  const base = { plate: "ABC1234", kind: "RAMPA", supplierId: vehicleId, yardId: vehicleId, authorizedUntil: "2030-01-01" };
  await assert.rejects(
    service.create(actor, { ...base, transporterPartyId: null, transporter_party_id: transporterId }),
    isConflict400,
  );
  assert.equal(created.length, 0, "o conflito tem de ser recusado antes de criar");
  // Os dois nomes com a mesma instrução no POST: aceito.
  await service.create(actor, { ...base, transporterPartyId: transporterId, transporter_party_id: transporterId });
  assert.equal(created[0]?.transporterPartyId, transporterId);
});

test("CA-08: POST encaminha o transportador e o DTO devolve o vínculo", async () => {
  const { toProviderVehicleDto, toProviderVehicleListDto } = await import("../src/modules/provider-vehicles/provider-vehicle.dto.js");
  let captured: any;
  const repository = { create: async (input: any) => {
    captured = input;
    return { ...input, id: vehicleId, isActive: true, createdAt: new Date(0), updatedAt: new Date(0) };
  } } as unknown as ProviderVehicleRepository;
  const service = new ProviderVehicleService(repository, undefined, organizationReader);
  const vehicle = await service.create(actor, { plate: "ABC1234", kind: "RAMPA", supplierId: vehicleId, yardId: vehicleId, authorizedUntil: "2030-01-01", transporterPartyId: transporterId });
  assert.equal(captured.transporterPartyId, transporterId);
  assert.equal(toProviderVehicleDto(vehicle, new Date(0)).transporterPartyId, transporterId);
  assert.equal(toProviderVehicleListDto({ items: [vehicle], total: 1, limit: 1, offset: 0 }, new Date(0)).items[0]?.transporterPartyId, transporterId);
});
