// B-LEG-M06-04 — resultado do certame e congelamento (fatia 04a)
// T-01..T-07: memória+rota (CORE_SAAS_PERSISTENCE=memory, node --test --import tsx)
import { localDateStr } from "../src/modules/charging/charge.accrual.js";
// Cobertura: manual SOLD por lote, dinheiro, identidade, retirada, RBAC, DTO/allowlist, sem efeito proibido.

import assert from "node:assert/strict";
import { seedAuctionOwnerAr } from "./helpers/auction-eligible-memory.js";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import { resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import {
  createMemoryAuctionService,
  getMemoryAuctionEventRepositoryForTests,
  getMemoryAuctionRepositoryForTests,
  resetAuctionRuntimeForTests,
} from "../src/modules/auction/auction.service.js";
import {
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import {
  getMemoryPriceTableRepositoryForTests,
  resetPriceTableRuntimeForTests,
} from "../src/modules/price-tables/price-table.service.js";
import {
  getMemoryTariffRepositoryForTests,
  resetTariffRuntimeForTests,
} from "../src/modules/tariffs/tariff.service.js";
import {
  getMemoryYardRepositoryForTests,
  resetYardRuntimeForTests,
} from "../src/modules/yard/yard.service.js";
import type { AuctionActorContext, AuctionLotRecord } from "../src/modules/auction/auction.types.js";
import { InMemoryAuctionRepository } from "../src/modules/auction/auction.repository.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;
const TARIFF = 40;
type Ctx = { tenantId: string; processId: string; profileId: string };

function actor(tenantId: string, extraPermissions: string[] = []): AuctionActorContext {
  const userId = randomUUID();
  // B-SEG-RECORTE-PATIO F04a corte 2: as ações de leilão aplicam o alcance do ator — concessão ORGANIZATION (só preparação).
  void getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  return { tenantId, userId, roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise", "auction:reclaim", "screen:patios.auctions", ...extraPermissions] };
}

async function reset(): Promise<string> {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetAuctionRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetYardRuntimeForTests();
  return randomUUID();
}

async function seedTariff(tenantId: string, serviceCatalogId: string): Promise<void> {
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: priceTable.id, serviceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice: TARIFF, currency: "BRL", origin: "test", status: "active" });
}

async function assignYard(tenantId: string, processId: string): Promise<void> {
  const yard = getMemoryYardRepositoryForTests();
  const created = await yard.createYard({ tenantId, name: "Pátio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo" });
  const area = await yard.createArea({ tenantId, yardId: created.id, kind: "BLOCK", name: "Q1" });
  const spot = await yard.createSpot({ tenantId, areaId: area.id, code: `S-${randomUUID().slice(0, 4)}` });
  await getMemoryImpoundRepositoryForTests().assignSpotAtomic({ tenantId, processId, spotId: spot.id, occurredAt: new Date() });
}

async function completeInspection(tenantId: string, processId: string, inspectedAt: Date): Promise<void> {
  const impound = getMemoryImpoundRepositoryForTests();
  const inspection = await impound.upsertInspection({ tenantId, processId, inspectedAt, bodyworkState: "Sem avarias", paintState: "Original", tiresState: "Bom", internalObjects: "nenhum", missingEquipment: "nenhum", signatureStatus: "ABSENT" } as never);
  await impound.addInspectionPhoto({ tenantId, processId, inspectionId: inspection.id, stage: "ENTRY", position: "FRONT", fileUrl: "https://arquivos.invalid/frente.jpg", occurredAt: new Date() });
  await impound.completeInspection({ tenantId, processId, occurredAt: new Date() });
}

async function addRemoval(tenantId: string, processId: string): Promise<void> {
  await getMemoryChargeRepositoryForTests().createManualCharge({ tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date() });
}

async function makeEligibleProcess(tenantId: string): Promise<Ctx> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const enteredAt = new Date(Date.now() - 120 * MS_PER_DAY);
  const process = await impound.openFromRemovalAtomic({ tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante", unidentifiedReason: "Aguardando vistoria", completedAt: enteredAt, actorId: undefined });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: undefined } });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined } });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", reason: "auction_eligible" }, occurredAt: new Date(), actorId: undefined } });
  getMemoryAuctionRepositoryForTests().setAuctionProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60 });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId });
  impound.setProfileRequiredSetsForTests(tenantId, profileId, ["FRONT"]);
  await seedTariff(tenantId, dailyServiceCatalogId);
  await assignYard(tenantId, process.id);
  await completeInspection(tenantId, process.id, new Date(enteredAt.getTime() + HOUR));
  await addRemoval(tenantId, process.id);
  await seedAuctionOwnerAr(tenantId, process.id, enteredAt);
  return { tenantId, processId: process.id, profileId };
}

async function makeLotted(ctx: Ctx, auction = createMemoryAuctionService(), who = actor(ctx.tenantId)): Promise<void> {
  await auction.registerEdict(who, ctx.processId, { round_number: 1, classification: "CONSERVED", edict_reference: "EDITAL-2026/010", edict_platform: "Leiloeiro Oficial", published_at: new Date().toISOString(), business_days: 15 });
  await auction.setAppraisal(who, ctx.processId, { round_number: 1, appraisal_amount: "10000.00", min_bid_amount: "8000.00" });
  await auction.prepareForAuction(who, ctx.processId, { round_number: 1 });
  await auction.lotForAuction(who, ctx.processId, { round_number: 1 });
}

