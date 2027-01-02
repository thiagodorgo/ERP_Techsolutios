// B-LEG-M06-04 — importação de arquivo + congelamento (fatia 04a)
// T-08..T-10: memória (CORE_SAAS_PERSISTENCE=memory, node --test --import tsx)
import { localDateStr } from "../src/modules/charging/charge.accrual.js";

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
import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;
const TARIFF = 40;
type Ctx = { tenantId: string; processId: string; profileId: string };

function actor(tenantId: string): AuctionActorContext {
  const userId = randomUUID();
  // B-SEG-RECORTE-PATIO F04a corte 2: as ações de leilão aplicam o alcance do ator — concessão ORGANIZATION (só preparação).
  void getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  return { tenantId, userId, roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise", "screen:patios.auctions"] };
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

// B-LEG-M06-01c-P2 (CENSO) — os atos importResults/withdrawLot agora exigem um evento real no escopo do ator.
// Evento com branchId null exige concessão ORGANIZATION (fail-closed).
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

// ── T-08 (reescrito por R2-1886): parse estrutural 422 antes de linhas; linha inválida → PARTIAL ──────────────
test("T-08: parse estrutural 422; linha inválida → PARTIAL com relatório; arquivo válido → COMPLETE", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  await grantOrg(tenantId, who.userId);
  const eventId = await seedEvent(tenantId, who.userId, ctx.processId);

  // Parse estrutural: cabeçalho sem outcome → 422 (nenhuma linha de negócio executada)
  const csvNoHeader = "lot_number,round_number\nL001,1\n";
  await assert.rejects(() => auction.importResults(who, eventId, { content: csvNoHeader, file_name: "nohdr.csv" }),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 422 && (error as { reason?: string }).reason === "import_header_invalid");

  // CSV com linha inválida (outcome inválido) → PARTIAL (não rollback global), zero escrita
  const csvBad = [
    "lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id",
    `L001,,,,,INVALIDO,1,,,,${ctx.processId}`,
  ].join("\n");

  const result = await auction.importResults(who, eventId, { content: csvBad, file_name: "bad.csv" });
  assert.equal(result.status, "PARTIAL", "arquivo com linha inválida deve ser PARTIAL");
  assert.equal(result.appliedCount, 0, "zero tentativas devem ser aplicadas");
  assert.ok(Array.isArray(result.rows) && result.rows.length > 0, "relatório de erros deve ter linhas");
  const errRow = result.rows[0] as { code: string; row: number; status: string };
  assert.ok(errRow.code, "linha de erro deve ter código");
  assert.equal(errRow.status, "REJECTED");
  assert.equal(errRow.row, 2, "row number deve ser 2 (primeira linha de dados)");

  // Arquivo válido (SOLD; operador com record_result, sem reclaim) → COMPLETE
  const csvGood = [
    "lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id",
    `L001,,,,,SOLD,1,9000.00,W1,NF-1,${ctx.processId}`,
  ].join("\n");
  const result2 = await auction.importResults(who, eventId, { content: csvGood, file_name: "good.csv" });
  assert.equal(result2.status, "COMPLETE", `arquivo válido deve ser COMPLETE (got ${result2.status})`);

  // Replay mesmo sha → mesmo batch (idempotência)
  const result3 = await auction.importResults(who, eventId, { content: csvGood, file_name: "good.csv" });
  assert.equal(result3.created, false, "replay do mesmo arquivo deve ter created=false");
});

// ── T-09: congelamento — SOLD seta frozen_at+debt_snapshot; close reusa ──────────────────────────────────────
test("T-09: recordSale seta frozen_at no instante do arremate; closeAuction reusa (não recomputa)", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);

  const { toRecordSaleDto } = await import("../src/modules/auction/auction.dto.js");
  const saleInput = {
    round_number: 1, outcome: "SOLD", sold_amount: "9000.00",
    auction_on: localDateStr(new Date(), "America/Sao_Paulo"), winner_ref: "ARREMATANTE-001", sale_note_reference: "NF-2026/001",
  };
  const saleResult = await auction.recordSale(who, ctx.processId, saleInput);
  assert.equal(saleResult.status, "AUCTIONED", "processo deve estar AUCTIONED após arremate");

  // Verificar que o processo está congelado
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.findProcessById(tenantId, ctx.processId);
  assert.ok(process, "processo deve existir");
  assert.ok(process.frozenAt, "frozen_at deve ser setado no arremate (não no fechamento)");
  const created = toRecordSaleDto(saleResult).data;
  assert.equal(created.frozen_at, process.frozenAt.toISOString());
  const replayed = toRecordSaleDto(await auction.recordSale(who, ctx.processId, saleInput)).data;
  assert.deepEqual(replayed, { ...created, created: false });

  // Consumação (closeAuction) não deve recomputar base
  // B-GRV-LEILAO-SEGREGACAO — quem registrou o arremate não confirma o pagamento: outra pessoa da organização encerra.
  const closeResult = await auction.closeAuction(actor(tenantId), ctx.processId, {
    round_number: 1, payment_confirmed: true, sale_note_reference: "NF-2026/001",
  });
  assert.equal(closeResult.status, "AUCTION_CLOSED", "processo deve estar AUCTION_CLOSED após fechamento");

  // frozen_at permanece o do arremate (não muda no fechamento)
  const processAfterClose = await impound.findProcessById(tenantId, ctx.processId);
  assert.ok(processAfterClose, "processo deve existir após fechamento");
  assert.ok(processAfterClose.frozenAt, "frozen_at deve persistir após fechamento");
  assert.equal(processAfterClose.frozenAt.toISOString(), created.frozen_at);
});

