import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createMemoryFinancialAccountService, resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { createMemoryFinancialEntryService, resetFinancialEntryRuntimeForTests, type FinancialEntryActorContext } from "../src/modules/financial-entries/index.js";
import { createMemoryFinancialTitleService, resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/index.js";
import { createMemoryChequeService, resetChequeRuntimeForTests } from "../src/modules/cheques/index.js";
import type { ChequeActorContext } from "../src/modules/cheques/cheque.types.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";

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
    account_id: await seedMemoryTitleAccount(owner.tenantId),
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
    account_id: await seedMemoryTitleAccount(owner.tenantId),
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
      account_id: await seedMemoryTitleAccount(owner.tenantId),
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

test("T8c: vincular cheque a título e compensar cheque vinculado respeitam o lado", async () => {
  resetAll();
  resetChequeRuntimeForTests();
  const owner = actor();
  const titles = createMemoryFinancialTitleService();
  const accounts = createMemoryFinancialAccountService();
  const cheques = createMemoryChequeService();
  const title = await titles.create(owner, {
    account_id: await seedMemoryTitleAccount(owner.tenantId),
    direction: "receivable", party_type: "customer", party_name: "Cliente cheque", amount: 100,
    due_date: "2027-01-10", issue_date: "2027-01-01",
  });
  const account = await accounts.create(owner, { name: "Caixa cheque" });
  const chequeKeys = ["cheques:read", "cheques:create", "cheques:update", "financial_entries:read", "financial_entries:create"] as const;
  const otherSide: ChequeActorContext = { ...owner, permissions: [...chequeKeys, "financial_payables:read"] };
  const sideOnly: ChequeActorContext = { ...owner, permissions: [...chequeKeys, "financial_receivables:read"] };
  const body = { account_id: account.id, title_id: title.id, direction: "received", cheque_number: `T8C-${randomUUID().slice(0, 10)}`, bank: "Banco T8c", amount: 100, is_sight: true };
  const forbidden = (error: unknown) => (error as { statusCode?: number }).statusCode === 403 && (error as { reason?: string }).reason === "direction_forbidden";

  await assert.rejects(() => cheques.create(otherSide, body), forbidden);
  const cheque = await cheques.create(sideOnly, body);
  await cheques.deposit(sideOnly, cheque.id);
  await assert.rejects(() => cheques.clear(otherSide, cheque.id), forbidden);
  assert.equal((await cheques.clear(sideOnly, cheque.id)).status, "cleared");
  resetChequeRuntimeForTests();
  resetAll();
});

test("T8d: no caminho do cheque a negação vigente do lado vence a chave geral (o contexto da rota chega inteiro ao serviço)", async () => {
  resetAll();
  resetChequeRuntimeForTests();
  const owner = actor();
  const titles = createMemoryFinancialTitleService();
  const accounts = createMemoryFinancialAccountService();
  const cheques = createMemoryChequeService();
  const title = await titles.create(owner, {
    account_id: await seedMemoryTitleAccount(owner.tenantId),
    direction: "receivable", party_type: "customer", party_name: "Cliente cheque negado", amount: 100,
    due_date: "2027-01-10", issue_date: "2027-01-01",
  });
  const account = await accounts.create(owner, { name: "Caixa cheque negado" });
  const requestContext = {
    ...owner,
    permissions: ["cheques:read", "cheques:create", "cheques:update", "financial_entries:read", "financial_entries:create", "financial_titles:read"] as FinancialEntryActorContext["permissions"],
    deniedPermissions: ["financial_receivables:read"] as FinancialEntryActorContext["permissions"],
  };
  const body = { account_id: account.id, title_id: title.id, direction: "received", cheque_number: `T8D-${randomUUID().slice(0, 10)}`, bank: "Banco T8d", amount: 100, is_sight: true };
  await assert.rejects(
    () => cheques.create(requestContext, body),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 403 && (error as { reason?: string }).reason === "direction_forbidden",
  );
  resetChequeRuntimeForTests();
  resetAll();
});
