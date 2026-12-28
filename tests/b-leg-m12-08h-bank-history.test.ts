import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryFinancialAccountService,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import {
  createMemoryFinancialTitleService,
  resetFinancialTitleRuntimeForTests,
} from "../src/modules/financial-titles/index.js";
import {
  getMemoryFinancialCategoryRepositoryForTests,
  resetFinancialClassificationRuntimeForTests,
} from "../src/modules/registry/financial-classifications/financial-classifications.service.js";
import {
  FinancialEntryError,
  createMemoryFinancialEntryService,
  getMemoryFinancialEntryRepositoryForTests,
  resetFinancialEntryRuntimeForTests,
  type FinancialEntryActorContext,
} from "../src/modules/financial-entries/index.js";
import { toFinancialEntryDto, toFinancialEntryListDto } from "../src/modules/financial-entries/financial-entry.dto.js";

function actor(tenantId = randomUUID()): FinancialEntryActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: [
      "financial_entries:read",
      "financial_entries:create",
      "financial_entries:update",
      "financial_entries:unreconcile",
      "financial_titles:read",
      "financial_titles:create",
      "financial_titles:update",
      "financial_titles:delete",
    ],
  };
}

function resetAll(): void {
  resetFinancialEntryRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialClassificationRuntimeForTests();
}

function setup() {
  resetAll();
  const ctx = actor();
  return {
    ctx,
    entries: createMemoryFinancialEntryService(),
    accounts: createMemoryFinancialAccountService(),
    titles: createMemoryFinancialTitleService(),
    categories: getMemoryFinancialCategoryRepositoryForTests(),
  };
}

async function accountFor(accounts: ReturnType<typeof createMemoryFinancialAccountService>, ctx: FinancialEntryActorContext) {
  return accounts.create(ctx, { name: `Conta ${randomUUID()}` });
}

function receivableBody(overrides: Record<string, unknown> = {}) {
  return {
    direction: "receivable",
    party_type: "customer",
    party_name: "Cliente Alfa",
    amount: 1000,
    due_date: "2026-08-10",
    issue_date: "2026-07-10",
    ...overrides,
  };
}

function categoryFor(tenantId: string, overrides: Record<string, unknown> = {}) {
  return {
    tenantId,
    kind: "HISTORICO",
    name: `Histórico ${randomUUID()}`,
    isActive: true,
    ...overrides,
  };
}

async function assertInvalidCategory(promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    return (
      error instanceof FinancialEntryError &&
      error.statusCode === 400 &&
      error.reason === "invalid_financial_category_reference"
    );
  });
}

test("T-01 lançamento avulso grava/devolve histórico HISTORICO ativo da organização", async () => {
  const { ctx, entries, accounts, categories } = setup();
  const account = await accountFor(accounts, ctx);
  const category = await categories.create(categoryFor(ctx.tenantId));

  const entry = await entries.create(ctx, {
    account_id: account.id,
    direction: "in",
    amount: 100,
    payment_method: "pix",
    financial_category_id: category.id,
  });

  assert.equal(entry.financialCategoryId, category.id);
  const stored = (await entries.list(ctx, {})).items.find((item) => item.id === entry.id);
  assert.equal(stored?.financialCategoryId, category.id);
});

test("T-02 categoria global ativa HISTORICO é aceita", async () => {
  const { ctx, entries, accounts, categories } = setup();
  const account = await accountFor(accounts, ctx);
  const category = await categories.create(categoryFor(ctx.tenantId, { tenantId: undefined }));

  const entry = await entries.create(ctx, {
    account_id: account.id,
    direction: "out",
    amount: 10,
    payment_method: "transfer",
    financial_category_id: category.id,
  });

  assert.equal(entry.financialCategoryId, category.id);
});

test("T-03 lista fechada: ORIGEM, inativa, inexistente e privada de outro tenant recebem 400 e não gravam", async () => {
  const { ctx, entries, accounts, categories } = setup();
  const account = await accountFor(accounts, ctx);
  const otherTenant = randomUUID();

  const origem = await categories.create(categoryFor(ctx.tenantId, { kind: "ORIGEM" }));
  const inactive = await categories.create(categoryFor(ctx.tenantId, { isActive: false }));
  const foreign = await categories.create(categoryFor(otherTenant));

  const base = { account_id: account.id, direction: "in" as const, amount: 10, payment_method: "pix" as const };

  for (const financial_category_id of [origem.id, inactive.id, randomUUID(), foreign.id]) {
    await assertInvalidCategory(entries.create(ctx, { ...base, financial_category_id }));
  }

  assert.equal((await entries.list(ctx, {})).total, 0, "nenhuma das quatro escritas pode ter gravado linha");
});

