import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryFinancialAccountService,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import {
  createMemoryFinancialTitleService,
  deriveCompetencia,
  resetFinancialTitleRuntimeForTests,
} from "../src/modules/financial-titles/index.js";
import {
  FinancialEntryError,
  createMemoryFinancialEntryService,
  getMemoryFinancialEntryRepositoryForTests,
  resetFinancialEntryRuntimeForTests,
  type FinancialEntryActorContext,
} from "../src/modules/financial-entries/index.js";
import {
  isSameActorSameAction,
  type ReplayAttempt,
  type ReplayStored,
} from "../src/modules/financial-entries/financial-entry-replay.js";

function actor(tenantId = randomUUID()): FinancialEntryActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: ["financial_entries:read", "financial_entries:create", "financial_entries:update", "financial_titles:read", "financial_titles:create", "financial_titles:update"],
  };
}

function resetAll(): void {
  resetFinancialEntryRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
}

function setup() {
  resetAll();
  return {
    entries: createMemoryFinancialEntryService(),
    accounts: createMemoryFinancialAccountService(),
    titles: createMemoryFinancialTitleService(),
  };
}

async function activeAccount(accounts: ReturnType<typeof createMemoryFinancialAccountService>, ctx: FinancialEntryActorContext) {
  return accounts.create(ctx, { name: `Caixa ${randomUUID()}` });
}

function receivableBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    direction: "receivable",
    party_type: "customer",
    party_name: "Cliente Alfa",
    amount: 10000,
    due_date: "2026-08-10",
    issue_date: "2026-07-10",
    ...overrides,
  };
}

test("T9: isSameActorSameAction classifica cada campo e falha fechado", () => {
  const base: ReplayStored = {
    createdBy: "atuador-1",
    titleId: "titulo-1",
    clientActionId: "chave-1",
    amountCents: 10000,
    accountId: "conta-1",
    paymentMethod: "pix",
    occurredAtMs: 1700000000000,
  };
  const attempt: ReplayAttempt = {
    actorUserId: "atuador-1",
    titleId: "titulo-1",
    clientActionId: "chave-1",
    amountCents: 10000,
    accountId: "conta-1",
    paymentMethod: "pix",
    occurredAtMs: 1700000000000,
  };

  assert.equal(isSameActorSameAction(undefined, attempt), false, "sem detentor não é replay");
  assert.equal(isSameActorSameAction(base, attempt), true, "tudo idêntico é replay");
  assert.equal(isSameActorSameAction({ ...base, occurredAtMs: 1700000000001 }, attempt), false, "data informada diferente");
  assert.equal(isSameActorSameAction(base, { ...attempt, occurredAtMs: undefined }), true, "sem data informada não compara data");
  assert.equal(isSameActorSameAction({ ...base, createdBy: null }, attempt), false, "lançamento antigo sem created_by");
  assert.equal(isSameActorSameAction({ ...base, createdBy: "outro-ator" }, attempt), false, "outro ator");
  assert.equal(isSameActorSameAction({ ...base, titleId: "titulo-2" }, attempt), false, "outro título");
  assert.equal(isSameActorSameAction({ ...base, clientActionId: "chave-2" }, attempt), false, "outra chave");
  assert.equal(isSameActorSameAction({ ...base, amountCents: 10001 }, attempt), false, "outro valor");
  assert.equal(isSameActorSameAction({ ...base, accountId: "conta-2" }, attempt), false, "outra conta");
  assert.equal(isSameActorSameAction({ ...base, paymentMethod: "cash" }, attempt), false, "outro meio");
});

