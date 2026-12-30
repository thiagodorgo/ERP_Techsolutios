import { recipientForStart } from "./helpers/release-recipient-start.js";
// B-LEG-M07-02a · T-01/T-02/T-03/T-05/T-06 (memória) — emissão NFS-e por encargo do pátio: elegibilidade do
// ledger, tomador por papel, idempotência de resposta, estados honestos do despacho (timeout ⇒ UNKNOWN, lookup
// antes de reenvio) e isolamento entre organizações. O produto real é exercitado: serviço + repositório de
// memória + porta dublê; nenhuma asserção depende de mock do próprio objeto testado.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests, resetProcessPartyRuntimeForTests } from "../src/modules/parties/process-party.service.js";
import type { PartyRoleSnapshot } from "../src/modules/parties/process-party.types.js";
import { getMemoryFiscalRepositoryForTests, getMemoryFiscalLinkStore, createMemoryFiscalService, resetFiscalRuntimeForTests } from "../src/modules/fiscal/fiscal.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
// B-LEG-M03-04a: o ato de quitação passou a exigir corpo completo (conta + meio + valor + client_action_id).
// Helper de reparo: quita INTEGRALMENTE o devido do processo com conta caixa criada na hora (memória).
async function quitFull<A>(
  charge: {
    getSettleableDueCents(tenantId: string, processId: string, now?: Date): Promise<{ dueCents: number } | undefined>;
    settle(actor: A, processId: string, body: Record<string, unknown>): Promise<unknown>;
  },
  tenantId: string,
  processId: string,
  who: A,
): Promise<unknown> {
  const due = await charge.getSettleableDueCents(tenantId, processId);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name: `Caixa do balcão ${randomUUID()}`,
    kind: "cash",
    currency: "BRL",
    openingBalance: 0,
    status: "active",
  });
  await setProcessYardAccount(tenantId, processId, account.id); // GRV-PI CA-05: só arranjo
  return charge.settle(who, processId, {
    account_id: account.id,
    payment_method: "cash",
    amount: ((due?.dueCents ?? 0) / 100).toFixed(2),
    client_action_id: randomUUID(),
  });
}
import {
  AllowMemoryFiscalYardAuthorizer,
  FiscalDocumentService,
  getMemoryFiscalDocumentRepositoryForTests,
  resetFiscalDocumentRuntimeForTests,
} from "../src/modules/fiscal/fiscal-document.service.js";
import { NfseDispatchClosedError, type NfseIssueOutcome, type NfseIssueRequest, type NfseIssuerPort, type NfseLookupResult } from "../src/modules/fiscal/nfse-issuer.port.js";
import * as fiscalDocumentValidators from "../src/modules/fiscal/fiscal-document.validators.js";
import { toFiscalDocumentDto } from "../src/modules/fiscal/fiscal.dto.js";
import type { FiscalActor } from "../src/modules/fiscal/fiscal.types.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";

const VALID_CPF = "39053344705";
const VALID_CNPJ = "11222333000181";
const SECRET_REF = "secret://fiscal/ensaio-m0702a";

type StubCall = { readonly kind: "issue" | "lookup"; readonly stableKey: string };

class IssuerStub implements NfseIssuerPort {
  async fetchPdf(_request: import("../src/modules/fiscal/nfse-issuer.port.js").NfsePdfRequest): Promise<import("../src/modules/fiscal/nfse-issuer.port.js").NfsePdfResult> {
    return { bytes: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]) };
  }
  readonly calls: StubCall[] = [];
  readonly requests: NfseIssueRequest[] = [];
  issueOutcomes: Array<NfseIssueOutcome | "throw" | "closed"> = [];
  lookupResults: NfseLookupResult[] = [];

  async issue(request: NfseIssueRequest): Promise<NfseIssueOutcome> {
    this.calls.push({ kind: "issue", stableKey: request.stableKey });
    this.requests.push(request);
    const next = this.issueOutcomes.shift() ?? { kind: "accepted", externalId: `ext-${this.calls.length}` } as NfseIssueOutcome;
    if (next === "throw") throw new Error("network timeout after send");
    if (next === "closed") throw new NfseDispatchClosedError();
    return next;
  }

  async lookup(stableKey: string): Promise<NfseLookupResult> {
    this.calls.push({ kind: "lookup", stableKey });
    return this.lookupResults.shift() ?? { found: false };
  }
}

function makeService(issuer: NfseIssuerPort): FiscalDocumentService {
  return new FiscalDocumentService(
    getMemoryFiscalDocumentRepositoryForTests(),
    createMemoryFiscalService(),
    getMemoryProcessPartyRoleRepositoryForTests(),
    new AllowMemoryFiscalYardAuthorizer(),
    issuer,
  );
}

function actor(tenantId: string, userId = randomUUID()): FiscalActor {
  return { tenantId, userId, roles: ["manager"], permissions: ["fiscal_documents:issue", "fiscal_documents:read"] };
}

