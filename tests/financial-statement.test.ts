import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { RlsPrismaAccountReader, RlsPrismaFinancialEntryRepository, RlsPrismaFinancialStatementReader, RlsPrismaFinancialYardAccess } from "../src/modules/financial-entries/financial-entry-prisma.repository.js";

import {
  createMemoryFinancialAccountService,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import {
  FinancialEntryError,
  FinancialEntryService,
  InMemoryFinancialEntryRepository,
  createMemoryFinancialEntryService,
  resetFinancialEntryRuntimeForTests,
  type FinancialEntryActorContext,
} from "../src/modules/financial-entries/index.js";
import {
  createMemoryFinancialTitleService,
  getMemoryFinancialPeriodCloseRepositoryForTests,
} from "../src/modules/financial-titles/financial-title.service.js";

// B-LEG-M04-04 F1 — extrato com saldo corrente por linha e totais do recorte, no servidor, no fuso do
// negócio. Provas de MEMÓRIA (o braço SQL/RLS mora em tests/financial-statement-db.test.ts): a
// acumulação canônica A2 (opening + Σin − Σout sobre TODOS os ativos até a linha, ANTES de filtro e
// paginação), o fechamento derivado da última linha EXIBIDA (E-3), o saldo completo SEPARADO
// account_balance_cents (E-4/G-2), os totais do recorte (T5/T5b) e o 404 cross-tenant.
//
// VERMELHO-CONTROLE: estas provas chamam `entries.statement(...)` que AINDA NÃO EXISTE — o vermelho
// pré-implementação é o TypeError no método (o método é o código sob teste).

function actor(tenantId = randomUUID()): FinancialEntryActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: [
      "financial_entries:read",
      "financial_entries:create",
      "financial_entries:update",
      "financial_entries:reverse",
      "financial_entries:unreconcile",
    ],
  };
}

function setup() {
  resetFinancialEntryRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  return {
    entries: createMemoryFinancialEntryService(),
    accounts: createMemoryFinancialAccountService(),
  };
}

async function activeAccount(
  accounts: ReturnType<typeof createMemoryFinancialAccountService>,
  ctx: FinancialEntryActorContext,
  overrides: Record<string, unknown> = {},
) {
  return accounts.create(ctx, { name: `Caixa ${randomUUID()}`, ...overrides });
}

// ---------------------------------------------------------------- T1 — saldo fecha com balance

test("T1 — saldo_corrente por linha fecha com o balance (opening + in − out, ativos)", async () => {
  const { entries, accounts } = setup();
  const ctx = actor();
  // Centavos ADVERSARIAIS (E-1): 1000.10 + 0.20 − 0.30 + 0.40 não fecha em float cru — a prova do vermelho
  // da mutação M1 mora aqui (roundMoney/centavos inteiros na acumulação, nunca soma float).
  const account = await activeAccount(accounts, ctx, { opening_balance: 1000.1 });
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 0.2, payment_method: "pix", occurred_at: "2026-05-01" });
  await entries.create(ctx, { account_id: account.id, direction: "out", amount: 0.3, payment_method: "cash", occurred_at: "2026-05-02" });
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 0.4, payment_method: "pix", occurred_at: "2026-05-03" });

  const result = await entries.statement(ctx, account.id, {});
  const print = await entries.statement(ctx, account.id, { print: "true", limit: 1, offset: 1 });
  assert.deepEqual(print.items, result.items);
  assert.equal(print.closingBalanceCents, 100040);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[0]!.saldoCorrenteCents, 100030); // 1000.10 + 0.20
  assert.equal(result.items[1]!.saldoCorrenteCents, 100000); // − 0.30
  assert.equal(result.items[2]!.saldoCorrenteCents, 100040); // + 0.40
  assert.equal(result.openingBalanceCents, 100010);
  assert.equal(result.closingBalanceCents, 100040);
  assert.equal(result.accountBalanceCents, 100040); // last line == full account (full set)
  assert.equal(result.total, 3);
  assert.equal(result.totals.inflowCents, 60); // 0.20 + 0.40
  assert.equal(result.totals.outflowCents, 30); // 0.30
  assert.equal(result.totals.netCents, 30);
  assert.equal(result.totals.count, 3);
});

