import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { seedActiveRemovalClassification } from "./helpers/fiscal-classification-fixture.js";

import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import type { TenantFiscalSetting } from "../src/modules/fiscal/fiscal.types.js";
import { ClosedNfseIssuer, NfseDispatchClosedError } from "../src/modules/fiscal/nfse-issuer.port.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import type { NfseStatusResult } from "../src/modules/fiscal/nfse-issuer.port.js";
import { InMemoryFiscalDocumentRepository, type FiscalDocumentLedger, type ReserveFiscalDocumentInput } from "../src/modules/fiscal/fiscal-document.repository.js";

test("T-25 situação e cancel usam o emissor da nota", async () => {
  const tenantId = randomUUID();
  const originalId = randomUUID();
  const original = {
    id: originalId, tenantId, issuerDocument: "issuer-A", issuerMunicipalityCode: "3550308", credentialSecretRef: "opaque-A", status: "ACTIVE",
  } as TenantFiscalSetting;
  const current = {
    ...original, id: randomUUID(), issuerDocument: "issuer-B", credentialSecretRef: "opaque-B",
  };
  const service = new FiscalService({
    findIssuerSettingById: async (tenant: string, id: string) => tenant === tenantId && id === originalId ? original : undefined,
    list: async () => ({ issuerSettings: [current], serviceClassifications: [], taxRules: [] }),
  } as never);
  const context = await service.resolveDocumentIssuer(tenantId, originalId);
  assert.equal(context.issuerSettingId, originalId);
  assert.equal(context.document, "issuer-A");
  assert.equal(context.credentialSecretRef, "opaque-A");
  const documentService = new FiscalDocumentService(
    {} as never,
    { resolveDocumentIssuer: async () => context, resolveIssuerSetting: async () => current } as never,
    {} as never,
    { assertAccess: async () => {} },
  );
  const request = await documentService.buildIssueRequest(tenantId, {
    id: randomUUID(), tenantId, issuerSettingId: originalId, actorId: randomUUID(), recipientSnapshot: {} as never,
    serviceSnapshot: { municipalServiceCode: "14.01" } as FiscalDocument["serviceSnapshot"],
  } as FiscalDocument);
  assert.equal(request.issuer.document, "issuer-A");
  assert.equal(request.issuer.credentialSecretRef, "opaque-A");
  await assert.rejects(
    service.resolveDocumentIssuer(tenantId, randomUUID()),
    (error: unknown) => error !== null && typeof error === "object" && "reason" in error && error.reason === "document_issuer_unavailable",
  );
});

test("T-12 emissor fechado não executa consulta nem cancelamento", async () => {
  const issuer = new ClosedNfseIssuer();
  const context = { issuerSettingId: randomUUID(), document: "issuer-A", municipalityCode: "3550308", credentialSecretRef: "opaque-A" };
  await assert.rejects(issuer.queryStatus(context, { stableKey: "nfse-opaque" }), NfseDispatchClosedError);
  await assert.rejects(issuer.cancel({ issuer: context, target: { stableKey: "nfse-opaque" }, stableKey: "nfse-cancel-opaque", reason: "motivo" }), NfseDispatchClosedError);
  await assert.rejects(issuer.lookupCancel(context, "nfse-cancel-opaque"), NfseDispatchClosedError);
});

