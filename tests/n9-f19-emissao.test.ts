import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryFiscalDocumentRepository, type FiscalLedgerCharge } from "../src/modules/fiscal/fiscal-document.repository.js";
import { AllowMemoryFiscalYardAuthorizer, FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { stableNfseDispatchKey } from "../src/modules/fiscal/fiscal-document.types.js";
import { createMemoryFiscalService, getMemoryFiscalLinkStore, getMemoryFiscalRepositoryForTests } from "../src/modules/fiscal/fiscal.service.js";
import type { FiscalActor } from "../src/modules/fiscal/fiscal.types.js";
import { NfseDispatchClosedError, type NfseIssueRequest, type NfseIssuerPort, type NfseStatusTarget } from "../src/modules/fiscal/nfse-issuer.port.js";
import { InMemoryProcessPartyRoleRepository } from "../src/modules/parties/process-party.repository.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { getMemoryServiceCatalogRepositoryForTests } from "../src/modules/service-catalog/service-catalog.service.js";
import { captureNationalWrite, nationalConfirmation } from "./helpers/nfse-national-confirmation-fixture.js";

const municipio = "3550308";
const codigoMunicipal = "14.01";
const codigoInterno = "SERVICO-INTERNO";

async function fixture(provider: Partial<Pick<NfseIssuerPort, "lookup" | "lookupNationalDps" | "queryStatus" | "fetchPdf" | "cancel" | "lookupCancel">> = {}) {
  const tenantId = randomUUID();
  const processId = randomUUID();
  const actor: FiscalActor = {
    tenantId, userId: randomUUID(), roles: ["manager"],
    permissions: ["fiscal_documents:issue", "screen:patios:processo:nfse", "fiscal_config:manage"],
  };
  const fiscal = getMemoryFiscalRepositoryForTests();
  const parties = new InMemoryProcessPartyRoleRepository();
  const yard = await getMemoryYardRepositoryForTests().createYard({
    tenantId, name: "Pátio fiscal", address: "Rua Sintética, 1", timezone: "America/Sao_Paulo", cityIbgeCode: municipio,
  });
  const item = await getMemoryServiceCatalogRepositoryForTests().create({
    tenantId, name: "Lançamento histórico", requiresDestination: false, isActive: true, status: "active",
  });
  const key = { kind: "ADDITIONAL" as const, serviceCatalogId: item.id };
  const charge: FiscalLedgerCharge = {
    id: randomUUID(), kind: key.kind, totalAmount: "150.00", currency: "BRL", description: null, refDate: null,
    settledAt: new Date(), fiscalOrigin: { ...key, tariffId: randomUUID(), billingMode: "UNIT" },
  };
  const manual = { ...charge, id: randomUUID(), fiscalOrigin: { kind: key.kind, serviceCatalogId: null, tariffId: null, billingMode: null } };
  const target = { processId, chargeId: charge.id };
  const repo = new InMemoryFiscalDocumentRepository({
    loadProcess: async (tenant, process) => tenant === tenantId && process === processId
      ? { status: "RELEASED", yardId: yard.id, removalDocumentNumber: null } : undefined,
    loadCharge: async (tenant, process, id) => tenant === tenantId && process === processId
      ? [charge, manual].find((row) => row.id === id) : undefined,
    loadYard: async (tenant, id) => tenant === tenantId && id === yard.id ? { id, cityIbgeCode: municipio } : undefined,
  });
  const createClassification = async (serviceCode: string, municipalServiceCode: string) => {
    const row = await fiscal.createServiceClassification({
      tenantId, createdBy: actor.userId, serviceCode, description: "Serviço fiscal",
      isCte: false, isWithheld: false, allBranches: true, effectiveFrom: "2020-01-01",
    });
    fiscal.changeMunicipalClassification(actor, row.id, {
      serviceMunicipalityCode: municipio, municipalServiceCode,
      municipalSourceRef: "https://municipio.example/diario/2026-01/lei-1#14.01",
    });
    return fiscal.changeMunicipalClassification(actor, row.id, { approvedAt: new Date() });
  };
  const classification = await createClassification(codigoInterno, codigoMunicipal);
  const taxRule = await fiscal.createTaxRule({
    tenantId, createdBy: actor.userId, scopeType: "YARD", yardId: yard.id, taxLevel: "MUNICIPAL",
    taxCode: "ISS", ratePercent: "5", regime: "1",
  });
  Object.assign(taxRule, { status: "ACTIVE", approvedBy: actor.userId, approvedAt: new Date() });
  const issuerSetting = await fiscal.createIssuerSetting({
    tenantId, createdBy: actor.userId, scopeType: "TENANT", issuerDocument: "11222333000181",
    issuerMunicipalityCode: municipio, dpsSeries: "00001", credentialSecretRef: "secret://fiscal/teste",
  });
  Object.assign(issuerSetting, { status: "ACTIVE" });
  const registerParty = (partyId: string, displayName = "Tomador de teste") => parties.create({
    tenantId, processId, partyId, role: "OWNER", source: "test",
    snapshot: {
      displayName, documents: [], documentType: "CPF", documentKey: "39053344705", recordedAt: new Date().toISOString(),
      contacts: [{ kind: "ADDRESS", street: "Rua Sintética", number: "1", neighborhood: "Centro",
        city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: municipio, source: "test" }],
    },
  });
  const owner = await registerParty(randomUUID());
  const requests: NfseIssueRequest[] = [];
  const confirmedXml = captureNationalWrite(repo);
  const issuer: NfseIssuerPort = {
    issue: async (request) => {
      requests.push(request);
      const reserved = await repo.findById(tenantId, request.stableKey.slice("nfse-".length));
      assert.ok(reserved?.dpsId);
      assert.equal(request.stableKey, stableNfseDispatchKey(reserved.id));
      return nationalConfirmation(reserved.dpsId, "123");
    },
    lookup: async () => ({ found: false }),
    lookupNationalDps: async (dpsId) => ({ kind: "not_found", dpsId }),
    fetchPdf: async () => ({ bytes: new Uint8Array() }),
    ...provider,
  };
  const service = new FiscalDocumentService(repo, createMemoryFiscalService(), parties, new AllowMemoryFiscalYardAuthorizer(), issuer);
  const setLink = (id: string | null, serviceCatalogId: string | null = key.serviceCatalogId) => getMemoryFiscalLinkStore().run(
    actor, (session) => session.saveLink(yard.id, { ...key, serviceCatalogId }, id),
  );
  const attempt = { recipientRole: "OWNER" as const, clientActionId: randomUUID() };
  return { actor, repo, service, target, attempt, charge, manual, classification, taxRule, issuerSetting,
    requests, setLink, createClassification, parties, owner, registerParty, confirmedXml };
}

test("DPS v2 repete a nota sem reenviar nem consumir o próximo número", async () => {
  const f = await fixture();
  await f.setLink(f.classification.id);
  await f.setLink(f.classification.id, null);
  const first = await f.service.issue(f.actor, f.target, f.attempt);
  assert.equal(first.document.dpsNumber, "1");
  assert.ok(first.document.dpsId);
  assert.equal((await f.service.dispatchNextPending(f.actor.tenantId)).outcome, "confirmed");
  const saved = await f.repo.findById(f.actor.tenantId, first.document.id);
  assert.equal(saved?.status, "CONFIRMED");
  assert.equal(saved?.dispatchState, "DONE");
  assert.deepEqual(await f.service.issue(f.actor, f.target, f.attempt), { document: saved, replayed: true });
  assert.deepEqual(await f.service.dispatchNextPending(f.actor.tenantId), { outcome: "idle" });
  assert.equal(f.requests.length, 1);
  const second = await f.service.issue(f.actor, { ...f.target, chargeId: f.manual.id }, {
    ...f.attempt, clientActionId: randomUUID(),
  });
  assert.equal(second.document.dpsNumber, "2");
});

for (const version of [undefined, 2]) {
test(`P-NFSE-REPETICAO-ANTIGA v${version ?? 1}: nota nacional antiga pelo bruto repete sem alterar valor nem reservar outra`, async () => {
  const f = await fixture();
  await f.setLink(f.classification.id);
  const { document } = version === 2 ? await f.service.issue(f.actor, f.target, f.attempt) : await f.repo.reserve({
    ...f.target, tenantId: f.actor.tenantId, actorId: f.actor.userId, clientActionId: f.attempt.clientActionId,
    classification: f.classification, taxRule: f.taxRule, issuerSetting: f.issuerSetting, now: new Date(),
    recipient: {
      role: "OWNER", partyId: f.owner.partyId, displayName: "Tomador original", documentType: "CPF", documentKey: "39053344705",
      street: "Rua Sintética", number: "1", neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: municipio,
    },
  });
  f.repo.applyActionAtomically(f.actor.tenantId, document.id, () => true, (row) => ({ ...row, status: "CONFIRMED", dispatchState: "DONE", number: "ANTIGA" }));
  Object.assign(f.charge, { totalAmount: "120.00", grossTotalAmount: "150.00" });
  const saved = await f.repo.findById(f.actor.tenantId, document.id);
  assert.deepEqual(await f.service.issue(f.actor, f.target, f.attempt), { document: saved, replayed: true });
  const recovered = await f.service.issueEligibility(f.actor, f.target, f.attempt);
  assert.equal(recovered.status, "reserved");
  if (recovered.status === "reserved") assert.deepEqual(recovered.document, saved);
  assert.equal((await f.repo.listByProcessIds(f.actor.tenantId, [f.target.processId])).length, 1);
  assert.deepEqual(await f.service.dispatchNextPending(f.actor.tenantId), { outcome: "idle" });
  assert.equal(f.requests.length, 0);
  assert.equal((await f.repo.findById(f.actor.tenantId, document.id))?.totalAmount, "150.00");
  Object.assign(f.charge, { grossTotalAmount: "160.00" });
  await assert.rejects(f.service.issue(f.actor, f.target, f.attempt), { reason: "idempotency_conflict" });
  Object.assign(f.charge, { grossTotalAmount: "150.00" });
  f.repo.applyActionAtomically(f.actor.tenantId, document.id, () => true, (row) => ({ ...row, status: "UNKNOWN" }));
  await assert.rejects(f.service.issue(f.actor, f.target, f.attempt), { reason: "idempotency_conflict" });
  if (version === 2) {
    f.repo.applyActionAtomically(f.actor.tenantId, document.id, () => true, (row) => ({ ...row, status: "CONFIRMED" }));
    await assert.rejects(f.service.issue(f.actor, f.target, { ...f.attempt, reissue: true }), { reason: "idempotency_conflict" });
  }
});
}

test("DPS sem versão repete a nota quando a cobrança e o tomador conferem", async () => {
  const f = await fixture();
  const { document } = await f.repo.reserve({
    ...f.target, tenantId: f.actor.tenantId, actorId: f.actor.userId, clientActionId: f.attempt.clientActionId,
    classification: f.classification, taxRule: f.taxRule, issuerSetting: f.issuerSetting, now: new Date(),
    recipient: {
      role: "OWNER", partyId: f.owner.partyId, displayName: "Tomador original", documentType: "CPF", documentKey: "39053344705",
      street: "Rua Sintética", number: "1", neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: municipio,
    },
  });
  assert.equal(document.issueIdentityVersion, undefined);
  assert.ok(document.dpsId);
  f.repo.applyActionAtomically(f.actor.tenantId, document.id, () => true, (row) => ({
    ...row,
    status: "UNKNOWN",
    dispatchState: "UNKNOWN",
    serviceSnapshot: { ...row.serviceSnapshot, chargeKind: undefined, chargeServiceCatalogId: undefined },
  }));
  const saved = await f.repo.findById(f.actor.tenantId, document.id);
  assert.deepEqual(await f.service.issue(f.actor, f.target, f.attempt), { document: saved, replayed: true });
  const recovered = await f.service.issueEligibility(f.actor, f.target, f.attempt);
  assert.equal(recovered.status, "reserved");
  if (recovered.status === "reserved") assert.deepEqual(recovered.document, saved);
  assert.deepEqual(await f.repo.findById(f.actor.tenantId, document.id), saved);
  assert.equal(f.requests.length, 0);
});

test("DPS com valor divergente na mesma cobrança retorna 409 sem efeito", async () => {
  const f = await fixture();
  await f.setLink(f.classification.id);
  const { document } = await f.service.issue(f.actor, f.target, f.attempt);
  Object.assign(f.charge, { totalAmount: "151.00" });
  await assert.rejects(f.service.issue(f.actor, f.target, f.attempt), { statusCode: 409, reason: "idempotency_conflict" });
  Object.assign(f.charge, {
    totalAmount: document.totalAmount,
    fiscalOrigin: { ...f.charge.fiscalOrigin, serviceCatalogId: randomUUID() },
  });
  await assert.rejects(f.service.issue(f.actor, f.target, f.attempt), { statusCode: 409, reason: "idempotency_conflict" });
  assert.deepEqual(await f.repo.findById(f.actor.tenantId, document.id), document);
  assert.equal(f.requests.length, 0);
});

test("T-2 vínculo catalogado não herda manual e nova reserva revalida após prévia", async () => {
  const f = await fixture();
  await f.setLink(f.classification.id, null);
  assert.equal((await f.service.issueEligibility(f.actor, { ...f.target, chargeId: f.manual.id }, {})).status, "ready");
  const missing = await f.service.issueEligibility(f.actor, f.target, {});
  assert.equal(missing.status, "pending");
  assert.equal(missing.canManageSelectedYard, true);
  await assert.rejects(f.service.issue(f.actor, f.target, f.attempt), { reason: "fiscal_charge_service_required" });
  await f.setLink(f.classification.id);
  assert.deepEqual(await f.service.issueEligibility(f.actor, f.target, {}), { status: "ready", canManageSelectedYard: true });
  await f.setLink(null);
  await assert.rejects(f.service.issue(f.actor, f.target, f.attempt), { reason: "fiscal_charge_service_required" });
  assert.equal(await f.repo.findByCharge(f.actor.tenantId, f.target.processId, f.target.chargeId), undefined);
  assert.deepEqual(await f.service.dispatchNextPending(f.actor.tenantId), { outcome: "idle" });
  assert.equal(f.requests.length, 0);
});

test("T-2 repetição v2 antecede vínculo alterado e removido e preserva o tomador da reserva", async () => {
  const f = await fixture();
  await f.setLink(f.classification.id);
  const first = await f.service.issue(f.actor, f.target, f.attempt);
  const replacement = await f.createClassification("OUTRO", "15.02");
  await f.setLink(replacement.id);
  assert.deepEqual(await f.service.issue(f.actor, f.target, f.attempt), { document: first.document, replayed: true });
  await f.setLink(null);
  await f.parties.end(f.actor.tenantId, f.owner.id);
  const renamed = await f.registerParty(f.owner.partyId, "Nome atualizado");
  assert.deepEqual(await f.service.issue(f.actor, f.target, f.attempt), { document: first.document, replayed: true });
  assert.equal((await f.service.issueEligibility(f.actor, f.target, f.attempt)).status, "reserved");
  await assert.rejects(f.service.issue(f.actor, { ...f.target, chargeId: f.manual.id }, f.attempt), { reason: "idempotency_conflict" });
  await f.parties.end(f.actor.tenantId, renamed.id);
  await f.registerParty(randomUUID());
  await assert.rejects(f.service.issue(f.actor, f.target, f.attempt), { reason: "idempotency_conflict" });
});

test("T-2 intenção v2 divergente conflita com a chave reservada", async () => {
  const f = await fixture();
  await f.setLink(f.classification.id);
  await f.service.issue(f.actor, f.target, f.attempt);
  await assert.rejects(f.service.issue(f.actor, f.target, { ...f.attempt, reissue: true }), { reason: "idempotency_conflict" });
  await assert.rejects(f.service.issueEligibility(f.actor, f.target, { ...f.attempt, reissue: "true" }), { reason: "idempotency_conflict" });
});

test("T-2 reemissão nova requer vínculo vigente e preserva o retrato cancelado", async () => {
  const f = await fixture();
  await f.setLink(f.classification.id);
  const first = (await f.service.issue(f.actor, f.target, f.attempt)).document;
  f.repo.applyActionAtomically(f.actor.tenantId, first.id, () => true, (row) => ({
    ...row, status: "CANCELLED", dispatchState: "DONE",
  }));
  await f.setLink(null);
  const reissue = { ...f.attempt, clientActionId: randomUUID(), reissue: true };
  await assert.rejects(f.service.issue(f.actor, f.target, reissue), { reason: "fiscal_charge_service_required" });
  assert.equal((await f.repo.findById(f.actor.tenantId, first.id))?.status, "CANCELLED");
  const replacement = await f.createClassification("SUBSTITUTO", "15.02");
  await f.setLink(replacement.id);
  const second = (await f.service.issue(f.actor, f.target, reissue)).document;
  assert.notEqual(second.id, first.id);
  assert.equal(second.issueReissue, true);
  assert.equal(second.serviceSnapshot.municipalServiceCode, "15.02");
  assert.equal((await f.repo.findById(f.actor.tenantId, first.id))?.serviceSnapshot.municipalServiceCode, codigoMunicipal);
});

test("T-2 snapshot persiste código municipal distinto do interno", async () => {
  const f = await fixture();
  await f.setLink(f.classification.id);
  const { document } = await f.service.issue(f.actor, f.target, f.attempt);
  const saved = await f.repo.findById(f.actor.tenantId, document.id);
  assert.equal(saved?.serviceSnapshot.serviceCode, codigoInterno);
  assert.equal(saved?.serviceSnapshot.municipalServiceCode, codigoMunicipal);
  assert.equal(saved?.serviceSnapshot.provisionMunicipalityCode, municipio);
  assert.equal(saved?.number ?? null, null);
});

test("T-2 porta recebe par municipal do snapshot original", async () => {
  const f = await fixture();
  await f.setLink(f.classification.id);
  await f.service.issue(f.actor, f.target, f.attempt);
  await f.setLink(null);
  assert.equal((await f.service.dispatchNextPending(f.actor.tenantId)).outcome, "confirmed");
  assert.equal(f.requests.length, 1);
  assert.deepEqual([f.requests[0]!.service.provisionMunicipalityCode, f.requests[0]!.service.municipalServiceCode], [municipio, codigoMunicipal]);
  assert.equal(f.requests[0]!.service.serviceCode, codigoInterno);
});

test("T-2 v1 recupera por prévia e porta bloqueia despacho sem código municipal", async () => {
  const f = await fixture();
  const { document } = await f.repo.reserve({
    ...f.target, tenantId: f.actor.tenantId, actorId: f.actor.userId, clientActionId: f.attempt.clientActionId,
    classification: { ...f.classification, municipalServiceCode: undefined }, taxRule: f.taxRule, issuerSetting: f.issuerSetting, now: new Date(),
    recipient: {
      role: "OWNER", partyId: f.owner.partyId, displayName: "Tomador original", documentType: "CPF", documentKey: "39053344705",
      street: "Rua Sintética", number: "1", neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: municipio,
    },
  });
  // Simula histórico anterior à numeração nacional sem alterar a identidade v1.
  f.repo.applyActionAtomically(f.actor.tenantId, document.id, () => true, (row) => ({
    ...row, dpsId: undefined, dpsNumber: undefined, dpsSeries: undefined,
  }));
  await assert.rejects(f.service.issue(f.actor, f.target, f.attempt), { reason: "legacy_issue_intent_unknown" });
  const recovery = await f.service.issueEligibility(f.actor, f.target, { ...f.attempt, reissue: "true" });
  assert.equal(recovery.status, "reserved");
  if (recovery.status !== "reserved") assert.fail("documento deveria estar reservado");
  assert.deepEqual(recovery.document.serviceSnapshot, document.serviceSnapshot);
  await assert.rejects(f.service.issueEligibility(f.actor, { ...f.target, chargeId: f.manual.id }, f.attempt), { reason: "idempotency_conflict" });
  await assert.rejects(f.service.buildIssueRequest(f.actor.tenantId, document), { reason: "municipal_service_code_required" });
  assert.deepEqual(await f.service.dispatchNextPending(f.actor.tenantId), { outcome: "idle" });
  await f.setLink(f.classification.id, null);
  const current = await f.service.issue(f.actor, { ...f.target, chargeId: f.manual.id }, { ...f.attempt, clientActionId: randomUUID() });
  assert.deepEqual(await f.service.dispatchNextPending(f.actor.tenantId), { documentId: current.document.id, outcome: "confirmed" });
  assert.equal(f.requests.length, 1);
  assert.equal((await f.repo.findById(f.actor.tenantId, document.id))?.dispatchState, "PENDING");
  f.repo.applyActionAtomically(f.actor.tenantId, document.id, () => true, (row) => ({
    ...row, payloadDigest: "digest-inconsistente",
  }));
  await assert.rejects(f.service.issueEligibility(f.actor, f.target, f.attempt), { reason: "idempotency_conflict" });
});

test("T-2 portão de implantação mantém emissor padrão fechado", async () => {
  const f = await fixture();
  await f.setLink(f.classification.id);
  const defaultService = new FiscalDocumentService(
    f.repo, createMemoryFiscalService(), f.parties, new AllowMemoryFiscalYardAuthorizer(),
  );
  const { document } = await defaultService.issue(f.actor, f.target, f.attempt);
  assert.deepEqual(await defaultService.dispatchNextPending(f.actor.tenantId), { documentId: document.id, outcome: "closed" });
  const saved = await f.repo.findById(f.actor.tenantId, document.id);
  assert.equal(saved?.dispatchState, "PENDING");
  assert.equal(saved?.status, "DRAFT");
  assert.equal(saved?.dispatchLeaseUntil, null);
  assert.equal(f.confirmedXml.size, 0);
  assert.equal(saved?.externalId, null);
  assert.equal(f.requests.length, 0);
});

// A nota legada só é consultada pela conexão que a emitiu.
const legacyStamp = { connectionId: randomUUID(), provider: "focusnfe", environment: "sandbox" } as const;

async function reserveUncertainLegacyNote(f: Awaited<ReturnType<typeof fixture>>) {
  await f.setLink(f.classification.id);
  const { document } = await f.service.issue(f.actor, f.target, f.attempt);
  f.repo.applyActionAtomically(f.actor.tenantId, document.id, () => true, (row) => ({
    ...row, status: "UNKNOWN", dispatchState: "UNKNOWN", dispatchLeaseUntil: null,
    providerCode: null, providerContractVersion: null, dpsId: null, dpsNumber: null, dpsSeries: null,
    serviceSnapshot: { ...row.serviceSnapshot, municipalServiceCode: undefined },
    issueIdentityVersion: undefined, issueReissue: undefined,
    providerConnectionId: legacyStamp.connectionId, provider: legacyStamp.provider,
  }));
  Object.assign(f.repo, { readProviderStamp: async () => legacyStamp });
  return document.id;
}

test("G1 nota legada com envio incerto é resolvida na segunda consulta", async () => {
  let lookups = 0;
  const f = await fixture({
    lookup: async () => ++lookups === 1 ? { found: false } : { found: true, externalId: "aceita-pelo-provedor" },
  });
  const { tenantId } = f.actor;
  const documentId = await reserveUncertainLegacyNote(f);

  const first = await f.service.resolveStalledDispatch(tenantId).catch((error) => ({ error: error.reason }));
  const saved = await f.repo.findById(tenantId, documentId);
  const second = await f.service.resolveStalledDispatch(tenantId);
  assert.deepEqual(
    { lookups, second: second.outcome, issues: f.requests.length },
    { lookups: 2, second: "resolved-by-lookup", issues: 0 },
    JSON.stringify({ first, status: saved?.status, dispatchState: saved?.dispatchState }),
  );
  assert.deepEqual(first, { documentId, outcome: "unknown" });
  assert.equal((await f.repo.findById(tenantId, documentId))?.externalId, "aceita-pelo-provedor");
});

test("G1 consultas negativas repetidas preservam a atualização manual da nota legada", async () => {
  let lookups = 0;
  let closeLookup = false;
  const statusTargets: NfseStatusTarget[] = [];
  const f = await fixture({
    lookup: async () => {
      lookups++;
      if (closeLookup) throw new NfseDispatchClosedError();
      return { found: false };
    },
    queryStatus: async (_issuer, target) => {
      statusTargets.push(target);
      return { kind: "confirmed", number: "NF-LEGADA" };
    },
  });
  const { tenantId } = f.actor;
  const documentId = await reserveUncertainLegacyNote(f);

  for (let round = 1; round <= 2; round++) {
    assert.deepEqual(await f.service.resolveStalledDispatch(tenantId), { documentId, outcome: "unknown" });
    const saved = await f.repo.findById(tenantId, documentId);
    assert.equal(saved?.status, "UNKNOWN");
    assert.equal(saved?.dispatchState, "UNKNOWN");
    assert.equal(saved?.dispatchLeaseUntil, null);
    assert.equal(lookups, round);
    assert.deepEqual(await f.service.dispatchNextPending(tenantId), { outcome: "idle" });
  }
  closeLookup = true;
  assert.deepEqual(await f.service.resolveStalledDispatch(tenantId), { documentId, outcome: "closed" });

  const actor = { ...f.actor, permissions: [...f.actor.permissions, "fiscal_documents:refresh"] };
  const saved = await f.repo.findById(tenantId, documentId);
  assert.ok(saved);
  assert.equal((await f.service.readCapabilities(actor, saved)).canRefresh, true);
  const refreshed = await f.service.refresh(actor, documentId);
  assert.equal(refreshed.status, "CONFIRMED");
  assert.equal(refreshed.number, "NF-LEGADA");
  assert.deepEqual(statusTargets, [{ stableKey: stableNfseDispatchKey(documentId) }]);
  assert.equal(f.requests.length, 0);
});

test("G2 consulta a outra nota incerta quando a mais antiga continua sem resposta", async () => {
  const lookups: string[] = [];
  let confirmation: ReturnType<typeof nationalConfirmation>;
  const f = await fixture({
    lookup: async (key) => {
      lookups.push(key);
      return { found: false };
    },
    lookupNationalDps: async (id) => {
      lookups.push(id);
      return id === confirmation.dpsId ? confirmation : { kind: "not_found", dpsId: id };
    },
  });
  const { tenantId } = f.actor;
  const oldestId = await reserveUncertainLegacyNote(f);
  await f.setLink(f.classification.id, null);
  const { document: newer } = await f.service.issue(
    f.actor, { ...f.target, chargeId: f.manual.id }, { ...f.attempt, clientActionId: randomUUID() },
  );
  assert.ok(newer.dpsId);
  confirmation = nationalConfirmation(newer.dpsId, "456");
  for (const [id, date] of [[oldestId, "2025-01-01Z"], [newer.id, "2025-01-02Z"]] as const) {
    assert.ok(f.repo.applyActionAtomically(tenantId, id, () => true, (row) => ({
      ...row, status: "UNKNOWN", dispatchState: "UNKNOWN",
      createdAt: new Date(date), updatedAt: new Date(date),
    })));
  }

  assert.deepEqual(await f.service.resolveStalledDispatch(tenantId), { documentId: oldestId, outcome: "unknown" });
  assert.deepEqual(await f.service.resolveStalledDispatch(tenantId), { documentId: newer.id, outcome: "confirmed" });
  assert.deepEqual(lookups, [stableNfseDispatchKey(oldestId), newer.dpsId]);
  assert.equal((await f.repo.findById(tenantId, oldestId))?.dispatchState, "UNKNOWN");
  const resolved = await f.repo.findById(tenantId, newer.id);
  assert.equal(resolved?.dispatchState, "DONE");
  assert.equal(resolved?.status, "CONFIRMED");
  assert.equal(resolved?.accessKey, confirmation.accessKey);
  assert.equal(resolved?.number, confirmation.number);
  assert.equal(f.confirmedXml.get(newer.id), confirmation.xml);
  assert.equal(f.requests.length, 0);
});

test("F4b atualização, impressão e cancelamento privados usam a mesma conexão gravada", async () => {
  const stamp = { connectionId: randomUUID(), provider: "focusnfe", environment: "sandbox" } as const;
  const received: Array<unknown> = [];
  const f = await fixture({
    queryStatus: async (issuer) => {
      received.push(issuer.providerStamp);
      return { kind: "confirmed", number: "NF-PRIVADA" };
    },
    fetchPdf: async (request) => {
      received.push(request.providerStamp);
      return { bytes: Buffer.from("%PDF-1.7\n") };
    },
    cancel: async ({ issuer }) => {
      received.push(issuer.providerStamp);
      return { kind: "unknown" };
    },
    lookupCancel: async (issuer) => {
      received.push(issuer.providerStamp);
      return { found: true, outcome: "accepted", providerEventId: "cancel-aceito" };
    },
  });
  await f.setLink(f.classification.id);
  const { document } = await f.service.issue(f.actor, f.target, f.attempt);
  const legacy = { ...document, id: randomUUID(), providerCode: null, dpsId: null, externalId: "nf-externa",
    providerConnectionId: stamp.connectionId, provider: stamp.provider,
    status: "PROCESSING" as const, dispatchState: "DONE" as const };
  f.repo.seedDocumentForTests(legacy);
  Object.assign(f.repo, { readProviderStamp: async () => stamp });

  const refreshed = await f.service.refresh(f.actor, legacy.id);
  assert.equal(refreshed.status, "CONFIRMED");
  await f.service.fetchPdfById(f.actor, legacy.id);
  await f.service.cancel(f.actor, legacy.id, { reason: "Cancelamento fiscal de teste", clientActionId: randomUUID() });
  const outcome = await f.service.resolveStalledCancel(f.actor.tenantId, { now: new Date(Date.now() + 60_000) });
  assert.equal(outcome.documentId, legacy.id);
  assert.deepEqual(received, [stamp, stamp, stamp, stamp]);
});
