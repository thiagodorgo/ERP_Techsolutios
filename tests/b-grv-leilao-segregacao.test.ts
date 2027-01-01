import { seedMemoryConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
import { seedAuctionOwnerAr } from "./helpers/auction-eligible-memory.js";
// B-GRV-LEILAO-SEGREGACAO (F1) — quem registra o arremate não confirma o pagamento, e o resultado pelo evento só vale
// para processo em lote ativo daquele evento. Suíte em memória: serviço e rotas HTTP. A corrida, o RLS e a atomicidade
// real estão em b-grv-leilao-segregacao-db.test.ts.

import { localDateStr } from "../src/modules/charging/charge.accrual.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { env } from "../src/config/env.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createMemoryAuctionService,
  getMemoryAuctionEventRepositoryForTests,
  getMemoryAuctionRepositoryForTests,
  resetAuctionEventRuntimeForTests,
  resetAuctionRuntimeForTests,
} from "../src/modules/auction/auction.service.js";
import type { AuctionActorContext, AuctionLotRecord } from "../src/modules/auction/auction.types.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { authorizedExit } from "./helpers/exit-authorization.js";
import { getMemoryPartyRepositoryForTests } from "../src/modules/parties/party.service.js";

const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;
type Ctx = { tenantId: string; processId: string };
type Row = { row: number; status?: string; code?: string; reason?: string };

function reset(): string {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetAuctionRuntimeForTests();
  resetAuctionEventRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetYardRuntimeForTests();
  return randomUUID();
}

async function person(tenantId: string): Promise<AuctionActorContext> {
  const userId = randomUUID();
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  return {
    tenantId, userId, roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise", "auction:reclaim", "screen:patios.auctions"],
  };
}

async function eligibleProcess(tenantId: string): Promise<Ctx> {
  const impound = getMemoryImpoundRepositoryForTests();
  const charges = getMemoryChargeRepositoryForTests();
  const yards = getMemoryYardRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const enteredAt = new Date(Date.now() - 120 * MS_PER_DAY);
  const opened = await impound.openFromRemovalAtomic({ tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante", unidentifiedReason: "Aguardando vistoria", completedAt: enteredAt, actorId: undefined });
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"], ["ACTIVE_CUSTODY", "AUCTION_ELIGIBLE"]] as const) {
    await impound.applyTransition({
      tenantId: tenantId, processId: opened.id, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: enteredAt, actorId: undefined },
    });
  }
  getMemoryAuctionRepositoryForTests().setAuctionProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60 });
  charges.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId });
  impound.setProfileRequiredSetsForTests(tenantId, profileId, ["FRONT"]);
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: table.id, serviceCatalogId: dailyServiceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice: 40, currency: "BRL", origin: "test", status: "active" });
  const yard = await yards.createYard({ tenantId, name: "Pátio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo" });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q1" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: `S-${randomUUID().slice(0, 4)}` });
  await impound.assignSpotAtomic({ tenantId, processId: opened.id, spotId: spot.id, occurredAt: new Date() });
  const inspection = await impound.upsertInspection({ tenantId, processId: opened.id, inspectedAt: new Date(enteredAt.getTime() + HOUR), bodyworkState: "Sem avarias", paintState: "Original", tiresState: "Bom", internalObjects: "nenhum", missingEquipment: "nenhum", signatureStatus: "ABSENT" } as never);
  await impound.addInspectionPhoto({ tenantId, processId: opened.id, inspectionId: inspection.id, stage: "ENTRY", position: "FRONT", fileUrl: "https://arquivos.invalid/frente.jpg", occurredAt: new Date() });
  await impound.completeInspection({ tenantId, processId: opened.id, occurredAt: new Date() });
  await charges.createManualCharge({ tenantId, processId: opened.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date() });
  await seedAuctionOwnerAr(tenantId, opened.id, enteredAt);
  return { tenantId, processId: opened.id };
}

async function lotted(ctx: Ctx, who: AuctionActorContext): Promise<void> {
  const auction = createMemoryAuctionService();
  await auction.registerEdict(who, ctx.processId, { round_number: 1, classification: "CONSERVED", edict_reference: "EDITAL-2026/010", published_at: new Date().toISOString(), business_days: 15 });
  await auction.setAppraisal(who, ctx.processId, { round_number: 1, appraisal_amount: "1.00", min_bid_amount: "1.00" });
  await auction.prepareForAuction(who, ctx.processId, { round_number: 1 });
  await auction.lotForAuction(who, ctx.processId, { round_number: 1 });
}

const sale = (round = 1) => ({ round_number: round, auction_on: localDateStr(new Date(), "America/Sao_Paulo"), sold_amount: "100.00", winner_ref: "ARREMATANTE-1", sale_note_reference: "NOTA-1" });
const confirm = (round = 1) => ({ round_number: round, payment_confirmed: true });

async function auctioned(who: AuctionActorContext): Promise<Ctx> {
  const ctx = await eligibleProcess(who.tenantId);
  await lotted(ctx, who);
  await createMemoryAuctionService().recordSale(who, ctx.processId, sale());
  return ctx;
}

