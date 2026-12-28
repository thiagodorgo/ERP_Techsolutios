import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import {
  createMemoryFinancialAccountService,
  getMemoryFinancialAccountRepositoryForTests,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import {
  createMemoryFinancialTitleService,
  getMemoryFinancialPeriodCloseRepositoryForTests,
  resetFinancialTitleRuntimeForTests,
} from "../src/modules/financial-titles/index.js";
import {
  FinancialEntryError,
  FinancialEntryService,
  createMemoryFinancialEntryService,
  getMemoryFinancialAbatementRepositoryForTests,
  getMemoryFinancialEntryRepositoryForTests,
  resetFinancialEntryRuntimeForTests,
  type FinancialEntryActorContext,
} from "../src/modules/financial-entries/index.js";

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
      "financial_titles:read",
      "financial_titles:create",
      "financial_titles:update",
    ],
  };
}

function resetAll(): void {
  resetFinancialEntryRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
}

async function setup(amount = 100) {
  resetAll();
  const ctx = actor();
  const accounts = createMemoryFinancialAccountService();
  const titles = createMemoryFinancialTitleService();
  const entries = createMemoryFinancialEntryService();
  const account = await accounts.create(ctx, { name: `Caixa ${randomUUID()}` });
  const title = await titles.create(ctx, {
    account_id: account.id,
    direction: "receivable",
    party_type: "customer",
    party_name: "Cliente replay abatido",
    amount,
    issue_date: "2026-12-01",
    due_date: "2026-12-20",
  });
  return { ctx, accounts, titles, entries, account, title };
}

function paymentBody(accountId: string, clientActionId: string, overrides: Record<string, unknown> = {}) {
  return {
    amount: 60,
    abatement_amount: 40,
    abatement_reason: "Acordo comercial",
    account_id: accountId,
    payment_method: "pix",
    client_action_id: clientActionId,
    ...overrides,
  };
}

async function expectDomain(
  action: () => Promise<unknown>,
  reason: string,
  statusCode: number,
): Promise<FinancialEntryError> {
  let captured: FinancialEntryError | undefined;
  await assert.rejects(action, (error: unknown) => {
    assert.equal(error instanceof FinancialEntryError, true);
    captured = error as FinancialEntryError;
    assert.equal(captured.reason, reason);
    assert.equal(captured.statusCode, statusCode);
    return true;
  });
  return captured as FinancialEntryError;
}

async function snapshot(
  entries: FinancialEntryService,
  titles: ReturnType<typeof createMemoryFinancialTitleService>,
  ctx: FinancialEntryActorContext,
  titleId: string,
) {
  const currentTitle = await titles.get(ctx, titleId);
  const currentEntries = await entries.list(ctx, { limit: 100 });
  return {
    title: {
      status: currentTitle.status,
      paidAmount: currentTitle.paidAmount,
      abatementAmount: currentTitle.abatementAmount,
    },
    entries: currentEntries.items.map((entry) => ({ id: entry.id, reversalOf: entry.reversalOf, amount: entry.amount })),
  };
}

function serviceWithExtras(extras: ConstructorParameters<typeof FinancialEntryService>[6]): FinancialEntryService {
  const accountRepository = getMemoryFinancialAccountRepositoryForTests();
  return new FinancialEntryService(
    getMemoryFinancialEntryRepositoryForTests(),
    getMemoryFinancialPeriodCloseRepositoryForTests(),
    {
      async findAccount(tenantId, accountId) {
        const account = await accountRepository.findById(tenantId, accountId);
        return account
          ? {
              id: account.id,
              name: account.name,
              currency: account.currency,
              isActive: account.isActive,
              openingBalance: account.openingBalance,
            }
          : undefined;
      },
    },
    () => Promise.resolve(createMemoryFinancialTitleService()),
    undefined,
    undefined,
    extras,
  );
}

test("replay do abatimento responde duplicate_payment replayed=true reversed=true", async () => {
  const { ctx, titles, entries, account, title } = await setup();
  const clientActionId = randomUUID();
  const first = await entries.payTitle(ctx, title.id, paymentBody(account.id, clientActionId));
  await entries.reverse(ctx, first.id);

  const error = await expectDomain(
    () => entries.payTitle(ctx, title.id, paymentBody(account.id, clientActionId)),
    "duplicate_payment",
    409,
  );
  assert.deepEqual(Object.keys(error.details ?? {}).sort(), ["entry", "replayed", "reversed"]);
  assert.equal(error.details?.replayed, true);
  assert.equal(error.details?.reversed, true);
  assert.equal(error.details?.entry?.id, first.id);
  assert.deepEqual((await snapshot(entries, titles, ctx, title.id)).title, {
    status: "open",
    paidAmount: 0,
    abatementAmount: 0,
  });
});

