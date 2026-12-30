import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import { ClosedNfseIssuer, type NfseIssuerPort, type NfseStatusResult } from "../src/modules/fiscal/nfse-issuer.port.js";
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

const cancellationEventId = "EVT" + cancelling.accessKey + "101101001";
const refreshCases = [
  { name: "confirmação da nota nacional mantém cancelamento pendente", providerCode: "NATIONAL",
    result: { kind: "confirmed", number: "42" }, status: "CANCELLING" },
  { name: "aceite correlacionado cancela a nota nacional", providerCode: "NATIONAL",
    result: { kind: "cancelled", providerEventId: cancellationEventId }, status: "CANCELLED" },
  { name: "aceite sem identificador oficial mantém cancelamento pendente", providerCode: "NATIONAL",
    result: { kind: "cancelled" }, status: "CANCELLING" },
  { name: "recusa correlacionada restaura nota nacional confirmada", providerCode: "NATIONAL",
    result: { kind: "cancel_refused", code: "cancel_refused" }, status: "CONFIRMED" },
  { name: "evento ainda em processamento mantém cancelamento pendente", providerCode: "NATIONAL",
    result: { kind: "processing" }, status: "CANCELLING" },
  { name: "rejeição genérica da consulta não é recusa do evento nacional", providerCode: "NATIONAL",
    result: { kind: "rejected", message: "Rejeição da consulta", code: "provider_rejected" }, status: "CANCELLING" },
  { name: "resposta incerta mantém cancelamento nacional pendente", providerCode: "NATIONAL",
    result: { kind: "other", text: "Resposta inconclusiva" }, status: "CANCELLING" },
  { name: "emissor legado: a confirmação da nota não conclui o cancelamento", providerCode: null,
    result: { kind: "confirmed", number: "42" }, status: "CANCELLING" },
  { name: "emissor legado: o cancelamento explícito conclui", providerCode: null,
    result: { kind: "cancelled" }, status: "CANCELLED" },
] as const satisfies readonly {
  name: string;
  providerCode: FiscalDocument["providerCode"];
  result: NfseStatusResult;
  status: FiscalDocument["status"];
}[];

for (const { name, providerCode, result, status } of refreshCases) {
  test(`T-NAC-03 [CA-03] refresh — ${name}`, async () => {
    const repository = new InMemoryFiscalDocumentRepository();
    const settings = new InMemoryFiscalRepository();
    const actor = { tenantId: cancelling.tenantId, userId: cancelling.actorId, roles: [], permissions: [] };
    const originalIssuer = await settings.createIssuerSetting({
      tenantId: actor.tenantId,
      scopeType: "TENANT",
      issuerDocument: "00000000000000",
      issuerMunicipalityCode: "3550308",
      credentialSecretRef: "fake-ref",
      createdBy: actor.userId,
    });
    const document = {
      ...cancelling,
      issuerSettingId: originalIssuer.id,
      providerCode,
      providerContractVersion: providerCode === "NATIONAL" ? cancelling.providerContractVersion : null,
      externalId: "external-nfse-1",
    };
    repository.seedDocumentForTests(document);

    const closed = new ClosedNfseIssuer();
    const issuer: NfseIssuerPort = {
      issue: closed.issue,
      lookup: closed.lookup,
      fetchPdf: closed.fetchPdf,
      async queryStatus(context, target) {
        assert.equal(context.issuerSettingId, originalIssuer.id);
        assert.equal(context.tenantId, providerCode === "NATIONAL" ? actor.tenantId : undefined);
        assert.deepEqual(target, { externalId: providerCode === "NATIONAL" ? document.accessKey : document.externalId });
        return result;
      },
    };
    const service = new FiscalDocumentService(
      repository, new FiscalService(settings), {} as never, { assertAccess: async () => {} }, issuer,
    );
    const refreshed = await service.refresh(actor, document.id);
    const stored = await repository.findById(actor.tenantId, document.id);
    assert.ok(stored);
    assert.equal(stored.status, status);
    assert.deepEqual(refreshed, stored);
    assert.equal(stored.issuerSettingId, document.issuerSettingId);
    assert.equal(stored.providerCode, providerCode);
    assert.equal(stored.failureCode, document.failureCode);
    assert.equal(stored.cancelFailureCode, result.kind === "cancel_refused" ? result.code : document.cancelFailureCode);

    // A trilha em memória é interna ao repositório e é gravada por finishRefresh.
    const trail = repository["events"];
    if (status === "CANCELLING") {
      assert.equal(stored.cancelledAt, document.cancelledAt);
      assert.deepEqual(trail, []);
      assert.ok(stored.nextRefreshAt instanceof Date);
    } else {
      assert.deepEqual(trail, [{
        tenantId: actor.tenantId,
        documentId: document.id,
        action: "refresh",
        actorId: actor.userId,
        fromStatus: "CANCELLING",
        toStatus: status,
        reasonCode: result.kind,
        providerReference: result.kind === "cancelled" && providerCode === "NATIONAL" ? cancellationEventId : document.externalId,
        occurredAt: stored.updatedAt,
      }]);
      assert.deepEqual(stored.cancelledAt, status === "CANCELLED" ? stored.updatedAt : document.cancelledAt);
    }
  });
}

// ---------------------------------------------------------------------------
// T-NAC-03 · F3 — composição: adaptador nacional (dublê de transporte) + FSM oficial.
// Envelopes congelados da fixture oficial v1.02 (Swagger snapshot 8726d2c + Anexo II 20261208).
// ---------------------------------------------------------------------------
import { NationalNfseAdapter } from "../src/modules/fiscal/providers/national/national-nfse.adapter.js";
import { NationalNfseHttpClient } from "../src/modules/fiscal/providers/national/national-nfse.http-client.js";
import {
  EVENTO_ACCESS_KEY,
  EVENTO_OTHER_ACCESS_KEY,
  cancelEventId,
  cancelEventXml,
  eventoErrorEnvelope,
  eventoIssuer,
  eventoSuccessEnvelope,
  signedCancelRequestXml,
} from "./fixtures/national-nfse-eventos-v102.js";

