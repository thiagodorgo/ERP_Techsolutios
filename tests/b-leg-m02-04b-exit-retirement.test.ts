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

 test("prova liga assinatura e ciência à liberação e à versão atual", async () => {
  const { evaluateYardExitProof } = await import("../src/modules/checklists/yard-exit-proof.js");
  const input = { release: { id: "r", createdAt: new Date(1000), recipientPartyId: "p", recipientVersion: 2 }, exitRun: { status: "completed", startedAt: new Date(2000) }, recipientSignature: { status: "signed" as const, attachmentPresent: true, recipientPartyId: "p", recipientVersion: 2 }, latestAcknowledgement: { recipientPartyId: "p", recipientVersion: 2 } };
  assert.equal(evaluateYardExitProof(input).status, "satisfied");
  assert.equal(evaluateYardExitProof({ ...input, exitRun: { ...input.exitRun, startedAt: new Date(0) } }).status, "not_bound_to_release");
  assert.equal(evaluateYardExitProof({ ...input, recipientSignature: { ...input.recipientSignature, attachmentPresent: false } }).status, "recipient_signature_pending");
  assert.equal(evaluateYardExitProof({ ...input, recipientSignature: { ...input.recipientSignature, recipientVersion: 1 } }).status, "signature_recipient_changed");
  assert.equal(evaluateYardExitProof({ ...input, latestAcknowledgement: { ...input.latestAcknowledgement, recipientVersion: 1 } }).status, "acknowledgement_recipient_changed");
 });

test("prova recusada exige motivo e duas testemunhas distintas", async () => {
  const { evaluateYardExitProof } = await import("../src/modules/checklists/yard-exit-proof.js");
  const proof = { release: { id: "r", createdAt: new Date(0), recipientPartyId: "p", recipientVersion: 1 }, exitRun: { status: "completed", startedAt: new Date(1) }, recipientSignature: { status: "refused" as const, attachmentPresent: false, recipientPartyId: "p", recipientVersion: 1 }, latestAcknowledgement: { recipientPartyId: "p", recipientVersion: 1, refused: true, refusalReason: "recusa", witnesses: ["", " "] } };
  assert.equal(evaluateYardExitProof(proof).status, "refusal_incomplete");
});

test("prova de divergência exige observação e recusa coerente", async () => {
  const { evaluateYardExitProof } = await import("../src/modules/checklists/yard-exit-proof.js");
  const input = { release: { id: "r", createdAt: new Date(0), recipientPartyId: "p", recipientVersion: 1 }, exitRun: { status: "completed_with_divergence", startedAt: new Date(1) }, recipientSignature: { status: "signed" as const, attachmentPresent: true, recipientPartyId: "p", recipientVersion: 1 }, latestAcknowledgement: { recipientPartyId: "p", recipientVersion: 1 } };
  assert.equal(evaluateYardExitProof(input).status, "observation_missing");
  assert.equal(evaluateYardExitProof({ ...input, latestAcknowledgement: { ...input.latestAcknowledgement, refused: true, observation: "observado" } }).status, "refusal_incomplete");
});