test("replay de quitação total responde duplicate_payment replayed (e não 422)", async () => {
  const { ctx, entries, account, title } = await setup();
  const clientActionId = randomUUID();
  const first = await entries.payTitle(ctx, title.id, paymentBody(account.id, clientActionId));
  const error = await expectDomain(
    () => entries.payTitle(ctx, title.id, paymentBody(account.id, clientActionId)),
    "duplicate_payment",
    409,
  );
  assert.equal(error.details?.entry?.id, first.id);
});

test("reexecuções sucessivas e após nova instância aplicam uma vez só", async () => {
  const { ctx, titles, entries, account, title } = await setup();
  const clientActionId = randomUUID();
  const body = paymentBody(account.id, clientActionId);
  const first = await entries.payTitle(ctx, title.id, body);
  for (let index = 0; index < 2; index += 1) {
    const error = await expectDomain(() => entries.payTitle(ctx, title.id, body), "duplicate_payment", 409);
    assert.equal(error.details?.entry?.id, first.id);
  }
  const reinstantiated = createMemoryFinancialEntryService();
  const fourth = await expectDomain(() => reinstantiated.payTitle(ctx, title.id, body), "duplicate_payment", 409);
  assert.equal(fourth.details?.entry?.id, first.id);
  const final = await snapshot(entries, titles, ctx, title.id);
  assert.equal(final.entries.filter((entry) => entry.reversalOf == null).length, 1);
  assert.deepEqual(final.title, { status: "paid", paidAmount: 60, abatementAmount: 40 });
});

test("colisão de outro ator responde client_action_conflict opaco", async () => {
  const { ctx, entries, account, title } = await setup(200);
  const clientActionId = randomUUID();
  await entries.payTitle(ctx, title.id, paymentBody(account.id, clientActionId, { abatement_amount: undefined, abatement_reason: undefined }));
  const other = actor(ctx.tenantId);
  const error = await expectDomain(
    () => entries.payTitle(other, title.id, paymentBody(account.id, clientActionId, { abatement_amount: undefined, abatement_reason: undefined })),
    "client_action_conflict",
    409,
  );
  assert.equal(error.details, undefined);
});

test("colisão de outro ator em título quitado responde 409 opaco, não 422", async () => {
  const { ctx, entries, account, title } = await setup();
  const clientActionId = randomUUID();
  await entries.payTitle(ctx, title.id, paymentBody(account.id, clientActionId));
  const other = actor(ctx.tenantId);
  const error = await expectDomain(
    () => entries.payTitle(other, title.id, paymentBody(account.id, clientActionId)),
    "client_action_conflict",
    409,
  );
  assert.equal(error.details, undefined);
});

async function prepareReaderFailure() {
  const state = await setup(200);
  const clientActionId = randomUUID();
  const body = paymentBody(state.account.id, clientActionId, { abatement_amount: undefined, abatement_reason: undefined });
  await state.entries.payTitle(state.ctx, state.title.id, body);
  return { ...state, body };
}

async function assertOpaqueReaderFailure(
  state: Awaited<ReturnType<typeof prepareReaderFailure>>,
  service: FinancialEntryService,
  sentinel: string,
) {
  const before = await snapshot(state.entries, state.titles, state.ctx, state.title.id);
  const error = await expectDomain(() => service.payTitle(state.ctx, state.title.id, state.body), "client_action_conflict", 409);
  assert.equal(error.details, undefined);
  assert.equal(JSON.stringify(error).includes(sentinel), false);
  assert.deepEqual(await snapshot(state.entries, state.titles, state.ctx, state.title.id), before);
}

test("falha do leitor de abatimento no replay responde conflito opaco e não grava", async () => {
  const state = await prepareReaderFailure();
  const abatements = getMemoryFinancialAbatementRepositoryForTests();
  const failingAbatements = Object.create(abatements) as typeof abatements & {
    findBySettlementEntry: typeof abatements.findActiveBySettlementEntry;
  };
  failingAbatements.findActiveBySettlementEntry = async () => {
    throw new Error("sentinela-abatimento");
  };
  failingAbatements.findBySettlementEntry = failingAbatements.findActiveBySettlementEntry;
  await assertOpaqueReaderFailure(
    state,
    serviceWithExtras({
      replayReader: getMemoryFinancialEntryRepositoryForTests(),
      abatementReader: failingAbatements,
    }),
    "sentinela-abatimento",
  );
});

