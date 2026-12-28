import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import {
  dispatchNextPendingNfse,
  resolveStalledNfseDispatch,
  type NfseDispatchDependencies,
} from "../src/modules/fiscal/nfse-dispatch.jobs.js";
import type { NfseIssuerPort, NfseLookupResult } from "../src/modules/fiscal/nfse-issuer.port.js";

const now = new Date("2026-12-27T12:00:00.000Z");
const tenantId = "org-test";
const documentId = "00000000-0000-4000-8000-000000000001";
const dpsId = "DPS355030821234567800019000001000000000000001";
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

function setup(persistedDpsId: string | null, recoverNational?: () => Promise<NfseLookupResult>) {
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
    providerCode: recoverNational ? "NATIONAL" : null,
    dpsId: persistedDpsId,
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

  const calls: string[] = [];
  const issuer = {
    async issue() {
      calls.push("POST");
      if (calls.filter((call) => call === "POST").length === 1) throw new Error("timeout no POST");
      return { kind: "accepted", externalId: "accepted-after-retry" } as const;
    },
    async lookup(stableKey: string) {
      calls.push(`legacy:${stableKey}`);
      return { found: false } as const;
    },
    async fetchPdf() {
      return { bytes: new Uint8Array() };
    },
    ...(recoverNational && {
      async lookupNationalDps(id: string) {
        calls.push(`DPS:${id}`);
        return recoverNational();
      },
    }),
  } satisfies NfseIssuerPort;
  const dependencies: NfseDispatchDependencies = {
    repository,
    issuer,
    async buildRequest(leased) {
      calls.push(`build:${leased.dpsId}`);
      return {
        stableKey: `nfse-${leased.id}`,
        issuer: { document: "00000000000000", municipalityCode: "3550308", credentialSecretRef: "fake-ref" },
        recipient,
        service,
      };
    },
  };
  const readDocument = async () => {
    const persisted = await repository.findById(tenantId, documentId);
    assert.ok(persisted);
    return persisted;
  };
  const attempt = async () => {
    assert.deepEqual(await dispatchNextPendingNfse(tenantId, dependencies, { now }), {
      documentId,
      outcome: "unknown",
    });
    const persisted = await readDocument();
    assert.equal(persisted.dispatchState, "UNKNOWN");
    assert.equal(persisted.dpsId, persistedDpsId);
    return persisted;
  };
  return {
    calls,
    attempt,
    readDocument,
    recover: () => resolveStalledNfseDispatch(tenantId, dependencies, { now }),
  };
}

test("T-NAC-02 [CA-02] recupera a mesma DPS persistida após timeout no POST", async () => {
  const run = setup(dpsId, async () => ({ found: true, externalId: "national-result" }));
  const attempted = await run.attempt();
  const result = await run.recover();
  assert.deepEqual(run.calls, [`build:${dpsId}`, "POST", `DPS:${attempted.dpsId}`]);
  assert.deepEqual(result, { documentId, outcome: "resolved-by-lookup" });
  const recovered = await run.readDocument();
  assert.equal(recovered.status, "PROCESSING");
  assert.equal(recovered.dispatchState, "DONE");
  assert.equal(recovered.externalId, "national-result");
  assert.equal(recovered.dpsId, dpsId);
});

const inconclusive: Record<string, () => Promise<NfseLookupResult>> = {
  "timeout na consulta": async () => { throw new Error("timeout no GET"); },
  "indisponibilidade na consulta": async () => ({ found: false }),
  "resposta sem referência externa": async () => ({ found: true }),
};

for (const [scenario, lookup] of Object.entries(inconclusive)) {
  test(`T-NAC-02 [CA-02] ${scenario} conserva UNKNOWN sem novo POST`, async () => {
    const run = setup(dpsId, lookup);
    const attempted = await run.attempt();
    const result = await run.recover();
    assert.deepEqual(run.calls, [`build:${dpsId}`, "POST", `DPS:${dpsId}`]);
    assert.deepEqual(result, { documentId, outcome: "unknown" });
    const pending = await run.readDocument();
    assert.equal(pending.status, "UNKNOWN");
    assert.equal(pending.dispatchState, "UNKNOWN");
    assert.equal(pending.dispatchLeaseUntil, null);
    assert.equal(pending.dpsId, dpsId);
    assert.ok(pending.dispatchGeneration! > attempted.dispatchGeneration!);
  });
}

test("T-NAC-02 [CA-02] documento anterior sem DPS conserva UNKNOWN sem consulta ou novo POST", async () => {
  const run = setup(null, async () => ({ found: false }));
  await run.attempt();
  const result = await run.recover();
  assert.deepEqual(run.calls, ["build:null", "POST"]);
  assert.deepEqual(result, { documentId, outcome: "unknown" });
  const pending = await run.readDocument();
  assert.equal(pending.status, "UNKNOWN");
  assert.equal(pending.dispatchState, "UNKNOWN");
  assert.equal(pending.dispatchLeaseUntil, null);
});

test("T-NAC-02 [CA-02] emissor legado consulta a chave local e reenvia em found:false", async () => {
  const run = setup(null);
  await run.attempt();
  assert.deepEqual(await run.recover(), { documentId, outcome: "accepted" });
  assert.deepEqual(run.calls, ["build:null", "POST", `legacy:nfse-${documentId}`, "build:null", "POST"]);
  const recovered = await run.readDocument();
  assert.equal(recovered.dispatchState, "DONE");
  assert.equal(recovered.externalId, "accepted-after-retry");
});
