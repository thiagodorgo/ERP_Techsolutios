import assert from "node:assert/strict";
import test from "node:test";

import { FinancialCashSessionService } from "../src/modules/financial-cash-sessions/financial-cash-session.service.js";
import type { CashSessionTransaction } from "../src/modules/financial-cash-sessions/financial-cash-session.repository.js";
import { YardCashSessionService } from "../src/modules/financial-cash-sessions/yard-cash-session.service.js";

const id = "55555555-5555-4555-8555-555555555555";
const actor = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  roles: ["manager"],
  permissions: ["charging:settle", "screen:impound_settlement", "screen:patios.cash", "charging:reverse_settlement"],
} as const;

test("conferência usa a nota validada, relê o acesso e devolve a marca no histórico", async () => {
  const date = new Date("2026-12-21T09:00:00Z");
  const session = {
    id, tenantId: actor.tenantId, yardId: id, accountId: id, openedAt: date, closedAt: date,
    openedBy: id, closedBy: id, status: "closed" as const, openingAmountCents: 100n, differenceAmountCents: -1n,
  };
  let permitted = true;
  let review: { by: string; at: Date; note: string } | null = null;
  const ctx = {
    findForReview: async () => ({ session, reviewedAt: review?.at ?? null }),
    canAccessYard: async () => true,
    resolveCashPermissions: async () => permitted ? actor.permissions : [],
    saveReview: async (_tenant: string, _id: string, _yard: string, by: string, note: string) => {
      review = { by, at: date, note };
      return date;
    },
    resolveScopeYards: async () => ({ organizationWide: false, yardIds: [id] }),
    findClosedSessions: async () => ({
      total: 1,
      rows: [{ ...session, yardName: "Pátio", accountName: null, openingCents: 100n, expectedCents: 100n,
        countedCents: 99n, differenceCents: -1n, differenceJustification: "Falta", previousCountedCents: null, review }],
    }),
    sumSessionFlows: async () => new Map(),
    findHistoryPeople: async () => [],
    sumToReview: async () => ({ count: 0, shortCents: 0n, overCents: 0n }),
    findUserNames: async () => new Map([[actor.userId, "Gestor"]]),
  } as unknown as CashSessionTransaction;
  const uow = { run: <T>(_tenant: string, work: (tx: CashSessionTransaction) => Promise<T>) => work(ctx) };
  const service = new YardCashSessionService(uow, new FinancialCashSessionService(uow));
  await assert.rejects(service.review(actor, id, { note: "  " }), { reason: "cash_session_review_note_invalid" });
  await assert.rejects(service.review(actor, id, { note: "nota", amount: 1 }), { reason: "invalid_body_field" });
  permitted = false;
  await assert.rejects(service.review(actor, id, { note: "nota" }), { statusCode: 403 });
  await assert.rejects(service.history(actor, {}), { statusCode: 403 });
  assert.equal(review, null);
  permitted = true;
  await assert.rejects(service.review({ ...actor, userId: id }, id, { note: "nota" }), {
    statusCode: 403, reason: "cash_session_review_own_close",
  });
  assert.equal((await service.history(actor, {})).items[0]?.review, null);
  const expected = { label: "Conferida", by: "Gestor", at: date.toISOString(), note: "nota" };
  assert.deepEqual(await service.review(actor, id, { note: " nota " }), expected);
  assert.deepEqual((await service.history(actor, {})).items[0]?.review, expected);
  await assert.rejects(service.review(actor, id, { note: "outra" }), { reason: "cash_session_already_reviewed" });
});