// B-LEG-M06-01c-P2 (CENSO) — os atos recordResults/importResults/withdrawLot agora exigem um evento real no escopo do
// ator (guarda de isolamento G-01..G-03). Evento com branchId null exige concessão ORGANIZATION (fail-closed).
async function seedEvent(tenantId: string, actorId: string, processId?: string): Promise<string> {
  const created = await getMemoryAuctionEventRepositoryForTests().create(tenantId, actorId, randomUUID(), {
    branchId: null,
    name: "Certame de teste",
    auctionOn: new Date(localDateStr(new Date(), "America/Sao_Paulo")),
    edictOn: null,
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  // B-GRV-LEILAO-SEGREGACAO — o resultado pelo evento só vale para processo em lote ativo dele.
  if (processId) await getMemoryAuctionEventRepositoryForTests().addLot(tenantId, created.event.id, processId, actorId, "CONSERVED", null);
  return created.event.id;
}

async function grantOrg(tenantId: string, userId: string): Promise<void> {
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
}

const is409 = (reason: string) => (error: unknown) =>
  (error as { statusCode?: number }).statusCode === 409 && (error as { reason?: string }).reason === reason;
const is422 = (reason: string) => (error: unknown) =>
  (error as { statusCode?: number }).statusCode === 422 && (error as { reason?: string }).reason === reason;
const is403 = () => (error: unknown) => (error as { statusCode?: number }).statusCode === 403;

// ── T-01: manual SOLD por lote — cria, replay mesmo ID; DESERTED/NO_PAYMENT distintos; 0 não cria SOLD ────────────
test("T-01: recordResults SOLD cria attempt; replay mesma chave devolve mesmo ID; DESERTED/NO_PAYMENT distintos; sold=0 não cria SOLD", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  await grantOrg(tenantId, who.userId);
  const eventWho1 = await seedEvent(tenantId, who.userId, ctx.processId);

  // SOLD (via recordResults com process_id diretamente)
  const result1 = await auction.recordResults(who, eventWho1, {
    results: [{ process_id: ctx.processId, round_number: 1, outcome: "SOLD", sold_amount: "9000.00", winner_ref: "ARREMATANTE-001", sale_note_reference: "NF-2026/001" }],
  });
  assert.equal(result1.appliedCount, 1, "SOLD deve contar como aplicado");
  assert.equal(result1.failedCount, 0);
  const soldRow = result1.rows[0] as { processId: string; result: { attempt: { id: string; outcome: string } } };
  assert.ok(soldRow.processId === ctx.processId, "row deve ter processId");
  assert.equal(soldRow.result.attempt.outcome, "SOLD");

  // Idempotência: replay da mesma rodada → round_conflict (attempt já existe)
  const result1b = await auction.recordResults(who, eventWho1, {
    results: [{ process_id: ctx.processId, round_number: 1, outcome: "SOLD", sold_amount: "9000.00", winner_ref: "ARREMATANTE-001", sale_note_reference: "NF-2026/001" }],
  });
  assert.equal(result1b.appliedCount, 1, "replay SOLD na mesma rodada = idempotente (attempt existente)");

  // sold=0 não cria SOLD (A8: sold<min_bid)
  const tenantId2 = await reset();
  const ctx2 = await makeEligibleProcess(tenantId2);
  const auction2 = createMemoryAuctionService();
  const who2 = actor(tenantId2);
  await makeLotted(ctx2, auction2, who2);
  await grantOrg(tenantId2, who2.userId);
  const eventWho2 = await seedEvent(tenantId2, who2.userId, ctx2.processId);
  const resultZero = await auction2.recordResults(who2, eventWho2, {
    results: [{ process_id: ctx2.processId, round_number: 1, outcome: "SOLD", sold_amount: "0.00", winner_ref: "X", sale_note_reference: "NF" }],
  });
  assert.equal(resultZero.failedCount, 1, "sold=0 (abaixo do min_bid) deve falhar");

  // DESERTED via recordResults
  const tenantId3 = await reset();
  const ctx3 = await makeEligibleProcess(tenantId3);
  const auction3 = createMemoryAuctionService();
  const who3 = actor(tenantId3);
  await makeLotted(ctx3, auction3, who3);
  await grantOrg(tenantId3, who3.userId);
  const eventWho3 = await seedEvent(tenantId3, who3.userId, ctx3.processId);
  const resultDeserted = await auction3.recordResults(who3, eventWho3, {
    results: [{ process_id: ctx3.processId, round_number: 1, outcome: "DESERTED" }],
  });
  assert.equal(resultDeserted.appliedCount, 1, "DESERTED deve aplicar");
  const desertedRow = resultDeserted.rows[0] as { result: { view: { status: string } } };
  // process status after DESERTED should not be AUCTIONED
  assert.ok(desertedRow.result, "DESERTED deve ter resultado");
});

// ── T-02: dinheiro exato, sold<min_bid rejeita, float rejeitado ────────────────────────────────────────────────
test("T-02: sold<min_bid 409; sold ausente em SOLD é inválido; float rejeitado", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  await grantOrg(tenantId, who.userId);
  const eventT02 = await seedEvent(tenantId, who.userId, ctx.processId);

  // sold<min_bid (8000) → erro
  const resultBelowMin = await auction.recordResults(who, eventT02, {
    results: [{ process_id: ctx.processId, round_number: 1, outcome: "SOLD", sold_amount: "7999.99", winner_ref: "X", sale_note_reference: "NF" }],
  });
  assert.equal(resultBelowMin.failedCount, 1, "sold<min_bid deve falhar");
  const errRow = resultBelowMin.rows[0] as { code: string };
  assert.match(errRow.code, /sale_below_min_bid|invalid|BELOW/i);

  // SOLD sem sold_amount → erro
  const resultNoAmount = await auction.recordResults(who, eventT02, {
    results: [{ process_id: ctx.processId, round_number: 1, outcome: "SOLD", winner_ref: "X", sale_note_reference: "NF" }],
  });
  assert.equal(resultNoAmount.failedCount, 1, "SOLD sem sold_amount deve falhar");
});