test("T-04 ausência do campo continua aceita e volta null (compatibilidade)", async () => {
  const { ctx, entries, accounts } = setup();
  const account = await accountFor(accounts, ctx);

  const entry = await entries.create(ctx, {
    account_id: account.id,
    direction: "in",
    amount: 20,
    payment_method: "cash",
  });

  assert.equal(entry.financialCategoryId, undefined);
  assert.equal(toFinancialEntryDto(entry).financialCategoryId, null);
});

test("T-05 baixa válida passa o histórico para applyTitlePaymentInUnit e grava no lançamento", async () => {
  const { ctx, entries, accounts, titles, categories } = setup();
  const account = await accountFor(accounts, ctx);
  const category = await categories.create(categoryFor(ctx.tenantId));
  const title = await titles.create(ctx, receivableBody({ account_id: account.id, amount: 200 }));

  const paid = await entries.payTitle(ctx, title.id, {
    account_id: account.id,
    amount: 200,
    payment_method: "pix",
    financial_category_id: category.id,
  });

  assert.equal(paid.financialCategoryId, category.id);
  assert.equal((await titles.get(ctx, title.id)).status, "paid");
});

test("T-06 baixa com categoria inválida falha antes da unidade e deixa o título intacto", async () => {
  const { ctx, entries, accounts, titles, categories } = setup();
  const account = await accountFor(accounts, ctx);
  const title = await titles.create(ctx, receivableBody({ account_id: account.id, amount: 100 }));
  const before = await titles.get(ctx, title.id);
  const origem = await categories.create(categoryFor(ctx.tenantId, { kind: "ORIGEM" }));

  await assertInvalidCategory(
    entries.payTitle(ctx, title.id, {
      account_id: account.id,
      amount: 100,
      payment_method: "pix",
      financial_category_id: origem.id,
    }),
  );

  const after = await titles.get(ctx, title.id);
  assert.equal(after.paidAmount, before.paidAmount);
  assert.equal(after.status, before.status);
  assert.equal((await entries.list(ctx, {})).total, 0, "baixa inválida não pode criar lançamento");
});

test("T-07 DTO create/get/list expõe financialCategoryId e omite tenantId/clientActionId/deletedAt", async () => {
  const { ctx, entries, accounts, categories } = setup();
  const account = await accountFor(accounts, ctx);
  const category = await categories.create(categoryFor(ctx.tenantId));

  const entry = await entries.create(ctx, {
    account_id: account.id,
    direction: "in",
    amount: 15,
    payment_method: "pix",
    financial_category_id: category.id,
    client_action_id: "t07-replay",
  });

  const dto = toFinancialEntryDto(entry);
  assert.equal(dto.financialCategoryId, category.id);
  assert.equal("tenantId" in dto, false);
  assert.equal("clientActionId" in dto, false);
  assert.equal("deletedAt" in dto, false);

  const listDto = toFinancialEntryListDto(await entries.list(ctx, {}));
  assert.equal(listDto.items[0]?.financialCategoryId, category.id);
  assert.equal("tenantId" in listDto.items[0], false);
  assert.equal("clientActionId" in listDto.items[0], false);
});

test("T-08 estorno copia o histórico do original e mantém o memo category separado", async () => {
  const { ctx, entries, accounts, categories } = setup();
  const account = await accountFor(accounts, ctx);
  const category = await categories.create(categoryFor(ctx.tenantId));

  const original = await entries.create(ctx, {
    account_id: account.id,
    direction: "in",
    amount: 150,
    payment_method: "pix",
    financial_category_id: category.id,
    category: "memo-livre",
  });

  const reversal = await entries.reverse(ctx, original.id);
  assert.equal(reversal.reversalOf, original.id);
  assert.equal(reversal.financialCategoryId, original.financialCategoryId);
  assert.equal(reversal.category, "memo-livre");
});

test("T-09 aliases snake/camel convergem; UUID malformado é 400 invalid_uuid sem consultar a lista", async () => {
  const { ctx, entries, accounts, categories } = setup();
  const account = await accountFor(accounts, ctx);
  const category = await categories.create(categoryFor(ctx.tenantId));

  const viaSnake = await entries.create(ctx, {
    account_id: account.id,
    direction: "in",
    amount: 5,
    payment_method: "pix",
    financial_category_id: category.id,
  });
  const viaCamel = await entries.create(ctx, {
    account_id: account.id,
    direction: "out",
    amount: 4,
    payment_method: "cash",
    financialCategoryId: category.id,
  });
  assert.equal(viaSnake.financialCategoryId, category.id);
  assert.equal(viaCamel.financialCategoryId, category.id);

  const before = (await entries.list(ctx, {})).total;
  await assert.rejects(
    entries.create(ctx, {
      account_id: account.id,
      direction: "in",
      amount: 3,
      payment_method: "pix",
      financial_category_id: "uuid-invalido",
    }),
    (error: unknown) => error instanceof FinancialEntryError && error.statusCode === 400 && error.reason === "invalid_uuid",
  );
  assert.equal((await entries.list(ctx, {})).total, before, "UUID malformado não pode chamar/gravar no repositório");
});