// ── T-10: reabertura/imutabilidade — default preserva SOLD; relot rodada nova; import não sobrescreve SOLD ──
test("T-10: defaultAuction preserva SOLD imutável + defaulted_sale_round; relot exige rodada nova; import não sobrescreve SOLD", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);

  // Arremate
  const saleResult = await auction.recordSale(who, ctx.processId, {
    round_number: 1, outcome: "SOLD", sold_amount: "9000.00",
    auction_on: localDateStr(new Date(), "America/Sao_Paulo"), winner_ref: "ARREMATANTE-001", sale_note_reference: "NF-2026/001",
  });
  assert.equal(saleResult.attempt.outcome, "SOLD", "attempt deve ter outcome SOLD");

  // Inadimplência (NO_PAYMENT): SOLD original permanece; NO_PAYMENT apensado
  const defaultResult = await auction.defaultAuction(who, ctx.processId, { custody_seq: (await auction.get(who, ctx.processId)).custodySeq, round_number: 2 });
  assert.equal(defaultResult.status, "ACTIVE_CUSTODY", "inadimplência devolve à custódia");
  assert.ok(defaultResult.attempt.defaultedSaleRound, "NO_PAYMENT deve ter defaultedSaleRound apontando para a rodada SOLD");

  // SOLD original imutável: o attempt da rodada 1 ainda é SOLD
  await grantOrg(tenantId, who.userId); // B-LEG-M06-05a: o GET aplica o alcance
  const view = await auction.get(who, ctx.processId);
  const soldAttempt = view.attempts.find((a) => a.outcome === "SOLD");
  assert.ok(soldAttempt, "attempt SOLD original deve permanecer na cadeia");
  assert.equal(soldAttempt.soldAmount, "9000.00", "soldAmount original preservado");

  // Import não sobrescreve SOLD: tentar importar DESERTED na rodada 2 (já está NO_PAYMENT)
  const csvConflict = [
    "lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id",
    `L001,,,,,DESERTED,2,,,,${ctx.processId}`,
  ].join("\n");
  await grantOrg(tenantId, who.userId);
  const eventT10 = await seedEvent(tenantId, who.userId, ctx.processId);
  const replayDefault = await auction.recordResults(who, eventT10, { results: [{ process_id: ctx.processId, outcome: "NO_PAYMENT", round_number: 2 }] });
  assert.equal(replayDefault.failedCount, 0);
  assert.equal((replayDefault.rows[0] as { created: boolean }).created, false);
  const importConflict = await auction.importResults(who, eventT10, { content: csvConflict, file_name: "conflict.csv" });
  // A rodada 2 já tem NO_PAYMENT → o import falha (sem reclaim: AUC_PERMISSAO_INSUFICIENTE; com reclaim: round conflict)
  assert.ok(importConflict.appliedCount === 0 || importConflict.rows.some((r) => (r as { code?: string }).code !== undefined),
    "import na rodada com resultado existente deve falhar (round_conflict ou erro)");
});

