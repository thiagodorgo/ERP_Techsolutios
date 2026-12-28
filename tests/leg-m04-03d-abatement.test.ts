import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createMemoryFinancialAccountService, resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { createMemoryFinancialTitleService, resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/index.js";
import {
  createMemoryFinancialEntryService,
  FinancialEntryError,
  getMemoryFinancialAbatementRepositoryForTests,
  resetFinancialEntryRuntimeForTests,
  type FinancialEntryActorContext,
} from "../src/modules/financial-entries/index.js";
import { isSameActorSameAction, type ReplayAttempt, type ReplayStored } from "../src/modules/financial-entries/financial-entry-replay.js";

function actor(tenantId = randomUUID()): FinancialEntryActorContext {
  return { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_entries:read", "financial_entries:create", "financial_entries:update", "financial_titles:read", "financial_titles:create", "financial_titles:update"] };
}

function resetAll(): void {
  resetFinancialEntryRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
}

async function expectReason(action: () => Promise<unknown>, reason: string, status: number): Promise<void> {
  await assert.rejects(action, (error: unknown) => {
    assert.equal(error instanceof FinancialEntryError, true);
    assert.equal((error as FinancialEntryError).reason, reason);
    assert.equal((error as FinancialEntryError).statusCode, status);
    return true;
  });
}

test("abatimento quita em centavos e estorno desfaz na mesma unidade", async () => {
  resetAll();
  const ctx = actor();
  const accounts = createMemoryFinancialAccountService();
  const titles = createMemoryFinancialTitleService();
  const entries = createMemoryFinancialEntryService();
  const account = await accounts.create(ctx, { name: "Caixa abatimento" });
  const title = await titles.create(ctx, { account_id: account.id, direction: "receivable", party_type: "customer", party_name: "Cliente", amount: 100, issue_date: "2026-12-01", due_date: "2026-12-20" });
  const clientActionId = randomUUID();

  const settlement = await entries.payTitle(ctx, title.id, { amount: 60, abatement_amount: 40, abatement_reason: "Acordo comercial", account_id: account.id, payment_method: "pix", client_action_id: clientActionId });
  const paid = await titles.get(ctx, title.id);
  assert.equal(paid.status, "paid");
  assert.equal(paid.paidAmount, 60);
  assert.equal(paid.abatementAmount, 40);
  assert.equal((await entries.balance(ctx, account.id)).in, 60, "caixa recebe só dinheiro");
  assert.equal((await getMemoryFinancialAbatementRepositoryForTests().findActiveByTitle(ctx.tenantId, title.id))?.amount, 40);

  const invalidTitle = await titles.create(ctx, { account_id: account.id, direction: "payable", party_type: "supplier", party_name: "Fornecedor", amount: 100, issue_date: "2026-12-01", due_date: "2026-12-20" });
  await expectReason(() => entries.payTitle(ctx, invalidTitle.id, { amount: 60, abatement_amount: 20, abatement_reason: "não fecha", account_id: account.id, payment_method: "pix", client_action_id: randomUUID() }), "abatement_must_settle", 422);
  await expectReason(() => entries.payTitle(ctx, invalidTitle.id, { amount: 60, abatement_amount: 40, account_id: account.id, payment_method: "pix", client_action_id: randomUUID() }), "abatement_reason_required", 400);
  await expectReason(() => entries.payTitle(ctx, invalidTitle.id, { amount: 60, abatement_amount: 40, abatement_reason: "x", account_id: account.id, payment_method: "pix" }), "client_action_id_required", 400);
  await expectReason(() => entries.payTitle(ctx, invalidTitle.id, { amount: 60, abatement_amount: "40.001", abatement_reason: "x", account_id: account.id, payment_method: "pix", client_action_id: randomUUID() }), "invalid_amount_precision", 400);

  await entries.reverse(ctx, settlement.id);
  const reopened = await titles.get(ctx, title.id);
  assert.equal(reopened.status, "open");
  assert.equal(reopened.paidAmount, 0);
  assert.equal(reopened.abatementAmount, 0);
  assert.equal(await getMemoryFinancialAbatementRepositoryForTests().findActiveByTitle(ctx.tenantId, title.id), undefined);
  await expectReason(() => entries.reverse(ctx, settlement.id), "already_reversed", 409);

  const stored: ReplayStored = { createdBy: ctx.userId, titleId: title.id, clientActionId, amountCents: 60, abatementCents: 40, accountId: account.id, paymentMethod: "pix", occurredAtMs: 1 };
  const attempt: ReplayAttempt = { actorUserId: ctx.userId, titleId: title.id, clientActionId, amountCents: 60, abatementCents: 40, accountId: account.id, paymentMethod: "pix", occurredAtMs: 1 };
  assert.equal(isSameActorSameAction(stored, attempt), true);
  assert.equal(isSameActorSameAction(stored, { ...attempt, abatementCents: 39 }), false, "abatimento diferente não é replay");
});
