// B-GRV-LEILAO-SEGREGACAO (F1) — quem registra o arremate não confirma o pagamento, e o resultado pelo evento só vale
// para processo em lote ativo daquele evento. Suíte em memória: serviço e rotas HTTP. A corrida, o RLS e a atomicidade
// real estão em b-grv-leilao-segregacao-db.test.ts.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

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
  await getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: table.id, serviceCatalogId: dailyServiceCatalogId, name: "Diária", unitPrice: 40, currency: "BRL", origin: "test", status: "active" });
  const yard = await yards.createYard({ tenantId, name: "Pátio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo" });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q1" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: `S-${randomUUID().slice(0, 4)}` });
  await impound.assignSpotAtomic({ tenantId, processId: opened.id, spotId: spot.id, occurredAt: new Date() });
  const inspection = await impound.upsertInspection({ tenantId, processId: opened.id, inspectedAt: new Date(enteredAt.getTime() + HOUR), bodyworkState: "Sem avarias", paintState: "Original", tiresState: "Bom", internalObjects: "nenhum", missingEquipment: "nenhum", signatureStatus: "ABSENT" } as never);
  await impound.addInspectionPhoto({ tenantId, processId: opened.id, inspectionId: inspection.id, stage: "ENTRY", position: "FRONT", fileUrl: "https://arquivos.invalid/frente.jpg", occurredAt: new Date() });
  await impound.completeInspection({ tenantId, processId: opened.id, occurredAt: new Date() });
  await charges.createManualCharge({ tenantId, processId: opened.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date() });
  return { tenantId, processId: opened.id };
}

async function lotted(ctx: Ctx, who: AuctionActorContext): Promise<void> {
  const auction = createMemoryAuctionService();
  await auction.registerEdict(who, ctx.processId, { round_number: 1, classification: "CONSERVED", edict_reference: "EDITAL-2026/010", published_at: new Date().toISOString(), business_days: 15 });
  await auction.setAppraisal(who, ctx.processId, { round_number: 1, appraisal_amount: "1.00", min_bid_amount: "1.00" });
  await auction.prepareForAuction(who, ctx.processId, { round_number: 1 });
  await auction.lotForAuction(who, ctx.processId, { round_number: 1 });
}

const sale = (round = 1) => ({ round_number: round, sold_amount: "1.00", winner_ref: "ARREMATANTE-1", sale_note_reference: "NOTA-1" });
const confirm = (round = 1) => ({ round_number: round, payment_confirmed: true });

async function auctioned(who: AuctionActorContext): Promise<Ctx> {
  const ctx = await eligibleProcess(who.tenantId);
  await lotted(ctx, who);
  await createMemoryAuctionService().recordSale(who, ctx.processId, sale());
  return ctx;
}

