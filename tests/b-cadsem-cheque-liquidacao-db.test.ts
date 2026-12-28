import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaChequeRepository } from "../src/modules/cheques/cheque-prisma.repository.js";
import { ChequeService } from "../src/modules/cheques/cheque.service.js";

test("T-56 valida modalidade e preserva cheque no PostgreSQL", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL obrigatório");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const tenant = await db.tenant.create({ data: { name: "Teste cheque", slug: `f17-${randomUUID()}` } });
  try {
    const account = await withTenantRls(db, tenant.id, tx => tx.financialAccount.create({ data: { tenant_id: tenant.id, name: "Conta" } }));
    const reader = { findAccount: async () => ({ id: account.id, name: "Conta", currency: "BRL", isActive: true, openingBalance: 0 }) };
    const service = new ChequeService(new RlsPrismaChequeRepository(db), reader);
    const actor = { tenantId: tenant.id, userId: randomUUID(), roles: [], permissions: [] };
    const body = { account_id: account.id, direction: "received", cheque_number: "123", bank: "Banco", amount: 100 };
    await assert.rejects(() => service.create(actor, body), { statusCode: 422, reason: "cheque_settlement_required" });
    await assert.rejects(() => service.create(actor, { ...body, is_sight: true, due_date: "2027-01-01" }), { statusCode: 422, reason: "cheque_settlement_conflict" });
    assert.equal(await withTenantRls(db, tenant.id, tx => tx.cheque.count({ where: { tenant_id: tenant.id } })), 0);
    const cheque = await service.create(actor, { ...body, is_sight: true });
    assert.ok(cheque.id, "o cheque válido deve ser registrado");
    const before = await withTenantRls(db, tenant.id, tx => tx.cheque.findFirstOrThrow({ where: { tenant_id: tenant.id, id: cheque.id } }));
    assert.equal(before.is_sight, true); assert.equal(before.due_date, null);
    await assert.rejects(() => service.update(actor, cheque.id, { is_sight: false }), { statusCode: 409, reason: "cheque_settlement_locked" });
    const after = await withTenantRls(db, tenant.id, tx => tx.cheque.findFirstOrThrow({ where: { tenant_id: tenant.id, id: cheque.id } }));
    assert.deepEqual(after, before);
  } finally {
    await withTenantRls(db, tenant.id, async tx => { await tx.cheque.deleteMany({ where: { tenant_id: tenant.id } }); await tx.financialAccount.deleteMany({ where: { tenant_id: tenant.id } }); });
    await db.tenant.delete({ where: { id: tenant.id } }); await db.$disconnect();
  }
});

test("T-56 lote recusa modalidade ausente e dupla", async () => {
  const { FinancialSettlementBatchService } = await import("../src/modules/financial-entries/financial-settlement-batch.service.js");
  let reached = false;
  const service = new FinancialSettlementBatchService({ run: async () => { reached = true; throw new Error("transação alcançada"); } } as never);
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: ["cheques:create" as const] };
  const cheque = { bank: "Banco", cheque_number: "10" };
  const part = { payment_method: "check", account_id: randomUUID(), amount: 10, cheque };
  const title = { financial_title_id: randomUUID(), parts: [part] };
  const body = { yard_id: randomUUID(), client_action_id: "f17-lote", occurred_at: "2026-12-01T12:00:00Z", direction: "in", titles: [title] };
  await assert.rejects(() => service.settleBatch(actor, body), { statusCode: 422, reason: "cheque_settlement_required" });
  await assert.rejects(() => service.settleBatch(actor, { ...body, titles: [{ ...title, parts: [{ ...part, cheque: { ...cheque, is_sight: true, due_date: "2027-01-01" } }] }] }), { statusCode: 422, reason: "cheque_settlement_conflict" });
  assert.equal(reached, false);
});

test("T-56 modalidade explícita permite alcançar a transação do lote", async () => {
  const { FinancialSettlementBatchService } = await import("../src/modules/financial-entries/financial-settlement-batch.service.js");
  const service = new FinancialSettlementBatchService({ run: async () => { throw new Error("transação alcançada"); } } as never);
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: ["cheques:create" as const] };
  const body = { yard_id: randomUUID(), client_action_id: "f17-lote-valido", occurred_at: "2026-12-01T12:00:00Z", direction: "in", titles: [{ financial_title_id: randomUUID(), parts: [{ payment_method: "check", account_id: randomUUID(), amount: 10, cheque: { bank: "Banco", cheque_number: "11", is_sight: true } }] }] };
  await assert.rejects(() => service.settleBatch(actor, body), /transação alcançada/);
});


test("T-56 HTTP valida modalidade e preserva estado", async () => {
  const express = (await import("express")).default;
  const { createChequeRouter } = await import("../src/modules/cheques/cheque.routes.js");
  const { createMemoryChequeService, resetChequeRuntimeForTests } = await import("../src/modules/cheques/cheque.service.js");
  const { createMemoryFinancialAccountService, resetFinancialAccountRuntimeForTests } = await import("../src/modules/financial-accounts/financial-account.service.js");
  resetChequeRuntimeForTests(); resetFinancialAccountRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
  const account = await createMemoryFinancialAccountService().create(actor, { name: "Conta" });
  const service = createMemoryChequeService();
  const app = express(); app.use(express.json()); app.use(createChequeRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/cheques`;
    const headers = { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": actor.userId, "x-role": "tenant_admin" };
    const send = async (method: string, path: string, body: object) => {
      const response = await fetch(url + path, { method, headers, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as any };
    };
    const body = { account_id: account.id, direction: "received", cheque_number: "T56", bank: "Banco", amount: 100 };
    const missing = await send("POST", "", body);
    assert.equal(missing.status, 422); assert.equal(missing.body.error.reason, "cheque_settlement_required");
    const double = await send("POST", "", { ...body, is_sight: true, due_date: "2027-01-01" });
    assert.equal(double.status, 422); assert.equal(double.body.error.reason, "cheque_settlement_conflict");
    assert.equal((await service.list(actor, {})).total, 0);
    const created = await send("POST", "", { ...body, is_sight: true });
    assert.equal(created.status, 201); assert.equal(created.body.data.isSight, true); assert.equal(created.body.data.dueDate, null);
    const before = await service.get(actor, created.body.data.id);
    const cleared = await send("PATCH", `/${created.body.data.id}`, { is_sight: false });
    assert.equal(cleared.status, 409); assert.equal(cleared.body.error.reason, "cheque_settlement_locked");
    assert.deepEqual(await service.get(actor, created.body.data.id), before);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
