import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma } from "@prisma/client";

import type {
  CreateFinancialTitleInput,
  FinancialTitleActorContext,
} from "../src/modules/financial-titles/financial-title.types.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";

const {
  FinancialTitleService,
  buildFinancialTitleListInput,
  createMemoryFinancialTitleService,
  getMemoryFinancialTitleRepositoryForTests,
} = await import("../src/modules/financial-titles/financial-title.service.js");
const { InMemoryFinancialPeriodCloseRepository } =
  await import("../src/modules/financial-titles/financial-title.repository.js");
const { PrismaFinancialTitleRepository } =
  await import("../src/modules/financial-titles/financial-title-prisma.repository.js");

const fleetSources = ["fuel_log", "maintenance_order", "fine", "insurance_policy", "purchase_order_receipt"];

function actor(): FinancialTitleActorContext {
  return {
    tenantId: randomUUID(),
    userId: randomUUID(),
    roles: ["finance"],
    permissions: ["financial_titles:read"],
  };
}

function seed(tenantId: string, overrides: Partial<CreateFinancialTitleInput> = {}) {
  return getMemoryFinancialTitleRepositoryForTests().create({
    tenantId,
    direction: "payable",
    partyType: "supplier",
    partyName: "Fornecedor",
    amount: 10,
    currency: "BRL",
    issueDate: new Date("2026-12-01T00:00:00Z"),
    dueDate: new Date("2026-12-15T00:00:00Z"),
    status: "open",
    competencia: "2026-12",
    ...overrides,
  });
}

test("lista comum filtra as cinco origens da Frota antes do offset e mantém a resposta sem filtro", async () => {
  const context = actor();
  const service = createMemoryFinancialTitleService();
  const fleet = await Promise.all(fleetSources.map((sourceType) => seed(context.tenantId, { sourceType })));
  const other = await seed(context.tenantId, { sourceType: "other_source" });
  const manual = await seed(context.tenantId);

  const pages = await Promise.all([0, 2, 4, 6].map((offset) =>
    service.list(context, { source_group: "fleet", limit: "2", offset: String(offset) }),
  ));
  assert.deepEqual(pages.map(({ total, limit, offset, items }) => [total, limit, offset, items.length]), [
    [5, 2, 0, 2], [5, 2, 2, 2], [5, 2, 4, 1], [5, 2, 6, 0],
  ]);
  assert.deepEqual(
    pages.flatMap(({ items }) => items.map(({ id }) => id)).sort(),
    fleet.map(({ id }) => id).sort(),
  );

  const unfiltered = await service.list(context, { limit: "10" });
  assert.deepEqual(Object.keys(unfiltered).sort(), ["items", "limit", "offset", "total"]);
  assert.equal(unfiltered.total, 7);
  assert.deepEqual(unfiltered.items.map(({ id }) => id).sort(), [...fleet, other, manual].map(({ id }) => id).sort());

  const unknown = await service.list(context, { source_group: "unknown" });
  assert.equal(unknown.total, 0);
  assert.deepEqual(unknown.items, []);
});

test("vista em aberto combina origem, lado, status e vencimento e agrega o recorte inteiro", async () => {
  const context = actor();
  const service = createMemoryFinancialTitleService();
  const first = await seed(context.tenantId, { sourceType: "fine", amount: 12.34, dueDate: new Date("2026-12-10") });
  const second = await seed(context.tenantId, { sourceType: "fuel_log", amount: 56.78 });
  await seed(context.tenantId, { sourceType: "other_source", dueDate: new Date("2026-12-02") });
  await seed(context.tenantId, { sourceType: "maintenance_order", status: "scheduled" });
  await seed(context.tenantId, { sourceType: "insurance_policy", direction: "receivable" });
  await seed(context.tenantId, { sourceType: "fuel_log", dueDate: new Date("2027-01-01") });

  const query = {
    source_group: "fleet", view: "payable_open", status: "open", from: "2026-12-01", to: "2026-12-31", limit: "1",
  };
  const initial = await service.list(context, query);
  const next = await service.list(context, { ...query, offset: "1" });
  assert.equal(initial.total, 2);
  assert.equal(next.total, 2);
  assert.deepEqual(initial.items.map(({ id }) => id), [first.id]);
  assert.deepEqual(next.items.map(({ id }) => id), [second.id]);
  assert.deepEqual(initial.aggregate, { count: 2, amountCents: 6912, paidCents: 0, balanceCents: 6912 });
  assert.deepEqual(next.aggregate, initial.aggregate);
});

test("Prisma envia o mesmo filtro à busca paginada e à contagem da lista comum", async () => {
  const context = actor();
  const findMany = test.mock.fn(async (_args: Prisma.FinancialTitleFindManyArgs) => []);
  const count = test.mock.fn(async (_args: Prisma.FinancialTitleCountArgs) => 4);
  const client = { financialTitle: { findMany, count } } as unknown as Prisma.TransactionClient;
  const repository = new PrismaFinancialTitleRepository(client);

  const page = await repository.list(buildFinancialTitleListInput(context, {
    source_group: "fleet", direction: "payable", limit: "2", offset: "2",
  }));
  const where = {
    tenant_id: context.tenantId,
    deleted_at: null,
    AND: [{ direction: "payable" }, { source_type: { in: fleetSources } }],
  };
  assert.deepEqual(findMany.mock.calls[0]?.arguments[0], {
    where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: 2, skip: 2,
  });
  assert.deepEqual(count.mock.calls[0]?.arguments[0], { where });
  assert.deepEqual(page, { items: [], total: 4, limit: 2, offset: 2 });
});

test("Prisma aplica a origem no SQL da vista e do agregado, inclusive quando o offset esgota a página", async () => {
  const queryRaw = test.mock.fn(async (strings: TemplateStringsArray, ..._values: unknown[]) =>
    strings[0].includes("AS row_count")
      ? [{ row_count: 2, amount_cents: "6912", paid_cents: "0", abatement_cents: "0" }]
      : [],
  );
  const client = { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient;
  const service = new FinancialTitleService(
    new PrismaFinancialTitleRepository(client), new InMemoryFinancialPeriodCloseRepository(), async () => true,
  );

  const context = actor();
  const result = await service.list(context, { source_group: "fleet", view: "payable_open", offset: "2", limit: "2" });
  const [page, aggregate] = queryRaw.mock.calls.map(({ arguments: args }) => args[1] as Prisma.Sql);
  assert.match(page.sql, /source_type = ANY\(\?::text\[\]\)/);
  assert.match(aggregate.sql, /source_type = ANY\(\?::text\[\]\)/);
  assert.deepEqual(page.values.find((value) => Array.isArray(value) && value.includes("fuel_log")), fleetSources);
  assert.deepEqual(aggregate.values.slice(1), page.values.slice(1));
  assert.equal(page.values[0], context.tenantId);
  assert.equal(aggregate.values[0], context.tenantId);
  const [, , dueDateOrder, ...pagination] = queryRaw.mock.calls[0].arguments;
  assert.match((dueDateOrder as Prisma.Sql).sql, /due_date/);
  assert.deepEqual(pagination, [2, 2]);
  assert.deepEqual(result, {
    items: [], total: 2, limit: 2, offset: 2, aggregate: { count: 2, amountCents: 6912, paidCents: 0, balanceCents: 6912 },
  });
});