// ── R2-1886 §2.5 — T-R5: import por linha idempotente (207 PARTIAL, recibos persistidos, replay) ─────────────
test("T-R5: PARTIAL com recibos persistidos = resposta; replay devolve o mesmo batch sem efeito novo", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  await grantOrg(tenantId, who.userId);
  const eventId = await seedEvent(tenantId, who.userId, ctx.processId);

  // linha 1 (row 2): SOLD válida; linha 2 (row 3): outcome inválido
  const csvMixed = [
    "lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id",
    `L001,,,,,SOLD,1,9000.00,W1,NF-1,${ctx.processId}`,
    `L002,,,,,INVALIDO,2,,,,${ctx.processId}`,
  ].join("\n");

  const result = await auction.importResults(who, eventId, { content: csvMixed, file_name: "mixed.csv" });
  assert.equal(result.status, "PARTIAL", "mistura de sucesso e rejeição → PARTIAL");
  assert.equal(result.appliedCount, 1, "linha SOLD aplicada");
  assert.equal(result.rejectedCount, 1, "linha inválida rejeitada");
  const soldRow = result.rows[0] as { row: number; status: string; attempt_id?: string };
  const badRow = result.rows[1] as { row: number; status: string; code: string };
  assert.equal(soldRow.status, "APPLIED", "linha 1 (row 2) APPLIED");
  assert.ok(soldRow.attempt_id, "linha aplicada deve ter attempt_id");
  assert.equal(badRow.status, "REJECTED", "linha 2 (row 3) REJECTED");
  assert.equal(badRow.code, "OUTCOME_INVALID");

  // recibos persistidos coincidem com a resposta
  const repo = getMemoryAuctionRepositoryForTests();
  const receipts = await repo.listResultImportRows(tenantId, result.importId!);
  assert.equal(receipts.length, 2, "2 recibos persistidos");
  assert.equal(receipts.find((r) => r.rowNumber === 2)?.status, "APPLIED");
  assert.equal(receipts.find((r) => r.rowNumber === 3)?.status, "REJECTED");

  // replay do MESMO sha → mesmo batch, created=false, zero efeito novo
  const attemptsBefore = (await auction.get(who, ctx.processId)).attempts.length;
  const replay = await auction.importResults(who, eventId, { content: csvMixed, file_name: "mixed.csv" });
  assert.equal(replay.created, false, "replay do mesmo sha → created=false");
  assert.equal(replay.importId, result.importId, "replay devolve o MESMO import_id");
  assert.equal(replay.status, "PARTIAL", "replay preserva o status PARTIAL");
  const attemptsAfter = (await auction.get(who, ctx.processId)).attempts.length;
  assert.equal(attemptsAfter, attemptsBefore, "replay não cria novo attempt");
});

test("C3-T-ARQUIVO · veículo já devolvido tem código próprio e não grava nova volta", async () => {
  const tenantId = await reset();
  const ctx = await makeEligibleProcess(tenantId);
  const auction = createMemoryAuctionService();
  const who = actor(tenantId);
  await makeLotted(ctx, auction, who);
  await auction.recordSale(who, ctx.processId, { round_number: 1, sold_amount: "9000.00", winner_ref: "WINNER", sale_note_reference: "NOTE", auction_on: localDateStr(new Date(), "America/Sao_Paulo") });
  await auction.defaultAuction(who, ctx.processId, { round_number: 2, custody_seq: (await auction.get(who, ctx.processId)).custodySeq });
  // Lote legado ativo, como o site publicado antes do conserto podia deixar.
  const eventId = await seedEvent(tenantId, who.userId, ctx.processId);
  const before = await auction.get(who, ctx.processId);
  const content = `process_id,outcome,round_number\n${ctx.processId},NO_PAYMENT,3\n`;
  const result = await auction.importResults(who, eventId, { content, file_name: "retorno.csv" });
  assert.equal(result.appliedCount, 0);
  assert.equal(result.rejectedCount, 1);
  const row = result.rows[0] as { code: string; reason: string };
  assert.equal(row.code, "auction_already_returned");
  assert.match(row.reason, /veículo já voltou ao pátio/i);
  assert.deepEqual(await auction.get(who, ctx.processId), before);
  const saved = await getMemoryAuctionRepositoryForTests().listResultImportRows(tenantId, result.importId!);
  assert.equal(saved[0].errorCode, "auction_already_returned");
});
