import test from "node:test";
import assert from "node:assert/strict";
import { projectBillingPaymentEvents } from "../src/modules/reports/billing/billing-payment.js";

test("recebimentos e estornos entram nas respectivas datas, com sinal", () => {
  const settlements = [{ processId: "p", yardId: "y", amount: "40.00", paidAt: new Date("2026-01-05T15:00:00Z"), reversalAt: new Date("2026-02-03T15:00:00Z") }];
  assert.deepEqual(projectBillingPaymentEvents(settlements, new Date("2026-01-01T03:00:00Z"), new Date("2026-02-01T03:00:00Z")), [{ processId: "p", yardId: "y", amount: "40.00", currency: "BRL" }]);
  assert.deepEqual(projectBillingPaymentEvents(settlements, new Date("2026-02-01T03:00:00Z"), new Date("2026-03-01T03:00:00Z")), [{ processId: "p", yardId: "y", amount: "-40.00", currency: "BRL" }]);
});
