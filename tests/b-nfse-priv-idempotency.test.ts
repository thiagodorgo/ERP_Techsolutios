import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import { dispatchNextPendingNfse, resolveStalledNfseDispatch } from "../src/modules/fiscal/nfse-dispatch.jobs.js";
import { ClosedNfseIssuer, type NfseIssueRequest } from "../src/modules/fiscal/nfse-issuer.port.js";
import { createPrivateNfseRuntime } from "../src/modules/fiscal/providers/private/private-nfse.runtime.js";
import type { PrivateNfseBinding } from "../src/modules/fiscal/providers/private/private-nfse.contract.js";

function fixture() {
  const selection: PrivateNfseBinding = { tenantId: "org-test", issuerSettingId: "setting-test", providerCode: "NFEIO", environment: "sandbox", contractVersion: "nfeio-v1", credentialSecretRef: "secret://test", emitterId: "company-test", active: true, route: "municipal" };
  const now = new Date("2026-12-30T12:00:00Z");
  const request: NfseIssueRequest = { providerSelection: selection, stableKey: "nfse-document-test", issuer: { document: "00000000000191", municipalityCode: "3550308", credentialSecretRef: "secret://test" },
    recipient: { role: "OWNER", partyId: "party-test", displayName: "Empresa de teste", documentType: "CNPJ", documentKey: "00000000000191", street: "Rua de teste", number: "1", neighborhood: "Centro", city: "Cidade de teste", state: "SP", postalCode: "01000000", ibgeCode: "3550308" },
    service: { serviceCode: "010101", municipalServiceCode: "1.01", description: "Serviço de teste", amountCents: "12345", issCents: "246", ratePercent: "2", regime: "1", taxCode: "ISS", provisionMunicipalityCode: "3550308", issuerMunicipalityCode: "3550308", businessDate: "2026-12-30", competence: "2026-12" } };
  const document: FiscalDocument = { id: "document-test", tenantId: "org-test", issuerSettingId: "setting-test", providerCode: "NFEIO", providerContractVersion: "nfeio-v1", processId: "process-test", chargeId: "charge-test", yardId: "yard-test", documentType: "NFSE", status: "DRAFT", totalAmount: "123.45", currency: "BRL", recipientRole: "OWNER", recipientSnapshot: request.recipient, classificationId: "classification-test", taxRuleId: "rule-test", serviceSnapshot: request.service, actorId: "actor-test", clientActionId: "action-test", payloadDigest: "digest-test", dispatchState: "PENDING", createdAt: now, updatedAt: now };
  const repository = new InMemoryFiscalDocumentRepository(); repository.seedDocumentForTests(document);
  return { repository, request, document, selection, now };
}
test("T-IDEM-11 timeout consulta antes de reenviar e conserva o provedor da reserva", async () => {
  const { repository, request, document, selection, now } = fixture();
  const methods: string[] = [];
  const issuer = createPrivateNfseRuntime({ enabled: true, national: new ClosedNfseIssuer(), credentialsAvailable: async () => true, readSecret: async () => "synthetic-secret", transport: async req => {
    methods.push(req.method);
    if (req.method === "POST") throw new Error("ambiguous synthetic timeout");
    return { status: 200, body: [{ id: "invoice-test", externalId: request.stableKey, flowStatus: "WaitingSend" }] };
  } });
  const deps = { repository, issuer, buildRequest: async () => request };
  assert.equal((await dispatchNextPendingNfse("org-test", deps, { now })).outcome, "unknown");
  assert.deepEqual(methods, ["POST"]);
  assert.equal((await resolveStalledNfseDispatch("org-test", deps, { now: new Date(now.getTime() + 120000) })).outcome, "resolved-by-lookup");
  assert.deepEqual(methods, ["POST", "GET"]);
  assert.equal((await repository.findById("org-test", document.id))?.status, "PROCESSING");
});

