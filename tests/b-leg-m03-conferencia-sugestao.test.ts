import assert from "node:assert/strict";
import test from "node:test";
import { suggestConference } from "../src/modules/release/legacy-billed-period-evidence.js";

const clean = { signals: [], frozenUnpaid: false, openCharge: false } as const;
test("sugestao: nada recebido so sem sinal nenhum", () => {
  assert.equal(suggestConference(null, true), "person");
  assert.equal(suggestConference(clean, false), "person");
  assert.equal(suggestConference(clean, true), "nothing_received");
  for (const signal of ["paid_date", "title_settled", "gateway_paid", "invoice"] as const) {
    assert.equal(suggestConference({ ...clean, signals: [signal] }, true), "person", signal);
  }
  assert.equal(suggestConference({ ...clean, frozenUnpaid: true }, true), "person");
  assert.equal(suggestConference({ ...clean, openCharge: true }, true), "person");
});