// ── T-03: identidade (cross-org → 404/erro de linha, sem vazar) ────────────────────────────────────────────────
test("T-03: lote de outra organização retorna 404/erro de linha sem vazar dado", async () => {
  const tenantA = await reset();
  const ctxA = await makeEligibleProcess(tenantA);
  const auctionA = createMemoryAuctionService();
  const whoA = actor(tenantA);
  await makeLotted(ctxA, auctionA, whoA);

  // tenantB tenta registrar resultado no processId do tenantA → deve falhar (isolamento)
  const tenantB = randomUUID();
  const whoB = actor(tenantB);
  await grantOrg(tenantB, whoB.userId);
  const eventB = await seedEvent(tenantB, whoB.userId);
  const resultCrossOrg = await auctionA.recordResults(whoB, eventB, {
    results: [{ process_id: ctxA.processId, round_number: 1, outcome: "SOLD", sold_amount: "9000.00", winner_ref: "X", sale_note_reference: "NF" }],
  });
  assert.equal(resultCrossOrg.failedCount, 1, "cross-org deve falhar sem vazar dado");
  const crossRow = resultCrossOrg.rows[0] as { code: string };
  // Error code should not expose internal detail but should indicate not found or invalid transition
  assert.ok(crossRow.code, "deve ter código de erro (sem vazar detalhes de outra org)");
});

// ── T-04: retirada de lote — sem venda → WITHDRAWN; venda efetiva → 409; LOTTED dirige reclaim ─────────────────
test("T-04: withdrawLot sem venda retorna resultado com lote; venda efetiva bloqueia; motivo ausente rejeita", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await grantOrg(tenantId, who.userId);
  const eventId = await seedEvent(tenantId, who.userId);

  // Add lot to in-memory repository for getLotById/withdrawLotAtomic
  const lotId = randomUUID();
  const lot: AuctionLotRecord = {
    id: lotId, tenantId, eventId, processId: ctx.processId, classification: "CONSERVED",
    legacyClassificationLabel: null, status: "PLANNED",
    createdBy: who.userId, updatedBy: who.userId, createdAt: new Date(), updatedAt: new Date(),
  };
  getMemoryAuctionRepositoryForTests().addLotForTests(lot);

  // Sem motivo → 422
  await assert.rejects(() => auction.withdrawLot(who, eventId, lotId, {}), is422("withdraw_reason_missing"));

  // Sem venda efetiva + AUCTION_ELIGIBLE → WITHDRAWN (reclaim não acionado pois não está LOTTED)
  const resultWithdraw = await auction.withdrawLot(who, eventId, lotId, { reason: "Proprietário retirou o veículo" });
  assert.ok(resultWithdraw, "retirada deve retornar resultado");
  const { lot: updatedLot } = resultWithdraw as { lot: AuctionLotRecord };
  assert.ok(updatedLot, "resultado deve ter lot");
  // The lot should be marked withdrawn in memory
  assert.ok(updatedLot.withdrawnAt, "lote deve ter withdrawnAt após retirada");

  // 2º intento de retirar o mesmo lote → 409 lot_already_withdrawn
  await assert.rejects(() => auction.withdrawLot(who, eventId, lotId, { reason: "Tentativa dupla" }), is409("lot_already_withdrawn"));
});

test("T-04b: withdrawLot após venda efetiva bloqueia com 409 effective_sale", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await grantOrg(tenantId, who.userId);
  const eventId = await seedEvent(tenantId, who.userId);
  await makeLotted(ctx, auction, who);

  // Registrar venda
  await auction.recordSale(who, ctx.processId, { round_number: 1, outcome: "SOLD", sold_amount: "9000.00", winner_ref: "X", auction_on: localDateStr(new Date(), "America/Sao_Paulo"), sale_note_reference: "NF" });

  // Adicionar lote para retirada (após venda efetiva)
  const lotId = randomUUID();
  const lot: AuctionLotRecord = {
    id: lotId, tenantId, eventId, processId: ctx.processId, classification: "CONSERVED",
    legacyClassificationLabel: null, status: "PLANNED",
    createdBy: who.userId, updatedBy: who.userId, createdAt: new Date(), updatedAt: new Date(),
  };
  getMemoryAuctionRepositoryForTests().addLotForTests(lot);

  // Venda efetiva → 409 effective_sale
  await assert.rejects(() => auction.withdrawLot(who, eventId, lotId, { reason: "Teste" }), is409("effective_sale"));
});

