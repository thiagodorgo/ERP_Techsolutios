import test from "node:test";
import assert from "node:assert/strict";
import { projectHistoricalBillingRecord } from "../src/modules/reports/billing/billing-history.adapter.js";

test("histórico desconhecido fica fora da soma e exige revisão", () => {
  assert.deepEqual(projectHistoricalBillingRecord({ sourceTable: "veiculos_itens", payload: {}, recordClass: "historical", periodState: "historical" }), { kind: "pending_review" });
});
