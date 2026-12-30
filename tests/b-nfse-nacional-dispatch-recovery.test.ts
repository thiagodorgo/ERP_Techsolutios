import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import { refreshNextFiscalDocument } from "../src/modules/fiscal/fiscal-status.jobs.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import {
  dispatchNextPendingNfse,
  resolveStalledNfseDispatch,
  type NfseDispatchDependencies,
} from "../src/modules/fiscal/nfse-dispatch.jobs.js";
import { NfseDispatchClosedError, type NfseIssueOutcome, type NfseIssuerPort, type NfseNationalLookupResult } from "../src/modules/fiscal/nfse-issuer.port.js";

const now = new Date("2026-12-27T12:00:00.000Z");
const tenantId = "org-test";
const documentId = "00000000-0000-4000-8000-000000000001";
const dpsId = "DPS355030821234567800019000001000000000000001";
const confirmation = {
  kind: "confirmed",
  dpsId,
  accessKey: "1".repeat(50),
  number: "42",
  xml: "<NFSe>Confirmação sintética</NFSe>",
} as const;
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

test("T-NAC-05 seleciona NATIONAL antes de assumir o lease", async () => {
  for (const mode of ["pendente", "recuperação", "consulta"] as const) {
    const { repository } = setup(null);
    const municipal = await repository.findById(tenantId, documentId);
    assert.ok(municipal);
    repository.reset();
    const dispatchState = mode === "pendente" ? "PENDING" : mode === "recuperação" ? "UNKNOWN" : "DONE";
    const status = mode === "consulta" ? "PROCESSING" : "DRAFT";
    repository.seedDocumentForTests({ ...municipal, dispatchState, status });
    const nationalId = "00000000-0000-4000-8000-000000000002";
    repository.seedDocumentForTests({ ...municipal, id: nationalId, providerCode: "NATIONAL", dpsId, dispatchState, status });
    const select = mode === "pendente" ? repository.leaseNextPending
      : mode === "recuperação" ? repository.leaseForResolution : repository.claimNextDueRefresh;
    const selected = await select.call(repository, tenantId, now, 30_000, "NATIONAL");
    assert.equal(selected?.id, nationalId, mode);
    const untouched = await repository.findById(tenantId, documentId);
    assert.equal(untouched?.dispatchLeaseUntil, municipal.dispatchLeaseUntil, mode);
    assert.equal(untouched?.refreshLeaseUntil, municipal.refreshLeaseUntil, mode);
  }
});

