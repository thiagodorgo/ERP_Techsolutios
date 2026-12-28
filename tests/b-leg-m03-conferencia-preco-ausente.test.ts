import assert from "node:assert/strict";
import test from "node:test";
import { projectReviewEvidence, suggestConference } from "../src/modules/release/legacy-billed-period-evidence.js";

test("revisão preserva a linha tipada sem preço e os centavos da linha precificada", () => {
  const withoutPrice = {
    kind: "ADDITIONAL",
    description: "Taxa de remoção — valor a conferir",
    quantity: "1",
    unitAmount: null,
    amount: null,
  } as const;
  const priced = {
    kind: "REMOVAL",
    description: "Reboque por quilômetro",
    quantity: "3",
    unitAmount: "12.37",
    amount: "37.11",
  } as const;

  const evidence = projectReviewEvidence("a".repeat(64), {
    signals: [],
    frozenUnpaid: false,
    openCharge: false,
    items: [withoutPrice, priced],
  });
  const expectedItems = [
    { ...withoutPrice, kindReason: null },
    { ...priced, kindReason: null },
  ];

  assert.ok(evidence);
  assert.deepEqual(evidence.items, expectedItems);
  assert.deepEqual(JSON.parse(JSON.stringify(evidence)).items, expectedItems);
  assert.equal(suggestConference(evidence, true), "nothing_received");
});