async function newEvent(who: AuctionActorContext, name = "Certame"): Promise<string> {
  const created = await getMemoryAuctionEventRepositoryForTests().create(who.tenantId, who.userId, randomUUID(), {
    branchId: null, name, auctionOn: new Date(localDateStr(new Date(), "America/Sao_Paulo")), edictOn: null, classification: "CONSERVED", legacyClassificationLabel: null,
  });
  return created.event.id;
}

async function addToLot(who: AuctionActorContext, eventId: string, processId: string): Promise<string> {
  return (await getMemoryAuctionEventRepositoryForTests().addLot(who.tenantId, eventId, processId, who.userId, "CONSERVED", null)).lot.id;
}

// Tudo o que uma recusa não pode mexer: situação, congelamento, cadeia, tentativas, editais e diárias lançadas.
async function snapshot(ctx: Ctx): Promise<string> {
  const process = await getMemoryImpoundRepositoryForTests().findProcessById(ctx.tenantId, ctx.processId);
  const state = await getMemoryAuctionRepositoryForTests().getState(ctx.tenantId, ctx.processId);
  const charges = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.tenantId, processId: ctx.processId });
  return JSON.stringify({
    status: process?.status, frozenAt: process?.frozenAt, seq: process?.custodySeqHead, hash: process?.custodyHashHead,
    attempts: state?.attempts, edicts: state?.edicts, charges: charges.length,
  });
}

const refused = (status: number, reason: string) => (error: unknown) =>
  (error as { statusCode?: number }).statusCode === status && (error as { reason?: string }).reason === reason;

async function withApp(callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const { app } = await import("../src/app.js");
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try { await callback(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))); }
}

type HttpResult = { status: number; reason?: string; data?: Record<string, unknown>; text: string };
async function call(baseUrl: string, who: { tenantId: string; userId: string }, role: string, method: string, path: string, body?: unknown): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", "x-tenant-id": who.tenantId, "x-user-id": who.userId, "x-role": role },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const parsed = JSON.parse(text) as { data?: Record<string, unknown>; error?: { reason?: string } };
  return { status: response.status, reason: parsed.error?.reason, data: parsed.data, text };
}

test("segregacao: a venda falsa de uma pessoa so para no encerramento", async (t) => {
  const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
  t.after(() => { env.AUCTION_INTERNAL_CONDUCT_ENABLED = original; });
  env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
  const who = await person(reset());
  const ctx = await eligibleProcess(who.tenantId);
  const auctionPath = `/impound-processes/${ctx.processId}/auction`;
  await withApp(async (baseUrl) => {
    const post = (path: string, body: unknown, user = who) => call(baseUrl, user, "manager", "POST", path, body);
    // Uma pessoa só: edital, avaliação de R$ 1, preparo, lote e lance de R$ 100.
    assert.equal((await post(`${auctionPath}/edicts`, { round_number: 1, classification: "CONSERVED", edict_reference: "EDITAL-1", published_at: new Date().toISOString(), business_days: 15 })).status, 201);
    assert.equal((await post(`${auctionPath}/appraisal`, { round_number: 1, appraisal_amount: "1.00", min_bid_amount: "1.00" })).status, 200);
    assert.equal((await post(`${auctionPath}/prep`, { round_number: 1 })).status, 200);
    assert.equal((await post(`${auctionPath}/lot`, { round_number: 1 })).status, 200);
    assert.equal((await post(`${auctionPath}/sale`, sale())).status, 201);
    const before = await snapshot(ctx);
    const exit = { destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Entrega ao arrematante", ...(await authorizedExit({ tenantId: who.tenantId }, ctx.processId)) };

    const closed = await post(`${auctionPath}/close`, confirm());
    const left = await post(`/impound-processes/${ctx.processId}/exits`, exit);
    assert.deepEqual([closed.status, closed.reason, left.status], [403, "self_confirmation_forbidden", 409],
      `sem a confirmação de outra pessoa o veículo não sai: ${closed.text} ${left.text}`);
    assert.equal(await snapshot(ctx), before, "a recusa não grava nada");

    // A segunda pessoa, com a mesma permissão, conclui.
    const second = await person(who.tenantId);
    assert.equal((await post(`${auctionPath}/close`, confirm(), second)).status, 200);
  });
});

test("segregacao: administrador e perfis somados tambem nao", async () => {
  for (const role of ["tenant_admin", "manager,finance"]) {
    const who = await person(reset());
    const ctx = await auctioned(who);
    const before = await snapshot(ctx);
    await withApp(async (baseUrl) => {
      const path = `/impound-processes/${ctx.processId}/auction/close`;
      for (const body of [
        confirm(), confirm(2), confirm(99),
        { ...confirm(), recorded_by: randomUUID(), actor_id: randomUUID(), user_id: randomUUID(), origin: "FILE_IMPORT", reason: "sou o administrador" },
      ]) {
        const result = await call(baseUrl, who, role, "POST", path, body);
        assert.deepEqual([result.status, result.reason], [403, "self_confirmation_forbidden"], `${role}: ${result.text}`);
      }
      assert.equal(await snapshot(ctx), before, `${role}: nada gravado`);
      const second = await person(who.tenantId);
      assert.equal((await call(baseUrl, second, role, "POST", path, confirm())).status, 200, `${role}: a segunda pessoa encerra`);
    });
  }
});

test("segregacao: arremate importado tem como autor quem importou; repetir a venda nao troca o autor", async () => {
  const importer = await person(reset());
  const second = await person(importer.tenantId);
  const ctx = await eligibleProcess(importer.tenantId);
  await lotted(ctx, second);
  const eventId = await newEvent(importer);
  await addToLot(importer, eventId, ctx.processId);
  const auction = createMemoryAuctionService();
  const csv = `outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id\nSOLD,1,100.00,ARREMATANTE-1,NOTA-1,${ctx.processId}\n`;
  assert.equal((await auction.importResults(importer, eventId, { content: csv })).appliedCount, 1);
  const replay = await auction.recordSale(second, ctx.processId, sale());
  assert.equal(replay.created, false);
  assert.equal(replay.attempt.recordedBy, importer.userId, "a repetição por outra pessoa devolve a venda do autor original");
  await assert.rejects(() => auction.closeAuction(importer, ctx.processId, confirm()), refused(403, "self_confirmation_forbidden"));
  assert.equal((await auction.closeAuction(second, ctx.processId, confirm())).status, "AUCTION_CLOSED");
});

test("segregacao: compara com a venda vigente (memoria)", async () => {
  const a = await person(reset());
  const b = await person(a.tenantId);
  const ctx = await auctioned(a);
  const auction = createMemoryAuctionService();
  await auction.defaultAuction(a, ctx.processId, { custody_seq: (await auction.get(a, ctx.processId)).custodySeq, round_number: 2 });
  await auction.registerEdict(a, ctx.processId, { round_number: 3, classification: "CONSERVED", edict_reference: "EDITAL-3", published_at: new Date().toISOString(), business_days: 15 });
  await auction.setAppraisal(a, ctx.processId, { round_number: 3, appraisal_amount: "1.00", min_bid_amount: "1.00" });
  await getMemoryImpoundRepositoryForTests().applyTransition({ tenantId: a.tenantId, processId: ctx.processId, expectedFrom: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { reason: "fixture_eligible" }, occurredAt: new Date() } });
  await auction.prepareForAuction(a, ctx.processId, { round_number: 3 });
  await auction.lotForAuction(a, ctx.processId, { round_number: 3 });
  await auction.recordSale(b, ctx.processId, sale(3));
  // Mandar a rodada antiga (de A) no pedido não faz B passar.
  await assert.rejects(() => auction.closeAuction(b, ctx.processId, confirm(1)), refused(403, "self_confirmation_forbidden"));
  assert.equal((await auction.closeAuction(a, ctx.processId, confirm(3))).status, "AUCTION_CLOSED");
});