function setup(
  persistedDpsId: string | null,
  recoverNational?: () => Promise<NfseNationalLookupResult>,
  issueOutcome?: NfseIssueOutcome,
  providerCode: FiscalDocument["providerCode"] = recoverNational ? "NATIONAL" : null,
) {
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
    providerCode,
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
  let confirmed: FiscalDocument | undefined;
  repository.markNationalConfirmed = async (org, id, result) => {
    calls.push("markNationalConfirmed");
    const leased = await repository.findById(org, id);
    assert.ok(leased);
    assert.ok(leased.dispatchLeaseUntil);
    assert.deepEqual(result, {
      expectedGeneration: leased.dispatchGeneration,
      expectedDpsId: leased.dpsId,
      accessKey: confirmation.accessKey,
      number: confirmation.number,
      xml: confirmation.xml,
      at: result.at,
    });
    confirmed = {
      ...leased,
      status: "CONFIRMED",
      dispatchState: "DONE",
      accessKey: result.accessKey,
      number: result.number,
    };
    return confirmed;
  };
  const issuerWithoutDpsLookup = {
    async issue() {
      calls.push("POST");
      if (issueOutcome) return issueOutcome;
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
  } satisfies NfseIssuerPort;
  const issuer = {
    ...issuerWithoutDpsLookup,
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
    const persisted = confirmed ?? await repository.findById(tenantId, documentId);
    assert.ok(persisted);
    return persisted;
  };
  const dispatch = () => dispatchNextPendingNfse(tenantId, dependencies, { now });
  const attempt = async () => {
    assert.deepEqual(await dispatch(), {
      documentId,
      outcome: "unknown",
    });
    const persisted = await readDocument();
    assert.equal(persisted.dispatchState, "UNKNOWN");
    assert.equal(persisted.dpsId, persistedDpsId);
    return persisted;
  };
  return {
    repository,
    calls,
    dependencies,
    attempt,
    dispatch,
    readDocument,
    recover: (lookupAvailable = true) => resolveStalledNfseDispatch(tenantId, {
      ...dependencies,
      issuer: lookupAvailable ? issuer : issuerWithoutDpsLookup,
    }, { now }),
  };
}

test("T-NAC-05 · despacho, recuperação e consulta filtram NATIONAL antes do lease", async (t) => {
  const nationalId = "00000000-0000-4000-8000-000000000002";
  const options = { now, providerCode: "NATIONAL" } as const;
  for (const operation of ["despacho", "recuperação", "consulta"] as const) {
    await t.test(operation, async () => {
      const { dependencies, readDocument, calls } = setup(null, async () => ({ found: false }), undefined, null);
      const repository = new InMemoryFiscalDocumentRepository();
      const legacy: FiscalDocument = {
        ...await readDocument(),
        status: operation === "consulta" ? "PROCESSING" : "DRAFT",
        dispatchState: operation === "despacho" ? "PENDING" : operation === "consulta" ? "DONE" : "UNKNOWN",
      };
      repository.seedDocumentForTests(legacy);
      repository.seedDocumentForTests({ ...legacy, id: nationalId, providerCode: "NATIONAL", dpsId });
      const scopedDependencies = { ...dependencies, repository };
      const result = operation === "despacho"
        ? await dispatchNextPendingNfse(tenantId, scopedDependencies, options)
        : operation === "recuperação"
          ? await resolveStalledNfseDispatch(tenantId, scopedDependencies, options)
          : await refreshNextFiscalDocument(tenantId, {
            repository,
            refreshClaimed: async (document) => {
              calls.push(`GET:${document.id}`);
              return document;
            },
          }, options);
      assert.equal(result.documentId, nationalId);
      assert.deepEqual(await repository.findById(tenantId, legacy.id), legacy);
      const expectedCall = operation === "despacho" ? "POST" : operation === "recuperação" ? `DPS:${dpsId}` : `GET:${nationalId}`;
      assert.ok(calls.includes(expectedCall));
    });
  }
});

for (const phase of ["durante o preparo", "durante a gravação do intento"] as const) {
  test(`T-J1-NAC-5 · despacho sem POST nem SENT persistente se o canal fecha ${phase}`, async (t) => {
    const run = setup(dpsId, async () => ({ found: false }), confirmation);
    let available = true;
    const { repository, buildRequest } = run.dependencies;
    const markSent = repository.markSent.bind(repository);
    const markSentSpy = t.mock.method(repository, "markSent", async (...args: Parameters<typeof markSent>) => {
      const stored = await markSent(...args);
      if (phase === "durante a gravação do intento") available = false;
      return stored;
    });
    const result = await dispatchNextPendingNfse(tenantId, {
      ...run.dependencies,
      buildRequest: async (document) => {
        const request = await buildRequest(document);
        if (phase === "durante o preparo") available = false;
        return request;
      },
    }, {
      now,
      providerCode: "NATIONAL",
      assertChannelOpen: async () => {
        if (!available) throw new NfseDispatchClosedError();
      },
    });

    assert.deepEqual(run.calls, [`build:${dpsId}`]);
    assert.equal(markSentSpy.mock.callCount(), phase === "durante o preparo" ? 0 : 1);
    assert.deepEqual(result, { documentId, outcome: "closed" });
    const persisted = await run.readDocument();
    assert.equal(persisted.dispatchState, "PENDING");
    assert.equal(persisted.dispatchLeaseUntil, null);
    assert.equal(persisted.status, "DRAFT");
  });
}

test("T-NAC-02 [CA-02] confirma no despacho nacional com a geração e a DPS reservadas", async () => {
  const run = setup(dpsId, async () => ({ found: false }), confirmation);
  const result = await run.dispatch();
  const persisted = await run.readDocument();
  assert.equal(persisted.status, "CONFIRMED");
  assert.equal(persisted.dispatchState, "DONE");
  assert.deepEqual(result, { documentId, outcome: "confirmed" });
  assert.deepEqual(run.calls, [`build:${dpsId}`, "POST", "markNationalConfirmed"]);
});

test("T-NAC-02 [CA-02] recupera a mesma DPS persistida após timeout no POST", async () => {
  const run = setup(dpsId, async () => confirmation);
  const attempted = await run.attempt();
  const result = await run.recover();
  const recovered = await run.readDocument();
  assert.equal(recovered.status, "CONFIRMED");
  assert.equal(recovered.dispatchState, "DONE");
  assert.deepEqual(run.calls, [`build:${dpsId}`, "POST", `DPS:${attempted.dpsId}`, "markNationalConfirmed"]);
  assert.deepEqual(result, { documentId, outcome: "confirmed" });
  assert.equal(recovered.accessKey, confirmation.accessKey);
  assert.equal(recovered.number, confirmation.number);
  assert.equal(recovered.dpsId, dpsId);
});

const inconclusive: Record<string, () => Promise<NfseNationalLookupResult>> = {
  "timeout na consulta": async () => { throw new Error("timeout no GET"); },
  "indisponibilidade na consulta": async () => ({ found: false }),
  "ausência confirmada de outra DPS": async () => ({ kind: "not_found", dpsId: `${dpsId}0` }),
  "resposta sem referência externa": async () => ({ found: true }),
  "referência sem confirmação": async () => ({ found: true, externalId: "national-result" }),
  "confirmação de outra DPS": async () => ({ ...confirmation, dpsId: `${dpsId}0` }),
  "confirmação sem XML": async () => ({ ...confirmation, xml: "" }),
  "confirmação sem número": async () => ({ ...confirmation, number: "" }),
  "confirmação com chave inválida": async () => ({ ...confirmation, accessKey: "inválida" }),
};

test("T-NAC-02 [CA-02] confirmação incompleta no POST fica recuperável pela DPS sem reenvio", async () => {
  const run = setup(dpsId, async () => ({ found: false }), { ...confirmation, xml: "" });
  await run.attempt();
  assert.deepEqual(await run.recover(), { documentId, outcome: "unknown" });
  assert.deepEqual(run.calls, [`build:${dpsId}`, "POST", `DPS:${dpsId}`]);
});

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
  const previous = await run.readDocument();
  run.repository.reset();
  run.repository.seedDocumentForTests({ ...previous, status: "UNKNOWN", dispatchState: "UNKNOWN" });
  const result = await run.recover();
  assert.deepEqual(run.calls, []);
  assert.deepEqual(result, { documentId, outcome: "unknown" });
  const pending = await run.readDocument();
  assert.equal(pending.status, "UNKNOWN");
  assert.equal(pending.dispatchState, "UNKNOWN");
  assert.equal(pending.dispatchLeaseUntil, null);
});

