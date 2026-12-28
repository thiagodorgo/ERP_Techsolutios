import assert from "node:assert/strict";
import test from "node:test";

import type { Prisma } from "@prisma/client";

import type { FinancialYardStampPrismaRepository } from "../src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.js";
import { FinancialYardStampService } from "../src/modules/financial-yard-stamps/financial-yard-stamp.service.js";
import type { StampFamily, StampItemType } from "../src/modules/financial-yard-stamps/financial-yard-stamp.types.js";

const actor = { tenantId: "tenant", userId: "user", permissions: [] };
const account = "00000000-0000-4000-8000-000000000001";
const party = "00000000-0000-4000-8000-000000000002";
const date = "2026-12-01";

function family(recordId: string, certain: boolean, oldAccount = false): StampFamily {
  return {
    familyId: recordId,
    yardId: certain || oldAccount ? "yard" : null,
    unlinkedAccountId: oldAccount ? account : null,
    origin: "manual_settlement",
    proof: {},
    items: [{ type: "entry", recordId }],
    certain,
    reason: oldAccount ? "account_not_linked" : null,
    amountCents: 0,
    personId: party,
    accountId: account,
    occurredAt: date,
  };
}

test("F2 memória · mesma classificação nos cartões e na fila antes da página", async () => {
  const candidates = [
    { type: "entry", recordId: "certain", companyDecided: false, amount: 101n, account, party, date },
    { type: "entry", recordId: "company", companyDecided: true, amount: 204n, account, party, date },
    { type: "entry", recordId: "old", companyDecided: false, amount: 309n, account, party, date },
    { type: "entry", recordId: "unknown", companyDecided: false, amount: 413n, account, party, date },
    { type: "title", recordId: "other-type", companyDecided: false, amount: 500n, account, party, date },
    { type: "entry", recordId: "other-party", companyDecided: false, amount: 600n, account, party: "other", date },
    { type: "entry", recordId: "other-account", companyDecided: false, amount: 700n, account: "other", party, date },
    { type: "entry", recordId: "other-day", companyDecided: false, amount: 800n, account, party, date: "2026-12-02" },
  ];
  const tx = {
    userAccessScope: { findMany: async () => [{ id: "org", scope_type: "ORGANIZATION" }] },
    $queryRaw: async (query: Prisma.Sql | TemplateStringsArray, ...args: unknown[]) => {
      if ("raw" in query) {
        const amounts = new Set(args.filter(Array.isArray).flat());
        return candidates.filter((item) => amounts.has(item.recordId))
          .map((item) => ({ type: item.type, record_id: item.recordId, amount_cents: item.amount }));
      }
      assert.ok(query.sql.includes("record.account_id") && query.sql.includes("title.party_id"));
      assert.ok(query.sql.includes("record.occurred_at >=") && query.sql.includes("record.occurred_at <"));
      const filtered = candidates.filter((item) =>
        item.type === query.values[0] && item.account === account && item.party === party && item.date === date);
      assert.ok(query.values.includes(account) && query.values.includes(party) && query.values.includes(date));
      if (query.sql.includes('AS "companyDecided"')) {
        return filtered.map(({ type, recordId, companyDecided }) => ({ type, recordId, companyDecided }));
      }
      return filtered.filter((item) => !item.companyDecided)
        .slice(0, Number(query.values.at(-1)))
        .map(({ type, recordId }) => ({ type, recordId }));
    },
  };
  const repository = { withBudget: async (_tenant: string, read: (transaction: typeof tx) => unknown) => read(tx) };
  const service = new FinancialYardStampService(repository as unknown as FinancialYardStampPrismaRepository);
  Object.defineProperty(service, "assembleFamilies", {
    value: async () => [family("certain", true), family("company", true), family("old", false, true), family("unknown", false)],
  });
  const query = { type: "entry" as StampItemType, account_id: account, party_id: party, from: date, to: date, limit: "1" };
  const list = (category: string, offset = "0") => service.listPendingRecords(actor, { ...query, category, offset });

  assert.deepEqual(await list("company"), {
    records: [{ type: "entry", recordId: "company", category: "company", amountCents: 204, unlinkedAccountId: null }],
    nextOffset: null,
  });
  assert.deepEqual(await list("certain"), {
    records: [{ type: "entry", recordId: "certain", category: "certain", amountCents: 101, unlinkedAccountId: null }],
    nextOffset: null,
  });
  assert.deepEqual(await list("to_decide"), {
    records: [{ type: "entry", recordId: "old", category: "to_decide", amountCents: 309, unlinkedAccountId: account }],
    nextOffset: 1,
  });
  assert.deepEqual(await list("to_decide", "1"), {
    records: [{ type: "entry", recordId: "unknown", category: "to_decide", amountCents: 413, unlinkedAccountId: null }],
    nextOffset: null,
  });
  const summary = () => service.listPendingCategories(actor, query);
  assert.deepEqual(await summary(), { categories: [
    { category: "certain", count: 1, amountCents: 101 },
    { category: "to_decide", count: 2, amountCents: 722 },
    { category: "company", count: 1, amountCents: 204 },
  ] });
  assert.deepEqual(await service.listPendingCategories(actor, { ...query, category: "to_decide" }), {
    categories: [{ category: "to_decide", count: 2, amountCents: 722 }],
  });

  candidates[1]!.companyDecided = false;
  assert.deepEqual(await list("company"), { records: [], nextOffset: null });
  assert.deepEqual((await summary()).categories.map(({ category, count, amountCents }) => [category, count, amountCents]),
    [["certain", 2, 305], ["to_decide", 2, 722], ["company", 0, 0]]);
});
