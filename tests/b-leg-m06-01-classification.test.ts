import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import { resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { getMemoryAuctionRepositoryForTests, resetAuctionRuntimeForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;
const permissions = "screen:patios.auctions,auction:manage,auction:appraise,impound:read,impound:transition";
type Reply = { status: number; body: Record<string, unknown> };

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetAuctionRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetYardRuntimeForTests();
}

async function seedTariff(tenantId: string, serviceCatalogId: string): Promise<void> {
  const table = await getMemoryPriceTableRepositoryForTests().create({
    tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", version: 1, status: "published",
  });
  await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice: 40,
    currency: "BRL", origin: "test", status: "active",
  });
}

async function seedEligibleProcess(tenantId: string): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const enteredAt = new Date(Date.now() - 120 * MS_PER_DAY);
  const process = await impound.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção", completedAt: enteredAt, actorId: undefined,
  });
  await impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: undefined },
  });
  await impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  await impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", setEnteredAt: false, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", reason: "auction_eligible" }, occurredAt: new Date(), actorId: undefined },
  });
  getMemoryAuctionRepositoryForTests().setAuctionProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60,
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId,
  });
  impound.setProfileRequiredSetsForTests(tenantId, profileId, ["FRONT"]);
  await seedTariff(tenantId, dailyServiceCatalogId);

  const yard = getMemoryYardRepositoryForTests();
  const createdYard = await yard.createYard({ tenantId, name: "Pátio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo" });
  const area = await yard.createArea({ tenantId, yardId: createdYard.id, kind: "BLOCK", name: "Q1" });
  const spot = await yard.createSpot({ tenantId, areaId: area.id, code: `S-${randomUUID().slice(0, 4)}` });
  await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: new Date() });

  const inspection = await impound.upsertInspection({
    tenantId, processId: process.id, inspectedAt: new Date(enteredAt.getTime() + HOUR), bodyworkState: "Sem avarias",
    paintState: "Original", tiresState: "Bom", internalObjects: "nenhum", missingEquipment: "nenhum", signatureStatus: "ABSENT",
  } as never);
  await impound.addInspectionPhoto({
    tenantId, processId: process.id, inspectionId: inspection.id, stage: "ENTRY", position: "FRONT",
    fileUrl: "https://arquivos.invalid/frente.jpg", occurredAt: new Date(),
  });
  await impound.completeInspection({ tenantId, processId: process.id, occurredAt: new Date() });
  await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00",
    currency: "BRL", occurredAt: new Date(),
  });
  return process.id;
}

async function withApp(run: (base: string) => Promise<void>): Promise<void> {
  const { app } = await import("../src/app.js");
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function request(base: string, processId: string, suffix: string, tenantId: string, actorId: string, body: unknown): Promise<Reply> {
  const response = await fetch(`${base}/api/v1/impound-processes/${processId}/auction/${suffix}`, {
    method: "POST",
    headers: {
      "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": actorId, "x-role": "tenant_admin",
      "x-permissions": permissions, "x-screen-path": "/patios/leiloes",
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

function reason(reply: Reply): unknown {
  return (reply.body.error as { reason?: unknown } | undefined)?.reason;
}

test("edital: classe canônica persistida, inválida recusada e preparo CONSERVED lê o gravado", async (t) => {
  const { env } = await import("../src/config/env.js");
  const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
  t.after(() => { env.AUCTION_INTERNAL_CONDUCT_ENABLED = original; });
  env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
  resetAll();
  const tenantId = randomUUID();
  const actorId = randomUUID();
  // B-SEG-RECORTE-PATIO F04a corte 2: o portão das 14 ações lê o alcance de quem age — concessão
  // ORGANIZATION (só preparação).
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: actorId, actorUserId: actorId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const processId = await seedEligibleProcess(tenantId);

  await withApp(async (base) => {
    const registered = await request(base, processId, "edicts", tenantId, actorId, {
      round_number: 1, classification: "CONSERVED", edict_reference: "EDITAL-2026/012",
      published_at: new Date().toISOString(), business_days: 15,
    });
    assert.equal(registered.status, 201, JSON.stringify(registered));
    assert.equal(((registered.body.data as { edict: { classification: string } }).edict.classification), "CONSERVED");

    const invalidProcessId = await seedEligibleProcess(tenantId);
    const invalid = await request(base, invalidProcessId, "edicts", tenantId, actorId, {
      round_number: 1, classification: "CONSERVADO", edict_reference: "EDITAL-2026/013",
      published_at: new Date().toISOString(), business_days: 15,
    });
    assert.equal(invalid.status, 422, JSON.stringify(invalid));
    assert.equal(reason(invalid), "classification_invalid");

    // Edital novo exige a classificação; o antigo, gravado sem ela, continua existindo e o preparo não o aceita.
    const withoutClassification = await request(base, invalidProcessId, "edicts", tenantId, actorId, {
      round_number: 1, edict_reference: "EDITAL-2026/014", published_at: new Date().toISOString(), business_days: 15,
    });
    assert.equal(withoutClassification.status, 422, JSON.stringify(withoutClassification));
    assert.equal(reason(withoutClassification), "edict_incomplete");
    await getMemoryAuctionRepositoryForTests().registerEdictAtomic({
      tenantId, processId: invalidProcessId, roundNumber: 1, edictReference: "EDITAL-2026/014",
      publishedAt: new Date(), businessDays: 15, actorId, occurredAt: new Date(),
    });
    const appraisalWithoutClassification = await request(base, invalidProcessId, "appraisal", tenantId, actorId, {
      round_number: 1, appraisal_amount: "10000.00", min_bid_amount: "8000.00",
    });
    assert.equal(appraisalWithoutClassification.status, 200, JSON.stringify(appraisalWithoutClassification));
    const blockedPrep = await request(base, invalidProcessId, "prep", tenantId, actorId, { round_number: 1 });
    assert.equal(blockedPrep.status, 409, JSON.stringify(blockedPrep));
    assert.equal(reason(blockedPrep), "prep_classification_not_conserved");

    const appraisal = await request(base, processId, "appraisal", tenantId, actorId, {
      round_number: 1, appraisal_amount: "10000.00", min_bid_amount: "8000.00",
    });
    assert.equal(appraisal.status, 200, JSON.stringify(appraisal));
    const prep = await request(base, processId, "prep", tenantId, actorId, { round_number: 1 });
    assert.equal(prep.status, 200, JSON.stringify(prep));
    assert.equal((prep.body.data as { status: string }).status, "AUCTION_PREP");
  });
});