test("segregacao: arremate sem autor ou pedido sem usuario recusa", async () => {
  const who = await person(reset());
  // B-SEG-RECORTE-PATIO F04a corte 2: o pedido sem usuário (ator legado só com tenant) também passa pelo portão de
  // alcance — concessão ORGANIZATION ao usuário vazio (só preparação; a asserção segue sale_author_unknown).
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: who.tenantId, userId: "", actorUserId: who.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const auction = createMemoryAuctionService();
  const ctx = await auctioned(who);
  const before = await snapshot(ctx);
  await assert.rejects(() => auction.closeAuction({ tenantId: who.tenantId }, ctx.processId, confirm()), refused(409, "sale_author_unknown"));
  assert.equal(await snapshot(ctx), before, "pedido sem usuário não grava");

  const orphan = await eligibleProcess(who.tenantId);
  await lotted(orphan, who);
  await auction.recordSale({ tenantId: who.tenantId }, orphan.processId, sale());
  const orphanBefore = await snapshot(orphan);
  await assert.rejects(() => auction.closeAuction(who, orphan.processId, confirm()), refused(409, "sale_author_unknown"));
  assert.equal(await snapshot(orphan), orphanBefore, "arremate sem autor não encerra nem grava");
});

test("segregacao: leilao em andamento nao fica preso", async () => {
  const who = await person(reset());
  const second = await person(who.tenantId);
  // B-SEG-RECORTE-PATIO F04a corte 2: o pedido sem usuário (ator legado só com tenant) também passa pelo portão de
  // alcance — concessão ORGANIZATION ao usuário vazio (só preparação; a asserção segue sale_author_unknown).
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: who.tenantId, userId: "", actorUserId: who.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const auction = createMemoryAuctionService();

  // (1) Arremate antigo, com autor: outra pessoa encerra. (2) Só há uma pessoa hoje: desfazer continua livre.
  const running = await auctioned(who);
  assert.equal((await auction.closeAuction(second, running.processId, confirm())).status, "AUCTION_CLOSED");
  const alone = await auctioned(who);
  await assert.rejects(async () => auction.defaultAuction(who, alone.processId, { custody_seq: (await auction.get(who, alone.processId)).custodySeq, round_number: 1 }), refused(409, "auction_round_conflict"), "a inadimplência exige rodada nova");
  assert.equal((await auction.defaultAuction(who, alone.processId, { custody_seq: (await auction.get(who, alone.processId)).custodySeq, round_number: 2 })).status, "ACTIVE_CUSTODY");

  // (3) Arremate antigo SEM autor: desfaz, faz nova rodada, vende com autor e outra pessoa encerra.
  const orphan = await eligibleProcess(who.tenantId);
  await lotted(orphan, who);
  await auction.recordSale({ tenantId: who.tenantId }, orphan.processId, sale());
  await assert.rejects(() => auction.closeAuction(second, orphan.processId, confirm()), refused(409, "sale_author_unknown"));
  await auction.defaultAuction(who, orphan.processId, { custody_seq: (await auction.get(who, orphan.processId)).custodySeq, round_number: 2 });
  await auction.registerEdict(who, orphan.processId, { round_number: 3, classification: "CONSERVED", edict_reference: "EDITAL-3", published_at: new Date().toISOString(), business_days: 15 });
  await auction.setAppraisal(who, orphan.processId, { round_number: 3, appraisal_amount: "1.00", min_bid_amount: "1.00" });
  await getMemoryImpoundRepositoryForTests().applyTransition({ tenantId: who.tenantId, processId: orphan.processId, expectedFrom: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { reason: "fixture_eligible" }, occurredAt: new Date() } });
  await auction.prepareForAuction(who, orphan.processId, { round_number: 3 });
  await auction.lotForAuction(who, orphan.processId, { round_number: 3 });
  await auction.recordSale(who, orphan.processId, sale(3));
  assert.equal((await auction.closeAuction(second, orphan.processId, confirm(3))).status, "AUCTION_CLOSED");

  // (4) Já em lote e fora do evento: incluir no evento em andamento resolve; a tela do processo também.
  const eventId = await newEvent(who);
  const late = await eligibleProcess(who.tenantId);
  await lotted(late, who);
  const line = { results: [{ process_id: late.processId, outcome: "SOLD", ...sale() }] };
  assert.equal(((await auction.recordResults(who, eventId, line)).rows[0] as Row).code, "LOT_NOT_IN_EVENT");
  await addToLot(who, eventId, late.processId);
  assert.equal((await auction.recordResults(who, eventId, line)).appliedCount, 1);
});

