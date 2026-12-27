// B-FIX-713PC · T-01/T-02/T-03 (memória) — travas do emissor antes de emitir NFS-e: versão DRAFT
// substituta não descarta a ACTIVE vigente no resolver estrutural, substituição ACTIVE normal segue
// resolvendo a nova versão e o despacho (buildIssueRequest) exige emissor ACTIVE, vigente e com
// referência de credencial antes de qualquer envio. O produto real é exercitado: FiscalService com
// repositório de memória + FiscalDocumentService; nenhuma asserção depende de mock do objeto testado.
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  InMemoryFiscalDocumentRepository,
  isoBusinessDateUtc,
} from "../src/modules/fiscal/fiscal-document.repository.js";
import {
  AllowMemoryFiscalYardAuthorizer,
  FiscalDocumentService,
} from "../src/modules/fiscal/fiscal-document.service.js";
import type {
  FiscalDocument,
  FiscalDocumentRecipient,
  FiscalDocumentServiceSnapshot,
} from "../src/modules/fiscal/fiscal-document.types.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import type { FiscalActor, TenantFiscalSetting } from "../src/modules/fiscal/fiscal.types.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";

const ISSUER_DOCUMENT = "12345678000190";
const MUNICIPALITY_CODE = "3550308";

function managerActor(tenantId: string): FiscalActor {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["fiscal_config:manage"] };
}

function fiscalServiceForNewTenant(): { service: FiscalService; who: FiscalActor } {
  const who = managerActor(randomUUID());
  return { service: new FiscalService(new InMemoryFiscalRepository()), who };
}

function createTenantIssuer(
  service: FiscalService,
  who: FiscalActor,
  overrides: Record<string, unknown> = {},
): Promise<TenantFiscalSetting> {
  return service.createIssuerSetting(who, {
    scopeType: "TENANT",
    issuerDocument: ISSUER_DOCUMENT,
    issuerMunicipalityCode: MUNICIPALITY_CODE,
    credentialSecretRef: `secret://fiscal/${randomUUID()}`,
    effectiveFrom: "2026-01-01",
    ...overrides,
  });
}

// Mesma técnica do teste mergeado (tests/b-leg-m07-02-nfse.test.ts, helper activate): o repositório
// de memória devolve o próprio registro armazenado; o ensaio promove/ajusta campos do registro.
function mutate<T>(record: T, changes: Record<string, unknown>): T {
  Object.assign(record as unknown as Record<string, unknown>, changes);
  return record;
}

function documentService(fiscal: FiscalService): FiscalDocumentService {
  return new FiscalDocumentService(
    new InMemoryFiscalDocumentRepository(),
    fiscal,
    getMemoryProcessPartyRoleRepositoryForTests(),
    new AllowMemoryFiscalYardAuthorizer(),
  );
}

function recipientSnapshot(): FiscalDocumentRecipient {
  return {
    role: "OWNER",
    partyId: randomUUID(),
    displayName: "Tomador Sintetico",
    documentType: "CPF",
    documentKey: "39053344705",
    street: "Rua das Flores",
    number: "120",
    neighborhood: "Centro",
    city: "Sao Paulo",
    state: "SP",
    postalCode: "01310000",
    ibgeCode: MUNICIPALITY_CODE,
  };
}

function serviceSnapshot(businessDate: string): FiscalDocumentServiceSnapshot {
  return {
    serviceCode: "06.04",
    municipalServiceCode: "14.01",
    description: "Estadia e remocao de veiculos",
    amountCents: "15000",
    issCents: "750",
    ratePercent: "5",
    regime: "1",
    taxCode: "ISS",
    provisionMunicipalityCode: MUNICIPALITY_CODE,
    issuerMunicipalityCode: MUNICIPALITY_CODE,
    businessDate,
    competence: businessDate.slice(0, 7),
  };
}

function pendingDocument(tenantId: string, issuerSettingId: string): FiscalDocument {
  const businessDate = isoBusinessDateUtc(new Date());
  const now = new Date();
  return {
    id: randomUUID(),
    tenantId,
    processId: randomUUID(),
    chargeId: randomUUID(),
    yardId: randomUUID(),
    documentType: "NFSE",
    status: "DRAFT",
    totalAmount: "150.00",
    currency: "BRL",
    recipientRole: "OWNER",
    recipientSnapshot: recipientSnapshot(),
    classificationId: randomUUID(),
    taxRuleId: randomUUID(),
    issuerSettingId,
    serviceSnapshot: serviceSnapshot(businessDate),
    actorId: randomUUID(),
    clientActionId: randomUUID(),
    payloadDigest: randomUUID(),
    dispatchState: "PENDING",
    dispatchLeaseUntil: null,
    externalId: null,
    issuedAt: null,
    failureCode: null,
    createdAt: now,
    updatedAt: now,
  };
}

