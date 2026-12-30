import assert from "node:assert/strict";
import test from "node:test";
import type { FinancialEntry, CreateFinancialEntryInput } from "../src/modules/financial-entries/financial-entry.types.js";
import type { FinancialUowContext } from "../src/modules/financial-uow/financial-uow.js";

const occurredAt = new Date("2027-01-14T12:00:00Z");
const original: FinancialEntry = Object.freeze({
  id: "original", tenantId: "org", accountId: "yard-account", yardId: "yard",
  amount: 73.6, direction: "in", currency: "BRL", paymentMethod: "transfer",
  occurredAt, competencia: "2027-01", reconciled: false, createdAt: occurredAt, updatedAt: occurredAt,
});
const binding = {
  tenantId: original.tenantId, userId: "operator", entryId: original.id,
  accountId: original.accountId, amountCents: 7360, currency: original.currency, occurredAt,
};

function ledger(closed = false) {
  const calls: string[] = [];
  const entries: FinancialEntry[] = [original];
  let periodLocked = false;
  const ctx = {
    async assertPeriodOpenShared(period: string, onClosed: (p: string) => Error) {
      calls.push(`period:${period}`);
      if (closed) throw onClosed(period);
      periodLocked = true;
    },
    async reserveLedgerAccounts(accounts: string[]) {
      assert.deepEqual(accounts, [original.accountId]);
      calls.push("account");
    },
    entries: {
      async findByIdForUpdate(tenantId: string, id: string) {
        assert.equal(periodLocked, true);
        calls.push("row");
        return entries.find((item) => item.tenantId === tenantId && item.id === id);
      },
      async findActiveReversalOf(tenantId: string, id: string) {
        return entries.find((item) => item.tenantId === tenantId && item.reversalOf === id);
      },
      async create(input: CreateFinancialEntryInput) {
        assert.equal(periodLocked, true);
        calls.push("create");
        const entry = { ...input, id: "counter", reconciled: false, createdAt: occurredAt, updatedAt: occurredAt };
        entries.push(entry);
        return entry;
      },
    },
  } as unknown as FinancialUowContext;
  return { calls, ctx, entries };
}

test("T-20 · contra-lançamento mantém a conta e o original e repete pelo mesmo reversal_of", async () => {
  const { recordPayoutCounterEntryInUnit } = await import("../src/modules/financial-entries/financial-entry.service.js");
  const { ctx, calls, entries } = ledger();
  const first = await recordPayoutCounterEntryInUnit(ctx, binding);
  const replay = await recordPayoutCounterEntryInUnit(ctx, binding);
  assert.equal(first, replay);
  assert.deepEqual([first.reversalOf, first.accountId, first.amount, first.direction], ["original", "yard-account", 73.6, "out"]);
  assert.equal(entries[0], original);
  assert.equal(entries.length, 2);
  assert.equal(calls[0], "period:2027-01");
  assert.equal(calls.filter((call) => call === "create").length, 1);
});

test("T-20 · período fechado ou valor diverso recusa antes de lançar", async () => {
  const { recordPayoutCounterEntryInUnit } = await import("../src/modules/financial-entries/financial-entry.service.js");
  const closed = ledger(true);
  await assert.rejects(recordPayoutCounterEntryInUnit(closed.ctx, binding), { reason: "period_closed" });
  assert.deepEqual(closed.calls, ["period:2027-01"]);
  assert.deepEqual(closed.entries, [original]);

  const open = ledger();
  await assert.rejects(recordPayoutCounterEntryInUnit(open.ctx, { ...binding, amountCents: 7359 }), { reason: "payout_counter_mismatch" });
  assert.deepEqual(open.entries, [original]);
});

test("T-20 · valida a contrapartida antes de autorizar o envio do estorno", async () => {
  const { checkPayoutCounterEntryInUnit } = await import("../src/modules/financial-entries/financial-entry.service.js");
  const closed = ledger(true);
  await assert.rejects(checkPayoutCounterEntryInUnit(closed.ctx, binding), { reason: "period_closed" });
  assert.deepEqual(closed.entries, [original]);
  const open = ledger();
  await assert.rejects(checkPayoutCounterEntryInUnit(open.ctx, { ...binding, accountId: "manager-account" }), {
    reason: "payout_counter_mismatch",
  });
  await checkPayoutCounterEntryInUnit(open.ctx, binding);
  assert.deepEqual(open.entries, [original]);
  assert.equal(open.calls.includes("create"), false);
});
