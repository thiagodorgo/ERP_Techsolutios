import assert from "node:assert/strict";
import test from "node:test";

import { evaluateYardExitProof } from "../src/modules/checklists/yard-exit-proof.js";

const startedAt = new Date("2026-01-15T12:00:00.000Z");
const currentRecipient = { recipientPartyId: "retirante", recipientVersion: 2 };
const release = { id: "liberacao", createdAt: startedAt, ...currentRecipient };
const exitRun = { status: "completed", startedAt };
const recipientSignature = {
  status: "signed" as const,
  attachmentPresent: true,
  ...currentRecipient,
};
const latestAcknowledgement = { ...currentRecipient };
const proof = { release, exitRun, recipientSignature, latestAcknowledgement };

test("T-16 aceita liberação criada no mesmo milissegundo em que a saída começou", () => {
  assert.deepEqual(evaluateYardExitProof(proof), { satisfied: true, status: "satisfied" });
});

test("T-16 rejeita liberação criada 1 ms depois do início da saída", () => {
  const createdAt = new Date(startedAt.getTime() + 1);

  assert.deepEqual(
    evaluateYardExitProof({ ...proof, release: { ...release, createdAt } }),
    { satisfied: false, status: "not_bound_to_release" },
  );
});

test("T-16 exige ciência mesmo com assinatura atual e saída sem divergência", () => {
  assert.deepEqual(
    evaluateYardExitProof({ release, exitRun, recipientSignature }),
    { satisfied: false, status: "acknowledgement_pending" },
  );
});

test("T-16 rejeita somente a ciência de versão anterior com assinatura atual", () => {
  assert.deepEqual(
    evaluateYardExitProof({
      ...proof,
      latestAcknowledgement: { ...latestAcknowledgement, recipientVersion: 1 },
    }),
    { satisfied: false, status: "acknowledgement_recipient_changed" },
  );
});

test("T-16 rejeita somente a assinatura de versão anterior com ciência atual", () => {
  assert.deepEqual(
    evaluateYardExitProof({
      ...proof,
      recipientSignature: { ...recipientSignature, recipientVersion: 1 },
    }),
    { satisfied: false, status: "signature_recipient_changed" },
  );
});

test("T-16 exige observação com conteúdo na saída com divergência", () => {
  assert.deepEqual(
    evaluateYardExitProof({
      ...proof,
      exitRun: { ...exitRun, status: "completed_with_divergence" },
      latestAcknowledgement: { ...latestAcknowledgement, observation: "   " },
    }),
    { satisfied: false, status: "observation_missing" },
  );
});
