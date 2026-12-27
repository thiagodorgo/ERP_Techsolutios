import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createMemoryFinancialAccountService, resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { createMemoryChequeService, resetChequeRuntimeForTests } from "../src/modules/cheques/index.js";

test("cheque novo exige liquidação e número único por conta", async () => {
  resetFinancialAccountRuntimeForTests();
  resetChequeRuntimeForTests();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["finance" as const], permissions: ["cheques:create" as const, "cheques:read" as const, "cheques:update" as const] };
  const account = await createMemoryFinancialAccountService().create(actor, { name: "Conta" });
  const service = createMemoryChequeService();
  const body = { account_id: account.id, direction: "received", cheque_number: "123", bank: "Banco", amount: 100 };
  await assert.rejects(() => service.create(actor, body), (e: any) => e.statusCode === 422 && e.reason === "cheque_settlement_required");
  const cheque = await service.create(actor, { ...body, due_date: "2027-01-01" });
  await assert.rejects(() => service.create(actor, { ...body, due_date: "2027-01-01" }), (e: any) => e.statusCode === 409 && e.reason === "cheque_number_exists");
  await assert.rejects(() => service.update(actor, cheque.id, { due_date: null }), (e: any) => e.statusCode === 409 && e.reason === "cheque_settlement_locked");
});

test("opções explícitas, API e edição preservam uma liquidação", async () => {
  resetFinancialAccountRuntimeForTests(); resetChequeRuntimeForTests();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["finance" as const], permissions: ["cheques:create" as const, "cheques:read" as const, "cheques:update" as const] };
  const account = await createMemoryFinancialAccountService().create(actor, { name: "Conta" });
  const service = createMemoryChequeService();
  const body = { account_id: account.id, direction: "received", cheque_number: "501", bank: "Banco", amount: 100 };
  await assert.rejects(() => service.create(actor, { ...body, is_sight: true, due_date: "2027-01-01" }), { statusCode: 422, reason: "cheque_settlement_conflict" });
  await assert.rejects(() => service.create(actor, { ...body, due_date: "2027-02-30" }), { statusCode: 422, reason: "invalid_due_date" });
  await assert.rejects(() => service.create(actor, { ...body, is_sight: "sim" }), { statusCode: 422, reason: "cheque_settlement_invalid" });
  const sight = await service.create(actor, { ...body, is_sight: true });
  const { toChequeDto, toChequeListDto } = await import("../src/modules/cheques/cheque.dto.js");
  assert.equal(toChequeDto(sight).isSight, true); assert.equal(toChequeDto(sight).dueDate, null);
  assert.equal(toChequeListDto({ items: [sight], total: 1, limit: 20, offset: 0 }).items[0]?.isSight, true);
  await assert.rejects(() => service.update(actor, sight.id, { is_sight: false }), { statusCode: 409, reason: "cheque_settlement_locked" });
  const changed = await service.update(actor, sight.id, { is_sight: false, due_date: "2027-03-01" });
  assert.equal(toChequeDto(changed).isSight, false); assert.equal(toChequeDto(changed).dueDate, "2027-03-01");
  await assert.rejects(() => service.update(actor, sight.id, { is_sight: true }), { statusCode: 422, reason: "cheque_settlement_conflict" });
  assert.equal((await service.get(actor, sight.id)).dueDate?.toISOString().slice(0, 10), "2027-03-01");
  const back = await service.update(actor, sight.id, { is_sight: true, due_date: null });
  assert.equal(back.isSight, true); assert.equal(back.dueDate, undefined);
});

test("duplicidade em memória respeita conta e reserva número após exclusão", async () => {
  resetFinancialAccountRuntimeForTests(); resetChequeRuntimeForTests();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["finance" as const], permissions: ["cheques:create" as const, "cheques:read" as const, "cheques:update" as const, "cheques:delete" as const] };
  const accounts = createMemoryFinancialAccountService();
  const a = await accounts.create(actor, { name: "A" }); const b = await accounts.create(actor, { name: "B" });
  const service = createMemoryChequeService();
  const body = { account_id: a.id, direction: "received", cheque_number: "X", bank: "A", amount: 10, is_sight: true };
  const outcomes = await Promise.allSettled([service.create(actor, body), service.create(actor, { ...body, bank: "B" })]);
  assert.equal(outcomes.filter((r) => r.status === "fulfilled").length, 1);
  const rejected = outcomes.find((r) => r.status === "rejected");
  assert.equal((rejected as PromiseRejectedResult).reason.reason, "cheque_number_exists");
  await service.create(actor, { ...body, account_id: b.id });
  const other = await service.create(actor, { ...body, cheque_number: "Y" });
  await assert.rejects(() => service.update(actor, other.id, { cheque_number: "X" }), { statusCode: 409, reason: "cheque_number_exists" });
  const first = outcomes.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>;
  await service.delete(actor, first.value.id);
  await assert.rejects(() => service.create(actor, body), { statusCode: 409, reason: "cheque_number_exists" });
  await assert.rejects(() => service.update(actor, other.id, { cheque_number: "X" }), { statusCode: 409, reason: "cheque_number_exists" });
});