test("07d impressao usa a abertura do mesmo retrato que fornece os saldos", async () => {
  const ctx = actor();
  const initialAccount = {
    id: randomUUID(),
    name: "Conta antes do extrato",
    currency: "BRL",
    isActive: true,
    openingBalance: 100.25,
  };
  const snapshotAccount = { ...initialAccount, name: "Conta no retrato", openingBalance: 125.75 };
  const repository = new InMemoryFinancialEntryRepository();
  const service = new FinancialEntryService(
    repository,
    getMemoryFinancialPeriodCloseRepositoryForTests(),
    { findAccount: async () => initialAccount },
    async () => createMemoryFinancialTitleService(),
    undefined,
    undefined,
    {
      statementReader: {
        async listStatement(input, openingBalanceCents) {
          assert.equal(input.print, true);
          assert.equal(openingBalanceCents, 10_025);
          const page = await repository.listStatement(input, 12_575);
          return { ...page, snapshotAccount };
        },
      },
    },
  );

  const statement = await service.statement(ctx, initialAccount.id, { print: "true" });
  assert.equal(statement.account.name, snapshotAccount.name);
  assert.equal(statement.account.openingBalance, 125.75);
  assert.equal(statement.openingBalanceCents, 12_575);
  assert.equal(statement.closingBalanceCents, statement.openingBalanceCents);
  assert.equal(statement.accountBalanceCents, statement.openingBalanceCents);
});

test("07d extrato paginado usa a abertura do mesmo retrato dos lançamentos", async () => {
  const ctx = actor();
  const account = {
    id: randomUUID(), name: "Conta", currency: "BRL", isActive: true, openingBalance: 100.25,
  };
  // Entre a leitura preliminar e o extrato, a abertura foi atualizada e entrou um lançamento de R$ 5.
  const tx = {
    async $executeRaw() { return 1; },
    financialAccount: {
      async findFirst() {
        return { id: account.id, name: account.name, currency: account.currency, is_active: true, opening_balance: 125.75 };
      },
    },
    async $queryRaw(sql: TemplateStringsArray) {
      const query = sql.join("");
      if (query.includes("OFFSET")) return [];
      if (query.includes("COUNT(*)")) return [{ count: 1, inflow: "500", outflow: "0" }];
      if (query.includes("AS saldo_cents")) return [{ saldo_cents: "500" }];
      throw new Error("Consulta inesperada no extrato");
    },
  };
  const prisma = {
    async $transaction<T>(work: (transaction: typeof tx) => Promise<T>, options: { isolationLevel: string }) {
      assert.equal(options.isolationLevel, "RepeatableRead");
      return work(tx);
    },
  } as unknown as PrismaClient;
  const service = new FinancialEntryService(
    new InMemoryFinancialEntryRepository(),
    getMemoryFinancialPeriodCloseRepositoryForTests(),
    { findAccount: async () => account },
    async () => createMemoryFinancialTitleService(),
    undefined,
    undefined,
    { statementReader: new RlsPrismaFinancialStatementReader(prisma) },
  );

  const statement = await service.statement(ctx, account.id, { limit: 1, offset: 1 });
  assert.equal(statement.openingBalanceCents, 12_575);
  assert.equal(statement.accountBalanceCents, 13_075);
  assert.equal(statement.closingBalanceCents, 12_575);
  assert.equal(statement.total, 1);
  assert.deepEqual(statement.items, []);
});

// ---------------------------------------------------------------- T1b — filtro não reseta acumulado

test("T1b — direction=in não reinicia o acumulado (filtro não zera saldo)", async () => {
  const { entries, accounts } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 100, payment_method: "pix", occurred_at: "2026-05-01" });
  await entries.create(ctx, { account_id: account.id, direction: "out", amount: 30, payment_method: "cash", occurred_at: "2026-05-02" });
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 50, payment_method: "pix", occurred_at: "2026-05-03" });

  const result = await entries.statement(ctx, account.id, { direction: "in" });
  assert.equal(result.items.length, 2); // e1 e e3
  assert.equal(result.items[0]!.saldoCorrenteCents, 10000);
  assert.equal(result.items[1]!.saldoCorrenteCents, 12000); // inclui o out 30 que o filtro escondeu
  assert.equal(result.closingBalanceCents, 12000);
  assert.notEqual(result.closingBalanceCents, 15000, "não é o líquido só dos filtrados (100+50)");
  assert.equal(result.accountBalanceCents, 12000); // saldo completo (aqui == closing: e3 é a última)
  assert.equal(result.total, 2);
});

