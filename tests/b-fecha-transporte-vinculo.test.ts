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