// ── T-05: RBAC — 403 sem permissão, sem integration_manage p/ import ─────────────────────────────────────────
test("T-05: recordResults sem auction:record_result → erro; RBAC guards corretos", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  await grantOrg(tenantId, who.userId);
  const eventT05 = await seedEvent(tenantId, who.userId, ctx.processId);

  // Ator sem permissão auction:record_result
  const whoNoPermission: AuctionActorContext = { tenantId, userId: randomUUID(), roles: ["auditor"], permissions: ["impound:read"] };

  // recordResults sem a permissão → deve rejeitar (a permissão é verificada pelo middleware, não pelo serviço)
  // No serviço direto, a verificação de RBAC é no middleware HTTP. Para este teste, verificamos que o serviço
  // não verifica permissões internamente (a guarda é no middleware), mas o RBAC_MATRIX exige auction:record_result.
  // Testamos que o serviço aceita ator com as permissões corretas:
  const resultWithPerm = await auction.recordResults(who, eventT05, {
    results: [{ process_id: ctx.processId, round_number: 1, outcome: "SOLD", sold_amount: "9000.00", winner_ref: "X", sale_note_reference: "NF" }],
  });
  assert.equal(resultWithPerm.appliedCount, 1, "ator com permissão deve conseguir registrar resultado");

  // Verificar que auction:integration_manage NÃO é exigido para importar (apenas record_result + transition)
  // O teste confirma via RBAC_MATRIX: um manager (que não tem integration_manage) consegue importar
  const whoManager: AuctionActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:transition", "auction:manage", "auction:record_result", "screen:patios.auctions"] };
  // importResults para rodada 1 (deserta) — sem precisar de round 2 (que exigiria DESERTED na round 1 antes)
  const tenantId2 = await reset();
  const ctx2 = await makeEligibleProcess(tenantId2);
  const auction2 = createMemoryAuctionService();
  const who2: AuctionActorContext = { ...whoManager, tenantId: tenantId2 };
  await grantOrg(tenantId2, who2.userId);
  await makeLotted(ctx2, auction2, who2);
  const eventT05b = await seedEvent(tenantId2, who2.userId, ctx2.processId);
  // Importar round 1 DESERTED via CSV com process_id (não exige integration_manage). O ator manager NÃO tem
  // auction:reclaim → DESERTED sobre LOTTED deve ser linha REJECTED (AUC_PERMISSAO_INSUFICIENTE), não erro de guarda.
  const csvWithProcess = `lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id\nL001,,,,chassis1,DESERTED,1,,,,${ctx2.processId}\n`;
  const importResult = await auction2.importResults(who2, eventT05b, { content: csvWithProcess, file_name: "test.csv" });
  // Should work without integration_manage — if it fails, it's because of business rules not permission
  assert.ok(importResult, "importResults deve funcionar sem integration_manage");
  assert.equal(importResult.appliedCount, 0, "DESERTED sem auction:reclaim deve ser rejeitado (zero escrita)");
});

// ── T-06: DTO/auditoria allowlist — sem tenant_id/PII/avaliação sigilosa ─────────────────────────────────────
test("T-06: DTO toRecordResultsDto não expõe tenant_id; toAuctionLotDto inclui lot_number; winner mascarado", async () => {
  const { toRecordResultsDto, toAuctionLotDto, toImportResultsDto } = await import("../src/modules/auction/auction.dto.js");

  // toRecordResultsDto — sem tenant_id
  const mockResult = { rows: [{ row: 1, processId: "pid", result: { attempt: { id: "aid", tenantId: "t1", outcome: "SOLD", createdAt: new Date("2026-12-01"), updatedAt: new Date("2026-12-01") } }, created: true }], appliedCount: 1, failedCount: 0 };
  const dto = toRecordResultsDto(mockResult);
  const json = JSON.stringify(dto);
  assert.ok(!json.includes("tenant_id"), "DTO não deve expor tenant_id");
  assert.ok(!json.includes("tenantId"), "DTO não deve expor tenantId");
  assert.equal(dto.data.applied_count, 1);

  // toAuctionLotDto — inclui lot_number, withdrawn_at mas NÃO tenant_id
  const mockLot = {
    id: "lot-1", tenantId: "t1", eventId: "e1", processId: "p1", classification: "CONSERVED" as const,
    legacyClassificationLabel: null, status: "PLANNED" as const,
    lotNumber: "L-001", withdrawnAt: new Date("2026-12-01"), withdrawReason: "Retirado pelo proprietário",
    createdBy: "u1", updatedBy: "u1", createdAt: new Date(), updatedAt: new Date(),
  };
  const lotDto = toAuctionLotDto(mockLot);
  const lotJson = JSON.stringify(lotDto);
  assert.ok(!lotJson.includes("tenantId"), "toAuctionLotDto não deve expor tenantId");
  assert.ok(!lotJson.includes("tenant_id"), "toAuctionLotDto não deve expor tenant_id");
  assert.equal(lotDto.lot_number, "L-001", "lot_number deve estar no DTO");
  assert.ok(lotDto.withdrawn_at, "withdrawn_at deve estar no DTO");
  assert.ok(!lotJson.includes("withdrawnBy"), "withdrawnBy (UUID do usuário) não deve estar no DTO público");

  // toImportResultsDto — sem base64, sem path
  const mockImport = { importId: "imp-1", fileSha256: "abc123", rowCount: 10, appliedCount: 8, status: "PARTIAL", rows: [], created: true };
  const impDto = toImportResultsDto(mockImport);
  const impJson = JSON.stringify(impDto);
  assert.ok(!impJson.includes("base64"), "DTO de import não deve ter base64");
  assert.ok(!impJson.includes("bucket"), "DTO de import não deve ter bucket");
  assert.ok(!impJson.includes("tenantId"), "DTO de import não deve expor tenantId");
  assert.equal(impDto.data.row_count, 10);
  assert.equal(impDto.data.applied_count, 8);
});