// ---------------------------------------------------------------- T2 — par de estorno líquido zero

test("T2 — par de estorno entra como duas linhas; líquido zero; saldo final == abertura", async () => {
  const { entries, accounts } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  const original = await entries.create(ctx, { account_id: account.id, direction: "in", amount: 200, payment_method: "pix", occurred_at: "2026-05-01" });
  const contra = await entries.reverse(ctx, original.id);
  assert.equal(contra.direction, "out");
  assert.equal(contra.reversalOf, original.id);

  const result = await entries.statement(ctx, account.id, {});
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0]!.entry.direction, "in");
  assert.equal(result.items[1]!.entry.direction, "out");
  assert.equal(result.totals.inflowCents, 20000);
  assert.equal(result.totals.outflowCents, 20000);
  assert.equal(result.totals.netCents, 0);
  assert.equal(result.totals.count, 2);
  assert.equal(result.closingBalanceCents, 0);
  assert.equal(result.accountBalanceCents, 0);
  assert.equal(result.openingBalanceCents, 0);
  assert.equal(result.items[1]!.saldoCorrenteCents, 0);
});

// ---------------------------------------------------------------- T3 — soft-deleted excluído

test("T3 — lançamento soft-deleted não entra no extrato nem nos totais", async () => {
  const { entries, accounts } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 10, payment_method: "pix", occurred_at: "2026-05-01" });
  const removed = await entries.create(ctx, { account_id: account.id, direction: "in", amount: 20, payment_method: "pix", occurred_at: "2026-05-02" });
  await entries.delete(ctx, removed.id);

  const result = await entries.statement(ctx, account.id, {});
  assert.equal(result.items.length, 1);
  assert.ok(result.items.every((item) => item.entry.id !== removed.id));
  assert.equal(result.items[0]!.saldoCorrenteCents, 1000);
  assert.equal(result.totals.inflowCents, 1000);
  assert.equal(result.totals.count, 1);
  assert.equal(result.total, 1);
  assert.equal(result.closingBalanceCents, 1000);
  assert.equal(result.accountBalanceCents, 1000);
});

// ---------------------------------------------------------------- T4 — data civil no fuso do negócio

test("T4 — data civil no fuso do negócio; from/to inclusivos", async () => {
  const { entries, accounts } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  // 02:30Z = 23:30 BRT do dia ANTERIOR (America/Sao_Paulo, UTC-3).
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 10, payment_method: "pix", occurred_at: "2026-05-11T02:30:00.000Z" });
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 20, payment_method: "pix", occurred_at: "2026-05-11T12:00:00.000Z" });

  const dayBefore = await entries.statement(ctx, account.id, { from: "2026-05-10", to: "2026-05-10" });
  assert.equal(dayBefore.total, 1);
  assert.equal(dayBefore.items[0]!.entry.amount, 10);

  const dayOf = await entries.statement(ctx, account.id, { from: "2026-05-11", to: "2026-05-11" });
  assert.equal(dayOf.total, 1);
  assert.equal(dayOf.items[0]!.entry.amount, 20);

  const both = await entries.statement(ctx, account.id, { from: "2026-05-10", to: "2026-05-11" });
  assert.equal(both.total, 2);
});

// ---------------------------------------------------------------- T5 — totais == aggregate

test("T5 — totais do recorte == aggregate(group_by=none) para from/to e direction", async () => {
  const { entries, accounts } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 100, payment_method: "pix", occurred_at: "2026-06-01" });
  await entries.create(ctx, { account_id: account.id, direction: "out", amount: 30, payment_method: "cash", occurred_at: "2026-06-02" });
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 50.2, payment_method: "pix", occurred_at: "2026-06-03" });
  await entries.create(ctx, { account_id: account.id, direction: "out", amount: 1.25, payment_method: "cash", occurred_at: "2026-07-01" });

  for (const direction of [undefined, "in"]) {
    const query = direction === undefined ? { from: "2026-06-01", to: "2026-06-30" } : { from: "2026-06-01", to: "2026-06-30", direction };
    const [statement, agg] = await Promise.all([
      entries.statement(ctx, account.id, query),
      entries.aggregate(ctx, { group_by: "none", ...query }),
    ]);
    const none = agg.items[0]!;
    assert.equal(statement.totals.inflowCents, Math.round(none.inflow * 100));
    assert.equal(statement.totals.outflowCents, Math.round(none.outflow * 100));
    assert.equal(statement.totals.netCents, Math.round(none.net * 100));
    assert.equal(statement.totals.count, none.count);
    assert.equal(statement.total, none.count);
  }

  // sem direction: 100 + 50.20 in (centavo adversarial, E-1), 30 out
  const all = await entries.statement(ctx, account.id, { from: "2026-06-01", to: "2026-06-30" });
  assert.equal(all.totals.inflowCents, 15020);
  assert.equal(all.totals.outflowCents, 3000);
  assert.equal(all.total, 3);
});