test("T-IDEM-11 dois workers privados reservam um documento e fazem um POST", async () => {
  const { repository, request, document, now } = fixture();
  let posts = 0;
  const issuer = createPrivateNfseRuntime({ enabled: true, national: new ClosedNfseIssuer(), credentialsAvailable: async () => true, readSecret: async () => "synthetic-secret", transport: async req => {
    assert.equal(req.method, "POST"); posts++;
    return { status: 202, location: "/v1/companies/company-test/serviceinvoices/invoice-test", body: { id: "invoice-test" } };
  } });
  const deps = { repository, issuer, buildRequest: async () => request };
  const outcomes = await Promise.all([
    dispatchNextPendingNfse("org-test", deps, { now }),
    dispatchNextPendingNfse("org-test", deps, { now }),
  ]);
  assert.deepEqual(outcomes.map(result => result.outcome).sort(), ["accepted", "idle"]);
  assert.equal(posts, 1);
  const stored = await repository.findById("org-test", document.id);
  assert.equal(stored?.status, "PROCESSING");
  assert.equal(stored?.externalId, "invoice-test");
  assert.equal(stored?.providerCode, "NFEIO");
});

test("T-IDEM-11 limite 429 devolve à fila e respeita Retry-After sem consumir outra tentativa", async () => {
  const { repository, request, document, now } = fixture(); let calls = 0;
  const issuer = createPrivateNfseRuntime({ enabled: true, national: new ClosedNfseIssuer(), credentialsAvailable: async () => true, readSecret: async () => "synthetic-secret", transport: async () => {
    calls++; return calls === 1 ? { status: 429, retryAfterMs: 12000 } : { status: 202, location: "/v1/companies/company-test/serviceinvoices/invoice-test", body: { id: "invoice-test", flowStatus: "WaitingSend" } };
  } });
  const deps = { repository, issuer, buildRequest: async () => request };
  await dispatchNextPendingNfse("org-test", deps, { now });
  const queued = await repository.findById("org-test", document.id);
  assert.equal(queued?.dispatchState, "PENDING"); assert.equal(queued?.status, "DRAFT");
  assert.ok(queued?.dispatchLeaseUntil);
  assert.equal((await dispatchNextPendingNfse("org-test", deps, { now: new Date(queued.dispatchLeaseUntil.getTime() - 1) })).outcome, "idle");
  assert.equal(calls, 1);
  assert.equal((await dispatchNextPendingNfse("org-test", deps, { now: queued.dispatchLeaseUntil })).outcome, "accepted");
  assert.equal(calls, 2);
});

test("T-IDEM-11 limite 429 na recuperação adia a consulta e conserva a incerteza", async () => {
  const { repository, request, document, now } = fixture(); const methods: string[] = []; let gets = 0;
  const issuer = createPrivateNfseRuntime({ enabled: true, national: new ClosedNfseIssuer(), credentialsAvailable: async () => true, readSecret: async () => "synthetic-secret", transport: async req => {
    methods.push(req.method); if (req.method === "POST") throw new Error("ambiguous synthetic timeout");
    gets++; return gets === 1 ? { status: 429, retryAfterMs: 12000 } : { status: 200, body: [{ id: "invoice-test", externalId: request.stableKey, flowStatus: "WaitingSend" }] };
  } });
  const deps = { repository, issuer, buildRequest: async () => request };
  await dispatchNextPendingNfse("org-test", deps, { now });
  await resolveStalledNfseDispatch("org-test", deps, { now: new Date(now.getTime() + 120000) });
  const queued = await repository.findById("org-test", document.id);
  assert.equal(queued?.status, "UNKNOWN"); assert.equal(queued?.dispatchState, "UNKNOWN"); assert.ok(queued?.dispatchLeaseUntil);
  assert.equal((await resolveStalledNfseDispatch("org-test", deps, { now: new Date(queued.dispatchLeaseUntil.getTime() - 1) })).outcome, "idle");
  assert.equal((await resolveStalledNfseDispatch("org-test", deps, { now: queued.dispatchLeaseUntil })).outcome, "resolved-by-lookup");
  assert.deepEqual(methods, ["POST", "GET", "GET"]);
});