test("J1-01 [CA-02] porta nacional sem consulta por DPS após timeout conserva um único POST", async () => {
  const run = setup(dpsId, async () => confirmation);
  await run.attempt();
  const result = await run.recover(false);
  assert.equal(run.calls.filter((call) => call === "POST").length, 1);
  assert.deepEqual(run.calls, [`build:${dpsId}`, "POST"]);
  assert.deepEqual(result, { documentId, outcome: "closed" });
  const pending = await run.readDocument();
  assert.equal(pending.status, "UNKNOWN");
  assert.equal(pending.dispatchState, "UNKNOWN");
  assert.equal(pending.dispatchLeaseUntil, null);
  assert.equal(pending.dpsId, dpsId);
});

test("J1-01 [CA-02] porta nacional sem consulta por DPS fecha antes do POST", async () => {
  const run = setup(dpsId, undefined, undefined, "NATIONAL");
  assert.deepEqual(await run.dispatch(), { documentId, outcome: "closed" });
  assert.deepEqual(await run.recover(), { documentId, outcome: "closed" });
  assert.deepEqual(run.calls, []);
  const pending = await run.readDocument();
  assert.equal(pending.dispatchState, "UNKNOWN");
  assert.equal(pending.dispatchLeaseUntil, null);
});

test("J1-01 [CA-02] ausência confirmada da mesma DPS libera reenvio nacional", async () => {
  const run = setup(dpsId, async () => ({ kind: "not_found", dpsId }));
  await run.attempt();
  assert.deepEqual(await run.recover(), { documentId, outcome: "unknown" });
  assert.deepEqual(run.calls, [`build:${dpsId}`, "POST", `DPS:${dpsId}`, `build:${dpsId}`, "POST"]);
  const pending = await run.readDocument();
  assert.equal(pending.dispatchState, "UNKNOWN");
  assert.equal(pending.externalId ?? null, null);
});

