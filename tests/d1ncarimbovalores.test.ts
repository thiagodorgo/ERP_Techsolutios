import assert from "node:assert/strict";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { FinancialYardStampPrismaRepository } from "../src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.js";
import { stampRecordKey, summarizeStampAmounts } from "../src/modules/financial-yard-stamps/financial-yard-stamp.types.js";

test("F2 · detalhe soma por tipo e ID, preserva zero e indica valor indisponível", async () => {
  const first = "00000000-0000-4000-8000-000000000001";
  const second = "00000000-0000-4000-8000-000000000002";
  const missing = "00000000-0000-4000-8000-000000000003";
  const batchId = "legacy-batch";
  const tenantId = "org";
  const rows = [
    { family_id: first, type: "title", record_id: first },
    { family_id: first, type: "entry", record_id: second },
    { family_id: first, type: "entry", record_id: missing },
    { family_id: second, type: "entry", record_id: second },
    { family_id: second, type: "cheque", record_id: first },
    { family_id: second, type: "cheque", record_id: second },
  ].map((item, index) => ({
    ...item, id: String(index), batch_id: batchId, proposed_yard_id: null,
    origin: "title_propagation", proof: {}, status: "proposed",
  }));
  let amountQueries = 0;
  let transactionActive = false;
  const tx = {
    $executeRaw: async () => {},
    financialYardStampBatch: {
      findFirst: async () => ({ id: batchId, mode: "manual", status: "draft", created_at: new Date(0) }),
    },
    financialYardStampItem: { findMany: async () => rows },
    $queryRaw: async () => {
      assert.equal(transactionActive, true);
      amountQueries += 1;
      return [
        { type: "title", record_id: first, amount_cents: 15017n },
        { type: "entry", record_id: second, amount_cents: 809n },
        { type: "cheque", record_id: first, amount_cents: 311n },
        { type: "cheque", record_id: second, amount_cents: 0n },
      ];
    },
  };
  const db = {
    $transaction: async (work: (client: typeof tx) => Promise<unknown>) => {
      transactionActive = true;
      try {
        return await work(tx);
      } finally {
        transactionActive = false;
      }
    },
  } as unknown as PrismaClient;
  const detail = await new FinancialYardStampPrismaRepository(db).getBatch(tenantId, batchId);

  assert.ok(detail);
  assert.deepEqual(detail.amountsByType, {
    title: { amountCents: 15017, unavailableCount: 0 },
    entry: { amountCents: 809, unavailableCount: 1 },
    cheque: { amountCents: 311, unavailableCount: 0 },
  });
  assert.deepEqual(detail.items.map((item) => [stampRecordKey(item), item.amountCents]), [
    [`title:${first}`, 15017],
    [`entry:${second}`, 809],
    [`entry:${missing}`, null],
    [`entry:${second}`, 809],
    [`cheque:${first}`, 311],
    [`cheque:${second}`, 0],
  ]);
  assert.equal(amountQueries, 1);
});

test("P-VALOR-ACIMA-DE-TRILHOES: o resumo de uma família conserva o último centavo", () => {
  const items = Array.from({ length: 9009 }, (_, index) => ({
    type: "entry" as const,
    recordId: String(index),
    amountCents: 999_999_999_999,
  }));
  const result = summarizeStampAmounts([...items, items[0]!]);
  assert.deepEqual(result.entry, { amountCents: "9008999999990991", unavailableCount: 0 });
  assert.deepEqual(result.title, { amountCents: 0, unavailableCount: 0 });
});
