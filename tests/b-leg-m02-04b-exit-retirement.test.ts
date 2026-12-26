import assert from "node:assert/strict";
import test from "node:test";
import { assertYardExitAcknowledgement } from "../src/modules/checklists/checklist.service.js";

test("ciência de saída sem divergência aceita observação vazia", () => {
  const context = {
    recipientPartyId: "person",
    comparison: { entryRunId: "entry", exitRunId: "exit", entryStatus: "completed", exitStatus: "pending_acknowledgement", state: "comparable" as const, differences: [], acknowledgementStatus: "pending" as const },
  };
  assert.doesNotThrow(() => assertYardExitAcknowledgement(context, { message: "Ciente", metadata: { recipientPartyId: "person" } }));
});

test("ciência de saída com divergência exige observação", () => {
  const context = {
    recipientPartyId: "person",
    comparison: { entryRunId: "entry", exitRunId: "exit", entryStatus: "completed", exitStatus: "pending_acknowledgement", state: "comparable" as const, differences: [{ componentKey: "estado", label: "Estado", entryValue: "S", exitValue: "N" }], acknowledgementStatus: "pending" as const },
  };
  assert.throws(() => assertYardExitAcknowledgement(context, { message: "Ciente", metadata: { recipientPartyId: "person" } }), /Divergence requires an observation/);
});