async function newEvent(who: AuctionActorContext, name = "Certame"): Promise<string> {
  const created = await getMemoryAuctionEventRepositoryForTests().create(who.tenantId, who.userId, randomUUID(), {
    branchId: null, name, auctionOn: new Date("2027-01-20T03:00:00.000Z"), edictOn: null, classification: "CONSERVED", legacyClassificationLabel: null,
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

test("segregacao: a venda falsa de uma pessoa so para no encerramento", async () => {
  const who = await person(reset());
  const ctx = await eligibleProcess(who.tenantId);
  const auctionPath = `/impound-processes/${ctx.processId}/auction`;
  await withApp(async (baseUrl) => {
    const post = (path: string, body: unknown, user = who) => call(baseUrl, user, "manager", "POST", path, body);
    // Uma pessoa só: edital, avaliação de R$ 1, preparo, lote e lance de R$ 1.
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
  const csv = `outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id\nSOLD,1,1.00,ARREMATANTE-1,NOTA-1,${ctx.processId}\n`;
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
  await auction.defaultAuction(a, ctx.processId, { round_number: 2 });
  await auction.registerEdict(a, ctx.processId, { round_number: 3, classification: "CONSERVED", edict_reference: "EDITAL-3", published_at: new Date().toISOString(), business_days: 15 });
  await auction.setAppraisal(a, ctx.processId, { round_number: 3, appraisal_amount: "1.00", min_bid_amount: "1.00" });
  await auction.relotForResale(a, ctx.processId, { round_number: 3, custody_seq: (await auction.get(a, ctx.processId)).custodySeq });
  await auction.recordSale(b, ctx.processId, sale(3));
  // Mandar a rodada antiga (de A) no pedido não faz B passar.
  await assert.rejects(() => auction.closeAuction(b, ctx.processId, confirm(1)), refused(403, "self_confirmation_forbidden"));
  assert.equal((await auction.closeAuction(a, ctx.processId, confirm(3))).status, "AUCTION_CLOSED");
});

test("segregacao: arremate sem autor ou pedido sem usuario recusa", async () => {
  const who = await person(reset());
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
  const auction = createMemoryAuctionService();

  // (1) Arremate antigo, com autor: outra pessoa encerra. (2) Só há uma pessoa hoje: desfazer continua livre.
  const running = await auctioned(who);
  assert.equal((await auction.closeAuction(second, running.processId, confirm())).status, "AUCTION_CLOSED");
  const alone = await auctioned(who);
  await assert.rejects(() => auction.defaultAuction(who, alone.processId, { round_number: 1 }), refused(409, "auction_round_conflict"), "a inadimplência exige rodada nova");
  assert.equal((await auction.defaultAuction(who, alone.processId, { round_number: 2 })).status, "LOTTED");

  // (3) Arremate antigo SEM autor: desfaz, faz nova rodada, vende com autor e outra pessoa encerra.
  const orphan = await eligibleProcess(who.tenantId);
  await lotted(orphan, who);
  await auction.recordSale({ tenantId: who.tenantId }, orphan.processId, sale());
  await assert.rejects(() => auction.closeAuction(second, orphan.processId, confirm()), refused(409, "sale_author_unknown"));
  await auction.defaultAuction(who, orphan.processId, { round_number: 2 });
  await auction.registerEdict(who, orphan.processId, { round_number: 3, classification: "CONSERVED", edict_reference: "EDITAL-3", published_at: new Date().toISOString(), business_days: 15 });
  await auction.setAppraisal(who, orphan.processId, { round_number: 3, appraisal_amount: "1.00", min_bid_amount: "1.00" });
  await auction.relotForResale(who, orphan.processId, { round_number: 3, custody_seq: (await auction.get(who, orphan.processId)).custodySeq });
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
    `SOLD,1,1.00,W,NF,${loose.processId},`,
    `SOLD,1,1.00,W,NF,${second.processId},${firstLot}`,
    `SOLD,1,1.00,W,NF,,${randomUUID()}`,
  ].join("\n") });
  const codes = ["LOT_NOT_IN_EVENT", "LOT_PROCESS_MISMATCH", "LOT_NOT_FOUND"];
  assert.deepEqual(refusedFile.rows.map((row) => (row as Row).code), codes);
  assert.deepEqual([refusedFile.appliedCount, refusedFile.rejectedCount, refusedFile.status], [0, 3, "PARTIAL"]);
  const receipts = await getMemoryAuctionRepositoryForTests().listResultImportRows(who.tenantId, refusedFile.importId!);
  assert.deepEqual(receipts.map((receipt) => [receipt.status, receipt.errorCode]), codes.map((code) => ["REJECTED", code]));
  assert.deepEqual(await Promise.all([first, second, loose].map(snapshot)), before, "nenhuma linha recusada grava");

  // Só pelo lote e com o par certo, entra.
  const applied = await auction.importResults(who, eventId, { content: [
    header, `SOLD,1,1.00,W,NF,,${firstLot}`, `SOLD,1,1.00,W,NF,${second.processId.toUpperCase()},`,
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
