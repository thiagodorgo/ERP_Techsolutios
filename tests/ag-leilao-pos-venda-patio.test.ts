import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import { getMemoryLotNoticeUnitForTests } from "../src/modules/auction/auction-lot-notice.service.js";
import { getMemoryAuctionRepositoryForTests, resetAuctionRuntimeForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { getMemoryFinancialAccountRepositoryForTests, resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests, resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryNotificationRepositoryForTests, resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPartyRepositoryForTests, resetPartyRuntimeForTests } from "../src/modules/parties/party.service.js";
import { resetProcessPartyRuntimeForTests } from "../src/modules/parties/process-party.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";

// Par em memória de ag-leilao-pos-venda-patio-db.test.ts: o recorte é do serviço, sem a trava por área.
const PERMISSIONS = "impound:read,impound:notify,impound:transition,auction:record_result,auction:send_lot,charging:read,charging:settle";
type Reply = { status: number; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

test("AG-LEILAO-PATIO: as rotas do pós-venda recortam pelo pátio de quem pede (memória)", async (t) => {
  resetImpoundRuntimeForTests(); resetAuctionRuntimeForTests(); resetChargeRuntimeForTests(); resetNotificationRuntimeForTests();
  resetFinancialAccountRuntimeForTests(); resetFinancialEntryRuntimeForTests(); resetFinancialTitleRuntimeForTests(); resetFinancialUowRuntimeForTests();
  resetPartyRuntimeForTests(); resetProcessPartyRuntimeForTests();
  const now = new Date(), day = 86_400_000;
  const sentAt = new Date(now.getTime() - 10 * day), returnedAt = new Date(now.getTime() - 8 * day);
  const impound = getMemoryImpoundRepositoryForTests(), charges = getMemoryChargeRepositoryForTests(), auctions = getMemoryAuctionRepositoryForTests();
  const yards = getMemoryYardRepositoryForTests(), notices = getMemoryLotNoticeUnitForTests();
  const home = randomUUID(), foreign = randomUUID(), branch = randomUUID(), otherBranch = randomUUID();
  const makeYard = async (tenantId: string, branchId: string, name: string) => {
    const account = await getMemoryFinancialAccountRepositoryForTests().create({ tenantId, name: `Conta ${name}`, kind: "bank", currency: "BRL", openingBalance: 0, status: "active" });
    const yard = await yards.createYard({ tenantId, branchId, name, address: name, timezone: "America/Sao_Paulo" });
    await yards.updateYard({ tenantId, yardId: yard.id, financialAccountId: account.id });
    return yard.id;
  };
  const yardA = await makeYard(home, branch, "Pátio A"), yardB = await makeYard(home, branch, "Pátio B"), yardForeign = await makeYard(foreign, randomUUID(), "Pátio de fora");
  const one = randomUUID(), whole = randomUUID();
  const scopes = getMemoryUserAccessScopeStoreForTests();
  await scopes.replace({ tenantId: home, userId: one, actorUserId: one, scopes: [{ scopeType: "YARD", resourceId: yardA }] });
  await scopes.replace({ tenantId: home, userId: whole, actorUserId: whole, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });

  const event = randomUUID(), hiddenEvent = randomUUID(), foreignEvent = randomUUID();
  const events = new Map([[event, { tenantId: home, branchId: branch }], [hiddenEvent, { tenantId: home, branchId: otherBranch }], [foreignEvent, { tenantId: foreign, branchId: null }]]);
  const originalGetEvent = auctions.getEvent;
  auctions.getEvent = async (tenantId, id) => { const found = events.get(id); return found?.tenantId === tenantId ? { id, status: "PUBLISHED", ...found } as never : undefined; };
  let serial = 0;
  const makeProcess = async (tenantId: string, yardId: string | undefined, status: "AUCTION_CLOSED" | "AUCTIONED", eventId: string) => {
    serial += 1;
    const id = randomUUID(), profileId = randomUUID(), plate = `AGL1A${String(serial).padStart(2, "0")}`;
    const seed = { id, tenantId, profileId, yardId, originAuthority: "Autoridade municipal", vehicleUnidentified: false, vehiclePlate: plate, ownerName: "Pessoa proprietária", vehicleModel: "Modelo de teste", vehicleColor: "Prata", enteredAt: now, custodySeqHead: 0, createdAt: now, updatedAt: now };
    impound.seedProcessForTests({ ...seed, status: "RECEPTION" });
    charges.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
    await charges.createManualCharge({ tenantId, processId: id, kind: "REMOVAL", quantity: "1.00", unitAmount: "1000.00", totalAmount: "1000.00", currency: "BRL", actorId: whole, occurredAt: now });
    impound.seedProcessForTests({ ...(await impound.findProcessById(tenantId, id))!, status: "ACTIVE_CUSTODY" });
    await auctions.registerEdictAtomic({ tenantId, processId: id, roundNumber: 1, occurredAt: now });
    auctions.mutateEdictForTests(tenantId, id, 1, { eventId, conduct: "AUCTIONEER" });
    auctions.seedAttemptForTests({ id: randomUUID(), tenantId, processId: id, roundNumber: 1, outcome: "SOLD", soldAmount: "5000.00", recordedBy: randomUUID(), createdAt: now, updatedAt: now });
    impound.seedProcessForTests({ ...(await impound.findProcessById(tenantId, id))!, status, frozenAt: now });
    const lotId = randomUUID();
    if (status === "AUCTIONED") auctions.addLotForTests({ id: lotId, tenantId, eventId, processId: id, status: "PLANNED", createdAt: now, updatedAt: now } as never);
    return { id, plate, tenantId };
  };
  const makeAr = async (process: { id: string; tenantId: string }, arNumber: string) => {
    const repository = getMemoryNotificationRepositoryForTests(), key = { tenantId: process.tenantId, processId: process.id };
    const marked = await repository.markDue({ ...key, kind: "OWNER_INITIAL", dueAt: sentAt, occurredAt: sentAt });
    await repository.issue({ ...key, notificationId: marked.notification!.id, channel: "POSTAL", issuedAt: sentAt, occurredAt: sentAt, actorId: whole, firstDispatch: { arNumber, recipientLabel: "Destinatário", createdBy: whole } });
  };
  const makeNotice = (tenantId: string, eventId: string, branchId: string | null, yardIds: (string | null)[]) => {
    const id = randomUUID(), payload = { title: "Veículo retirado", message: "Retire o veículo do leilão." };
    notices.rows.push({ id, tenantId, eventId, dispatchId: randomUUID(), branchId, yardIds, rootId: id, ...payload, status: "FAILED", createdAt: now, firstRequestedAt: now, processedAt: now, eventType: "auction.lot_dispatch.manual_withdrawal_notice_requested", payload, idempotencyKey: `${id}:withdrawal` });
    return id;
  };

  const app = express(); app.use(express.json()); app.use(createAuctionRouter());
  const server = app.listen(0, "127.0.0.1");
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(async () => {
    auctions.getEvent = originalGetEvent;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const call = async (userId: string, path: string, body?: unknown): Promise<Reply> => {
    const reply = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-tenant-id": home, "x-user-id": userId, "x-role": "manager", "x-permissions": PERMISSIONS },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: reply.status, body: await reply.json() as Reply["body"] };
  };
  const all: { id: string; tenantId: string }[] = [];
  const snapshot = async () => structuredClone({
    processes: await Promise.all(all.map(({ id, tenantId }) => impound.findProcessById(tenantId, id))),
    events: await Promise.all(all.map(({ id, tenantId }) => impound.listEvents(tenantId, id))),
    charges: await Promise.all(all.map(({ id, tenantId }) => charges.listCharges({ tenantId, processId: id }))),
    entries: await getMemoryFinancialEntryRepositoryForTests().list({ tenantId: home, includeDeleted: false, limit: 100, offset: 0 }),
    notices: [...notices.rows].sort((a, b) => a.id.localeCompare(b.id)),
  });
  const assertHidden = async (attempts: (() => Promise<Reply>)[], label: string) => {
    const before = await snapshot(), replies: Reply[] = [];
    for (const attempt of attempts) replies.push(await attempt());
    const missing = replies.at(-1)!;
    assert.equal(missing.status, 404, `${label}: inexistente ${JSON.stringify(missing.body)}`);
    for (const [index, reply] of replies.entries()) assert.deepEqual(reply, missing, `${label}: a recusa ${index} revela que o recurso existe`);
    assert.deepEqual(await snapshot(), before, `${label}: a recusa gravou`);
  };

  const soldA = await makeProcess(home, yardA, "AUCTION_CLOSED", event), soldB = await makeProcess(home, yardB, "AUCTION_CLOSED", event);
  const soldNoYard = await makeProcess(home, undefined, "AUCTION_CLOSED", event), soldForeign = await makeProcess(foreign, yardForeign, "AUCTION_CLOSED", foreignEvent);
  const payA = await makeProcess(home, yardA, "AUCTIONED", event), payB = await makeProcess(home, yardB, "AUCTIONED", event);
  const payForeign = await makeProcess(foreign, yardForeign, "AUCTIONED", foreignEvent);
  const payRace = await makeProcess(home, yardA, "AUCTIONED", event);
  all.push(soldA, soldB, soldNoYard, soldForeign, payA, payB, payForeign, payRace);
  const hiddenProcesses = [soldB.id, soldNoYard.id, soldForeign.id, randomUUID()], hiddenEvents = [hiddenEvent, foreignEvent, randomUUID()];

  await t.test("prestação de contas: leitura e registro", async () => {
    const path = (id: string) => `/impound-processes/${id}/auction/accounting`;
    const input = () => ({ client_action_id: randomUUID(), statement_reference: "PRESTACAO-A", received_cents: 33333 });
    await assertHidden(hiddenProcesses.map((id) => () => call(one, path(id))), "accounting GET");
    await assertHidden(hiddenProcesses.map((id) => () => call(one, path(id), input())), "accounting POST");
    assert.equal((await call(one, path(soldA.id))).status, 200);
    const saved = await call(one, path(soldA.id), input());
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal((await call(whole, path(soldB.id))).status, 200);
  });

  await t.test("arrematante da venda", async () => {
    const party = await getMemoryPartyRepositoryForTests().create({ tenantId: home, kind: "PERSON", displayName: "Arrematante", documentType: "CPF", documentKey: "00000000191", isActive: true, identityConfidence: "CONFIRMED", documents: [], contacts: [], kinds: [] });
    const path = (id: string) => `/impound-processes/${id}/auction/winner`, input = { winner_party_id: party.id, reason: "Conferência do retorno" };
    await assertHidden(hiddenProcesses.map((id) => () => call(one, path(id), input)), "winner");
    const saved = await call(one, path(soldA.id), input);
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal((await call(whole, path(soldB.id), input)).status, 201);
  });

  await t.test("retorno de AR em arquivo com veículos dos dois pátios", async () => {
    await makeAr(soldA, "AR-A"); await makeAr(soldB, "AR-B"); await makeAr(soldForeign, "AR-FORA");
    const row = (plate: string, ar_number: string) => ({ plate, ar_number, returned_at: returnedAt.toISOString(), result: "DELIVERED" });
    const rows = [row(soldA.plate, "AR-A"), row(soldB.plate, "AR-B"), row(soldForeign.plate, "AR-FORA"), row("ZZZ9Z99", "AR-NADA")];
    const eventsOf = async (process: { id: string; tenantId: string }) => (await impound.listEvents(process.tenantId, process.id)).length;
    const before = [await eventsOf(soldB), await eventsOf(soldForeign)];
    const imported = await call(one, "/auction-receipt-imports", { client_action_id: randomUUID(), rows });
    assert.equal(imported.status, 200, JSON.stringify(imported.body));
    const outcome = (reply: Reply) => reply.body.data.rows.map((item: { status: string; reason: string | null }) => [item.status, item.reason]);
    const hidden = ["WAITING", "receipt_not_matched"];
    assert.deepEqual(outcome(imported), [["APPLIED", null], hidden, hidden, hidden], "linha de B ou de fora aplicada ou revelada");
    assert.deepEqual([await eventsOf(soldB), await eventsOf(soldForeign)], before);
    assert.deepEqual(outcome(await call(one, `/auction-receipt-imports/${imported.body.data.id}`)), outcome(imported));
    const byWhole = await call(whole, "/auction-receipt-imports", { client_action_id: randomUUID(), rows: [rows[1]] });
    assert.deepEqual(outcome(byWhole), [["APPLIED", null]]);
    const listed = JSON.stringify((await call(one, "/auction-receipt-imports")).body);
    assert.ok(listed.includes(imported.body.data.id));
    assert.ok(!listed.includes(byWhole.body.data.id), "arquivo de outra pessoa na lista");
    await assertHidden([byWhole.body.data.id, randomUUID()].map((id) => () => call(one, `/auction-receipt-imports/${id}`)), "receipt GET");
  });

  await t.test("confirmação de pagamentos em evento com lotes dos dois pátios", async () => {
    const path = (id: string) => `/auction-events/${id}/payments/confirm`;
    const input = (...process_ids: string[]) => ({ payment_confirmed: true, process_ids });
    await assertHidden(hiddenEvents.map((id) => () => call(one, path(id), input(payA.id))), "payments evento");
    const reply = await call(one, path(event), input(payA.id, payB.id, payForeign.id, randomUUID()));
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const hidden = ["WAITING", "LOT_NOT_IN_EVENT"];
    assert.deepEqual(reply.body.rows.map((row: { status: string; reason?: string }) => [row.status, row.reason]), [["APPLIED", undefined], hidden, hidden, hidden], "linha de B aplicada ou revelada");
    assert.equal((await impound.findProcessById(home, payB.id))?.status, "AUCTIONED");
    assert.equal((await impound.findProcessById(home, payA.id))?.status, "AUCTION_CLOSED");
    // Já pago, o veículo de B continua oculto para quem só alcança A.
    assert.deepEqual((await call(whole, path(event), input(payB.id))).body.rows.map((row: { status: string }) => row.status), ["APPLIED"]);
    assert.deepEqual((await call(one, path(event), input(payB.id))).body.rows.map((row: { status: string; reason?: string }) => [row.status, row.reason]), [hidden], "veículo de B já pago foi revelado");
  });

  await t.test("confirmação de pagamento relê o pátio junto da gravação", async () => {
    const original = auctions.closeAuctionAtomic;
    // O veículo muda para o pátio B depois da conferência do serviço e antes da gravação.
    auctions.closeAuctionAtomic = async (input) => {
      impound.seedProcessForTests({ ...(await impound.findProcessById(home, payRace.id))!, yardId: yardB });
      return original.call(auctions, input);
    };
    try {
      const reply = await call(one, `/auction-events/${event}/payments/confirm`, { payment_confirmed: true, process_ids: [payRace.id] });
      assert.deepEqual(reply.body.rows?.map((row: { status: string; reason?: string }) => [row.status, row.reason]), [["WAITING", "LOT_NOT_IN_EVENT"]], "veículo que mudou de pátio foi confirmado");
    } finally { auctions.closeAuctionAtomic = original; }
    const after = await impound.findProcessById(home, payRace.id);
    assert.deepEqual([after?.yardId, after?.status], [yardB, "AUCTIONED"], "a troca de pátio não aconteceu ou o pagamento foi gravado");
  });

  await t.test("avisos ao leiloeiro: lista e reenvio", async () => {
    const own = makeNotice(home, event, branch, [yardA]), other = makeNotice(home, event, branch, [yardB]);
    const mixed = makeNotice(home, event, branch, [yardA, yardB]), empty = makeNotice(home, event, branch, []), outside = makeNotice(foreign, foreignEvent, null, [yardForeign]);
    const path = (id: string) => `/auction-events/${id}/lot-notices`;
    const input = () => ({ client_action_id: randomUUID(), reason: "Conferido com o destinatário", repeat_acknowledged: true });
    await assertHidden(hiddenEvents.map((id) => () => call(one, path(id))), "avisos evento");
    const mine = await call(one, path(event));
    assert.deepEqual(mine.body.items?.map((item: { id: string }) => item.id), [own], "aviso com veículo de B na lista");
    assert.equal(mine.body.total, 1);
    assert.equal((await call(whole, path(event))).body.total, 4);
    await assertHidden(hiddenEvents.map((id) => () => call(one, `${path(id)}/${own}/retry`, input())), "reenvio evento");
    await assertHidden([other, mixed, empty, outside, randomUUID()].map((id) => () => call(one, `${path(event)}/${id}/retry`, input())), "reenvio");
    assert.equal((await call(one, `${path(event)}/${own}/retry`, input())).status, 201);
  });

  await t.test("reenvio de aviso relê o pátio com o aviso preso", async () => {
    const id = makeNotice(home, event, branch, [yardA]), stored = notices.rows.find((row) => row.id === id)!;
    const path = (notice: string) => `/auction-events/${event}/lot-notices/${notice}/retry`;
    const input = () => ({ client_action_id: randomUUID(), reason: "Conferido com o destinatário", repeat_acknowledged: true });
    const missing = await call(one, path(randomUUID()), input()), total = notices.rows.length;
    const original = notices.find;
    // O veículo muda para o pátio B depois da primeira leitura do aviso.
    notices.find = async (...args) => {
      const seen = structuredClone(await original.apply(notices, args));
      stored.yardIds = [yardB];
      return seen;
    };
    try { assert.deepEqual(await call(one, path(id), input()), missing, "aviso de veículo que mudou de pátio foi reenviado"); }
    finally { notices.find = original; }
    assert.deepEqual([stored.yardIds, notices.rows.length], [[yardB], total]);
  });
});