test("segregacao: resultado de processo fora do evento e recusado (memoria)", async () => {
  const who = await person(reset());
  const auction = createMemoryAuctionService();
  const eventId = await newEvent(who, "Certame A");
  const otherEvent = await newEvent(who, "Certame B");
  const good = await eligibleProcess(who.tenantId);
  const loose = await eligibleProcess(who.tenantId);
  const elsewhere = await eligibleProcess(who.tenantId);
  const sold = await auctioned(who);
  for (const ctx of [good, loose, elsewhere]) await lotted(ctx, who);
  await addToLot(who, eventId, good.processId);
  await addToLot(who, otherEvent, elsewhere.processId);
  const outsiders = [loose, elsewhere, sold];
  const before = await Promise.all(outsiders.map(snapshot));

  const result = await auction.recordResults(who, eventId, { results: [
    { process_id: loose.processId, outcome: "SOLD", ...sale() },
    { process_id: elsewhere.processId, outcome: "SOLD", ...sale() },
    { process_id: loose.processId, outcome: "DESERTED", round_number: 1 },
    { process_id: sold.processId, outcome: "NO_PAYMENT", round_number: 2 },
    { process_id: randomUUID(), outcome: "SOLD", ...sale() },
    { process_id: good.processId, outcome: "SOLD", ...sale() },
  ] });
  assert.deepEqual(result.rows.map((row) => (row as Row).code ?? "ok"), [...Array<string>(5).fill("LOT_NOT_IN_EVENT"), "ok"]);
  assert.deepEqual([result.appliedCount, result.failedCount], [1, 5]);
  assert.deepEqual(await Promise.all(outsiders.map(snapshot)), before, "nenhuma linha recusada grava");
  // A resposta para processo que existe e para processo inexistente é a mesma, e diz o caminho.
  const [existing, , , , missing] = result.rows as Row[];
  assert.equal(existing.reason, missing.reason);
  assert.match(existing.reason ?? "", /tela do processo/);
});

test("segregacao: arquivo e par trocado seguem a mesma regra", async () => {
  const who = await person(reset());
  const auction = createMemoryAuctionService();
  const eventId = await newEvent(who);
  const first = await eligibleProcess(who.tenantId);
  const second = await eligibleProcess(who.tenantId);
  const loose = await eligibleProcess(who.tenantId);
  for (const ctx of [first, second, loose]) await lotted(ctx, who);
  const firstLot = await addToLot(who, eventId, first.processId);
  await addToLot(who, eventId, second.processId);
  const before = await Promise.all([first, second, loose].map(snapshot));

  const swapped = await auction.recordResults(who, eventId, { results: [{ lot_id: firstLot, process_id: second.processId, outcome: "SOLD", ...sale() }] });
  assert.equal((swapped.rows[0] as Row).code, "LOT_PROCESS_MISMATCH");
  // Linha só com lote que não existe continua LOT_NOT_FOUND.
  const unknownLot = await auction.recordResults(who, eventId, { results: [{ lot_id: randomUUID(), outcome: "SOLD", ...sale() }] });
  assert.equal((unknownLot.rows[0] as Row).code, "LOT_NOT_FOUND");

  const header = "outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id,lot_id";
  const refusedFile = await auction.importResults(who, eventId, { content: [
    header,
    `SOLD,1,100.00,W,NF,${loose.processId},`,
    `SOLD,1,100.00,W,NF,${second.processId},${firstLot}`,
    `SOLD,1,100.00,W,NF,,${randomUUID()}`,
  ].join("\n") });
  const codes = ["LOT_NOT_IN_EVENT", "LOT_PROCESS_MISMATCH", "LOT_NOT_FOUND"];
  assert.deepEqual(refusedFile.rows.map((row) => (row as Row).code), codes);
  assert.deepEqual([refusedFile.appliedCount, refusedFile.rejectedCount, refusedFile.status], [0, 3, "PARTIAL"]);
  const receipts = await getMemoryAuctionRepositoryForTests().listResultImportRows(who.tenantId, refusedFile.importId!);
  assert.deepEqual(receipts.map((receipt) => [receipt.status, receipt.errorCode]), codes.map((code) => ["REJECTED", code]));
  assert.deepEqual(await Promise.all([first, second, loose].map(snapshot)), before, "nenhuma linha recusada grava");

  // Só pelo lote e com o par certo, entra.
  const applied = await auction.importResults(who, eventId, { content: [
    header, `SOLD,1,100.00,W,NF,,${firstLot}`, `SOLD,1,100.00,W,NF,${second.processId.toUpperCase()},`,
  ].join("\n") });
  assert.deepEqual([applied.appliedCount, applied.rejectedCount], [2, 0], JSON.stringify(applied.rows));
});

