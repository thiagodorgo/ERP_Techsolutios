import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryReleaseRepository } from "../src/modules/release/release.repository.js";
import { evaluateYardExitProof } from "../src/modules/checklists/yard-exit-proof.js";

async function scenario() {
  const events: string[] = [];
  const impound = {
    findProcessById: async () => ({ id: "process" }),
    applyTransition: async () => undefined,
    appendEvent: async (input: { event: { type: string } }) => { events.push(input.event.type); },
  };
  const repo = new InMemoryReleaseRepository(impound as never, {} as never);
  const view = await repo.startReleaseAtomic({ tenantId: "tenant", processId: "process", expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [], occurredAt: new Date(), chargeBasis: {} as never });
  const input = { tenantId: "tenant", processId: "process", releaseId: view.release.id };
  return { repo, events, input };
}

test("primeira escolha não cria troca; assinatura atual vale e troca real invalida", async () => {
  const { repo, events, input } = await scenario();
  const selected = await repo.setRecipient({ ...input, recipientPartyId: "pessoa-a", recipientName: "Pessoa A", recipientDocument: "111" });
  const version = selected.recipientVersion ?? 0;
  const proof = { release: { id: selected.id, createdAt: selected.createdAt, recipientPartyId: selected.recipientPartyId, recipientVersion: version }, exitRun: { status: "completed", startedAt: new Date(selected.createdAt.getTime() + 1) }, recipientSignature: { status: "signed" as const, attachmentPresent: true, recipientPartyId: "pessoa-a", recipientVersion: version }, latestAcknowledgement: { recipientPartyId: "pessoa-a", recipientVersion: version } };
  assert.equal(evaluateYardExitProof(proof).status, "satisfied");
  const changed = await repo.setRecipient({ ...input, recipientPartyId: "pessoa-b", recipientName: "Pessoa B", recipientDocument: "222" });
  assert.equal(evaluateYardExitProof({ ...proof, release: { ...proof.release, recipientPartyId: changed.recipientPartyId, recipientVersion: changed.recipientVersion ?? 0 } }).status, "signature_recipient_changed");
  assert.equal(version, 0);
  assert.deepEqual(events, ["RELEASE_RECIPIENT_CHANGED"]);
});

test("repetição, documento, pessoa e apagar seguido de preencher atualizam versão e prova", async () => {
  const { repo, events, input } = await scenario();
  const first = await repo.setRecipient({ ...input, recipientPartyId: "a", recipientName: "A", recipientDocument: "111" });
  const version = first.recipientVersion ?? 0;
  const proof = { release: { id: first.id, createdAt: first.createdAt, recipientPartyId: "a", recipientVersion: version }, exitRun: { status: "completed", startedAt: new Date(first.createdAt.getTime() + 1) }, recipientSignature: { status: "signed" as const, attachmentPresent: true, recipientPartyId: "a", recipientVersion: version }, latestAcknowledgement: { recipientPartyId: "a", recipientVersion: version } };
  const verdict = (r: typeof first) => evaluateYardExitProof({ ...proof, release: { ...proof.release, recipientPartyId: r.recipientPartyId, recipientVersion: r.recipientVersion ?? 0 } }).status;
  assert.equal(verdict(first), "satisfied");
  const same = await repo.setRecipient({ ...input, recipientPartyId: "a", recipientName: "A", recipientDocument: "111" });
  assert.equal(same.recipientVersion ?? 0, 0);
  assert.equal(verdict(same), "satisfied");
  const document = await repo.setRecipient({ ...input, recipientPartyId: "a", recipientDocument: "222" });
  assert.equal(document.recipientVersion, 1);
  assert.equal(verdict(document), "signature_recipient_changed");
  const person = await repo.setRecipient({ ...input, recipientPartyId: "b", recipientName: "B", recipientDocument: "333" });
  assert.equal(person.recipientVersion, 2);
  assert.equal(verdict(person), "signature_recipient_changed");
  const cleared = await repo.setRecipient({ ...input, recipientName: "", recipientDocument: "" });
  assert.equal(cleared.recipientVersion, 3);
  assert.equal(verdict(cleared), "signature_recipient_changed");
  const refilled = await repo.setRecipient({ ...input, recipientPartyId: "a", recipientName: "A", recipientDocument: "111" });
  assert.equal(refilled.recipientVersion, 3);
  assert.equal(verdict(refilled), "signature_recipient_changed");
  assert.equal(events.length, 3);
});
