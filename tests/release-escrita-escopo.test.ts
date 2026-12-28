import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { recipientForStart } from "./helpers/release-recipient-start.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import {
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import {
  createMemoryReleaseService,
  getMemoryReleaseRepositoryForTests,
  resetReleaseRuntimeForTests,
  setMemoryReleaseTermAccessScopesForTests,
} from "../src/modules/release/release.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";

const TENANT = "00000000-0000-4000-8000-0000000000a1";

type Actor = { tenantId: string; userId: string };

async function resetAll(): Promise<void> {
  resetYardRuntimeForTests();
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
}

function yardOnlyScope(yardId: string): UserAccessScopeReader {
  return {
    listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardId }],
  };
}

async function createYard(tenantId: string, name: string) {
  const yard = await getMemoryYardRepositoryForTests().createYard({
    tenantId,
    name,
    address: "Rua do Teste, 1",
    timezone: "America/Sao_Paulo",
  });
  return yard;
}

async function seedActiveCustodyProcess(tenantId: string, yardId: string) {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const process = await impound.createProcess({
    tenantId,
    profileId,
    yardId,
    vehicleUnidentified: false,
    vehiclePlate: `PLT-${randomUUID().slice(0, 8)}`,
    vehicleChassis: `CH-${randomUUID().slice(0, 8)}`,
    ownerName: "Dono Teste",
    originAuthority: "Autoridade de teste",
    openingEvent: {
      type: "STATUS_CHANGE",
      payload: { from: null, to: "IN_REMOVAL", reason: null },
      occurredAt: new Date("2026-01-02T02:00:00.000Z"),
    },
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date("2026-01-02T02:30:00.000Z") },
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "RECEPTION",
    to: "ACTIVE_CUSTODY",
    setEnteredAt: false,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date("2026-01-02T03:00:00.000Z") },
  });
  return { processId: process.id, profileId };
}

async function expectProcessNotFound(promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error: unknown) => (error as { reason?: string }).reason === "process_not_found");
}

async function makeDeniedSetup() {
  await resetAll();
  const yardA = await createYard(TENANT, "Pátio A");
  const yardB = await createYard(TENANT, "Pátio B");
  const processB = await seedActiveCustodyProcess(TENANT, yardB.id);
  setMemoryReleaseTermAccessScopesForTests(yardOnlyScope(yardA.id));
  const service = createMemoryReleaseService();
  const denied: Actor = { tenantId: TENANT, userId: randomUUID() };
  return { service, denied, yardAId: yardA.id, processB };
}

test("T-01 start fora da alçada é negado com 404 process_not_found", async () => {
  const { service, denied, processB } = await makeDeniedSetup();
  await expectProcessNotFound(service.start(denied, processB.processId, { recipient_name: "Fulano" }));
});

test("T-02 setRecipient fora da alçada é negado com 404 process_not_found", async () => {
  const { service, denied, processB } = await makeDeniedSetup();
  await expectProcessNotFound(service.setRecipient(denied, processB.processId, { recipient_name: "Fulano" }));
});

test("T-03 setRequirement fora da alçada é negado com 404 process_not_found", async () => {
  const { service, denied, processB } = await makeDeniedSetup();
  await expectProcessNotFound(service.setRequirement(denied, processB.processId, { code: "OWNER_ID", satisfied: true }));
});

test("T-04 approve fora da alçada é negado com 404 process_not_found", async () => {
  const { service, denied, processB } = await makeDeniedSetup();
  await expectProcessNotFound(service.approve(denied, processB.processId, { authority_reference: "OFICIO-1" }));
});

test("T-05 consume fora da alçada é negado com 404 process_not_found", async () => {
  const { service, denied, processB } = await makeDeniedSetup();
  await expectProcessNotFound(service.consume(denied, processB.processId));
});