test("segregacao: venda pela tela do processo segue igual", async () => {
  const who = await person(reset());
  const other = await person(who.tenantId);
  const auction = createMemoryAuctionService();
  const ctx = await eligibleProcess(who.tenantId);
  assert.equal((await auction.get(who, ctx.processId)).closeBlockedReason, null);
  await lotted(ctx, who);
  assert.equal((await auction.get(who, ctx.processId)).closeBlockedReason, null);
  // Lote retirado do evento: a linha do evento recusa e a tela do processo continua vendendo.
  const eventId = await newEvent(who);
  const withdrawn: AuctionLotRecord = {
    id: randomUUID(), tenantId: who.tenantId, eventId, processId: ctx.processId, classification: "CONSERVED", legacyClassificationLabel: null,
    status: "PLANNED", createdBy: who.userId, updatedBy: who.userId, createdAt: new Date(), updatedAt: new Date(), withdrawnAt: new Date(),
  };
  getMemoryAuctionRepositoryForTests().addLotForTests(withdrawn);
  const line = await auction.recordResults(who, eventId, { results: [{ process_id: ctx.processId, outcome: "SOLD", ...sale() }] });
  assert.equal((line.rows[0] as Row).code, "LOT_NOT_IN_EVENT");

  const first = await auction.recordSale(who, ctx.processId, sale());
  assert.equal(first.created, true);
  const again = await auction.recordSale(who, ctx.processId, sale());
  assert.deepEqual([again.created, again.attempt.id], [false, first.attempt.id]);
  await withApp(async (baseUrl) => {
    const path = `/impound-processes/${ctx.processId}/auction`;
    const mine = await call(baseUrl, who, "manager", "GET", path);
    assert.equal(mine.data?.closeBlockedReason, "self_confirmation_forbidden", mine.text);
    const theirs = await call(baseUrl, other, "manager", "GET", path);
    assert.equal(theirs.data?.closeBlockedReason, null);
  });
  await auction.closeAuction(other, ctx.processId, confirm());
  assert.equal((await auction.get(who, ctx.processId)).closeBlockedReason, null, "fora de arrematado não há aviso");
});

async function exceptionWinner(tenantId: string): Promise<string> {
  const party = await getMemoryPartyRepositoryForTests().create({
    tenantId, kind: "PERSON", displayName: "Pessoa de teste", documentType: "CPF", documentKey: "00000000191",
    identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: [],
  });
  return party.id;
}

function spyTransaction(notices: unknown[], audits: unknown[]) {
  return async <T>(work: () => Promise<T>): Promise<T> => {
    const n = notices.length, a = audits.length;
    try { return await work(); } catch (error) { notices.length = n; audits.length = a; throw error; }
  };
}

// F4 — primeiro controle vermelho: a autorização deve depender da marca, não do papel da conta.
test("segregacao gestor: memoria faz igual e o motivo nao vaza", async () => {
  const who = await person(reset());
  const ctx = await auctioned(who);
  const notices: unknown[] = [];
  const audits: unknown[] = [];
  const repo = getMemoryAuctionRepositoryForTests() as unknown as {
    setSamePersonDeps?: (deps: {
      isGroupManager: () => Promise<boolean>;
      listAdministrators: () => Promise<string[]>;
      notify: (value: unknown) => Promise<void>;
      audit: (value: unknown) => Promise<void>;
      transaction?: <T>(work: () => Promise<T>) => Promise<T>;
    }) => void;
  };
  repo.setSamePersonDeps?.({
    isGroupManager: async () => true,
    listAdministrators: async () => [randomUUID()],
    notify: async (value) => { notices.push(value); },
    audit: async (value) => { audits.push(value); },
    transaction: spyTransaction(notices, audits),
  });
  const secret = "Teste de justificativa da exceção";
  const auction = createMemoryAuctionService();
  const result = await Reflect.apply(auction.closeAuction, auction, [who, ctx.processId, { ...confirm(), same_person_reason: secret }, true]);
  assert.equal(result.status, "AUCTION_CLOSED");
  const winner = await exceptionWinner(ctx.tenantId);
  await seedMemoryConfirmedWinner(ctx.tenantId, ctx.processId, winner);
  const pickupActor = { ...who, permissions: [...who.permissions, "auction:pickup"] };
  const authorization = await Reflect.apply(auction.authorizePickup, auction, [pickupActor, ctx.processId, {
    winner_party_id: winner, collector_party_id: winner, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" }, same_person_reason: secret,
  }, true]);
  assert.equal(authorization.created, true);
  const pickup = await Reflect.apply(auction.recordPickup, auction, [pickupActor, ctx.processId, { same_person_reason: secret }, true]);
  assert.equal(pickup.created, true);
  assert.equal((await getMemoryImpoundRepositoryForTests().findProcessById(ctx.tenantId, ctx.processId))?.status, "TRANSFERRED_OUT");
  assert.equal(notices.length, 3);
  assert.equal(audits.length, 3);
  const chain = await getMemoryImpoundRepositoryForTests().readChainSnapshot(ctx.tenantId, ctx.processId);
  assert.equal(JSON.stringify({ result, authorization, pickup, notices, audits, chain }).includes(secret), false);
});

