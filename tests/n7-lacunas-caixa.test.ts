import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { mountHistory, parseHistoryQuery } from "../src/modules/financial-cash-sessions/yard-cash-movements.js";
import type { CashSessionTransaction } from "../src/modules/financial-cash-sessions/financial-cash-session.repository.js";
import type { FinancialCashSessionActor } from "../src/modules/financial-cash-sessions/financial-cash-session.types.js";

test("histórico recusa pátio fora do alcance antes de consultar dados", async () => {
  const yardA = randomUUID();
  const yardB = randomUUID();
  let consultas = 0;
  const ctx = new Proxy({}, { get() { consultas += 1; throw new Error("consulta inesperada"); } }) as CashSessionTransaction;
  const actor = { tenantId: randomUUID(), userId: randomUUID() } as FinancialCashSessionActor;
  await assert.rejects(
    () => mountHistory(ctx, actor, { organizationWide: false, yardIds: [yardA] }, parseHistoryQuery({ yard_id: yardB })),
    (erro: unknown) => typeof erro === "object" && erro !== null && "statusCode" in erro && erro.statusCode === 404 && "reason" in erro && erro.reason === "cash_session_not_found",
  );
  assert.equal(consultas, 0);
});
