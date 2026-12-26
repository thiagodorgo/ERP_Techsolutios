import assert from "node:assert/strict";
import test from "node:test";
import { PrismaCashOutPaymentUow } from "../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js";

test("soma diária inclui destinos diferentes", async () => {
  let sql = "";
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray) => { sql = parts.join("?"); return [{ cents: 2300n }]; },
  };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) };
  const result = await new PrismaCashOutPaymentUow(client as never).run("tenant", (ctx) => ctx.sumCashOutsByDestinationDay("tenant", "yard", "SİMİT CENTRAL", new Date("2026-12-25T03:00:00Z"), new Date("2026-12-26T03:00:00Z")));
  assert.equal(result, 2300n);
  assert.doesNotMatch(sql, /regexp_replace\(destination/);
});