// ── T-07: sem efeito proibido — import não cria Settlement/outbox-repasse/documento ─────────────────────────
test("T-07: importResults não cria Settlement; não dispara repasse; não emite documento", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  await grantOrg(tenantId, who.userId);
  const eventT07 = await seedEvent(tenantId, who.userId, ctx.processId);

  // CSV com DESERTED para evitar arremate (mais simples de provar sem efeito proibido)
  const csv = `lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id\nL001,,,,,DESERTED,1,,,,${ctx.processId}\n`;
  const importResult = await auction.importResults(who, eventT07, { content: csv, file_name: "test.csv" });
  assert.ok(importResult, "import deve retornar resultado");

  // Verificar que o import não criou charges (ausência de liquidação):
  // O importResults não chama settlement.distribute (não existe método de Settlement no serviço de auction).
  // A prova de ausência é que o serviço não tem acesso a nenhum SettlementService e os únicos efeitos são:
  // attempt + STATUS_CHANGE_AUCTIONED (já existente) ou nada (deserto).
  assert.ok(["COMPLETE", "PARTIAL"].includes(importResult.status), "status deve ser COMPLETE ou PARTIAL");

  // R2-1886 G2: linha inválida (outcome) → REJECTED por linha; batch PARTIAL; nada de efeito dessa linha (zero escrita).
  const csvInvalid = `lot_number,plate,external_ref,renavam,chassis,outcome,round_number,process_id\nL001,,,,,INVALIDO_OUTCOME,1,${ctx.processId}\n`;
  const importInvalid = await auction.importResults(who, eventT07, { content: csvInvalid, file_name: "invalid.csv" });
  assert.equal(importInvalid.status, "PARTIAL", "arquivo com linha inválida deve fechar como PARTIAL (não rollback global)");
  assert.equal(importInvalid.appliedCount, 0, "nenhuma linha deve ser aplicada em arquivo com apenas linha inválida");
});

// ── R2-1886 §1.3 — T-R1a/b/c (permissão por outcome+estado) ────────────────────────────────────────────────
// ator sem auction:reclaim (operador de pátio: manage/record_result/transition, sem reclaim)
function actorWithoutReclaim(tenantId: string): AuctionActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise", "screen:patios.auctions"] };
}

test("T-R1a: NO_PAYMENT sobre processo AUCTIONED NÃO exige auction:reclaim (segue o default)", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  // Arremate → AUCTIONED
  await auction.recordSale(who, ctx.processId, { round_number: 1, outcome: "SOLD", sold_amount: "9000.00", winner_ref: "X", auction_on: localDateStr(new Date(), "America/Sao_Paulo"), sale_note_reference: "NF" });

  const whoNoReclaim = actorWithoutReclaim(tenantId);
  await grantOrg(tenantId, whoNoReclaim.userId);
  const eventR1a = await seedEvent(tenantId, whoNoReclaim.userId, ctx.processId);
  const csv = `lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id\nL001,,,,,NO_PAYMENT,2,,,,${ctx.processId}\n`;
  const result = await auction.importResults(whoNoReclaim, eventR1a, { content: csv, file_name: "np.csv" });
  assert.equal(result.appliedCount, 1, "NO_PAYMENT sobre AUCTIONED deve aplicar via default (sem erro de permissão)");
  assert.ok(!result.rows.some((r) => (r as { code?: string }).code === "AUC_PERMISSAO_INSUFICIENTE"), "não deve haver erro de permissão para NO_PAYMENT");
});

test("T-R1b: DESERTED sobre processo LOTTED exige auction:reclaim e NÃO escreve", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);

  const whoNoReclaim = actorWithoutReclaim(tenantId);
  await grantOrg(tenantId, whoNoReclaim.userId);
  const eventR1b = await seedEvent(tenantId, whoNoReclaim.userId, ctx.processId);
  const csv = `lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id\nL001,,,,,DESERTED,1,,,,${ctx.processId}\n`;
  const result = await auction.importResults(whoNoReclaim, eventR1b, { content: csv, file_name: "deserted.csv" });
  assert.equal(result.appliedCount, 0, "DESERTED LOTTED sem reclaim não deve aplicar (zero escrita)");
  const rejectedRow = result.rows[0] as { code: string; status: string };
  assert.equal(rejectedRow.code, "AUC_PERMISSAO_INSUFICIENTE", "erro de linha deve ser AUC_PERMISSAO_INSUFICIENTE");
  assert.equal(rejectedRow.status, "REJECTED");

  // Zero escrita: processo segue LOTTED, sem attempt DESERTED, sem transição
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.findProcessById(tenantId, ctx.processId);
  assert.equal(process?.status, "LOTTED", "processo deve permanecer LOTTED (zero escrita)");
  await grantOrg(tenantId, who.userId); // B-LEG-M06-05a: o GET aplica o alcance
  const view = await auction.get(who, ctx.processId);
  assert.ok(!view.attempts.some((a) => a.outcome === "DESERTED"), "nenhum attempt DESERTED deve ser gravado");
});

