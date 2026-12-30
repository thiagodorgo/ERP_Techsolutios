import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";

import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import { createMemoryChargeService, getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryFiscalDocumentRepositoryForTests } from "../src/modules/fiscal/fiscal-document.service.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { getMemoryFinancialTitleRepositoryForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPriceTableRepositoryForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { seedMemoryFilial } from "./helpers/yard-branch-memory-seed.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const now = new Date("2026-12-22T15:00:00.000Z");
const at48h = new Date("2026-12-20T15:00:00.000Z");
const at47h59 = new Date("2026-12-20T15:01:00.000Z");

async function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const tenantId = randomUUID();
  const userId = randomUUID();
  const profileId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const charges = getMemoryChargeRepositoryForTests();
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, profileId, serviceOrderId: randomUUID(), originAuthority: "Autoridade",
    unidentifiedReason: "Aguardando vistoria", completedAt: now, actorId: undefined,
  });
  const current = await impound.findProcessById(tenantId, process.id);
  assert.ok(current);
  impound.seedProcessForTests({ ...current, status: "ACTIVE_CUSTODY", enteredAt: now });
  const dailyServiceCatalogId = randomUUID();
  charges.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId,
  });
  const table = await getMemoryPriceTableRepositoryForTests().create({
    tenantId, name: "Tabela de diárias", currency: "BRL", version: 1, status: "published",
  });
  await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId: dailyServiceCatalogId, name: "Diária",
    unitPrice: 30, currency: "BRL", origin: "test", billingMode: "DAILY", status: "active",
  });
  const yards = getMemoryYardRepositoryForTests();
  const branchId = seedMemoryFilial(tenantId);
  const yard = await yards.createYard({
    tenantId, branchId, name: "Pátio do balcão", address: "Rua 1", timezone: "America/Sao_Paulo",
    financialAccountId: account.id,
  });
  const yardId = yard.id;
  const area = await yards.createArea({ tenantId, yardId, kind: "BLOCK", name: "Quadra" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "Q-1" });
  await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: now });
  const otherYard = await yards.createYard({
    tenantId, branchId, name: "Outro pátio", address: "Rua 2", timezone: "America/Sao_Paulo",
  });
  await charges.createManualCharge({
    tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00",
    unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: now,
  });

  const app = express();
  app.use(express.json());
  const chargeService = createMemoryChargeService();
  app.use("/api/v1", createChargeRouter(async () => chargeService));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");

  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${process.id}/charges`;
  const headers = { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager" };
  const body = JSON.stringify({ client_action_id: randomUUID(), amount: "200.00", account_id: account.id, payment_method: "pix", occurred_at: "2026-12-22" });
  async function request(path: string, init: RequestInit) {
    const res = await fetch(`${endpoint}/${path}`, { headers, ...init });
    return { status: res.status, body: await res.json() };
  }

  function seed(overrides: Partial<FiscalDocument> = {}) {
    getMemoryFiscalDocumentRepositoryForTests().seedDocumentForTests({
      id: randomUUID(), tenantId, yardId, processId: randomUUID(), chargeId: randomUUID(),
      documentType: "NFSE", status: "PROCESSING", totalAmount: "100.00", currency: "BRL",
      recipientRole: "OWNER", recipientSnapshot: {
        role: "OWNER", partyId: randomUUID(), displayName: "Pessoa sintética", documentType: "CPF",
        documentKey: "39053344705", street: "Rua sintética", number: "1", neighborhood: "Centro",
        city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308",
      },
      classificationId: randomUUID(), taxRuleId: randomUUID(), issuerSettingId: randomUUID(),
      serviceSnapshot: {
        serviceCode: "06.04", description: "Serviço", amountCents: "10000", issCents: "500",
        ratePercent: "5", regime: "1", taxCode: "ISS", provisionMunicipalityCode: "3550308",
        issuerMunicipalityCode: "3550308", businessDate: "2026-12-20", competence: "2026-12",
      },
      actorId: userId, clientActionId: randomUUID(), payloadDigest: "synthetic", dispatchState: "DONE",
      externalId: null, issuedAt: at48h, createdAt: at48h, updatedAt: at48h, ...overrides,
    });
  }

  async function picture() {
    const list = { tenantId, includeDeleted: true, limit: 100, offset: 0 };
    return structuredClone({
      charges: await charges.listCharges({ tenantId, processId: process.id }),
      entries: await getMemoryFinancialEntryRepositoryForTests().list(list),
      titles: await getMemoryFinancialTitleRepositoryForTests().list(list),
      process: await impound.findProcessById(tenantId, process.id),
    });
  }

  return {
    seed, picture, otherYardId: otherYard.id,
    preview: () => request("settlement-preview", { method: "GET" }),
    settle: () => request("settle", { method: "POST", body }),
    statement: (asOf?: string) => request(
      asOf === undefined ? "statement" : `statement?asOf=${asOf}`, { method: "GET" },
    ),
  };
}

test("T-11-projeção: 48 h bloqueiam somente a projeção efetiva da guia, sem escrita", async (t) => {
  const world = await fixture(t);
  const future = "2026-12-24";
  world.seed({ issuedAt: at47h59 });
  world.seed({ yardId: world.otherYardId });
  world.seed({ status: "CONFIRMED" });
  world.seed({ archivedAt: now });

  const before = await world.picture();
  const allowed = await world.statement(future);
  assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
  assert.equal(allowed.body.projectedBalance, "260.00");
  world.seed();
  world.seed();

  const current = await world.statement();
  assert.equal(current.status, 200);
  assert.equal(current.body.balance, "200.00");
  assert.equal(current.body.projectedLines, null);
  const noDailies = await world.statement("2026-12-22");
  assert.equal(noDailies.status, 200);
  assert.deepEqual(noDailies.body.projectedLines, []);
  const invalid = await world.statement("2026-02-30");
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.reason, "invalid_date");
  const past = await world.statement("2026-12-21");
  assert.equal(past.status, 422);
  assert.equal(past.body.error.reason, "as_of_in_past");

  const blocked = await world.statement(future);
  assert.equal(blocked.status, 422, JSON.stringify(blocked.body));
  assert.deepEqual(blocked.body, { error: {
    code: "CHARGE_FISCAL_NFSE_STUCK", reason: "fiscal_nfse_stuck",
    message: "Há NFS-e em processamento há pelo menos dois dias neste pátio.", count: 2,
  } });
  assert.deepEqual(await world.picture(), before);
});

for (const action of ["preview", "settle"] as const) {
  test(`T-11 ${action}: NFS-e em processamento há exatamente 48 h no pátio retorna 422 sem escrita`, async (t) => {
    const world = await fixture(t);
    world.seed();
    const before = await world.picture();
    const result = await world[action]();
    assert.equal(result.status, 422);
    assert.deepEqual(result.body, { error: {
      code: "CHARGE_FISCAL_NFSE_STUCK",
      reason: "fiscal_nfse_stuck",
      message: "Há NFS-e em processamento há pelo menos dois dias neste pátio.",
      count: 1,
    } });
    assert.deepEqual(await world.picture(), before);
  });
}

test("T-11 exclui NFS-e de 47h59, arquivada, confirmada, sem emissão, de outro pátio e de outra organização", async (t) => {
  const world = await fixture(t);
  world.seed({ issuedAt: at47h59 });
  world.seed({ archivedAt: now });
  world.seed({ status: "CONFIRMED" });
  world.seed({ issuedAt: null });
  world.seed({ yardId: world.otherYardId });
  world.seed({ tenantId: randomUUID() });
  const preview = await world.preview();
  assert.equal(preview.status, 200);
  assert.equal(preview.body.data.amount, "200.00");
  assert.equal((await world.settle()).status, 200);
});

test("T-11 preserva replay do recibo e soma apenas as notas elegíveis do pátio", async (t) => {
  const world = await fixture(t);
  const paid = await world.settle();
  assert.equal(paid.status, 200);
  world.seed();
  world.seed({ issuedAt: new Date("2026-12-19T15:00:00.000Z") });
  world.seed({ yardId: world.otherYardId });
  assert.equal((await world.preview()).body.error?.count, 2);
  const before = await world.picture();
  const replay = await world.settle();
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body.data, { ...paid.body.data, replayed: true });
  assert.deepEqual(await world.picture(), before);
});
