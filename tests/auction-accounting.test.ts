import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import { getMemoryAuctionRepositoryForTests, resetAuctionRuntimeForTests } from "../src/modules/auction/auction.service.js";
import { createMemoryChargeService, getMemoryChargeRepositoryForTests, publicDueCents, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryFinancialAccountRepositoryForTests, resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests, resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { getMemoryFinancialTitleRepositoryForTests, resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { placeProcessInTenantYard, setTenantYardAccountIfEmpty } from "./helpers/grv-patio-conta-fixture.js";

test("L17: repasse parcial entra no financeiro, abate a dívida e preserva a diferença com recibo único", async () => {
  resetImpoundRuntimeForTests(); resetAuctionRuntimeForTests(); resetChargeRuntimeForTests();
  resetFinancialAccountRuntimeForTests(); resetFinancialEntryRuntimeForTests(); resetFinancialTitleRuntimeForTests(); resetFinancialUowRuntimeForTests();
  const tenantId = randomUUID(), userId = randomUUID(), processId = randomUUID(), profileId = randomUUID(), saleId = randomUUID();
  const now = new Date(), impound = getMemoryImpoundRepositoryForTests(), charges = getMemoryChargeRepositoryForTests();
  impound.seedProcessForTests({ id: processId, tenantId, profileId, originAuthority: "Autoridade municipal", vehicleUnidentified: false, vehiclePlate: "ABC1D23", ownerName: "Pessoa proprietária", vehicleModel: "Modelo de teste", vehicleColor: "Prata", status: "RECEPTION", enteredAt: now, custodySeqHead: 0, createdAt: now, updatedAt: now });
  charges.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
  await placeProcessInTenantYard(tenantId, processId);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({ tenantId, name: "Conta de teste", kind: "bank", currency: "BRL", openingBalance: 0, status: "active" });
  await setTenantYardAccountIfEmpty(tenantId, account.id);
  const charge = await charges.createManualCharge({ tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "1000.00", totalAmount: "1000.00", currency: "BRL", actorId: userId, occurredAt: now });
  impound.seedProcessForTests({ ...(await impound.findProcessById(tenantId, processId))!, status: "ACTIVE_CUSTODY" });
  await getMemoryAuctionRepositoryForTests().registerEdictAtomic({ tenantId, processId, roundNumber: 1, classification: "CONSERVED", edictReference: "EDITAL-TESTE", businessDays: 15, publishedAt: now, actorId: userId, occurredAt: now });
  getMemoryAuctionRepositoryForTests().mutateEdictForTests(tenantId, processId, 1, { conduct: "AUCTIONEER" });
  impound.seedProcessForTests({ ...(await impound.findProcessById(tenantId, processId))!, status: "AUCTION_CLOSED", frozenAt: now });
  getMemoryAuctionRepositoryForTests().seedAttemptForTests({ id: saleId, tenantId, processId, roundNumber: 1, outcome: "SOLD", soldAmount: "5000.00", recordedBy: randomUUID(), createdAt: now, updatedAt: now });
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const app = express(); app.use(express.json()); app.use("/api/v1", createAuctionRouter());
  const server = app.listen(0, "127.0.0.1");
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${processId}/auction/accounting`;
  const headers = { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager", "x-permissions": "impound:read,impound:transition,charging:read,charging:settle" };
  const call = async (body?: unknown, permissions = headers["x-permissions"]) => {
    const reply = await fetch(url, { method: body ? "POST" : "GET", headers: { ...headers, "x-permissions": permissions }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await reply.text();
    return { status: reply.status, body: (reply.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : {}) as { data?: Record<string, unknown>; error?: { reason: string } } };
  };
  const book = () => charges.listCharges({ tenantId, processId });
  const entries = () => getMemoryFinancialEntryRepositoryForTests().list({ tenantId, includeDeleted: false, limit: 100, offset: 0 });
  const body = { client_action_id: randomUUID(), statement_reference: "PRESTACAO-TESTE-1", received_cents: 33333 };
  try {
    const first = await call(body);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.data?.receivedCents, 33333);
    assert.equal(first.body.data?.debtBeforeCents, 100000);
    assert.equal(first.body.data?.remainingDebtCents, 66667);
    const trail = (await impound.listEvents(tenantId, processId)).find((event) => event.type === "SETTLEMENT");
    assert.equal((trail?.payload as Record<string, unknown>)?.accountingReceiptId, first.body.data?.id);
    assert.equal(Reflect.get(trail!.payload as object, "settledTotal"), undefined);

    assert.equal(publicDueCents(await book()), 66667);
    const statement = await createMemoryChargeService().getStatement({ tenantId, userId, roles: ["manager"], permissions: ["charging:read"] }, processId);
    assert.equal(statement.paidTotal, "333.33");
    assert.equal(statement.balance, "666.67");
    assert.equal(statement.subtotals.find((row) => row.kind === "REMOVAL")?.paid, "333.33");
    assert.equal(statement.subtotals.find((row) => row.kind === "REMOVAL")?.balance, "666.67");
    const itemized = await createMemoryChargeService().getPublicItemizedSummary(tenantId, processId);
    assert.equal(itemized.items.find((row) => row.kind === "REMOVAL")?.subtotalCents, 66667);
    const { stockCappedDueCents } = await import("../src/modules/charging/charge.stock.js");
    assert.equal(stockCappedDueCents(await book(), 180), 66667);

    assert.equal((await book()).find((row) => row.id === charge.id)?.totalAmount, "1000.00");
    assert.equal((await book()).find((row) => row.id === charge.id)?.settledAt, undefined);
    assert.equal((await entries()).items.length, 1);
    assert.equal((await entries()).items[0].amount, 333.33);
    assert.equal(await getMemoryFinancialEntryRepositoryForTests().hasYardSettlement(tenantId, (await entries()).items[0].id), true);
    const titleId = first.body.data?.titleId;
    assert.equal(typeof titleId, "string");
    const title = await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, String(titleId));
    assert.equal(title?.status, "paid");
    assert.equal(title?.amount, 333.33);
    assert.deepEqual((await call(body)).body.data, first.body.data);
    const upperReplay=await call({...body,client_action_id:body.client_action_id.toUpperCase()});
    assert.equal(upperReplay.status,200);assert.deepEqual(upperReplay.body.data,first.body.data);
    const { getMemoryFinancialPeriodCloseRepositoryForTests } = await import("../src/modules/financial-titles/financial-title.service.js");
    const { deriveCompetencia } = await import("../src/config/business-time.js");
    const periods = getMemoryFinancialPeriodCloseRepositoryForTests(), month = deriveCompetencia(new Date());
    periods.setPeriodStatus(tenantId, month, "closed");
    try { const replay = await call(body); assert.equal(replay.status, 200); assert.deepEqual(replay.body.data, first.body.data); }
    finally { periods.setPeriodStatus(tenantId, month, "reopened"); }

    assert.equal((await call({ ...body, client_action_id: randomUUID() })).status, 409);
    assert.equal((await entries()).items.length, 1);
    assert.equal((await call({ ...body, received_cents: 33334 })).status, 409);
    assert.equal((await call({ ...body, client_action_id: randomUUID(), statement_reference: "EXCESSO", received_cents: 66668 })).status, 409);
    assert.equal((await call({ ...body, client_action_id: randomUUID(), received_cents: 0 })).status, 422);
    assert.equal((await call({ ...body, client_action_id: randomUUID() }, "impound:read,charging:read")).status, 403);
    const { getMemoryAuctionAccountingStoreForTests } = await import("../src/modules/auction/auction-accounting.memory.js");
    const store = getMemoryAuctionAccountingStoreForTests(), originalInsert = store.insert;
    const beforeEvents = (await impound.listEvents(tenantId, processId)).length;
    const remaining = { ...body, client_action_id: randomUUID(), statement_reference: "PRESTACAO-TESTE-2", received_cents: 66667 };
    store.insert = async function (input) { await originalInsert.call(this, input); throw Object.assign(new Error("colisao sintetica na chave"), { code: "P2002" }); };
    try { assert.equal((await call(remaining)).status, 409); }
    finally { store.insert = originalInsert; }
    assert.equal(publicDueCents(await book()), 66667);
    assert.equal((await entries()).items.length, 1);
    store.insert = async function (input) { await originalInsert.call(this, input); throw Object.assign(new Error("falha sintética depois de registrar a prestação"), { code: "ECONNRESET" }); };
    let failed: Awaited<ReturnType<typeof call>>;
    try { failed = await call(remaining); } finally { store.insert = originalInsert; }
    assert.equal(failed.status, 500);
    assert.equal(publicDueCents(await book()), 66667);
    assert.equal((await entries()).items.length, 1);
    assert.equal((await impound.listEvents(tenantId, processId)).length, beforeEvents);
    const final = await call(remaining);
    assert.equal(final.status, 201, JSON.stringify(final.body));
    assert.equal(final.body.data?.remainingDebtCents, 0);
    assert.equal(publicDueCents(await book()), 0);
    assert.ok((await book()).find((row) => row.id === charge.id)?.settledAt);
    assert.equal((await impound.findProcessById(tenantId, processId))?.status, "AUCTION_CLOSED");
    assert.equal((await getMemoryAuctionRepositoryForTests().getState(tenantId, processId))?.attempts[0].id, saleId);
    assert.equal((await entries()).items.length, 2);
    assert.equal((await call()).body.data?.dueCents, 0);
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});