test("T-12 job consulta somente nota devida da organização e respeita próxima consulta", async () => {
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const actorId = randomUUID();
  const yardId = randomUUID();
  const ledger: FiscalDocumentLedger = {
    loadProcess: async () => ({ status: "RELEASED", yardId, removalDocumentNumber: null }),
    loadCharge: async (_tenant, _process, chargeId) => ({ id: chargeId, kind: "REMOVAL", totalAmount: "150.00", currency: "BRL", description: null, refDate: null, settledAt: new Date() }),
    loadYard: async () => ({ id: yardId, cityIbgeCode: "3550308" }),
  };
  const repository = new InMemoryFiscalDocumentRepository(ledger);
  const originalId = randomUUID();
  const reserve = async (tenant: string) => repository.reserve({
    tenantId: tenant, processId: randomUUID(), chargeId: randomUUID(), actorId,
    clientActionId: randomUUID(), now: new Date(),
    recipient: { role: "OWNER", partyId: randomUUID() },
    classification: await seedActiveRemovalClassification(tenant, actorId),
    taxRule: { id: randomUUID(), status: "ACTIVE", approvedBy: actorId, approvedAt: new Date(), regime: "1", ratePercent: "5", taxCode: "ISS" },
    issuerSetting: { id: originalId, issuerDocument: "12345678000190", dpsSeries: "00001", issuerMunicipalityCode: "3550308" },
  } as unknown as ReserveFiscalDocumentInput);
  const own = (await reserve(tenantId)).document;
  const other = (await reserve(otherTenantId)).document;
  for (const [tenant, document] of [[tenantId, own], [otherTenantId, other]] as const) {
    const leased = await repository.leaseNextPending(tenant, new Date(), 30_000);
    assert.equal(leased?.id, document.id);
    assert.equal(await repository.markSent(tenant, document.id, new Date(), 30_000, leased!.dispatchGeneration!), true);
    assert.equal((await repository.markProcessing(tenant, document.id, "external-1", new Date(), leased!.dispatchGeneration!))?.status, "PROCESSING");
  }
  let queries = 0;
  const service = new FiscalDocumentService(
    repository,
    { resolveDocumentIssuer: async (_tenant: string, settingId: string) => ({ issuerSettingId: settingId, document: "issuer-A", municipalityCode: "3550308", credentialSecretRef: "opaque-A" }) } as never,
    {} as never,
    { assertAccess: async () => {} },
    { issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }),
      queryStatus: async () => { queries++; return { kind: "processing" }; } } as never,
  );
  const first = await service.refreshNextDue(tenantId);
  assert.equal(first.outcome, "refreshed");
  assert.equal(first.documentId, own.id);
  assert.equal(queries, 1);
  assert.equal((await repository.findById(otherTenantId, other.id))?.status, "PROCESSING");
  assert.equal((await service.refreshNextDue(tenantId)).outcome, "idle");
  assert.equal(queries, 1, "next_refresh_at impede consulta imediata repetida");
  assert.equal((await service.refreshNextDue(otherTenantId)).documentId, other.id);
  assert.equal(queries, 2);
});

test("T-01 refresh — mapa completo do emissor", async () => {
  const cases: Array<[NfseStatusResult, string]> = [
    [{ kind: "processing" }, "PROCESSING"],
    [{ kind: "confirmed", number: "42", accessKey: "key-42" }, "CONFIRMED"],
    [{ kind: "rejected", message: "Recusa do emissor", code: "rejected" }, "REJECTED"],
    [{ kind: "cancelled" }, "CANCELLED"],
    [{ kind: "other", text: "texto desconhecido" }, "UNKNOWN"],
  ];
  for (const [provider, expected] of cases) {
    const tenantId = randomUUID();
    const documentId = randomUUID();
    const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
    let document = { id: documentId, tenantId, yardId: randomUUID(), issuerSettingId: randomUUID(), status: "PROCESSING", externalId: "external-1", dispatchState: "DONE", refreshGeneration: 0 } as FiscalDocument;
    let events = 0;
    const issuer = { issuerSettingId: document.issuerSettingId, document: "issuer-A", municipalityCode: "3550308", credentialSecretRef: "opaque-A" };
    const service = new FiscalDocumentService(
      {
        findById: async () => document,
        claimRefresh: async () => ({ ...document, refreshGeneration: 1 }),
        finishRefresh: async (_tenant: string, _id: string, _generation: number, next: FiscalDocument, event: unknown) => {
          document = next;
          if (event) events++;
          return next;
        },
        releaseRefresh: async () => {},
      } as never,
      { resolveDocumentIssuer: async () => issuer } as never,
      {} as never,
      { assertAccess: async () => {} },
      { issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }), queryStatus: async (context: unknown, target: unknown) => {
        assert.deepEqual(context, issuer);
        assert.deepEqual(target, { externalId: "external-1" });
        return provider;
      } } as never,
    );
    const result = await service.refresh(actor, documentId);
    assert.equal(result.status, expected, provider.kind);
    assert.equal(events, provider.kind === "processing" ? 0 : 1, provider.kind);
    if (provider.kind === "confirmed") {
      assert.equal(result.number, "42");
      assert.equal(result.accessKey, "key-42");
      assert.ok(result.confirmedAt);
    }
    if (provider.kind === "rejected") assert.equal(result.rejectionMessage, "Recusa do emissor");
    if (provider.kind === "other") assert.equal(result.failureCode, "texto desconhecido");
  }
});