test("T-NAC-02 [CA-02] emissor privado com vínculo consulta a chave local e reenvia em found:false", async () => {
  const run = setup(null);
  const previous = await run.readDocument();
  const stamp = { connectionId: "conexao-privada", provider: "focusnfe", environment: "sandbox" } as const;
  run.repository.reset();
  run.repository.seedDocumentForTests({ ...previous, providerConnectionId: stamp.connectionId, provider: stamp.provider });
  Object.assign(run.repository, { readProviderStamp: async () => stamp });
  await run.attempt();
  assert.deepEqual(await run.recover(), { documentId, outcome: "accepted" });
  assert.deepEqual(run.calls, ["build:null", "POST", `legacy:nfse-${documentId}`, "build:null", "POST"]);
  const recovered = await run.readDocument();
  assert.equal(recovered.dispatchState, "DONE");
  assert.equal(recovered.externalId, "accepted-after-retry");
});

test("J1-F4B-01 · worker e emissor nacional aceitam DPS válida com código ausente", async () => {
  const run = setup(dpsId, async () => ({ found: false }), undefined, null);
  const { NationalNfseIssuer } = await import("../src/modules/fiscal/providers/national/national-nfse.issuer.js");
  const operations: string[] = [];
  const issuer = new NationalNfseIssuer({
    async resolveDps() {
      operations.push("resolveDps");
      return undefined;
    },
    async resolveAction() { return undefined; },
  });
  const dependencies = { ...run.dependencies, issuer };
  const options = { now, providerCode: "NATIONAL" } as const;
  assert.deepEqual(await dispatchNextPendingNfse(tenantId, dependencies, options), { documentId, outcome: "closed" });
  assert.deepEqual(operations, ["resolveDps"]);

  const pending = await run.readDocument();
  run.repository.reset();
  run.repository.seedDocumentForTests({ ...pending, dispatchState: "UNKNOWN", dispatchLeaseUntil: null });
  assert.deepEqual(await resolveStalledNfseDispatch(tenantId, dependencies, options), { documentId, outcome: "closed" });
  assert.deepEqual(operations, ["resolveDps", "resolveDps"]);
});

test("J1-F4B-01 · DPS nula, inválida ou com carimbo privado fica fora do worker nacional", async () => {
  const run = setup(null, async () => ({ found: false }), undefined, null);
  const pending = await run.readDocument();
  const options = { now, providerCode: "NATIONAL" } as const;
  for (const override of [
    { dpsId: null },
    { dpsId: "DPS-incompleta" },
    { dpsId, providerConnectionId: "conexao-privada" },
    { dpsId, providerCode: "PRIVADO" },
    { dpsId, dpsSeries: "99999" },
    { dpsId, dpsNumber: "999" },
  ]) {
    run.repository.reset();
    run.repository.seedDocumentForTests({ ...pending, ...override });
    assert.deepEqual(await dispatchNextPendingNfse(tenantId, run.dependencies, options), { outcome: "idle" });
  }
  assert.deepEqual(run.calls, []);
});