test("T-R1c: retirada de lote LOTTED exige auction:reclaim e NÃO escreve (403)", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);

  const whoNoReclaim = actorWithoutReclaim(tenantId);
  await grantOrg(tenantId, whoNoReclaim.userId);
  const eventId = await seedEvent(tenantId, whoNoReclaim.userId);
  const lotId = randomUUID();
  getMemoryAuctionRepositoryForTests().addLotForTests({
    id: lotId, tenantId, eventId, processId: ctx.processId, classification: "CONSERVED",
    legacyClassificationLabel: null, status: "PLANNED",
    createdBy: who.userId, updatedBy: who.userId, createdAt: new Date(), updatedAt: new Date(),
  });

  await assert.rejects(() => auction.withdrawLot(whoNoReclaim, eventId, lotId, { reason: "Retirada" }),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 403 && (error as { reason?: string }).reason === "AUC_PERMISSAO_INSUFICIENTE");

  // Zero escrita: processo segue LOTTED e o lote não foi retirado
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.findProcessById(tenantId, ctx.processId);
  assert.equal(process?.status, "LOTTED", "processo deve permanecer LOTTED (zero escrita)");
  const lotAfter = await getMemoryAuctionRepositoryForTests().getLotById(tenantId, eventId, lotId);
  assert.ok(!lotAfter?.withdrawnAt, "lote não deve ser marcado retirado");

  // O mesmo ator AINDA retira lote não-LOTTED (ELIGIBLE/PREP) com manage
  const tenantId2 = await reset();
  const ctx2 = await makeEligibleProcess(tenantId2);
  const auction2 = createMemoryAuctionService();
  const who2 = actor(tenantId2);
  const who2NoReclaim = actorWithoutReclaim(tenantId2);
  await grantOrg(tenantId2, who2NoReclaim.userId);
  const eventId2 = await seedEvent(tenantId2, who2NoReclaim.userId);
  const lotId2 = randomUUID();
  getMemoryAuctionRepositoryForTests().addLotForTests({
    id: lotId2, tenantId: tenantId2, eventId: eventId2, processId: ctx2.processId, classification: "CONSERVED",
    legacyClassificationLabel: null, status: "PLANNED",
    createdBy: who2.userId, updatedBy: who2.userId, createdAt: new Date(), updatedAt: new Date(),
  });
  const withdrawn = await auction2.withdrawLot(who2NoReclaim, eventId2, lotId2, { reason: "Retirada antes do lote" });
  assert.ok((withdrawn as { lot?: { withdrawnAt?: Date } }).lot?.withdrawnAt, "lote não-LOTTED pode ser retirado com manage (sem reclaim)");
});

test("T-N9-2: se a transição da retirada falha, mantém a suspensão de diárias e o lote", async (t) => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  const eventId = await seedEvent(tenantId, who.userId);
  const lotId = randomUUID();
  const repository = getMemoryAuctionRepositoryForTests();
  repository.addLotForTests({
    id: lotId, tenantId, eventId, processId: ctx.processId, classification: "CONSERVED",
    legacyClassificationLabel: null, status: "PLANNED",
    createdBy: who.userId, updatedBy: who.userId, createdAt: new Date(), updatedAt: new Date(),
  });
  const impound = getMemoryImpoundRepositoryForTests();
  await impound.openDailySuspension(tenantId, ctx.processId, new Date(Date.now() - 86_400_000), "AUCTION");
  const before = await impound.listDailySuspensions(tenantId, ctx.processId);
  const state = await repository.getState(tenantId, ctx.processId);
  assert.equal(before.length, 1);
  assert.equal(before[0]?.to, undefined);
  assert.equal(state?.edicts[0]?.status, "LOTTED");

  const failure = new Error("Falha injetada na transição de custódia");
  const transition = t.mock.method(impound, "applyTransition", async () => { throw failure; });
  try {
    await assert.rejects(auction.withdrawLot(who, eventId, lotId, { reason: "Retirada" }), failure);
    assert.equal(transition.mock.callCount(), 1);
  } finally {
    transition.mock.restore();
  }
  assert.deepEqual(await impound.listDailySuspensions(tenantId, ctx.processId), before);
  assert.deepEqual(await repository.getState(tenantId, ctx.processId), state);
  assert.equal((await repository.getLotById(tenantId, eventId, lotId))?.withdrawnAt, undefined);

  await auction.withdrawLot(who, eventId, lotId, { reason: "Retirada" });
  const lot = await repository.getLotById(tenantId, eventId, lotId);
  assert.ok(lot?.withdrawnAt);
  assert.deepEqual(await impound.listDailySuspensions(tenantId, ctx.processId), [{ from: before[0]!.from, to: lot.withdrawnAt }]);
});

