import assert from "node:assert/strict";
import test from "node:test";
import { FinancialCashSessionError } from "../src/modules/financial-cash-sessions/financial-cash-session.service.js";
import { parseCashReview } from "../src/modules/financial-cash-sessions/yard-cash-review.validators.js";

function rejects(body: unknown, status: number, reason: string) {
  assert.throws(() => parseCashReview(body), (error: unknown) =>
    error instanceof FinancialCashSessionError && error.statusCode === status && error.reason === reason);
}

test("nota aceita limites e remove espacos externos", () => {
  assert.deepEqual(parseCashReview({ note: " abc " }), { note: "abc" });
  assert.deepEqual(parseCashReview({ note: "x".repeat(500) }), { note: "x".repeat(500) });
});

test("nota rejeita ausencia, tipo, espacos e tamanho fora dos limites", () => {
  for (const body of [undefined, null, [], "texto", {}, { note: null }, { note: 123 }, { note: "" }, { note: "  \n " }, { note: "ab" }, { note: "x".repeat(501) }, { note: "  ab  " }]) {
    rejects(body, 422, "cash_session_review_note_invalid");
  }
});

test("campos de valor, autoria e data sao recusados", () => {
  for (const field of ["amount", "value", "author", "reviewed_by", "reviewed_at"]) {
    rejects({ note: "nota", [field]: "forjado" }, 400, "invalid_body_field");
  }
});
