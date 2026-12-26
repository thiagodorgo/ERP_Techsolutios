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

test("registro: aceita hash de evidencia opcional e rejeita formato invalido", async () => {
  const { parseLegacyCheckBody } = await import("../src/modules/release/legacy-billed-period-check.validators.js");
  const body = { status: "confirmed", nothing_billed: true, expected_check_id: null, other_charges: { answer: "none" } };
  assert.equal(parseLegacyCheckBody({ ...body, evidence_hash: "a".repeat(64) }).evidenceHash, "a".repeat(64));
  assert.throws(() => parseLegacyCheckBody({ ...body, evidence_hash: "bad" }));
});

test("revisao sem resumo informa sugestao manual", async () => {
  const { toLegacyCheckReviewDto } = await import("../src/modules/release/legacy-billed-period-check.dto.js");
  const dto = toLegacyCheckReviewDto({ status: "pending", block: null, history: [], legacy: { paidOn: null }, lines: [], context: undefined }, null, null, false, new Date("2026-06-20T12:00:00Z"));
  assert.equal(dto.evidence, null);
  assert.equal(dto.suggestion, "person");
});
