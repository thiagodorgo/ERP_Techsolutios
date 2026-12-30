// B-LEG-M03-04d — T-41 (CA-41, CA-43): a lista de recibos de quitação do processo, pela rota de produção
// `createChargeRouter` com o serviço em memória.
//   - só os atos do processo pedido, do mais novo para o mais antigo (`paidAt` desc; no empate, `id` desc);
//   - cada item tem exatamente as 6 chaves do contrato; processo sem ato devolve lista vazia;
//   - outra organização e processo desconhecido dão o mesmo 404.
// O recorte de pátio, a RLS e os 403 são medidos no Postgres por `tests/b-leg-m03-04d-receipt-list-db.test.ts`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import {
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import {
  getMemoryFinancialAccountRepositoryForTests,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import { resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { placeProcessInTenantYard, setTenantYardAccountIfEmpty } from "./helpers/grv-patio-conta-fixture.js";

const ITEM_KEYS = ["amount", "currency", "id", "paidAt", "paymentMethod", "reversedAt"];
type Item = { id: string; paidAt: string; amount: string; currency: string; paymentMethod: string };
type Reply = { status: number; body: { data?: Item[]; error?: { reason?: string } } };

let server: Server;
let baseUrl = "";
let service: ReturnType<typeof createMemoryChargeService>;

before(async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialUowRuntimeForTests();
  service = createMemoryChargeService();
  const app = express();
  app.use("/api/v1", createChargeRouter(async () => service));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function manager(tenantId: string): ChargeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "screen:financial_receipt_detail"] };
}

async function openProcess(tenantId: string): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const occurredAt = new Date(Date.now() - 3_600_000);
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: occurredAt,
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt, actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
  });
  await placeProcessInTenantYard(tenantId, process.id);
  return process.id;
}

async function seedAccount(tenantId: string): Promise<string> {
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name: "Caixa do balcão",
    kind: "cash",
    currency: "BRL",
    openingBalance: 0,
    status: "active",
  });
  await setTenantYardAccountIfEmpty(tenantId, account.id);
  return account.id;
}

async function settle(actor: ChargeActorContext, processId: string, accountId: string, amount: string, method: string, paidAt: Date): Promise<string> {
  await service.createManual(actor, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: amount });
  const result = await service.settle(actor, processId, {
    account_id: accountId,
    payment_method: method,
    amount,
    client_action_id: randomUUID(),
    occurred_at: paidAt.toISOString(),
  });
  assert.equal(result.kind, "settlement");
  return result.receipt.settlementId;
}

async function list(tenantId: string, processId: string): Promise<Reply> {
  const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/settlement-receipts`, {
    headers: { "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": "manager" },
  });
  const json = response.headers.get("content-type")?.includes("application/json");
  return { status: response.status, body: json ? ((await response.json()) as Reply["body"]) : {} };
}

test("T-41 a lista traz só os atos do processo, do mais novo para o mais antigo, com as 6 chaves do contrato", async () => {
  const tenantId = randomUUID();
  const actor = manager(tenantId);
  const processA = await openProcess(tenantId);
  const processB = await openProcess(tenantId);
  const empty = await openProcess(tenantId);
  const accountId = await seedAccount(tenantId);
  const newer = new Date(Date.now() - 10 * 60_000);
  const older = new Date(Date.now() - 40 * 60_000);
  // O mais novo entra primeiro: a ordem da lista vem da data do pagamento, não da ordem de gravação.
  const newest = await settle(actor, processA, accountId, "150.00", "boleto", newer);
  const oldest = await settle(actor, processA, accountId, "40.50", "pix", older);
  const other = await settle(actor, processB, accountId, "99.00", "card", newer);

  const reply = await list(tenantId, processA);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.deepEqual(Object.keys(reply.body), ["data"]);
  for (const item of reply.body.data!) assert.deepEqual(Object.keys(item).sort(), ITEM_KEYS, "exatamente as 6 chaves do contrato");
  assert.deepEqual(reply.body.data, [
    { id: newest, paidAt: newer.toISOString(), amount: "150.00", currency: "BRL", paymentMethod: "boleto", reversedAt: null },
    { id: oldest, paidAt: older.toISOString(), amount: "40.50", currency: "BRL", paymentMethod: "pix", reversedAt: null },
  ]);

  const fromB = await list(tenantId, processB);
  assert.deepEqual(fromB.body.data?.map((item) => item.id), [other], "o processo B só traz o ato dele");
  assert.deepEqual(await list(tenantId, empty), { status: 200, body: { data: [] } }, "processo sem ato devolve lista vazia");
});

test("T-41 no empate de data de pagamento a ordem é a do id, do maior para o menor", async () => {
  const tenantId = randomUUID();
  const actor = manager(tenantId);
  const processId = await openProcess(tenantId);
  const accountId = await seedAccount(tenantId);
  const paidAt = new Date(Date.now() - 20 * 60_000);
  const ids: string[] = [];
  for (const amount of ["10.00", "20.00", "30.00", "40.00"]) ids.push(await settle(actor, processId, accountId, amount, "pix", paidAt));
  const reply = await list(tenantId, processId);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.deepEqual(reply.body.data!.map((item) => item.id), [...ids].sort().reverse());
});

test("T-41 processo de outra organização e processo desconhecido dão o mesmo 404", async () => {
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const accountId = await seedAccount(tenantId);
  await settle(manager(tenantId), processId, accountId, "150.00", "pix", new Date(Date.now() - 10 * 60_000));
  const own = await list(tenantId, processId);
  assert.equal(own.status, 200, "o dono lê (prova que o 404 abaixo não é da rota)");
  assert.equal(own.body.data?.length, 1);
  const otherOrg = await list(randomUUID(), processId);
  const unknown = await list(tenantId, randomUUID());
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error?.reason, "process_not_found");
  assert.deepEqual(otherOrg, unknown, "404 uniforme");
});
