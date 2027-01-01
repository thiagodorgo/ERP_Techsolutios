import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { OperatorProfileService } from "../src/modules/operator-profiles/operator-profile.service.js";
import { InMemoryOperatorProfileRepository } from "../src/modules/operator-profiles/operator-profile.repository.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { TelemetryService } from "../src/modules/telemetry/telemetry.service.js";
import { InventoryService, createMemoryInventoryService } from "../src/modules/inventory/inventory.service.js";
import { createMemoryFineService } from "../src/modules/fines/fine.service.js";
import { createMemoryDamageService } from "../src/modules/damages/damage.service.js";
import { VehicleService } from "../src/modules/vehicles/vehicle.service.js";
import { getMemoryWorkOrderRepositoryForTests } from "../src/modules/work-orders/work-order.service.js";
import type { ICoreSaasService } from "../src/modules/core-saas/services/core-saas-service.interface.js";

const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
const a = randomUUID(), b = randomUUID(), both = randomUUID();
const empty = resolveUserAccessScope([]);
const yard = (id: string) => ({ ...empty, yardIds: new Set([id]) });

async function fixture() {
  const repo = new InMemoryOperatorProfileRepository();
  const admin = new OperatorProfileService(repo);
  const service = new OperatorProfileService(repo, {
    reachUsers: async () => ({
      actorScope: yard("A"),
      scopeOf: id => id === a ? yard("A") : id === b ? yard("B") :
        id === both ? { ...empty, yardIds: new Set(["A","B"]) } : empty,
    }),
  });
  const local = await admin.create(actor, { user_id: a, full_name: "Pessoa Operadora", phone: "11999990000" });
  const remote = await admin.create(actor, { user_id: b, full_name: "Pessoa Operadora", phone: "11999990000" });
  return { service, admin, local, remote };
}

test("T-USR-32 detalhe e lista antes da paginação", async () => {
  const { service, admin, local, remote } = await fixture();
  const missing = await service.get(actor, randomUUID()).catch(error => error);
  assert.equal(missing.statusCode, 404);
  await assert.rejects(service.get(actor, remote.id), missing);
  assert.equal((await service.list(actor, { limit: 1 })).total, 1);
  assert.deepEqual((await service.list(actor, {})).items, [local]);
  assert.equal((await admin.list(actor, {})).total, 2);
});

test("T-USR-32 gestão exige alcance integral", async () => {
  const { service, admin, local, remote } = await fixture();
  const shared = await admin.create(actor, { user_id: both, full_name: "Pessoa Operadora", phone: "11999990000" });
  for (const user_id of [b, randomUUID()]) {
    await assert.rejects(service.create(actor, { user_id }), { statusCode: 404 });
  }
  await assert.rejects(service.update(actor, remote.id, {}), { statusCode: 404 });
  const denied = { statusCode: 403, reason: "target_not_manageable" };
  await assert.rejects(service.create(actor, { user_id: both }), denied);
  await assert.rejects(service.update(actor, shared.id, {}), denied);
  await assert.rejects(service.create(actor, { user_id: actor.userId }), denied);
  await service.update(actor, local.id, { notes: "local" });
});

test("titular sem alcance aceita e revoga apenas o consentimento", async () => {
  const { service, admin } = await fixture();
  const own = await admin.create(actor, { user_id: actor.userId, full_name: "Pessoa Operadora", phone: "11999990000" });
  await service.applyOwnTrackingConsentGrant(actor, own.id, new Date(own.updatedAt.getTime() + 1));
  assert.equal((await service.get(actor, own.id)).trackingConsent, true);
  await assert.rejects(service.update(actor, own.id, { notes: "extra" }), { statusCode: 403 });
  assert.equal((await service.update(actor, own.id, { tracking_consent: false })).trackingConsent, false);
});


test("T-USR-50 aparelhos e trilha", async () => {
  const { service, local, remote } = await fixture();
  const events = [remote, local].map(profile => ({
    operatorProfileId: profile.id, capturedAt: new Date(), deviceModel: profile.id,
  }));
  const telemetry = new TelemetryService({
    inReadTransaction: async (_tenantId: string, work: (repository: unknown) => Promise<unknown>) => work({}),
    listAppConnects: async () => events,
  } as unknown as ConstructorParameters<typeof TelemetryService>[0], async () => service);
  const missing = await telemetry.getTrack(actor, { professionalId: randomUUID() }).catch(error => error);
  assert.equal(missing.statusCode, 404);
  await assert.rejects(telemetry.getTrack(actor, { professionalId: remote.id }), missing);
  assert.deepEqual((await telemetry.getDevices(actor, {})).map(view => view.deviceLabel), [local.id]);
});

test("T-USR-73 resumo exclui a quantidade oculta", async t => {
  const { service, local, remote } = await fixture();
  t.mock.method(OperatorProfileService.prototype, "readableProfiles", service.readableProfiles.bind(service));
  const id = randomUUID();
  const inventory = new InventoryService({
    findItemWithSaldo: async () => ({ id }),
    getCustodySummary: async () => ({
      baseQty: 3, vehicles: [],
      professionals: [local, remote].map(profile => ({ operatorProfileId: profile.id, qty: 2 })),
    }),
  } as unknown as ConstructorParameters<typeof InventoryService>[0]);
  const result = await inventory.custodySummary(actor, id);
  assert.deepEqual(result.professionals.map(row => row.operatorProfileId), [local.id]);
  assert.equal(result.professionalTotalQty, 2);
  assert.equal(result.total, 5);
});

test("T-USR-53 custódia, multa e dano recusam como referência inexistente", async t => {
  const { service, remote } = await fixture();
  // Os serviços padrão criam uma instância por chamada. Use o get real com o leitor da fixture.
  const get = service.get.bind(service);
  t.mock.method(OperatorProfileService.prototype, "get", get);
  const vehicleId = randomUUID();
  t.mock.method(VehicleService.prototype, "get", async () => ({ id: vehicleId }));
  // B-VIATURA-PATIO-BASE: multa e dano conferem a viatura pelo alcance de quem registra; aqui ela está no alcance.
  t.mock.method(VehicleService.prototype, "getVisible", async () => ({ id: vehicleId }));
  const core = {} as ICoreSaasService;
  const workOrder = await getMemoryWorkOrderRepositoryForTests().create({
    tenantId: actor.tenantId,
    vehicleId,
    code: randomUUID(),
    title: "OS do dano",
    priority: "medium",
    yardId: randomUUID(),
  });
  const fine = createMemoryFineService(core);
  const damage = createMemoryDamageService(core);
  for (const create of [
    (responsibleOperatorProfileId: string) => fine.create(actor, { vehicleId, responsibleOperatorProfileId }),
    (responsibleOperatorProfileId: string) => damage.create(actor, { vehicleId, workOrderId: workOrder.id, responsibleOperatorProfileId }),
  ]) {
    const absent = await create(randomUUID()).catch(error => error);
    assert.equal(absent.statusCode, 400);
    assert.equal(absent.reason, "invalid_operator_profile_reference");
    await assert.rejects(create(remote.id), absent);
  }
  const inventory = createMemoryInventoryService();
  const itemId = randomUUID();
  const move = (custodyOperatorProfileId: string) => inventory.createMovement(actor, {
    type: "saida", quantidade: 1, itemId, custodyType: "professional", custodyOperatorProfileId,
  });
  const missing = await move(randomUUID()).catch(error => error);
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.reason, "invalid_custody_reference");
  await assert.rejects(move(remote.id), missing);
});