test("T5-centavos — o agregado e o saldo somam em centavos: muitos valores altos não perdem um centavo", async () => {
  const { entries, accounts } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  for (let index = 0; index < 248; index += 1) {
    await entries.create(ctx, { account_id: account.id, direction: "in", amount: 9_999_999_999.99, payment_method: "pix", occurred_at: "2026-06-01" });
  }
  const [total] = (await entries.aggregate(ctx, { group_by: "none", from: "2026-06-01", to: "2026-06-30" })).items;
  assert.deepEqual([total!.count, total!.inflow, total!.net], [248, 2_479_999_999_997.52, 2_479_999_999_997.52]);
  assert.equal((await entries.balance(ctx, account.id)).balance, 2_479_999_999_997.52);
});

// ---------------------------------------------------------------- T5b — payment_method/category

test("T5b — recorte por payment_method e categoria confere com a soma direta (sem float)", async () => {
  const { entries, accounts } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 10, payment_method: "pix", category: "servico", occurred_at: "2026-05-01" });
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 20, payment_method: "pix", category: "servico", occurred_at: "2026-05-02" });
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 5, payment_method: "cash", category: "manutencao", occurred_at: "2026-05-03" });
  await entries.create(ctx, { account_id: account.id, direction: "out", amount: 7, payment_method: "pix", category: "servico", occurred_at: "2026-05-04" });

  const byMethod = await entries.statement(ctx, account.id, { payment_method: "pix" });
  assert.equal(byMethod.total, 3);
  assert.equal(byMethod.totals.inflowCents, 3000); // 10 + 20
  assert.equal(byMethod.totals.outflowCents, 700); // 7
  assert.equal(byMethod.totals.netCents, 2300);

  const byCategory = await entries.statement(ctx, account.id, { category: "servico" });
  assert.equal(byCategory.total, 3);
  assert.equal(byCategory.totals.inflowCents, 3000);
  assert.equal(byCategory.totals.outflowCents, 700);
  assert.equal(byCategory.totals.netCents, 2300);
});

// ---------------------------------------------------------------- T6 — cross-tenant 404

test("T6 — conta de outra organização → 404, nunca vazamento", async () => {
  const { entries, accounts } = setup();
  const a = actor();
  const b = actor();
  const accountA = await activeAccount(accounts, a);
  await entries.create(a, { account_id: accountA.id, direction: "in", amount: 10, payment_method: "pix" });

  await assert.rejects(
    () => entries.statement(b, accountA.id, {}),
    (e: unknown) => e instanceof FinancialEntryError && e.statusCode === 404 && e.reason === "account_not_found",
  );
});

// ---------------------------------------------------------------- T7d — página vazia devolve total

test("T7d — offset além do conjunto: items vazio, total == N, closing == abertura", async () => {
  const { entries, accounts } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 100, payment_method: "pix", occurred_at: "2026-05-01" });
  await entries.create(ctx, { account_id: account.id, direction: "out", amount: 30, payment_method: "cash", occurred_at: "2026-05-02" });
  await entries.create(ctx, { account_id: account.id, direction: "in", amount: 50, payment_method: "pix", occurred_at: "2026-05-03" });

  const result = await entries.statement(ctx, account.id, { offset: 10 });
  assert.equal(result.items.length, 0);
  assert.equal(result.total, 3); // COUNT separado devolve linha mesmo em página vazia (E-1)
  assert.equal(result.closingBalanceCents, 0); // sem `from`, limite inferior da janela == abertura
  assert.equal(result.openingBalanceCents, 0);
  assert.equal(result.totals.count, 3); // totais do recorte NÃO são zoados pela paginação
  assert.equal(result.totals.inflowCents, 15000);
  assert.equal(result.totals.outflowCents, 3000);
});
test("07d impressão aceita 2.000 lançamentos e recusa 2.001 sem afetar a consulta paginada", async () => {
  const { entries, accounts } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  const input = {
    account_id: account.id, direction: "in", amount: 1, payment_method: "pix", occurred_at: "2026-05-01",
  };

  for (let count = 0; count < 2_000; count += 1) await entries.create(ctx, input);
  const printable = await entries.statement(ctx, account.id, { print: "true" });
  assert.equal(printable.total, 2_000);
  assert.equal(printable.items.length, 2_000);

  await entries.create(ctx, input);
  await assert.rejects(
    entries.statement(ctx, account.id, { print: "true" }),
    (error: unknown) => error instanceof FinancialEntryError && error.statusCode === 422 && error.reason === "statement_print_limit",
  );
  const page = await entries.statement(ctx, account.id, { limit: 1 });
  assert.equal(page.total, 2_001);
  assert.equal(page.items.length, 1);
});