test("segregacao gestor: segunda pessoa e repeticao nao geram excecao", async () => {
  const author = await person(reset());
  const other = await person(author.tenantId);
  const ctx = await auctioned(author);
  const repo = getMemoryAuctionRepositoryForTests() as unknown as {
    setSamePersonDeps?: (deps: { isGroupManager: (tenantId: string, userId: string) => Promise<boolean>; listAdministrators: () => Promise<string[]>; notify: () => Promise<void>; audit: () => Promise<void>; transaction?: <T>(work: () => Promise<T>) => Promise<T> }) => void;
  };
  let managerId = author.userId;
  repo.setSamePersonDeps?.({ isGroupManager: async (_tenantId, userId) => userId === managerId, listAdministrators: async () => [], notify: async () => {}, audit: async () => {}, transaction: async (work) => work() });
  const auction = createMemoryAuctionService();
  const view = async (who: AuctionActorContext, jwt: boolean) => Reflect.apply(auction.get, auction, [who, ctx.processId, jwt]) as Promise<{ samePersonExceptionAvailable?: boolean }>;
  assert.equal((await view(author, true)).samePersonExceptionAvailable, true, "autor gestor com JWT");
  assert.equal((await view(author, false)).samePersonExceptionAvailable, false, "cabeçalho legado não abre a exceção");
  managerId = other.userId;
  assert.equal((await view(author, true)).samePersonExceptionAvailable, false, "autor sem marca");
  assert.equal((await view(other, true)).samePersonExceptionAvailable, false, "gestor que não é autor");
  managerId = author.userId;
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.findProcessById(ctx.tenantId, ctx.processId);
  assert.ok(process);
  impound.seedProcessForTests({ ...process, status: "LOTTED" });
  assert.equal((await view(author, true)).samePersonExceptionAvailable, false, "situação fora de AUCTIONED/AUCTION_CLOSED");
});

