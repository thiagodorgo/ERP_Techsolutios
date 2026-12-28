import assert from "node:assert/strict";
import test from "node:test";

import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import {
  applyFiscalCancellationStatus,
  applyNationalCancellationEvent,
} from "../src/modules/fiscal/providers/national/national-nfse.contract.js";

const issuedAt = new Date("2026-12-01T12:00:00Z");
const eventAt = new Date("2026-12-02T12:00:00Z");
const replayAt = new Date("2026-12-03T12:00:00Z");
const cancelling: FiscalDocument = Object.freeze({
  id: "nfse-1",
  tenantId: "org-1",
  processId: "process-1",
  chargeId: "charge-1",
  yardId: "yard-1",
  documentType: "NFSE",
  status: "CANCELLING",
  number: "42",
  accessKey: "1".repeat(50),
  totalAmount: "100.00",
  currency: "BRL",
  recipientRole: "OWNER",
  recipientSnapshot: {
    role: "OWNER", partyId: "party-1", displayName: "Tomador sintético", documentType: "CPF",
    documentKey: "00000000000", street: "Rua sintética", number: "1", neighborhood: "Centro",
    city: "São Paulo", state: "SP", postalCode: "01000000", ibgeCode: "3550308",
  },
  classificationId: "classification-1",
  taxRuleId: "tax-rule-1",
  providerCode: "NATIONAL",
  providerContractVersion: "1.02",
  issuerSettingId: "original-issuer",
  serviceSnapshot: {
    serviceCode: "06.04", description: "Serviço", amountCents: "10000", issCents: "500",
    ratePercent: "5", regime: "1", taxCode: "ISS", provisionMunicipalityCode: "3550308",
    issuerMunicipalityCode: "3550308", businessDate: "2026-12-01", competence: "2026-12",
  },
  actorId: "actor-1",
  clientActionId: "action-1",
  payloadDigest: "synthetic",
  dispatchState: "DONE",
  issuedAt,
  confirmedAt: issuedAt,
  createdAt: issuedAt,
  updatedAt: issuedAt,
} satisfies FiscalDocument);

test("T-NAC-03 [CA-03] aceite cancela e preserva o emissor original", () => {
  const cancelled = applyNationalCancellationEvent(cancelling, { kind: "accepted" }, eventAt);
  assert.deepEqual(cancelled, { ...cancelling, status: "CANCELLED", cancelledAt: eventAt, updatedAt: eventAt });
});

test("T-NAC-03 [CA-03] recusa confirma com código e eventos posteriores preservam a decisão", () => {
  const refusal = { kind: "rejected", code: "cancel_refused_fixture" } as const;
  const confirmed = applyNationalCancellationEvent(cancelling, refusal, eventAt);
  assert.deepEqual(confirmed, { ...cancelling, status: "CONFIRMED", cancelFailureCode: refusal.code, updatedAt: eventAt });
  assert.strictEqual(applyNationalCancellationEvent(confirmed, refusal, replayAt), confirmed);
  assert.strictEqual(applyNationalCancellationEvent(confirmed, { kind: "accepted" }, replayAt), confirmed);
});

test("T-NAC-03 [CA-03] evento desconhecido mantém CANCELLING e permite aceite posterior", () => {
  const uncertain = applyNationalCancellationEvent(cancelling, { kind: "unknown" }, eventAt);
  assert.strictEqual(uncertain, cancelling);
  const cancelled = applyNationalCancellationEvent(uncertain, { kind: "accepted" }, replayAt);
  assert.deepEqual(cancelled, { ...cancelling, status: "CANCELLED", cancelledAt: replayAt, updatedAt: replayAt });
});

test("T-NAC-03 [CA-03] repetição e ordem invertida preservam CANCELLED inclusive após PROCESSING", () => {
  const accepted = { kind: "accepted" } as const;
  const cancelled = applyNationalCancellationEvent(cancelling, accepted, eventAt);
  assert.equal(cancelled.status, "CANCELLED");
  assert.strictEqual(applyNationalCancellationEvent(cancelled, accepted, replayAt), cancelled);
  assert.strictEqual(applyNationalCancellationEvent(cancelled, { kind: "rejected", code: "late_refusal" }, replayAt), cancelled);
  assert.strictEqual(applyNationalCancellationEvent(cancelled, { kind: "unknown" }, replayAt), cancelled);
  assert.strictEqual(applyFiscalCancellationStatus(cancelled, { kind: "processing" }, replayAt), cancelled);

  const rejected: FiscalDocument = { ...cancelling, status: "REJECTED" };
  assert.strictEqual(applyNationalCancellationEvent(rejected, accepted, replayAt), rejected);
});