test("P-1209-CORRIDA-LEITURA: saldo e extrato leem conta, alcance e valores na mesma transação de cada resposta", async () => {
  const ctx = actor();
  const accountId = randomUUID();
  const tx = {
    async $executeRaw() { return 1; },
    userAccessScope: {
      async findMany() {
        return [{ id: randomUUID(), tenant_id: ctx.tenantId, user_id: ctx.userId, scope_type: "ORGANIZATION" }];
      },
    },
    financialAccount: {
      async findFirst() {
        return { id: accountId, name: "Conta da transação", currency: "BRL", is_active: true, opening_balance: 125.75 };
      },
      async findMany() { return [{ id: accountId }]; },
    },
    financialEntry: {
      async groupBy() { return [{ direction: "in", _sum: { amount: 5 } }]; },
    },
    async $queryRaw(sql: TemplateStringsArray) {
      const query = sql.join("");
      if (query.includes("OFFSET")) return [];
      if (query.includes("COUNT(*)")) return [{ count: 1, inflow: "500", outflow: "0" }];
      if (query.includes("AS saldo_cents")) return [{ saldo_cents: "500" }];
      throw new Error("Consulta inesperada no extrato");
    },
  };
  const levels: (string | undefined)[] = [];
  const prisma = {
    async $transaction<T>(work: (transaction: typeof tx) => Promise<T>, options?: { isolationLevel: string }) {
      levels.push(options?.isolationLevel);
      return work(tx);
    },
  } as unknown as PrismaClient;
  const service = new FinancialEntryService(
    new RlsPrismaFinancialEntryRepository(prisma), getMemoryFinancialPeriodCloseRepositoryForTests(),
    new RlsPrismaAccountReader(prisma), async () => createMemoryFinancialTitleService(), undefined, undefined,
    { statementReader: new RlsPrismaFinancialStatementReader(prisma), yardAccess: new RlsPrismaFinancialYardAccess(prisma) },
  );

  const balance = await service.balance(ctx, accountId);
  assert.equal(balance.balance, 130.75);
  const statement = await service.statement(ctx, accountId, { limit: 1, offset: 1 });
  assert.equal(statement.accountBalanceCents, 13_075);
  assert.deepEqual(levels, ["RepeatableRead", "RepeatableRead"]);
});

test("P-EXTRATO-RETRATO: mudar o recorte entre páginas exige recomeçar na primeira", async () => {
  const { entries, accounts } = setup();
  const ctx = actor();
  const account = await activeAccount(accounts, ctx);
  const post = (occurred_at: string) => entries.create(ctx, {
    account_id: account.id, direction: "in", amount: 20, payment_method: "pix", occurred_at,
  });
  await post("2026-05-02");
  const second = await post("2026-05-03");

  const firstPage = await entries.statement(ctx, account.id, { limit: 1 });
  const nextPage = await entries.statement(ctx, account.id, { limit: 1, offset: 1, snapshot: firstPage.snapshot });
  assert.equal(nextPage.items[0]?.entry.id, second.id);

  await post("2026-05-01");
  await assert.rejects(
    entries.statement(ctx, account.id, { limit: 1, offset: 1, snapshot: firstPage.snapshot }),
    (error: unknown) => error instanceof FinancialEntryError && error.statusCode === 409 && error.reason === "statement_snapshot_changed",
  );
  const freshPage = await entries.statement(ctx, account.id, { limit: 1 });
  assert.notEqual(freshPage.snapshot, firstPage.snapshot);
  assert.equal(freshPage.total, 3);
});