test("T9: serviço em memória devolve replay completo (same actor/action) e conflito opaco (resto)", async () => {
  const { entries, accounts, titles } = setup();
  const ctx = actor();
  const other = actor(ctx.tenantId);
  const account = await activeAccount(accounts, ctx);
  const title = await titles.create(ctx, receivableBody({ account_id: account.id, amount: 10000 }));
  const cid = randomUUID();

  const first = await entries.payTitle(ctx, title.id, { amount: 3000, account_id: account.id, payment_method: "pix", client_action_id: cid });
  await assert.rejects(
    () => entries.payTitle(ctx, title.id, { amount: 3000, account_id: account.id, payment_method: "pix", client_action_id: cid }),
    (error: unknown) => {
      assert.equal(error instanceof FinancialEntryError, true);
      const domain = error as FinancialEntryError;
      assert.equal(domain.statusCode, 409);
      assert.equal(domain.reason, "duplicate_payment");
      assert.deepEqual(domain.details?.replayed, true);
      assert.deepEqual(domain.details?.reversed, false);
      assert.deepEqual(domain.details?.entry?.id, first.id);
      assert.deepEqual(domain.details?.entry?.amount, 3000);
      return true;
    },
  );
  assert.equal((await entries.list(ctx, {})).total, 1, "um lançamento só");
  assert.equal((await titles.get(ctx, title.id)).paidAmount, 3000, "título incrementado uma vez");

  await assert.rejects(
    () => entries.payTitle(other, title.id, { amount: 3000, account_id: account.id, payment_method: "pix", client_action_id: cid }),
    (error: unknown) => {
      assert.equal(error instanceof FinancialEntryError, true);
      const domain = error as FinancialEntryError;
      assert.equal(domain.statusCode, 409);
      assert.equal(domain.reason, "client_action_conflict");
      assert.equal(domain.details, undefined, "conflito não revela details");
      return true;
    },
  );

  await assert.rejects(
    () => entries.payTitle(ctx, title.id, { amount: 3001, account_id: account.id, payment_method: "pix", client_action_id: cid }),
    (error: unknown) => {
      assert.equal(error instanceof FinancialEntryError, true);
      const domain = error as FinancialEntryError;
      assert.equal(domain.statusCode, 409);
      assert.equal(domain.reason, "client_action_conflict");
      assert.equal(domain.details, undefined);
      return true;
    },
  );
  assert.equal((await entries.list(ctx, {})).total, 1, "nada novo gravado nas colisões");
  assert.equal((await titles.get(ctx, title.id)).paidAmount, 3000, "título intacto nas colisões");
});

test("T9: lançamento antigo sem created_by é conflito opaco, não replay", async () => {
  const { entries, accounts, titles } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  const title = await titles.create(ctx, receivableBody({ account_id: account.id, amount: 10000 }));
  const cid = randomUUID();
  const legacyRepo = getMemoryFinancialEntryRepositoryForTests();
  await legacyRepo.create({
    tenantId: ctx.tenantId,
    accountId: account.id,
    titleId: title.id,
    direction: "in",
    amount: 4000,
    currency: "BRL",
    paymentMethod: "pix",
    occurredAt: new Date("2026-08-05T12:00:00.000Z"),
    competencia: deriveCompetencia(new Date("2026-08-05T12:00:00.000Z")),
    clientActionId: cid,
  });
  await assert.rejects(
    () => entries.payTitle(ctx, title.id, { amount: 4000, account_id: account.id, payment_method: "pix", client_action_id: cid }),
    (error: unknown) => {
      assert.equal(error instanceof FinancialEntryError, true);
      const domain = error as FinancialEntryError;
      assert.equal(domain.statusCode, 409);
      assert.equal(domain.reason, "client_action_conflict");
      assert.equal(domain.details, undefined);
      return true;
    },
  );
});

test("T9: depois do estorno o replay continua duplicate_payment com reversed=true", async () => {
  const { entries, accounts, titles } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  const title = await titles.create(ctx, receivableBody({ account_id: account.id, amount: 10000 }));
  const cid = randomUUID();
  const first = await entries.payTitle(ctx, title.id, { amount: 5000, account_id: account.id, payment_method: "pix", client_action_id: cid });
  await entries.reverse(ctx, first.id);
  await assert.rejects(
    () => entries.payTitle(ctx, title.id, { amount: 5000, account_id: account.id, payment_method: "pix", client_action_id: cid }),
    (error: unknown) => {
      assert.equal(error instanceof FinancialEntryError, true);
      const domain = error as FinancialEntryError;
      assert.equal(domain.statusCode, 409);
      assert.equal(domain.reason, "duplicate_payment");
      assert.deepEqual(domain.details?.replayed, true);
      assert.deepEqual(domain.details?.reversed, true);
      return true;
    },
  );
});
