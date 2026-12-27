import assert from "node:assert/strict";
import test from "node:test";
import { buildFiscalDocumentRecord } from "../src/modules/fiscal/fiscal-document.repository.js";

test("reserva fiscal sem classificação vigente é recusada antes de montar o documento", () => {
  const context = { charge: { totalAmount: "1.00" }, process: {}, yardCityIbgeCode: "3550308" } as any;
  const input = { now: new Date("2026-12-26T12:00:00Z"), classification: undefined } as any;
  assert.throws(() => buildFiscalDocumentRecord(input, context), (error: any) => error.statusCode === 422 && error.reason === "fiscal_classification_missing");
  for (const classification of [{ status: "DRAFT" }, { status: "ACTIVE", effectiveFrom: "2027-01-01" }, { status: "ACTIVE", effectiveTo: "2026-12-26" }]) {
    assert.throws(() => buildFiscalDocumentRecord({ ...input, classification }, context), (error: any) => error.statusCode === 422 && error.reason === "fiscal_classification_missing");
  }
});