test("porta de lote recusa liquidação ausente ou dupla antes de gravar", async () => {
  const { FinancialSettlementBatchService } = await import("../src/modules/financial-entries/financial-settlement-batch.service.js");
  let called = false;
  const service = new FinancialSettlementBatchService({ run: async () => { called = true; throw new Error("atingiu a transação"); } } as never);
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: ["cheques:create" as const] };
  const cheque = { bank: "Banco", cheque_number: "10" };
  const body = { yard_id: randomUUID(), client_action_id: "abc", occurred_at: "2026-12-01T12:00:00Z", direction: "in", titles: [{ financial_title_id: randomUUID(), parts: [{ payment_method: "check", account_id: randomUUID(), amount: 10, cheque }] }] };
  await assert.rejects(() => service.settleBatch(actor, body), { statusCode: 422, reason: "cheque_settlement_required" });
  await assert.rejects(() => service.settleBatch(actor, { ...body, titles: [{ ...body.titles[0]!, parts: [{ ...body.titles[0]!.parts[0]!, cheque: { ...cheque, is_sight: true, due_date: "2027-01-01" } }] }] }), { statusCode: 422, reason: "cheque_settlement_conflict" });
  assert.equal(called, false);
  await assert.rejects(() => service.settleBatch(actor, { ...body, titles: [{ ...body.titles[0]!, parts: [{ ...body.titles[0]!.parts[0]!, cheque: { ...cheque, is_sight: true } }] }] }), /atingiu a transação/);
  assert.equal(called, true);
});

test("reenvio de cheque bom para aceita a impressão digital gravada pela versão anterior", async () => {
  const { FinancialSettlementBatchService } = await import("../src/modules/financial-entries/financial-settlement-batch.service.js");
  const titleId = "99999999-9999-4999-8999-999999999999";
  const cheque = { bank: "001", cheque_number: "9017", due_date: "2027-01-10" };
  const makeBody = (instrument: typeof cheque) => ({
    yard_id: "33333333-3333-4333-8333-333333333333",
    client_action_id: "j4-acao-1",
    occurred_at: "2026-12-21T12:00:00.000Z",
    direction: "in",
    titles: [{ financial_title_id: titleId, parts: [{
      amount: 50, payment_method: "check", account_id: "44444444-4444-4444-8444-444444444444", cheque: instrument,
    }] }],
  });
  const stored = {
    id: randomUUID(),
    yardId: makeBody(cheque).yard_id,
    status: "pending_cheque" as const,
    clientActionId: "j4-acao-1",
    occurredAt: new Date("2026-12-21T12:00:00.000Z"),
    titleIds: [titleId],
    entryIds: [],
    chequeIds: [randomUUID()],
    replayed: true,
  };
  const service = new FinancialSettlementBatchService({
    run: async (_tenantId, work) => work({
      canAccessYard: async () => true,
      // Gravada pelo lote de base-noite-2612 (fa21f9266) para o pedido acima.
      findReplay: async () => ({ ...stored, requestFingerprint: "0f10d7b10d3f3bb7d5abd99cbf16f662a8983d2b316b967d8e96d1587e1d68b2" }),
    } as Parameters<typeof work>[0]),
  });
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: ["cheques:create", "financial_titles:read"] as const };
  assert.deepEqual(await service.settleBatch(actor, makeBody(cheque)), stored);
  await assert.rejects(() => service.settleBatch(actor, makeBody({ ...cheque, due_date: "2027-01-11" })), {
    statusCode: 409, reason: "client_action_collision",
  });
});

test("P2002 com nome do índice apenas na mensagem vira conflito de cheque", async () => {
  const { PrismaChequeRepository } = await import("../src/modules/cheques/cheque-prisma.repository.js");
  const error = Object.assign(new Error("violação de cheques_account_number_key"), { code: "P2002" });
  const client = { $executeRaw: async () => 0, cheque: { findFirst: async () => null, create: async () => { throw error; } } };
  const repository = new PrismaChequeRepository(client as never);
  await assert.rejects(() => repository.create({ tenantId: randomUUID(), accountId: randomUUID(), direction: "received", chequeNumber: "42", bank: "B", amount: 10, currency: "BRL", isSight: true }), { statusCode: 409, reason: "cheque_number_exists" });
});