test("T-06 startForRepair fora da alçada é negado com 404 process_not_found e não monta dossiê", async () => {
  const { service, denied, processB } = await makeDeniedSetup();
  const repairDeadline = new Date(Date.now() + 5 * 86_400_000).toISOString();
  await expectProcessNotFound(service.startForRepair(denied, processB.processId, { repair_deadline: repairDeadline }));
  const dossier = await getMemoryReleaseRepositoryForTests().getActiveReleaseView(TENANT, processB.processId);
  assert.equal(dossier, undefined);
});

test("T-07 returnFromRepair fora da alçada é negado com 404 process_not_found", async () => {
  const { service, denied, processB } = await makeDeniedSetup();
  await expectProcessNotFound(service.returnFromRepair(denied, processB.processId));
});

test("T-13 GET fora da alçada é negado com 404 process_not_found", async () => {
  const { service, denied, processB } = await makeDeniedSetup();
  await getMemoryReleaseRepositoryForTests().startReleaseAtomic({
    tenantId: TENANT,
    processId: processB.processId,
    expectedFrom: "ACTIVE_CUSTODY",
    kind: "STANDARD",
    requirements: [],
    occurredAt: new Date("2026-01-03T12:00:00.000Z"),
    chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: null },
  });
  await expectProcessNotFound(service.get(denied, processB.processId));
});

async function seedChargingForStart(tenantId: string, profileId: string, processId: string): Promise<void> {
  const dailyServiceCatalogId = randomUUID();
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
    dailyServiceCatalogId,
  });
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({
    tenantId,
    name: `Tabela ${randomUUID().slice(0, 6)}`,
    currency: "BRL",
    version: 1,
    status: "published",
  });
  await getMemoryTariffRepositoryForTests().create({
    tenantId,
    priceTableId: priceTable.id,
    serviceCatalogId: dailyServiceCatalogId,
    name: "Diária",
    billingMode: "DAILY", unitPrice: 40,
    currency: "BRL",
    origin: "test",
    status: "active",
  });
  await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId,
    processId,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: "150.00",
    totalAmount: "150.00",
    currency: "BRL",
    occurredAt: new Date(),
  });
}

test("T-08 start no PRÓPRIO pátio (alçada YARD concedida) grava normalmente", async () => {
  await resetAll();
  const yardA = await createYard(TENANT, "Pátio A");
  const pa = await seedActiveCustodyProcess(TENANT, yardA.id);
  await seedChargingForStart(TENANT, pa.profileId, pa.processId);
  setMemoryReleaseTermAccessScopesForTests(yardOnlyScope(yardA.id));
  const service = createMemoryReleaseService();
  const allowed: Actor = { tenantId: TENANT, userId: randomUUID() };
  const started = await service.start(allowed, pa.processId, { ...recipientForStart, recipient_name: "Fulano de Tal" });
  assert.equal(started.release.status, "IN_PROGRESS");
});

test("T-14 GET no PRÓPRIO pátio (alçada YARD concedida) devolve a liberação", async () => {
  await resetAll();
  const yardA = await createYard(TENANT, "Pátio A");
  const pa = await seedActiveCustodyProcess(TENANT, yardA.id);
  await getMemoryReleaseRepositoryForTests().startReleaseAtomic({
    tenantId: TENANT,
    processId: pa.processId,
    expectedFrom: "ACTIVE_CUSTODY",
    kind: "STANDARD",
    requirements: [],
    recipientName: "Fulano de Tal",
    recipientDocument: "98765432100",
    occurredAt: new Date("2026-01-03T12:00:00.000Z"),
    chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: null },
  });
  setMemoryReleaseTermAccessScopesForTests(yardOnlyScope(yardA.id));
  const service = createMemoryReleaseService();
  const allowed: Actor = { tenantId: TENANT, userId: randomUUID() };
  const view = await service.get(allowed, pa.processId);
  assert.equal(view.release.processId, pa.processId);
  assert.equal(view.release.status, "IN_PROGRESS");
});
