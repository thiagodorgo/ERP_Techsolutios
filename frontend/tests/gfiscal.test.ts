import assert from "node:assert/strict";
import test from "node:test";
import * as fiscal from "../src/modules/finance/fiscal-documents/nfse-process-rows";

test("02c: indicadores separam pendências e agrupam andamento", () => {
  const rows = ["TO_ISSUE", "REJECTED", "STUCK", "PROCESSING", "CONFIRMED"] as const;
  assert.deepEqual(rows.filter(status => fiscal.matchesFiscalCard(status, "TO_ISSUE")), ["TO_ISSUE"]);
  assert.deepEqual(rows.filter(status => fiscal.matchesFiscalCard(status, "PROCESSING")), ["STUCK", "PROCESSING"]);
  assert.deepEqual(rows.filter(status => fiscal.matchesFiscalCard(status, null)), rows);
});
