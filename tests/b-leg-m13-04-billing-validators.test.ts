import test from "node:test";
import assert from "node:assert/strict";
import { parseBillingReportQuery } from "../src/modules/reports/billing/billing.validators.js";

test("F1: aceita janela civil válida e rejeita período invertido", () => {
  assert.equal(parseBillingReportQuery({view: "vehicles", from: "2026-01-01", to: "2026-01-31"}).view, "vehicles");
  assert.throws(() => parseBillingReportQuery({view: "vehicles", from: "2026-02-01", to: "2026-01-31"}));
  assert.throws(() => parseBillingReportQuery({view: "vehicles", from: "2026-02-30", to: "2026-03-01"}));
});