test("falha do leitor de estorno no replay responde conflito opaco e não grava", async () => {
  const state = await prepareReaderFailure();
  const repository = getMemoryFinancialEntryRepositoryForTests();
  const failingRepository = new Proxy(repository, {
    get(target, property) {
      if (property === "findActiveReversalOf") {
        return async () => {
          throw new Error("sentinela-estorno");
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const accountRepository = getMemoryFinancialAccountRepositoryForTests();
  const service = new FinancialEntryService(
    failingRepository,
    getMemoryFinancialPeriodCloseRepositoryForTests(),
    {
      async findAccount(tenantId, accountId) {
        const account = await accountRepository.findById(tenantId, accountId);
        return account
          ? { id: account.id, name: account.name, currency: account.currency, isActive: account.isActive, openingBalance: account.openingBalance }
          : undefined;
      },
    },
    () => Promise.resolve(createMemoryFinancialTitleService()),
    undefined,
    undefined,
    { replayReader: repository, abatementReader: getMemoryFinancialAbatementRepositoryForTests() },
  );
  await assertOpaqueReaderFailure(state, service, "sentinela-estorno");
});

test("falha do leitor do detentor no replay responde conflito opaco e não grava", async () => {
  const state = await prepareReaderFailure();
  const replayReader = {
    async findActiveEntryByTitleAndClientActionId() {
      throw new Error("sentinela-detentor");
    },
  };
  await assertOpaqueReaderFailure(
    state,
    serviceWithExtras({ replayReader, abatementReader: getMemoryFinancialAbatementRepositoryForTests() }),
    "sentinela-detentor",
  );
});

test("details do replay contém somente replayed/reversed/entry", async () => {
  const { ctx, titles, entries, account, title } = await setup(200);
  const clientActionId = randomUUID();
  const body = paymentBody(account.id, clientActionId, { abatement_amount: undefined, abatement_reason: undefined });
  const first = await entries.payTitle(ctx, title.id, body);
  const before = await snapshot(entries, titles, ctx, title.id);
  const error = await expectDomain(() => entries.payTitle(ctx, title.id, body), "duplicate_payment", 409);
  assert.deepEqual(Object.keys(error.details ?? {}).sort(), ["entry", "replayed", "reversed"]);
  assert.equal(error.details?.entry?.id, first.id);
  assert.equal(error.details?.reversed, false);
  assert.deepEqual(await snapshot(entries, titles, ctx, title.id), before);
});

async function withViewerRequest(path: string): Promise<number> {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  resetAll();
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Org gate replay", modules: ["finance"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const response = await fetch(`${baseUrl}/api/v1${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": tenant.id,
        "x-user-id": randomUUID(),
        "x-role": "viewer",
      },
      body: JSON.stringify({}),
    });
    return response.status;
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    resetAll();
  }
}

test("pay sem financial_entries:create responde 403 antes do serviço", async () => {
  assert.equal(await withViewerRequest(`/financial-titles/${randomUUID()}/pay`), 403);
});

test("reverse sem financial_entries:reverse responde 403 antes do serviço", async () => {
  assert.equal(await withViewerRequest(`/financial-entries/${randomUUID()}/reverse`), 403);
});

test("amount e abatimento com mais de duas casas respondem invalid_amount_precision", async () => {
  const cases = [
    { amount: "60.001", abatement_amount: "40.00", titleAmount: 100 },
    { amount: "0.001", abatement_amount: "0.30", titleAmount: 0.3 },
    { amount: "60.00", abatement_amount: "40.001", titleAmount: 100 },
  ];
  for (const item of cases) {
    const { ctx, titles, entries, account, title } = await setup(item.titleAmount);
    const before = await snapshot(entries, titles, ctx, title.id);
    await expectDomain(
      () => entries.payTitle(ctx, title.id, paymentBody(account.id, randomUUID(), item)),
      "invalid_amount_precision",
      400,
    );
    assert.deepEqual(await snapshot(entries, titles, ctx, title.id), before);
  }
});

test("entrada inválida responde invalid_amount nos dois campos e baixa sem abatimento não muda", async () => {
  for (const amount of ["-60", "6.0e1", "abc", "Infinity"]) {
    const { ctx, titles, entries, account, title } = await setup();
    const before = await snapshot(entries, titles, ctx, title.id);
    await expectDomain(
      () => entries.payTitle(ctx, title.id, paymentBody(account.id, randomUUID(), { amount })),
      "invalid_amount",
      400,
    );
    assert.deepEqual(await snapshot(entries, titles, ctx, title.id), before);
  }
  for (const abatementAmount of ["-40", "4e1", "abc", "Infinity"]) {
    const { ctx, titles, entries, account, title } = await setup();
    const before = await snapshot(entries, titles, ctx, title.id);
    await expectDomain(
      () => entries.payTitle(ctx, title.id, paymentBody(account.id, randomUUID(), { abatement_amount: abatementAmount })),
      "invalid_amount",
      400,
    );
    assert.deepEqual(await snapshot(entries, titles, ctx, title.id), before);
  }

  const { ctx, titles, entries, account, title } = await setup(100);
  await entries.payTitle(ctx, title.id, {
    amount: "60.001",
    account_id: account.id,
    payment_method: "pix",
    client_action_id: randomUUID(),
  });
  assert.equal((await titles.get(ctx, title.id)).paidAmount, 60);
});
