import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyHistoricalPickup,
  type HistoricalPickupEligibilityInput,
} from "../src/modules/auction/auction-pickup-report-history-eligibility.js";

const ficha: HistoricalPickupEligibilityInput = {
  sourceTable: "veiculos",
  batchStatus: "done",
  vehicleStatus: "11",
  releasedAt: new Date("2026-08-10T03:00:00.000Z"),
  periodBlocked: false,
  issues: [],
};

test("T-ADB03: inclui ficha de situação 11 com saída física", () => {
  assert.equal(classifyHistoricalPickup(ficha), "include");
  assert.equal(classifyHistoricalPickup({ ...ficha, vehicleStatus: 11 }), "include");
});

test("T-ADB03: exclui ficha de situação 11 sem saída física", () => {
  assert.equal(classifyHistoricalPickup({ ...ficha, releasedAt: null }), "outside");
  assert.equal(classifyHistoricalPickup({ ...ficha, releasedAt: new Date(NaN) }), "outside");
});

test("T-ADB03: exclui fonte diferente, lote incompleto e outras situações", () => {
  assert.equal(classifyHistoricalPickup({ ...ficha, sourceTable: "veiculos_adicional" }), "outside");
  assert.equal(classifyHistoricalPickup({ ...ficha, batchStatus: "running" }), "outside");
  for (const vehicleStatus of [7, 8, 20, 21, "011", "11.0", null]) {
    assert.equal(classifyHistoricalPickup({ ...ficha, vehicleStatus }), "outside");
  }
});

test("T-ADB03: período bloqueado ou fora do intervalo não gera espera", () => {
  const withReview: HistoricalPickupEligibilityInput = {
    ...ficha,
    issues: [{ state: "open", severity: "review" }],
  };
  const start = new Date("2026-08-10T03:00:00.000Z");
  const end = new Date("2026-08-11T03:00:00.000Z");
  const period = { releasedFrom: start, releasedToExclusive: end };

  assert.equal(classifyHistoricalPickup(ficha, period), "include");
  assert.equal(classifyHistoricalPickup({ ...withReview, periodBlocked: true }, period), "outside");
  assert.equal(classifyHistoricalPickup({ ...withReview, releasedAt: end }, period), "outside");
  assert.equal(classifyHistoricalPickup({
    ...withReview,
    releasedAt: new Date(start.getTime() - 1),
  }, period), "outside");
});

test("T-ADB03: issue aberta de revisão ou bloqueio põe só a ficha elegível em espera", () => {
  for (const severity of ["review", "blocking"]) {
    const withOpenIssue: HistoricalPickupEligibilityInput = {
      ...ficha,
      issues: [{ state: "open", severity: "info" }, { state: "open", severity }],
    };
    assert.equal(classifyHistoricalPickup(withOpenIssue), "pending_review");
    assert.equal(classifyHistoricalPickup({ ...withOpenIssue, batchStatus: "running" }), "outside");
  }
});

test("T-ADB03: issue informativa aberta ou revisão resolvida não exclui", () => {
  const issues = [
    { state: "open", severity: "info" },
    { state: "resolved", severity: "review" },
    { state: "resolved", severity: "blocking" },
  ];
  assert.equal(classifyHistoricalPickup({ ...ficha, issues }), "include");
});
