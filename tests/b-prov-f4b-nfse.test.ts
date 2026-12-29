import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import {
  dispatchNextPendingNfse,
  resolveStalledNfseDispatch,
  type NfseDispatchDependencies,
} from "../src/modules/fiscal/nfse-dispatch.jobs.js";
import type { NfseProviderStamp } from "../src/modules/fiscal/nfse-issuer.port.js";

const now = new Date("2026-12-27T12:00:00.000Z");
const tenantId = "org-test";
const documentId = "00000000-0000-4000-8000-000000000001";
const recipient = {
  role: "OWNER",
  partyId: "party-test",
  displayName: "Tomador de teste",
  documentType: "CPF",
  documentKey: "00000000000",
  street: "Rua de teste",
  number: "1",
  neighborhood: "Centro",
  city: "São Paulo",
  state: "SP",
  postalCode: "01000000",
  ibgeCode: "3550308",
} as const;
const service = {
  serviceCode: "REMOCAO",
  municipalServiceCode: "1601",
  description: "Remoção",
  amountCents: "10000",
  issCents: "200",
  ratePercent: "2",
  regime: "NORMAL",
  taxCode: "1601",
  provisionMunicipalityCode: "3550308",
  issuerMunicipalityCode: "3550308",
  businessDate: "2026-12-27",
  competence: "2026-12",
};

function setup(stamp: NfseProviderStamp | undefined) {
  const repository = new InMemoryFiscalDocumentRepository();
  const document: FiscalDocument = {
    id: documentId,
    tenantId,
    processId: "process-test",
    chargeId: "charge-test",
    yardId: "yard-test",
    documentType: "NFSE",
    status: "DRAFT",
    totalAmount: "100.00",
    currency: "BRL",
    recipientRole: "OWNER",
    recipientSnapshot: recipient,
    classificationId: "classification-test",
    taxRuleId: "rule-test",
    providerConnectionId: "frozen-invoice-connection",
    provider: "focus_nfe",
    issuerSettingId: "issuer-test",
    serviceSnapshot: service,
    actorId: "actor-test",
    clientActionId: "action-test",
    payloadDigest: "digest-test",
    dispatchState: "PENDING",
    createdAt: now,
    updatedAt: now,
  };
  repository.seedDocumentForTests(document);
  const issued: Array<NfseProviderStamp | undefined> = [];
  const consulted: Array<NfseProviderStamp | undefined> = [];
  const dependencies: NfseDispatchDependencies = {
    repository: Object.assign(repository, {
      readProviderStamp: async (leased: FiscalDocument) => {
        assert.equal(leased.providerConnectionId, document.providerConnectionId);
        return stamp;
      },
    }),
    issuer: {
      async issue(request) {
        issued.push(request.providerStamp);
        return { kind: "unknown" };
      },
      async lookup(_stableKey, persisted) {
        consulted.push(persisted);
        return { found: true, externalId: "test-reference" };
      },
      async fetchPdf() {
        return { bytes: new Uint8Array() };
      },
    },
    async buildRequest() {
      return {
        stableKey: `nfse-${document.id}`,
        issuer: { document: "00000000000000", municipalityCode: "3550308", credentialSecretRef: "test-reference" },
        recipient,
        service,
      };
    },
  };

  return {
    dispatch: () => dispatchNextPendingNfse(tenantId, dependencies, { now }),
    recover: () => resolveStalledNfseDispatch(tenantId, dependencies, { now }),
    issued,
    consulted,
  };
}

test("T-F4B-04/12 envio e consulta privados levam o vínculo persistido", async () => {
  const stamp = { connectionId: "frozen-invoice-connection", provider: "focus_nfe", environment: "sandbox" } as const;
  const scenario = setup(stamp);
  assert.equal((await scenario.dispatch()).outcome, "unknown");
  assert.equal((await scenario.recover()).outcome, "resolved-by-lookup");
  assert.deepEqual(scenario.issued, [stamp]);
  assert.deepEqual(scenario.consulted, [stamp]);
});

test("F4b vínculo gravado indisponível recusa antes de enviar a nota", async () => {
  const scenario = setup(undefined);
  await assert.rejects(scenario.dispatch(), { code: "nfse_dispatch_closed" });
  assert.deepEqual(scenario.issued, []);
  assert.deepEqual(scenario.consulted, []);
});