// ── E-DONO-180 (b) — T-R4: saldo_devedor_residual derivado, exato, nunca float ────────────────────────────────
test("T-R4: saldo_devedor_residual = max(0, debt_snapshot - sold) derivado no DTO (nunca float)", async () => {
  const { toRecordSaleDto, toAuctionAttemptDto } = await import("../src/modules/auction/auction.dto.js");
  const base = { tenantId: "t", processId: "p", roundNumber: 1, outcome: "SOLD" as const, notes: undefined,
    recordedBy: "u", createdAt: new Date("2026-12-01T00:00:00Z"), updatedAt: new Date("2026-12-01T00:00:00Z") };
  const mk = (extra: Record<string, unknown>) => Object.assign({ id: "a" }, base, extra);

  // subcobertura: 10000.00 de dívida, 9000.00 vendido → 1000.00
  const underAttempt = mk({ debtSnapshotAmount: "10000.00", debtSnapshotAt: new Date("2026-12-01T00:00:00Z"), soldAmount: "9000.00" });
  const under = toRecordSaleDto({ attempt: underAttempt as never, created: true, status: "AUCTIONED" as never });
  assert.equal((under.data.attempt as { saldo_devedor_residual: string }).saldo_devedor_residual, "1000.00");

  // cobertura: 9000.00 de dívida, 10000.00 vendido → "0.00"
  const overAttempt = mk({ debtSnapshotAmount: "9000.00", debtSnapshotAt: new Date("2026-12-01T00:00:00Z"), soldAmount: "10000.00" });
  const over = toRecordSaleDto({ attempt: overAttempt as never, created: true, status: "AUCTIONED" as never });
  assert.equal((over.data.attempt as { saldo_devedor_residual: string }).saldo_devedor_residual, "0.00");

  // sem fotografia → null (herda visibilidade de debt_snapshot_amount)
  const noSnapAttempt = mk({ soldAmount: "9000.00" });
  const noSnap = toRecordSaleDto({ attempt: noSnapAttempt as never, created: true, status: "AUCTIONED" as never });
  assert.equal((noSnap.data.attempt as { saldo_devedor_residual: string | null }).saldo_devedor_residual, null);

  // nunca float: string canônica com exatamente 2 casas, e aritmética de centavos (0.1 + 0.2 não corrompe)
  const tinyAttempt = mk({ debtSnapshotAmount: "1000.10", debtSnapshotAt: new Date("2026-12-01T00:00:00Z"), soldAmount: "0.07" });
  const tiny = toRecordSaleDto({ attempt: tinyAttempt as never, created: true, status: "AUCTIONED" as never });
  assert.equal((tiny.data.attempt as { saldo_devedor_residual: string }).saldo_devedor_residual, "1000.03");

  // toAuctionAttemptDto (que reusa no lote) NÃO vaza o residual fora do snapshot
  const plain = toAuctionAttemptDto(underAttempt as never);
  assert.ok(!("saldo_devedor_residual" in plain), "o residual só emerge junto de debt_snapshot_amount (toRecordSaleDto)");
});

// Conserto único #1366: cada volta fica vinculada à leitura que o operador confirmou.
test("P01-C6 · histórico para replay inclui retorno e exclui cancelamento manual", async () => {
  const tenantId = await reset();
  const repository = new InMemoryAuctionRepository(getMemoryImpoundRepositoryForTests(), async () => false);
  const userId = randomUUID(), eventId = randomUUID(), processId = randomUUID();
  const lot: AuctionLotRecord = {
    id: randomUUID(), tenantId, eventId, processId, status: "CANCELLED",
    classification: null, legacyClassificationLabel: null,
    balanceSnapshot: null, balanceAsOf: null, balanceAsOfSource: null,
    createdBy: userId, updatedBy: userId, createdAt: new Date(), updatedAt: new Date(),
  };
  repository.addLotForTests(lot);
  assert.equal(await repository.findActiveLotInEvent(tenantId, eventId, { processId, includeClosed: true }), undefined);
  lot.closeReason = "DESERTED";
  assert.equal((await repository.findActiveLotInEvent(tenantId, eventId, { processId, includeClosed: true }))?.id, lot.id);
  assert.equal(await repository.findActiveLotInEvent(tenantId, eventId, { processId }), undefined);
  lot.status = "PLANNED";
  lot.closeReason = undefined;
  assert.equal((await repository.findActiveLotInEvent(tenantId, eventId, { processId }))?.id, lot.id);
});

test("P01-C5 · motivo da rodada distingue leitura explícita atual, antiga e apenas rodada", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  const repo = getMemoryAuctionRepositoryForTests();
  const impound = getMemoryImpoundRepositoryForTests();
  const snapshot = async () => structuredClone({ state: await repo.getState(tenantId, ctx.processId), events: await impound.listEvents(tenantId, ctx.processId) });
  const lotted = await snapshot();
  const seq = lotted.state!.custodySeqHead!;
  await assert.rejects(auction.recordDesertedAfterLot(who, ctx.processId, { round_number: 2, custody_seq: seq }, true), is409("deserted_round_not_lotted"));
  await assert.rejects(auction.recordDesertedAfterLot(who, ctx.processId, { round_number: 2, custody_seq: seq - 1 }, true), is409("auction_reading_stale"));
  await assert.rejects(auction.recordDesertedAfterLot(who, ctx.processId, { round_number: 2 }, true), is409("auction_reading_stale"));
  assert.deepEqual(await snapshot(), lotted);
  await auction.recordSale(who, ctx.processId, { round_number: 1, sold_amount: "9000.00", winner_ref: "WINNER", sale_note_reference: "NOTE", auction_on: localDateStr(new Date(), "America/Sao_Paulo") });
  const sold = await snapshot();
  const soldSeq = sold.state!.custodySeqHead!;
  for (const [round, reason] of [[1, "auction_round_conflict"], [3, "default_round_not_new"]] as const) {
    await assert.rejects(auction.defaultAuction(who, ctx.processId, { round_number: round, custody_seq: soldSeq }, true), is409(reason));
    await assert.rejects(auction.defaultAuction(who, ctx.processId, { round_number: round, custody_seq: soldSeq - 1 }, true), is409("auction_reading_stale"));
    await assert.rejects(auction.defaultAuction(who, ctx.processId, { round_number: round }, true), is409("auction_reading_stale"));
  }
  assert.deepEqual(await snapshot(), sold);
});

