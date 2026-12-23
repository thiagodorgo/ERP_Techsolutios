import assert from "node:assert/strict";
import test from "node:test";

import { LegacyReconciliationError, reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

function plantedSnapshot() {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.money[0]!.target.paidCents = "975";
  return snapshot;
}

test("B-LEG-M14-09 diferença explicada exige valor original exato, justificativa e aceite", () => {
  const snapshot = plantedSnapshot();
  snapshot.moneyExplanations = [{
    field: "paid",
    originalDifferenceCents: "25",
    justification: "Ajuste sintético de conferência aprovado antes do corte.",
    acceptedBy: "synthetic-acceptor",
  }];

  const report = reconcileLegacySnapshot(snapshot);

  assert.equal(report.status, "ready");
  assert.deepEqual(report.blockers, []);
  assert.equal(report.money.unexplainedDifferenceCents, "0");
  assert.equal(report.money.totals.paid.differenceCents, "25");
  assert.equal(report.money.explanations.length, 1);
  assert.equal(report.money.explanations[0]!.field, "paid");
  assert.equal(report.money.explanations[0]!.differenceCents, "25");
  assert.equal(report.money.explanations[0]!.justification, "Ajuste sintético de conferência aprovado antes do corte.");
  assert.match(report.money.explanations[0]!.acceptedByRef, /^sha256:[0-9a-f]{24}$/);
  assert.equal(JSON.stringify(report).includes("synthetic-acceptor"), false);
});

test("B-LEG-M14-09 explicação com valor diferente do original falha fechado (nunca tolerância automática)", () => {
  const snapshot = plantedSnapshot();
  snapshot.moneyExplanations = [{
    field: "paid",
    originalDifferenceCents: "24",
    justification: "Tentativa de explicar valor errado.",
    acceptedBy: "synthetic-acceptor",
  }];

  assert.throws(
    () => reconcileLegacySnapshot(snapshot),
    (error: unknown) => error instanceof LegacyReconciliationError
      && error.reason === "invalid_reconciliation_input"
      && error.message.includes("explanation_value_mismatch"),
  );
});

test("B-LEG-M14-09 explicação sem justificativa falha fechado", () => {
  const snapshot = plantedSnapshot();
  snapshot.moneyExplanations = [{
    field: "paid",
    originalDifferenceCents: "25",
    justification: "   ",
    acceptedBy: "synthetic-acceptor",
  }];

  assert.throws(
    () => reconcileLegacySnapshot(snapshot),
    (error: unknown) => error instanceof LegacyReconciliationError && error.message.includes("explanation_justification_required"),
  );
});

test("B-LEG-M14-09 explicação sem aceite falha fechado", () => {
  const snapshot = plantedSnapshot();
  snapshot.moneyExplanations = [{
    field: "paid",
    originalDifferenceCents: "25",
    justification: "Ajuste sintético sem aceite.",
    acceptedBy: "",
  }];

  assert.throws(
    () => reconcileLegacySnapshot(snapshot),
    (error: unknown) => error instanceof LegacyReconciliationError && error.message.includes("explanation_acceptance_required"),
  );
});

test("B-LEG-M14-09 explicação de campo sem diferença falha fechado", () => {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.moneyExplanations = [{
    field: "paid",
    originalDifferenceCents: "0",
    justification: "Explicação sem diferença plantada.",
    acceptedBy: "synthetic-acceptor",
  }];

  assert.throws(
    () => reconcileLegacySnapshot(snapshot),
    (error: unknown) => error instanceof LegacyReconciliationError && error.message.includes("explanation_without_difference"),
  );
});

test("B-LEG-M14-09 explicação parcial mantém o restante bloqueado e visível", () => {
  const snapshot = plantedSnapshot();
  snapshot.money[0]!.target.balanceCents = "90";
  snapshot.moneyExplanations = [{
    field: "paid",
    originalDifferenceCents: "25",
    justification: "Ajuste sintético de conferência aprovado antes do corte.",
    acceptedBy: "synthetic-acceptor",
  }];

  const report = reconcileLegacySnapshot(snapshot);

  assert.equal(report.status, "blocked");
  assert.equal(report.money.unexplainedDifferenceCents, "10");
  assert.deepEqual(report.blockers, [
    { code: "MONEY_UNEXPLAINED", dimension: "money.balance", differenceCents: "10" },
  ]);
});

test("B-LEG-M14-09 duas explicações do mesmo campo falham fechado", () => {
  const snapshot = plantedSnapshot();
  const explanation = {
    field: "paid" as const,
    originalDifferenceCents: "25",
    justification: "Ajuste sintético de conferência aprovado antes do corte.",
    acceptedBy: "synthetic-acceptor",
  };
  snapshot.moneyExplanations = [explanation, { ...explanation }];

  assert.throws(
    () => reconcileLegacySnapshot(snapshot),
    (error: unknown) => error instanceof LegacyReconciliationError && error.message.includes("duplicate_explanation_field"),
  );
});