async function resetAll(): Promise<string> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetProcessPartyRuntimeForTests();
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  return randomUUID();
}

function releaseActor(tenantId: string) {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"] as const,
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:settle"],
  };
}

type ReleasedProcess = { processId: string; yardId: string; chargeIds: string[] };

async function makeReleasedProcess(tenantId: string, amounts: readonly string[] = ["150.00"]): Promise<ReleasedProcess> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria",
    completedAt: new Date(),
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  await impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({ tenantId, name: "Pátio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo", cityIbgeCode: "3550308" });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q1" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "S-1" });
  await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: new Date() });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
  });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);

  const chargeIds: string[] = [];
  const charges = getMemoryChargeRepositoryForTests();
  for (const [index, amount] of amounts.entries()) {
    const charge = await charges.createManualCharge({
      tenantId,
      processId: process.id,
      kind: "ADDITIONAL",
      description: index === 0 ? "Remoção" : "Encargo adicional",
      quantity: "1.00",
      unitAmount: amount,
      totalAmount: amount,
      currency: "BRL",
      occurredAt: new Date(),
    });
    chargeIds.push(charge.id);
  }

  const release = createMemoryReleaseService();
  const charging = createMemoryChargeService();
  const who = releaseActor(tenantId);
  await release.start(who, process.id, { ...recipientForStart, recipient_name: "Retirante Diferente" });
  await release.setRecipient(who, process.id, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
  await quitFull(charging, tenantId, process.id, who);
  await release.approve(who, process.id, { authority_reference: "OFICIO-2026-0001", ...(await attachReleaseDocument(who, process.id)) });
  await release.consume(who, process.id);
  return { processId: process.id, yardId: yard.id, chargeIds };
}

async function seedFiscalCatalog(tenantId: string, options: { isCte?: boolean; keepDraft?: boolean } = {}): Promise<void> {
  const fiscal = getMemoryFiscalRepositoryForTests();
  const classification = await fiscal.createServiceClassification({
    tenantId, createdBy: randomUUID(), serviceCode: "06.04", description: "Estadia e remocao de veiculos",
    isWithheld: false, isCte: options.isCte ?? false, allBranches: true, effectiveFrom: "2020-01-01",
  });
  const issuerSetting = await fiscal.createIssuerSetting({
    tenantId, createdBy: randomUUID(), scopeType: "TENANT", issuerDocument: "12345678000190", dpsSeries: "00001",
    issuerMunicipalityCode: "3550308", credentialSecretRef: SECRET_REF,
  });
  if (options.keepDraft) return;
  activate(classification, {
    serviceMunicipalityCode: "3550308", municipalServiceCode: "14.01",
    municipalSourceRef: "https://municipio.example/diario/2026-01/lei-1#14.01",
  });
  activate(issuerSetting);
}

// D1: perfil fiscal por patio. Cada patio do ensaio recebe a sua propria regra municipal aprovada e vigente;
// sem ela a emissao para em 422 FISCAL_RULE_PENDING, que e o comportamento honesto do produto. A heranca GROUP
// so existe com vinculo de grupo economico, que este ensaio nao cria.
async function seedYardTaxRule(tenantId: string, yardId: string, options: { keepDraft?: boolean } = {}): Promise<void> {
  const fiscal = getMemoryFiscalRepositoryForTests();
  const taxRule = await fiscal.createTaxRule({
    tenantId, createdBy: randomUUID(), scopeType: "YARD", yardId, taxLevel: "MUNICIPAL",
    taxCode: "ISS", ratePercent: "5", regime: "1",
  });
  if (options.keepDraft) return;
  activate(taxRule, { approvedBy: randomUUID(), approvedAt: new Date() });
}

async function seedActiveFiscalConfiguration(tenantId: string, yardId: string, options: { isCte?: boolean; keepDraft?: boolean } = {}): Promise<void> {
  await seedFiscalCatalog(tenantId, options);
  await seedYardTaxRule(tenantId, yardId, options);
}

function activate<T>(record: T, extra: Record<string, unknown> = {}): T {
  const mutable = record as unknown as Record<string, unknown>;
  mutable.status = "ACTIVE";
  Object.assign(mutable, extra);
  return record;
}

function makeSnapshot(overrides: Partial<PartyRoleSnapshot> = {}): PartyRoleSnapshot {
  return {
    displayName: "Proprietário Sintético",
    documentType: "CPF",
    documentKey: VALID_CPF,
    documents: [],
    contacts: [{
      kind: "ADDRESS", source: "test", street: "Rua das Flores", number: "120",
      neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308",
    }],
    recordedAt: new Date().toISOString(),
    ...overrides,
  };
}

async function seedPartyRole(tenantId: string, processId: string, role: string, overrides: Partial<PartyRoleSnapshot> = {}): Promise<void> {
  await getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId, processId, partyId: randomUUID(), role, source: "test", snapshot: makeSnapshot(overrides),
  });
}

