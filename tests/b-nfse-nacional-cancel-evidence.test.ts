import assert from "node:assert/strict";
import { test } from "node:test";

import {
  reconcileNationalCancelEvidence,
  type DecodedNationalCancelEvidence,
} from "../src/modules/fiscal/providers/national/national-nfse.cancel-evidence.js";

const accessKey = "355030821123456780001950000000000000000000001A1235";
const otherAccessKey = "355030821123456780001950000000000000000000002B4567";

function registeredEvent(key = accessKey, eventType = "101101", sequence = "001") {
  return {
    kind: "accepted",
    accessKey: key,
    eventType,
    requestId: `PRE${key}${eventType}`,
    eventId: `EVT${key}${eventType}${sequence}`,
    sequence,
  } as const;
}

const accepted = registeredEvent();
const rejected = {
  kind: "rejected",
  accessKey,
  eventType: "101101",
  requestId: `PRE${accessKey}101101`,
} as const;

function fakeEventQuery(...records: DecodedNationalCancelEvidence[]) {
  return {
    queryEvents: (_key: string): readonly DecodedNationalCancelEvidence[] => records,
  };
}

function reconcile(...records: DecodedNationalCancelEvidence[]) {
  return reconcileNationalCancelEvidence(accessKey, fakeEventQuery(...records).queryEvents(accessKey));
}

test("[CA-03] confirma o evento oficial do cancelamento da nota consultada", () => {
  assert.equal(reconcile(accepted), "accepted");
});

test("[CA-03] aceita apenas recusa definitiva com o ID do pedido correlacionado", () => {
  assert.equal(reconcile(rejected), "rejected");
  assert.equal(reconcile({ ...rejected, requestId: `PRE${otherAccessKey}101101` }), "unknown");
});

test("[CA-03] evento legítimo de outra nota não confirma o cancelamento", () => {
  const otherEvent = registeredEvent(otherAccessKey);
  assert.equal(reconcileNationalCancelEvidence(otherAccessKey, [otherEvent]), "accepted");
  assert.equal(reconcile(otherEvent), "unknown");
});

test("[CA-03] ignora outros tipos e sequências de evento", () => {
  assert.equal(reconcile(registeredEvent(accessKey, "101103")), "unknown");
  assert.equal(reconcile(registeredEvent(accessKey, "101101", "002")), "unknown");
});

test("[CA-03] exige IDs de registro e de pedido coerentes com a chave", () => {
  const otherEvent = registeredEvent(otherAccessKey);
  assert.equal(reconcile({ ...accepted, eventId: otherEvent.eventId }), "unknown");
  assert.equal(reconcile({ ...accepted, requestId: otherEvent.requestId }), "unknown");
});

test("[CA-03] confirma o evento correto diante de evidência alheia", () => {
  assert.equal(reconcile(registeredEvent(otherAccessKey), accepted), "accepted");
});

test("[CA-03] duplicata idêntica mantém a decisão", () => {
  assert.equal(reconcile(accepted, { ...accepted }), "accepted");
  assert.equal(reconcile(rejected, { ...rejected }), "rejected");
});

test("[CA-03] aceite e recusa do mesmo pedido conservam a incerteza em qualquer ordem", () => {
  assert.equal(reconcile(accepted, rejected), "unknown");
  assert.equal(reconcile(rejected, accepted), "unknown");
});

test("[CA-03] ausência de eventos conserva a incerteza", () => {
  assert.equal(reconcile(), "unknown");
});
