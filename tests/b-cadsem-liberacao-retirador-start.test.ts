import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";

const complete = { recipient_name: "Pessoa", recipient_phone: "11999999999", recipient_street: "Rua A", recipient_number: "1", recipient_city: "Cidade", recipient_state: "SP" };

async function setup() {
  resetImpoundRuntimeForTests(); resetChargeRuntimeForTests(); resetReleaseRuntimeForTests();
  const tenantId = randomUUID(), processId = randomUUID(), now = new Date();
  getMemoryImpoundRepositoryForTests().seedProcessForTests({ id: processId, tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "ACTIVE_CUSTODY", originAuthority: "Autoridade", enteredAt: now, custodySeqHead: 0, createdAt: now, updatedAt: now });
  await getMemoryChargeRepositoryForTests().createManualCharge({ tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "1.00", totalAmount: "1.00", currency: "BRL", occurredAt: now });
  return { tenantId, processId, actor: { tenantId, userId: randomUUID() }, service: createMemoryReleaseService() };
}

test("start exige e grava o retirador antes de abrir", async () => {
  const w = await setup();
  await assert.rejects(w.service.start(w.actor, w.processId, {}), (error: any) => error.statusCode === 422 && error.reason === "release_recipient_incomplete");
  assert.equal(await getMemoryReleaseRepositoryForTests().getActiveReleaseView(w.tenantId, w.processId), undefined);
  const result = await w.service.start(w.actor, w.processId, complete);
  assert.equal(result.release.recipientName, complete.recipient_name);
  assert.equal(result.release.recipientPhone, complete.recipient_phone);
  assert.equal(result.release.recipientStreet, complete.recipient_street);
  assert.equal(result.release.recipientNumber, complete.recipient_number);
  assert.equal(result.release.recipientCity, complete.recipient_city);
  assert.equal(result.release.recipientState, complete.recipient_state);
});

test("edição não remove campo obrigatório de uma liberação nova", async () => {
  const w = await setup();
  await w.service.start(w.actor, w.processId, complete);
  await assert.rejects(w.service.setRecipient(w.actor, w.processId, { recipient_street: "" }), (error: any) => error.statusCode === 422 && error.reason === "release_recipient_incomplete");
});

test("registro central declara os campos de criação da liberação", async () => {
  const { readCreationRequirements } = await import("../src/modules/creation-requirements/creation-requirements.js");
  assert.deepEqual(readCreationRequirements().cadastros.impoundRelease?.exige, Object.keys(complete));
});