function memoryChargeLists(): { charges: Array<Record<string, unknown>> } {
  return getMemoryChargeRepositoryForTests() as unknown as { charges: Array<Record<string, unknown>> };
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<unknown> {
  return assert.rejects(promise, (error: unknown) => (error as { reason?: string }).reason === reason, `esperado reason ${reason}`);
}

// Captura o erro recusado para inspecionar a mensagem (assert.rejects devolve undefined). Nao afrouxa nada:
// o reason e comparado por igualdade estrita e a mensagem volta para as assercoes de ausencia de PII.
async function captureReasonError(promise: Promise<unknown>, reason: string): Promise<{ message: string }> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown as { reason?: string; message?: string },
  );
  assert.notEqual(error, undefined, `esperado reason ${reason}`);
  assert.equal(error!.reason, reason, `esperado reason ${reason}`);
  return { message: error!.message ?? "" };
}

import express from "express";
import { createFiscalRouter } from "../src/modules/fiscal/fiscal.routes.js";
import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";

test("T-15-P3-L: PUT vínculo e POST emissão congelam a classificação; vínculos inválidos não reservam", async () => {
  const tenantId = await resetAll();
  const ctx = await makeReleasedProcess(tenantId, ["10.00", "20.00", "30.00", "40.00", "50.00"]);
  await seedActiveFiscalConfiguration(tenantId, ctx.yardId);
  await seedPartyRole(tenantId, ctx.processId, "OWNER");
  const fiscal = getMemoryFiscalRepositoryForTests();
  const classification = (await fiscal.list(tenantId)).serviceClassifications[0]!;
  const repository = getMemoryFiscalDocumentRepositoryForTests();
  const issuer = new IssuerStub();
  const documentService = makeService(issuer);
  const userId = randomUUID();
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.actor = { tenantId, userId, email: "fiscal@example.test", roles: ["manager"], authType: "jwt" };
    next();
  });
  app.use(createFiscalRouter(async () => createMemoryFiscalService(), async () => documentService, async () => ({
    roles: ["manager"], permissions: ["fiscal_config:manage", "fiscal_documents:issue", "screen:patios:processo:nfse"], deniedPermissions: [],
  })));
  const server = app.listen(0, "127.0.0.1");
  try {
    const base = await getBaseUrl(server);
    const put = (id: string | null) => requestJson(base, `/fiscal/yards/${ctx.yardId}/charge-service-links`, {
      method: "PUT", body: { kind: "ADDITIONAL", serviceCatalogId: null, classificationId: id },
    });
    const post = (index: number) => requestJson(base, `/impound-processes/${ctx.processId}/charges/${ctx.chargeIds[index]}/nfse`, {
      method: "POST", body: { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` },
    });
    const invalid = async (index: number, reason: string) => {
      const result = await post(index);
      assert.equal(result.status, 422);
      assert.equal(result.body.error?.reason, reason);
      assert.equal(await repository.findByCharge(tenantId, ctx.processId, ctx.chargeIds[index]!), undefined);
      assert.equal(issuer.calls.length, 0);
    };
    await invalid(0, "fiscal_charge_service_required");
    const linked = await put(classification.id);
    assert.equal(linked.status, 200);
    assert.equal((linked.body.data as { classificationId: string }).classificationId, classification.id);
    const mutable = classification as unknown as { status: string; effectiveTo: string | null; isCte: boolean };
    mutable.status = "DRAFT";
    await invalid(1, "fiscal_classification_missing");
    mutable.status = "ACTIVE";
    mutable.effectiveTo = "2020-01-02";
    await invalid(2, "fiscal_classification_missing");
    mutable.effectiveTo = null;
    mutable.isCte = true;
    await invalid(3, "cte_route_confirmation_required");
    mutable.isCte = false;
    const issued = await post(4);
    assert.equal(issued.status, 202);
    const saved = await repository.findByCharge(tenantId, ctx.processId, ctx.chargeIds[4]!);
    assert.ok(saved);
    assert.equal(saved.classificationId, classification.id);
    assert.equal(saved.serviceSnapshot.serviceCode, classification.serviceCode);
    assert.equal(saved.serviceSnapshot.municipalServiceCode, classification.municipalServiceCode);
    assert.equal(saved.dispatchState, "PENDING");
    assert.equal(issuer.calls.length, 0);
    const later = await fiscal.createServiceClassification({
      tenantId, createdBy: userId, serviceCode: "06.05", description: "Nova versão",
      isWithheld: false, isCte: false, allBranches: true, effectiveFrom: "2020-01-01",
    });
    activate(later, { serviceMunicipalityCode: "3550308", municipalServiceCode: "14.02", municipalSourceRef: "https://municipio.example/diario/2026-01/lei-1#14.02" });
    assert.equal((await put(later.id)).status, 200);
    const frozen = await repository.findByCharge(tenantId, ctx.processId, ctx.chargeIds[4]!);
    assert.equal(frozen?.classificationId, classification.id);
    assert.equal(frozen?.serviceSnapshot.municipalServiceCode, "14.01");
  } finally {
    await closeServer(server);
  }
});