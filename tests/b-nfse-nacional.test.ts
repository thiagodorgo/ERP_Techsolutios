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
  { name: "emissor legado conserva a transição de confirmação", providerCode: null,
    result: { kind: "confirmed", number: "42" }, status: "CANCELLED" },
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