const cancelReason = "Erro na emissao da NFS-e sintetica";
const cancelDocument: FiscalDocument = { ...cancelling, accessKey: EVENTO_ACCESS_KEY };

type ComposedCall = { method: string; url: string };

function composedTransport(replies: Array<Response | Error | ((calls: ComposedCall[]) => Response | Error)>) {
  const calls: ComposedCall[] = [];
  const client = new NationalNfseHttpClient(async ({ method, url }) => {
    calls.push({ method, url });
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
    const resolved = typeof reply === "function" ? reply(calls) : reply;
    if (resolved instanceof Error) throw resolved;
    return resolved;
  });
  return { adapter: new NationalNfseAdapter(client), calls };
}

test("T-NAC-03 [CA-03] composição — evento oficial aceito pelo transporte cancela a nota em CANCELLING", async () => {
  const { adapter, calls } = composedTransport([new Response(eventoSuccessEnvelope(), { status: 201 })]);
  const outcome = await adapter.cancel(
    EVENTO_ACCESS_KEY, eventoIssuer, cancelReason, signedCancelRequestXml({ reason: cancelReason }),
  );
  assert.deepEqual(outcome, { kind: "accepted", providerEventId: cancelEventId() });

  const state = applyNationalCancellationEvent(cancelDocument, outcome, eventAt);
  assert.deepEqual(state, { ...cancelDocument, status: "CANCELLED", cancelledAt: eventAt, updatedAt: eventAt });
  // Estado terminal não regride (vermelho-controle do plano: CANCELLED→PROCESSING).
  assert.strictEqual(applyNationalCancellationEvent(state, { kind: "unknown" }, replayAt), state);
  assert.strictEqual(applyNationalCancellationEvent(state, { kind: "rejected", code: "E0822" }, replayAt), state);
  assert.strictEqual(applyFiscalCancellationStatus(state, { kind: "processing" }, replayAt), state);
  assert.strictEqual(applyFiscalCancellationStatus(state, { kind: "cancelled" }, replayAt), state);
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
});

test("T-NAC-03 [CA-03] composição — recusa definitiva restaura CONFIRMED com o código saneado", async () => {
  const { adapter } = composedTransport([new Response(eventoErrorEnvelope("E0822"), { status: 400 })]);
  const outcome = await adapter.cancel(
    EVENTO_ACCESS_KEY, eventoIssuer, cancelReason, signedCancelRequestXml({ reason: cancelReason }),
  );
  assert.deepEqual(outcome, { kind: "rejected", code: "E0822" });

  const state = applyNationalCancellationEvent(cancelDocument, outcome, eventAt);
  assert.deepEqual(state, { ...cancelDocument, status: "CONFIRMED", cancelFailureCode: "E0822", updatedAt: eventAt });
  // Decisão definitiva não regride nem com aceite posterior fora de CANCELLING.
  assert.strictEqual(applyNationalCancellationEvent(state, { kind: "accepted" }, replayAt), state);
});

test("T-NAC-03 [CA-03] composição — inconclusivo mantém CANCELLING e reconcilia pelo evento sem repetir POST", async () => {
  const { adapter, calls } = composedTransport([
    new Error("falha privada do transporte"),
    new Response(eventoSuccessEnvelope(), { status: 200 }),
  ]);
  const first = await adapter.cancel(
    EVENTO_ACCESS_KEY, eventoIssuer, cancelReason, signedCancelRequestXml({ reason: cancelReason }),
  );
  assert.deepEqual(first, { kind: "unknown" });
  assert.strictEqual(applyNationalCancellationEvent(cancelDocument, first, eventAt), cancelDocument);

  const reconciled = await adapter.queryCancellation(EVENTO_ACCESS_KEY, eventoIssuer);
  assert.deepEqual(reconciled, { kind: "accepted", providerEventId: cancelEventId() });
  const state = applyNationalCancellationEvent(cancelDocument, reconciled, replayAt);
  assert.equal(state.status, "CANCELLED");
  assert.deepEqual(calls.map((call) => call.method), ["POST", "GET"]);
});

test("T-NAC-03 [CA-03] composição — nota recuperada sem evento reconhecido não vira cancelada (M-Y5-NAC-3)", async () => {
  // A nota existe (CANCELLING pressupõe nota confirmada), mas nenhum evento oficial reconhecido:
  // ausência (404), evento de outra nota e envelope sem evento conservam CANCELLING — nunca CANCELLED.
  for (const [cenario, reply] of [
    ["ausência oficial", new Response(eventoErrorEnvelope("E1831"), { status: 404 })],
    ["evento de outra nota", new Response(eventoSuccessEnvelope(cancelEventXml({ accessKey: EVENTO_OTHER_ACCESS_KEY })), { status: 200 })],
    ["evento sem sequência oficial", new Response(eventoSuccessEnvelope(cancelEventXml({ sequence: "002" })), { status: 200 })],
    ["resposta vazia", new Response(null, { status: 204 })],
  ] as const) {
    const { adapter } = composedTransport([reply]);
    const outcome = await adapter.queryCancellation(EVENTO_ACCESS_KEY, eventoIssuer);
    assert.deepEqual(outcome, { kind: "unknown" }, cenario);
    const state = applyNationalCancellationEvent(cancelDocument, outcome, eventAt);
    assert.strictEqual(state, cancelDocument, cenario);
    assert.equal(state.status, "CANCELLING", cenario);
  }
});