function hasReason(error: unknown, reason: string): boolean {
  return typeof error === "object" && error !== null && "reason" in error && (error as { reason?: unknown }).reason === reason;
}

test("B-FIX-713PC T-01: versão DRAFT que substitui não descarta a emissor ACTIVE vigente", async () => {
  const { service, who } = fiscalServiceForNewTenant();
  const activeV1 = mutate(await createTenantIssuer(service, who), { status: "ACTIVE" });
  const draftV2 = await createTenantIssuer(service, who, { supersedesSettingId: activeV1.id });
  assert.equal(draftV2.status, "DRAFT");

  const resolved = await service.resolveIssuerSetting(who);
  assert.equal(resolved.id, activeV1.id, "o emissor corrente segue a ACTIVE v1 enquanto v2 é DRAFT");
  assert.equal(resolved.status, "ACTIVE");
});

test("B-FIX-713PC T-02: substituição ACTIVE normal resolve a nova versão (controle)", async () => {
  const { service, who } = fiscalServiceForNewTenant();
  const activeV1 = mutate(await createTenantIssuer(service, who), { status: "ACTIVE" });
  const activeV2 = mutate(await createTenantIssuer(service, who, { supersedesSettingId: activeV1.id }), { status: "ACTIVE" });
  assert.equal((await service.resolveIssuerSetting(who)).id, activeV2.id);

  // DRAFT única segue resolvida pelo resolver estrutural (comportamento A03, teste mergeado).
  const draftContext = fiscalServiceForNewTenant();
  const draftSetting = await createTenantIssuer(draftContext.service, draftContext.who);
  assert.equal((await draftContext.service.resolveIssuerSetting(draftContext.who)).id, draftSetting.id);
  assert.equal(draftSetting.status, "DRAFT");
});

test("B-FIX-713PC T-03: despacho exige emissor ACTIVE, vigente e com credencial", async () => {
  const businessDate = isoBusinessDateUtc(new Date());

  // Emissor DRAFT único: o despacho recusa antes de qualquer envio.
  const draftContext = fiscalServiceForNewTenant();
  const draftSetting = await createTenantIssuer(draftContext.service, draftContext.who);
  await assert.rejects(
    documentService(draftContext.service).buildIssueRequest(
      draftContext.who.tenantId,
      pendingDocument(draftContext.who.tenantId, draftSetting.id),
    ),
    (error: unknown) => hasReason(error, "issuer_setting_not_active"),
  );

  // Emissor RETIRED.
  const retiredContext = fiscalServiceForNewTenant();
  const retiredSetting = mutate(await createTenantIssuer(retiredContext.service, retiredContext.who), { status: "RETIRED" });
  await assert.rejects(
    documentService(retiredContext.service).buildIssueRequest(
      retiredContext.who.tenantId,
      pendingDocument(retiredContext.who.tenantId, retiredSetting.id),
    ),
    (error: unknown) => hasReason(error, "issuer_setting_not_active"),
  );

  // Emissor ACTIVE vencido (effectiveTo é o dia de negócio, exclusive).
  const expiredContext = fiscalServiceForNewTenant();
  const expiredSetting = mutate(await createTenantIssuer(expiredContext.service, expiredContext.who), { status: "ACTIVE", effectiveTo: businessDate });
  await assert.rejects(
    documentService(expiredContext.service).buildIssueRequest(
      expiredContext.who.tenantId,
      pendingDocument(expiredContext.who.tenantId, expiredSetting.id),
    ),
    (error: unknown) => hasReason(error, "issuer_setting_not_active"),
  );

  // Emissor ACTIVE vigente sem referência de credencial.
  const noCredentialContext = fiscalServiceForNewTenant();
  const noCredentialSetting = mutate(await createTenantIssuer(noCredentialContext.service, noCredentialContext.who), { status: "ACTIVE", credentialSecretRef: "" });
  await assert.rejects(
    documentService(noCredentialContext.service).buildIssueRequest(
      noCredentialContext.who.tenantId,
      pendingDocument(noCredentialContext.who.tenantId, noCredentialSetting.id),
    ),
    (error: unknown) => hasReason(error, "issuer_setting_not_active"),
  );

  // Controle positivo: emissor ACTIVE vigente com credencial monta a requisição de despacho.
  const validContext = fiscalServiceForNewTenant();
  const validSetting = mutate(await createTenantIssuer(validContext.service, validContext.who), { status: "ACTIVE", effectiveFrom: businessDate });
  const document = pendingDocument(validContext.who.tenantId, validSetting.id);
  const request = await documentService(validContext.service).buildIssueRequest(validContext.who.tenantId, document);
  assert.equal(request.stableKey, `nfse-${document.id}`);
  assert.equal(request.issuer.document, ISSUER_DOCUMENT);
  assert.equal(request.issuer.municipalityCode, MUNICIPALITY_CODE);
  assert.equal(request.issuer.credentialSecretRef, validSetting.credentialSecretRef);
});