test("segregacao gestor: cabecalho legado nao abre a excecao", async () => {
  reset();
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const { createApp } = await import("../src/app.js");
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização", modules: ["patios"] });
  const user = registry.createUser({ tenantId: tenant.id, name: "Gestor", email: "gestor@exemplo.invalid", roles: ["tenant_admin"] });
  const who = { tenantId: tenant.id, userId: user.id, roles: ["tenant_admin"], permissions: ["impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise", "auction:reclaim", "screen:patios.auctions"] } as AuctionActorContext;
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: who.tenantId, userId: who.userId, actorUserId: who.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const ctx = await auctioned(who);
  const repo = getMemoryAuctionRepositoryForTests() as unknown as { setSamePersonDeps?: (deps: { isGroupManager: () => Promise<boolean>; listAdministrators: () => Promise<string[]>; notify: () => Promise<void>; audit: () => Promise<void>; transaction?: <T>(work: () => Promise<T>) => Promise<T> }) => void };
  repo.setSamePersonDeps?.({ isGroupManager: async () => true, listAdministrators: async () => [], notify: async () => {}, audit: async () => {}, transaction: async (work) => work() });
  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${ctx.processId}/auction/close`;
    const body = JSON.stringify({ ...confirm(), same_person_reason: "Razão de teste" });
    const legacy = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "tenant_admin" }, body });
    const legacyText = await legacy.text();
    assert.equal(legacy.status, 403, legacyText);
    assert.equal(JSON.parse(legacyText).error.reason, "self_confirmation_forbidden");
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["tenant_admin"] });
    const jwt = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body });
    const jwtText = await jwt.text();
    assert.equal(jwt.status, 200, jwtText);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("segregacao gestor: memoria sem motivo nao grava", async () => {
  const who = await person(reset());
  const ctx = await auctioned(who);
  const repo = getMemoryAuctionRepositoryForTests() as unknown as { setSamePersonDeps?: (deps: { isGroupManager: () => Promise<boolean>; listAdministrators: () => Promise<string[]>; notify: () => Promise<void>; audit: () => Promise<void>; transaction?: <T>(work: () => Promise<T>) => Promise<T> }) => void };
  repo.setSamePersonDeps?.({ isGroupManager: async () => true, listAdministrators: async () => [], notify: async () => {}, audit: async () => {}, transaction: async (work) => work() });
  const auction = createMemoryAuctionService();
  const before = await snapshot(ctx);
  for (const reason of ["", "   ", "ab", "123", "a".repeat(501)]) {
    await assert.rejects(Reflect.apply(auction.closeAuction, auction, [who, ctx.processId, { ...confirm(), same_person_reason: reason }, true]), refused(422, "same_person_reason_required"));
    assert.equal(await snapshot(ctx), before);
  }
});

test("segregacao gestor: reenvios preservam uma excecao por ato", async () => {
  const author = await person(reset());
  const other = await person(author.tenantId);
  const ctx = await auctioned(author);
  const notices: unknown[] = [];
  const audits: unknown[] = [];
  const repo = getMemoryAuctionRepositoryForTests() as unknown as { setSamePersonDeps?: (deps: { isGroupManager: () => Promise<boolean>; listAdministrators: () => Promise<string[]>; notify: (value: unknown) => Promise<void>; audit: (value: unknown) => Promise<void>; transaction?: <T>(work: () => Promise<T>) => Promise<T> }) => void };
  repo.setSamePersonDeps?.({ isGroupManager: async () => true, listAdministrators: async () => [randomUUID()], notify: async (value) => { notices.push(value); }, audit: async (value) => { audits.push(value); }, transaction: spyTransaction(notices, audits) });
  const auction = createMemoryAuctionService();
  await Reflect.apply(auction.closeAuction, auction, [other, ctx.processId, { ...confirm(), same_person_reason: "Ignorar este motivo" }, true]);
  assert.equal(notices.length, 0, "segunda pessoa não cria exceção");
  const winner = await exceptionWinner(ctx.tenantId);
  await seedMemoryConfirmedWinner(ctx.tenantId, ctx.processId, winner);
  const pickupActor = { ...author, permissions: [...author.permissions, "auction:pickup"] };
  const body = { winner_party_id: winner, collector_party_id: winner, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" }, same_person_reason: "Autorização justificada" };
  const first = await Reflect.apply(auction.authorizePickup, auction, [pickupActor, ctx.processId, body, true]);
  const replay = await Reflect.apply(auction.authorizePickup, auction, [pickupActor, ctx.processId, body, true]);
  assert.equal(first.created, true);
  assert.equal(replay.created, false);
  assert.equal(replay.authorization.id, first.authorization.id);
  const exitBody = { same_person_reason: "Saída justificada" };
  const pickup = await Reflect.apply(auction.recordPickup, auction, [pickupActor, ctx.processId, exitBody, true]);
  const repeated = await Reflect.apply(auction.recordPickup, auction, [pickupActor, ctx.processId, exitBody, true]);
  assert.equal(pickup.created, true);
  assert.equal(repeated.created, false);
  assert.equal(repeated.pickup.id, pickup.pickup.id);
  assert.equal(notices.length, 2);
  assert.equal(audits.length, 2);
});

test("segregacao gestor: memoria desfaz ato se aviso ou auditoria falhar", async () => {
  for (const fail of ["notify", "audit"] as const) {
    const who = await person(reset());
    const ctx = await auctioned(who);
    const before = await snapshot(ctx);
    const notices: unknown[] = [];
    const audits: unknown[] = [];
    const repo = getMemoryAuctionRepositoryForTests() as unknown as { setSamePersonDeps?: (deps: { isGroupManager: () => Promise<boolean>; listAdministrators: () => Promise<string[]>; notify: (value: unknown) => Promise<void>; audit: (value: unknown) => Promise<void>; transaction?: <T>(work: () => Promise<T>) => Promise<T> }) => void };
    repo.setSamePersonDeps?.({
      isGroupManager: async () => true,
      listAdministrators: async () => [randomUUID()],
      notify: async (value) => { if (fail === "notify") throw new Error("falha no aviso"); notices.push(value); },
      audit: async (value) => { if (fail === "audit") throw new Error("falha na auditoria"); audits.push(value); },
      transaction: spyTransaction(notices, audits),
    });
    const auction = createMemoryAuctionService();
    const expected = fail === "notify" ? /falha no aviso/ : /falha na auditoria/;
    await assert.rejects(Reflect.apply(auction.closeAuction, auction, [who, ctx.processId, { ...confirm(), same_person_reason: "Motivo de teste" }, true]), expected);
    assert.equal(await snapshot(ctx), before, `${fail}: processo e diárias não mudam`);
    assert.deepEqual(notices, [], `${fail}: nenhum aviso persistido`);
    assert.deepEqual(audits, [], `${fail}: nenhuma auditoria persistida`);
  }
});

test("segregacao gestor: troca de autorizacao alheia exige motivo e nao duplica", async () => {
  const author = await person(reset());
  const other = await person(author.tenantId);
  const ctx = await auctioned(author);
  const notices: unknown[] = [];
  const audits: unknown[] = [];
  const repo = getMemoryAuctionRepositoryForTests() as unknown as {
    setSamePersonDeps?: (deps: { isGroupManager: () => Promise<boolean>; listAdministrators: () => Promise<string[]>; notify: (value: unknown) => Promise<void>; audit: (value: unknown) => Promise<void>; transaction?: <T>(work: () => Promise<T>) => Promise<T> }) => void;
    getPickupState: (tenantId: string, processId: string) => Promise<unknown>;
    listSamePersonExceptionsForTests: () => readonly { act: string; authorizationId?: string }[];
  };
  repo.setSamePersonDeps?.({ isGroupManager: async () => true, listAdministrators: async () => [randomUUID()], notify: async (value) => { notices.push(value); }, audit: async (value) => { audits.push(value); }, transaction: spyTransaction(notices, audits) });
  const auction = createMemoryAuctionService();
  await auction.closeAuction(other, ctx.processId, confirm());
  const winner = await exceptionWinner(ctx.tenantId);
  await seedMemoryConfirmedWinner(ctx.tenantId, ctx.processId, winner);
  const pickupActor = (actor: AuctionActorContext) => ({ ...actor, permissions: [...actor.permissions, "auction:pickup", "auction:pickup_authorization_revoke"] });
  const fields = { winner_party_id: winner, collector_party_id: winner, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" } };
  const original = await Reflect.apply(auction.authorizePickup, auction, [pickupActor(author), ctx.processId, { ...fields, same_person_reason: "Autorização justificada" }, true]);
  const ownBefore = await repo.getPickupState(ctx.tenantId, ctx.processId);
  await assert.rejects(Reflect.apply(auction.replacePickupAuthorization, auction, [pickupActor(author), ctx.processId, original.authorization.id, { ...fields, reason: "Corrigir dados", same_person_reason: "Justificativa" }, true]), refused(403, "self_revocation_forbidden"));
  assert.deepEqual(await repo.getPickupState(ctx.tenantId, ctx.processId), ownBefore);
  const replacement = await Reflect.apply(auction.replacePickupAuthorization, auction, [pickupActor(other), ctx.processId, original.authorization.id, { ...fields, reason: "Corrigir dados" }, true]);
  const before = await repo.getPickupState(ctx.tenantId, ctx.processId);
  await assert.rejects(Reflect.apply(auction.replacePickupAuthorization, auction, [pickupActor(author), ctx.processId, replacement.authorization.id, { ...fields, reason: "Corrigir dados novamente" }, true]), refused(422, "same_person_reason_required"));
  assert.deepEqual(await repo.getPickupState(ctx.tenantId, ctx.processId), before);
  const body = { ...fields, reason: "Corrigir dados novamente", same_person_reason: "Exceção justificada" };
  const corrected = await Reflect.apply(auction.replacePickupAuthorization, auction, [pickupActor(author), ctx.processId, replacement.authorization.id, body, true]);
  const replay = await Reflect.apply(auction.replacePickupAuthorization, auction, [pickupActor(author), ctx.processId, replacement.authorization.id, body, true]);
  assert.equal(corrected.created, true);
  assert.equal(replay.created, false);
  assert.equal(replay.authorization.id, corrected.authorization.id);
  const replacementExceptions = repo.listSamePersonExceptionsForTests().filter((entry) => entry.act === "PICKUP_AUTHORIZATION_REPLACEMENT");
  assert.equal(replacementExceptions.length, 1);
  assert.equal(replacementExceptions[0]?.authorizationId, corrected.authorization.id);
  assert.equal(notices.length, 2);
  assert.equal(audits.length, 2);
  assert.equal(JSON.stringify({ original, replacement, corrected, replay, notices, audits }).includes(body.same_person_reason), false);
});

test("segregacao gestor: pagamento em memoria registra e avisa sem expor motivo", async () => {
  const who = await person(reset());
  const ctx = await auctioned(who);
  const notices: unknown[] = [];
  const audits: unknown[] = [];
  const transaction = async <T>(work: () => Promise<T>): Promise<T> => {
    const n = notices.length, a = audits.length;
    try { return await work(); } catch (error) { notices.length = n; audits.length = a; throw error; }
  };
  const repo = getMemoryAuctionRepositoryForTests() as unknown as { setSamePersonDeps?: (deps: { isGroupManager: () => Promise<boolean>; listAdministrators: () => Promise<string[]>; notify: (value: unknown) => Promise<void>; audit: (value: unknown) => Promise<void>; transaction: typeof transaction }) => void; listSamePersonExceptionsForTests?: () => readonly { reason: string; act: string }[] };
  repo.setSamePersonDeps?.({ isGroupManager: async () => true, listAdministrators: async () => [randomUUID()], notify: async (value) => { notices.push(value); }, audit: async (value) => { audits.push(value); }, transaction });
  const auction = createMemoryAuctionService();
  const secret = "Motivo particular válido";
  const response = await Reflect.apply(auction.closeAuction, auction, [who, ctx.processId, { ...confirm(), same_person_reason: secret }, true]);
  assert.equal(response.status, "AUCTION_CLOSED");
  assert.deepEqual(repo.listSamePersonExceptionsForTests?.().map(({ reason, act }) => ({ reason, act })), [{ reason: secret, act: "PAYMENT_CONFIRMATION" }]);
  assert.equal(notices.length, 1);
  assert.equal(audits.length, 1);
  const chain = await getMemoryImpoundRepositoryForTests().readChainSnapshot(ctx.tenantId, ctx.processId);
  assert.equal(JSON.stringify({ response, notices, audits, chain }).includes(secret), false);
});