test("P-NFSE-CANCELLING-CONCLUIDO: confirmação da nota não conclui cancelamento municipal", async () => {
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
  const documentId = randomUUID();
  let document = {
    id: documentId, tenantId: actor.tenantId, yardId: randomUUID(), issuerSettingId: randomUUID(),
    status: "CANCELLING", externalId: "nota-prefeitura", dispatchState: "DONE",
    cancelledAt: null, refreshGeneration: 0,
  } as FiscalDocument;
  const events: unknown[] = [];
  let providerStatus: NfseStatusResult = { kind: "confirmed", number: "42" };
  const service = new FiscalDocumentService(
    {
      findById: async () => document,
      claimRefresh: async () => ({ ...document, refreshGeneration: document.refreshGeneration! + 1 }),
      finishRefresh: async (_tenant: string, _id: string, _generation: number, next: FiscalDocument, event: unknown) => {
        document = next;
        if (event) events.push(event);
        return next;
      },
    } as never,
    { resolveDocumentIssuer: async () => ({ issuerSettingId: document.issuerSettingId }) } as never,
    {} as never,
    { assertAccess: async () => {} },
    { queryStatus: async () => providerStatus } as never,
  );

  const pending = await service.refresh(actor, documentId);
  assert.equal(pending.status, "CANCELLING");
  assert.equal(document.status, "CANCELLING");
  assert.equal(document.cancelledAt, null);
  assert.equal(events.length, 0);

  providerStatus = { kind: "cancelled" };
  const cancelled = await service.refresh(actor, documentId);
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(document.status, "CANCELLED");
  assert.ok(document.cancelledAt);
  assert.equal(events.length, 1);
});

test("T-21 despacho antigo não revalida documento após troca de posse", async () => {
  const tenantId = randomUUID();
  const processId = randomUUID();
  const chargeId = randomUUID();
  const yardId = randomUUID();
  const actorId = randomUUID();
  const ledger: FiscalDocumentLedger = {
    loadProcess: async () => ({ status: "RELEASED", yardId, removalDocumentNumber: null }),
    loadCharge: async () => ({ id: chargeId, kind: "REMOVAL", totalAmount: "150.00", currency: "BRL", description: null, refDate: null, settledAt: new Date() }),
    loadYard: async () => ({ id: yardId, cityIbgeCode: "3550308" }),
  };
  const repository = new InMemoryFiscalDocumentRepository(ledger);
  const input = {
    tenantId, processId, chargeId, actorId, clientActionId: randomUUID(), now: new Date(),
    recipient: { role: "OWNER", partyId: randomUUID() },
    classification: await seedActiveRemovalClassification(tenantId, actorId),
    taxRule: { id: randomUUID(), status: "ACTIVE", approvedBy: actorId, approvedAt: new Date(), regime: "1", ratePercent: "5", taxCode: "ISS" },
    issuerSetting: { id: randomUUID(), issuerDocument: "12345678000190", dpsSeries: "00001", issuerMunicipalityCode: "3550308" },
  } as unknown as ReserveFiscalDocumentInput;
  const document = (await repository.reserve(input)).document;
  const leased = await repository.leaseNextPending(tenantId, new Date(), 30_000);
  assert.ok(leased);
  assert.ok(leased.dispatchGeneration);
  assert.equal(await repository.markSent(tenantId, document.id, new Date(), 30_000, leased.dispatchGeneration), true);
  assert.equal((await repository.markProcessing(tenantId, document.id, "external-1", new Date(), leased.dispatchGeneration))?.status, "PROCESSING");
  const claimed = await repository.claimRefresh(tenantId, document.id, new Date(), 30_000);
  assert.ok(claimed);
  const next = { ...claimed, status: "CANCELLING" as const };
  const after = await repository.finishRefresh(tenantId, document.id, claimed.refreshGeneration!, next, {
    action: "refresh", actorId, fromStatus: "PROCESSING", toStatus: "CANCELLING", occurredAt: new Date(),
  });
  assert.equal(after?.status, "CANCELLING");
  assert.equal(await repository.markProcessing(tenantId, document.id, "external-stale", new Date(), leased.dispatchGeneration), undefined);
  assert.equal(await repository.markRejected(tenantId, document.id, "stale", new Date(), leased.dispatchGeneration), undefined);
  assert.equal(await repository.markUnknown(tenantId, document.id, new Date(), leased.dispatchGeneration), undefined);
  assert.equal((await repository.findById(tenantId, document.id))?.status, "CANCELLING");
});
