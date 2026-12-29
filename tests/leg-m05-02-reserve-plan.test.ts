import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";

import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import { PrismaPayoutAllocationRepository } from "../src/modules/payouts/payout-allocation-prisma.repository.js";
import type { PayoutDestinationCandidate } from "../src/modules/payouts/payout-allocation.types.js";

const repository = new PrismaPayoutAllocationRepository();
const businessAt = new Date("2026-12-28T12:00:00.000Z");
const organization = {
  id: "organization", kind: "ORGANIZATION", status: "ACTIVE",
  accountConfirmed: true, paymentAccountRef: "acct-organization",
} as const;
const platform = { ...organization, id: "platform", kind: "PLATFORM", paymentAccountRef: "acct-platform" } as const;
const keys = { tenantId: "tenant", intentId: "intent", processId: "process", yardId: "yard" };
const calculation = {
  serviceDueCents: 10_000n, gatewayFeeCents: 0n, invoiceRate: "5", municipalRate: "2",
  platformMarginRate: "0", yardActive: true, rule: null, profileShares: [],
} as const;
const input = { ...keys, yardActive: true, rule: null, plan: calculatePayoutPlan(calculation) };

function fakeExecutor(destinations: Array<PayoutDestinationCandidate & { id: string }>) {
  let existing: { id: string } | null = null;
  const intent = { created_at: businessAt, yard_id: keys.yardId };
  const calls: string[] = [];
  const charges: Prisma.PayoutChargeUncheckedCreateInput[] = [];
  const parts: Prisma.PayoutAllocationCreateManyInput[] = [];
  const holds: Prisma.PayoutHoldCreateManyInput[] = [];
  const tx = {
    async $queryRaw(sql: TemplateStringsArray, ...params: unknown[]) {
      const statement = sql.join("?");
      if (statement.includes("FOR UPDATE OF i")) {
        calls.push("lock");
        assert.deepEqual(params, ["tenant", "process", "tenant", "intent"]);
        return [intent];
      }
      assert.match(statement, /FROM payout_recipients/);
      calls.push("destinations");
      const [tenantId, needsPlatform] = params;
      assert.equal(tenantId, keys.tenantId);
      return destinations.filter(({ kind }) => kind === "ORGANIZATION" || (kind === "PLATFORM" && needsPlatform));
    },
    payoutCharge: {
      async findUnique({ where }: Prisma.PayoutChargeFindUniqueArgs) {
        calls.push("find");
        assert.deepEqual(where, { tenant_id_intent_id: { tenant_id: "tenant", intent_id: "intent" } });
        return existing;
      },
      async create({ data }: { data: Prisma.PayoutChargeUncheckedCreateInput }) {
        calls.push("charge");
        charges.push(data);
        existing = { id: "charge" };
        return existing;
      },
    },
    payoutAllocation: {
      async createMany({ data }: { data: Prisma.PayoutAllocationCreateManyInput[] }) {
        calls.push("parts");
        parts.push(...data);
      },
    },
    payoutHold: {
      async createMany({ data }: { data: Prisma.PayoutHoldCreateManyInput[] }) {
        calls.push("holds");
        holds.push(...data);
      },
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, intent, calls, charges, parts, holds };
}

test("T-30 · ORGANIZATION ausente ou inapta recusa antes de qualquer escrita", async () => {
  for (const destinations of [
    [], [platform], [{ ...organization, status: "INACTIVE" as const }],
    [{ ...organization, accountConfirmed: false }], [{ ...organization, paymentAccountRef: "  " }],
  ]) {
    const { tx, charges, parts, holds, calls } = fakeExecutor(destinations);
    await assert.rejects(repository.reservePlan(tx, input), { message: "organization_recipient_required" });
    assert.deepEqual([charges, parts, holds], [[], [], []]);
    assert.deepEqual(calls, ["lock", "find", "destinations"]);
  }
});

test("T-30 · margem zero dispensa PLATFORM e a repetição retorna a cabeça sem escritas", async () => {
  const destinations = [organization];
  const { tx, intent, charges, parts, holds, calls } = fakeExecutor(destinations);
  assert.equal(await repository.reservePlan(tx, input), "charge");

  destinations.length = 0;
  intent.yard_id = "current-yard";
  assert.equal(await repository.reservePlan(tx, input), "charge");
  assert.deepEqual(calls, ["lock", "find", "destinations", "charge", "parts", "holds", "lock", "find"]);
  assert.equal(charges.length, 1);
  assert.equal(charges[0]?.rule_business_at, businessAt);
  assert.deepEqual([charges[0]?.tax_invoice_amount, charges[0]?.tax_municipal_amount], ["5.00", "2.00"]);
  assert.deepEqual(parts.map((part) => [part.recipient_id, part.payment_account_ref, part.amount]), [
    ["organization", "acct-organization", "7.00"],
  ]);
  assert.deepEqual(holds.map((hold) => [hold.due_recipient_id, hold.amount, hold.remaining_amount]), [
    [null, "93.00", "93.00"],
  ]);
});

test("T-PLAT-02/03 · margem interna sem conta fecha o livro e conserva o replay", async () => {
  const plan = calculatePayoutPlan({ ...calculation, platformMarginRate: "2.345" });
  const withMargin = { ...input, plan };
  const internal = { ...platform, accountConfirmed: false, paymentAccountRef: null };
  const eligible = fakeExecutor([organization, internal]);
  assert.equal(await repository.reservePlan(eligible.tx, withMargin), "charge");
  assert.equal(await repository.reservePlan(eligible.tx, withMargin), "charge");
  assert.equal(eligible.charges.length, 1);
  assert.equal(eligible.charges[0]?.gross_amount, "102.35");
  assert.deepEqual(eligible.parts.map((part) => [part.kind, part.recipient_id, part.payment_account_ref, part.amount]), [
    ["RESIDUAL", "organization", "acct-organization", "7.00"],
    ["PLATFORM_MARGIN", "platform", null, "2.35"],
  ]);
  assert.deepEqual(eligible.holds.map((hold) => [hold.amount, hold.remaining_amount]), [["93.00", "93.00"]]);
  assert.equal(plan.allocations.reduce((total, part) => total + part.amountCents, 0n) +
    plan.holds.reduce((total, hold) => total + hold.amountCents, 0n), plan.grossCents);
});

test("T-PLAT-02 · margem positiva recusa plataforma externa, pendente ou com confirmação", async () => {
  const plan = calculatePayoutPlan({ ...calculation, platformMarginRate: "1" });
  for (const invalid of [
    platform,
    { ...platform, paymentAccountRef: null },
    { ...platform, status: "PENDING_ACCOUNT" as const, paymentAccountRef: null, accountConfirmed: false },
    { ...platform, paymentAccountRef: "", accountConfirmed: false },
  ]) {
    const { tx, charges, parts, holds } = fakeExecutor([organization, invalid]);
    await assert.rejects(repository.reservePlan(tx, { ...input, plan }), { message: "platform_recipient_required" });
    assert.deepEqual([charges, parts, holds], [[], [], []]);
  }
});

test("base zero conserva RESIDUAL e omite hold sem saldo", async () => {
  const { tx, parts, holds } = fakeExecutor([organization]);
  const plan = calculatePayoutPlan({ ...calculation, invoiceRate: "100", municipalRate: "0" });
  assert.equal(plan.holds[0]?.amountCents, 0n);
  await repository.reservePlan(tx, { ...input, plan });
  assert.deepEqual(parts.map((part) => [part.kind, part.amount]), [["RESIDUAL", "100.00"]]);
  assert.deepEqual(holds, []);
});