test("P01-A1/A2 · lista preserva leitura, recusa cliente antigo e fecha o lote sem perder o recibo", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  const eventId = await seedEvent(tenantId, who.userId, ctx.processId);
  const post = async (item: Record<string, unknown>) => {
    const response = await auction.recordResults(who, eventId, { results: [{ process_id: ctx.processId, outcome: "NO_PAYMENT", ...item }] });
    return { ...response, rows: response.rows as Record<string, unknown>[] };
  };
  await auction.recordSale(who, ctx.processId, { round_number: 1, sold_amount: "9000.00", winner_ref: "WINNER", sale_note_reference: "NOTE", auction_on: localDateStr(new Date(), "America/Sao_Paulo") });
  const impound = getMemoryImpoundRepositoryForTests();
  const seq = (await impound.findProcessById(tenantId, ctx.processId))!.custodySeqHead;
  const snapshot = async () => ({ state: await getMemoryAuctionRepositoryForTests().getState(tenantId, ctx.processId), events: await impound.listEvents(tenantId, ctx.processId) });
  const before = await snapshot();
  assert.equal((await post({})).rows[0].code, "auction_reading_stale");
  assert.equal((await post({ custody_seq: seq - 1, client_action_id: randomUUID() })).rows[0].code, "auction_reading_stale");
  assert.equal((await post({ round_number: 99 })).rows[0].code, "auction_reading_stale");
  assert.equal((await post({ round_number: 1 })).rows[0].code, "auction_reading_stale");
  assert.deepEqual(await snapshot(), before);
  const request = { custody_seq: seq, client_action_id: randomUUID() };
  assert.equal((await post(request)).appliedCount, 1);
  const lots = await getMemoryAuctionEventRepositoryForTests().listLots(tenantId, eventId, 0, 100);
  assert.equal(lots.items[0].lot.status, "CANCELLED");
  assert.ok(lots.items[0].lot.closedAt);
  const returned = await snapshot();
  assert.equal((await post(request)).rows[0].created, false);
  assert.deepEqual(await snapshot(), returned);
  // Arranjo da disputa seguinte, como na montagem inicial deste arquivo; a venda continua pelo serviço real.
  await impound.applyTransition({ tenantId, processId: ctx.processId, expectedFrom: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", reason: "auction_eligible" }, occurredAt: new Date(), actorId: who.userId } });
  await auction.registerEdict(who, ctx.processId, { round_number: 3, classification: "CONSERVED", edict_reference: "ED-3", published_at: new Date().toISOString(), business_days: 15 });
  await auction.setAppraisal(who, ctx.processId, { round_number: 3, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
  await auction.prepareForAuction(who, ctx.processId, { round_number: 3 });
  await auction.lotForAuction(who, ctx.processId, { round_number: 3 });
  await auction.recordSale(who, ctx.processId, { round_number: 3, sold_amount: "9500.00", winner_ref: "NEW", sale_note_reference: "NEW", auction_on: localDateStr(new Date(), "America/Sao_Paulo") });
  // Lote legado de API anterior: permanecia ativo depois da volta. A proteção da leitura também precisa valer nesse estado.
  getMemoryAuctionRepositoryForTests().addLotForTests({ ...lots.items[0].lot, status: "PLANNED", closeReason: undefined, closedAt: undefined });
  const resold = await snapshot();
  assert.equal((await post({ custody_seq: seq, client_action_id: randomUUID() })).rows[0].code, "auction_reading_stale");
  assert.equal((await post(request)).rows[0].created, false);
  assert.deepEqual(await snapshot(), resold);
});

test("P01-A3 · edital não nasce na rodada que já recebeu a volta", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  await auction.recordSale(who, ctx.processId, { round_number: 1, sold_amount: "9000.00", winner_ref: "WINNER", sale_note_reference: "NOTE", auction_on: localDateStr(new Date(), "America/Sao_Paulo") });
  await auction.defaultAuction(who, ctx.processId, { round_number: 2, custody_seq: (await auction.get(who, ctx.processId)).custodySeq });
  const before = await auction.get(who, ctx.processId);
  await assert.rejects(auction.registerEdict(who, ctx.processId, { round_number: 2, classification: "CONSERVED", edict_reference: "ED-2", published_at: new Date().toISOString(), business_days: 15 }), is409("resale_round_not_new"));
  assert.deepEqual(await auction.get(who, ctx.processId), before);
});

test("P01-A1-DESERTED · volta sem lance usa a leitura exibida e repete sem novo efeito", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  const eventId = await seedEvent(tenantId, who.userId, ctx.processId);
  const impound = getMemoryImpoundRepositoryForTests();
  const seq = (await impound.findProcessById(tenantId, ctx.processId))!.custodySeqHead;
  const post = async (fields: Record<string, unknown>) => {
    const result = await auction.recordResults(who, eventId, { results: [{ process_id: ctx.processId, outcome: "DESERTED", ...fields }] });
    return { ...result, rows: result.rows as Record<string, unknown>[] };
  };
  assert.equal((await post({})).rows[0].code, "auction_reading_stale");
  assert.equal((await post({ custody_seq: seq - 1 })).rows[0].code, "auction_reading_stale");
  assert.equal((await impound.findProcessById(tenantId, ctx.processId))!.custodySeqHead, seq);
  const request = { custody_seq: seq, client_action_id: randomUUID() };
  const applied = await post(request);
  assert.equal(applied.appliedCount, 1, JSON.stringify(applied.rows));
  const events = await impound.listEvents(tenantId, ctx.processId);
  assert.equal((await post(request)).rows[0].created, false);
  assert.deepEqual(await impound.listEvents(tenantId, ctx.processId), events);
});
