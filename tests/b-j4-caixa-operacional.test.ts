import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { FinancialCashSessionService, type CashSessionTransaction } from "../src/modules/financial-cash-sessions/financial-cash-session.service.js";

const actor = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  roles: ["finance"],
  permissions: ["financial_entries:update"],
} as const;
const yardId = "33333333-3333-4333-8333-333333333333";
const accountId = "44444444-4444-4444-8444-444444444444";

function transaction(): CashSessionTransaction & { closed?: Record<string, unknown> } {
  const opened = {
    id: "55555555-5555-4555-8555-555555555555",
    tenantId: actor.tenantId,
    yardId,
    accountId,
    status: "open" as const,
    openingAmountCents: 10_000n,
    openedBy: actor.userId,
    openedAt: new Date("2026-12-21T09:00:00Z"),
  };
  return {
    async canAccessYard() {
      return true;
    },
    async findLinkedAccount() {
      return { isActive: true };
    },
    async findCurrent() {
      return undefined;
    },
    async findOpenForUpdate() {
      return opened;
    },
    async create() {
      return opened;
    },
    async sumCashMovements() {
      return { inflowCents: 5_000n, outflowCents: 2_000n };
    },
    async close(_tenantId, input) {
      this.closed = input;
      return { ...opened, status: "closed" as const, ...input };
    },
  };
}

describe("B-J4 caixa operacional", () => {
  it("calcula abertura + entradas - saídas e não cria ajuste", async () => {
    const tx = transaction();
    const service = new FinancialCashSessionService({ run: async (_tenantId, work) => work(tx) });
    const result = await service.close(actor, "55555555-5555-4555-8555-555555555555", {
      counted_amount: 130,
    });
    assert.equal(result.expectedAmountCents, 13_000n);
    assert.equal(result.differenceAmountCents, 0n);
    assert.ok(tx.closed);
  });

  it("diferença exige justificativa e erro não fecha a sessão", async () => {
    const tx = transaction();
    const service = new FinancialCashSessionService({ run: async (_tenantId, work) => work(tx) });
    await assert.rejects(
      () => service.close(actor, "55555555-5555-4555-8555-555555555555", { counted_amount: 120 }),
      { reason: "cash_session_difference_justification_required" },
    );
    assert.equal(tx.closed, undefined);
  });

  it("T-J4-21 centavos válidos passam e milésimos não: abertura e contagem do caixa", async () => {
    const tx = transaction();
    const received: bigint[] = [];
    const service = new FinancialCashSessionService({
      run: async (_tenantId, work) =>
        work({ ...tx, create: async (input) => (received.push(input.openingAmountCents), tx.create(input)) }),
    });
    const open = (opening_amount: unknown) => service.open(actor, { yard_id: yardId, account_id: accountId, opening_amount });
    for (const value of [1.1, 0.29, 19.99, 0]) await open(value);
    assert.deepEqual(received, [110n, 29n, 1999n, 0n]);
    for (const value of [1.105, -1, "", null, undefined, "abc"]) {
      await assert.rejects(() => open(value), { statusCode: 400, reason: "invalid_opening_amount" });
      await assert.rejects(() => service.close(actor, "55555555-5555-4555-8555-555555555555", { counted_amount: value }), {
        statusCode: 400,
        reason: "invalid_counted_amount",
      });
    }
  });

  it("abrir recusa conta inativa, conta de outro pátio, caixa já aberto e a corrida que perdeu", async () => {
    const tx = transaction();
    const opened = await tx.create({} as never);
    const cases: Array<[Partial<CashSessionTransaction>, number, string]> = [
      [{ findLinkedAccount: async () => undefined }, 422, "account_not_linked_to_yard"],
      [{ findLinkedAccount: async () => ({ isActive: false }) }, 422, "account_inactive"],
      [{ findCurrent: async () => opened }, 409, "cash_session_already_open"],
      [{ create: async () => undefined }, 409, "cash_session_already_open"],
      [{ canAccessYard: async () => false }, 404, "cash_session_not_found"],
    ];
    for (const [override, statusCode, reason] of cases) {
      const service = new FinancialCashSessionService({ run: async (_tenantId, work) => work({ ...tx, ...override }) });
      await assert.rejects(() => service.open(actor, { yard_id: yardId, account_id: accountId, opening_amount: 10 }), { statusCode, reason });
    }
  });
});
