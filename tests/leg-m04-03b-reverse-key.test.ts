import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createMemoryFinancialAccountService, resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { createMemoryFinancialEntryService, resetFinancialEntryRuntimeForTests, type FinancialEntryActorContext } from "../src/modules/financial-entries/index.js";
import { createMemoryFinancialTitleService, resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/index.js";

function actor(tenantId = randomUUID()): FinancialEntryActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: ["financial_entries:read", "financial_entries:create", "financial_entries:update", "financial_titles:read", "financial_titles:create"],
  };
}

function resetAll(): void {
  resetFinancialEntryRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
}

test("T8: baixa e estorno respeitam o lado; lançamento avulso não passa pela regra de lado", async () => {
  resetAll();
  const owner = actor();
  const titles = createMemoryFinancialTitleService();
  const accounts = createMemoryFinancialAccountService();
  const entries = createMemoryFinancialEntryService();
  const title = await titles.create(owner, {
    direction: "receivable", party_type: "customer", party_name: "Cliente T8", amount: 100,
    due_date: "2027-01-10", issue_date: "2027-01-01",
  });
  const account = await accounts.create(owner, { name: "Caixa T8" });
  const deniedSide = {
    ...owner,
    permissions: ["financial_entries:read", "financial_entries:create", "financial_entries:update", "financial_payables:read"] as FinancialEntryActorContext["permissions"],
  };

  await assert.rejects(
    () => entries.payTitle(deniedSide, title.id, { amount: 100, account_id: account.id, payment_method: "pix" }),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 403 && (error as { reason?: string }).reason === "direction_forbidden",
  );

  const payment = await entries.payTitle(owner, title.id, { amount: 100, account_id: account.id, payment_method: "pix" });
  await assert.rejects(
    () => entries.reverse(deniedSide, payment.id),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 403 && (error as { reason?: string }).reason === "direction_forbidden",
  );

  const standalone = await entries.create(owner, { account_id: account.id, direction: "in", amount: 10, payment_method: "cash" });
  assert.equal((await entries.reverse(deniedSide, standalone.id)).reversalOf, standalone.id);
  resetAll();
});

test("T8: chave do lado permite baixa e estorno sem a chave geral", async () => {
  resetAll();
  const owner = actor();
  const titles = createMemoryFinancialTitleService();
  const accounts = createMemoryFinancialAccountService();
  const entries = createMemoryFinancialEntryService();
  const title = await titles.create(owner, {
    direction: "receivable", party_type: "customer", party_name: "Cliente lado", amount: 100,
    due_date: "2027-01-10", issue_date: "2027-01-01",
  });
  const account = await accounts.create(owner, { name: "Caixa lado" });
  const receivableOnly: FinancialEntryActorContext = {
    ...owner,
    permissions: ["financial_entries:read", "financial_entries:create", "financial_entries:update", "financial_receivables:read"],
  };
  const payment = await entries.payTitle(receivableOnly, title.id, { amount: 100, account_id: account.id, payment_method: "pix" });
  assert.equal((await entries.reverse(receivableOnly, payment.id)).reversalOf, payment.id);
  resetAll();
});

test("T8: negação vigente do lado ou da chave geral vence a permissão geral", async () => {
  for (const deniedPermissions of [["financial_receivables:read"], ["financial_titles:read"]] as const) {
    resetAll();
    const owner = actor();
    const titles = createMemoryFinancialTitleService();
    const accounts = createMemoryFinancialAccountService();
    const entries = createMemoryFinancialEntryService();
    const title = await titles.create(owner, {
      direction: "receivable", party_type: "customer", party_name: "Cliente negação", amount: 100,
      due_date: "2027-01-10", issue_date: "2027-01-01",
    });
    const account = await accounts.create(owner, { name: "Caixa negação" });
    const denied: FinancialEntryActorContext = { ...owner, deniedPermissions };
    await assert.rejects(
      () => entries.payTitle(denied, title.id, { amount: 100, account_id: account.id, payment_method: "pix" }),
      (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 403 && (error as { reason?: string }).reason === "direction_forbidden",
    );
  }
  resetAll();
});
