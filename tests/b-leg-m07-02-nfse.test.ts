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
import { NfseDispatchClosedError, type NfseIssueOutcome, type NfseIssueRequest, type NfseIssuerPort, type NfseLookupResult, type NfseNationalLookupResult } from "../src/modules/fiscal/nfse-issuer.port.js";
import * as fiscalDocumentValidators from "../src/modules/fiscal/fiscal-document.validators.js";
import { toFiscalDocumentDto } from "../src/modules/fiscal/fiscal.dto.js";
import type { FiscalActor } from "../src/modules/fiscal/fiscal.types.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { captureNationalWrite, nationalConfirmation } from "./helpers/nfse-national-confirmation-fixture.js";

const VALID_CPF = "39053344705";
const VALID_CNPJ = "11222333000181";
const SECRET_REF = "secret://fiscal/ensaio-m0702a";

type StubCall = { readonly kind: "issue"; readonly stableKey: string } | { readonly kind: "lookup"; readonly dpsId: string };

class IssuerStub implements NfseIssuerPort {
  async fetchPdf(_request: import("../src/modules/fiscal/nfse-issuer.port.js").NfsePdfRequest): Promise<import("../src/modules/fiscal/nfse-issuer.port.js").NfsePdfResult> {
    return { bytes: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]) };
  }
  readonly calls: StubCall[] = [];
  readonly requests: NfseIssueRequest[] = [];
  issueOutcomes: Array<NfseIssueOutcome | "throw" | "closed"> = [];
  lookupResults: NfseNationalLookupResult[] = [];

  async issue(request: NfseIssueRequest): Promise<NfseIssueOutcome> {
    this.calls.push({ kind: "issue", stableKey: request.stableKey });
    this.requests.push(request);
    const next = this.issueOutcomes.shift();
    assert.ok(next, "despacho inesperado");
    if (next === "throw") throw new Error("network timeout after send");
    if (next === "closed") throw new NfseDispatchClosedError();
    return next;
  }

  async lookup(): Promise<NfseLookupResult> {
    assert.fail("a nota nacional deve ser consultada pela DPS");
  }

  async lookupNationalDps(dpsId: string): Promise<NfseNationalLookupResult> {
    this.calls.push({ kind: "lookup", dpsId });
    const next = this.lookupResults.shift();
    assert.ok(next, "consulta inesperada");
    return next;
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
  const classification = (await fiscal.list(tenantId)).serviceClassifications[0];
  if (classification) {
    await getMemoryFiscalLinkStore().run(actor(tenantId), (session) => session.saveLink(
      yardId, { kind: "ADDITIONAL", serviceCatalogId: null }, classification.id,
    ));
  }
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

// ── T-01 ─ uma nota por item positivo; zero/CT-e não chamam o dublê ───────────────────────────────────────────
test("T-01: dois encargos positivos elegíveis geram duas notas ligadas ao processo; zero e CT-e não chamam o dublê", async () => {
  const tenantId = await resetAll();
  const context = await makeReleasedProcess(tenantId, ["150.00", "50.00"]);
  await seedActiveFiscalConfiguration(tenantId, context.yardId);
  await seedPartyRole(tenantId, context.processId, "OWNER");
  const stub = new IssuerStub();
  const service = makeService(stub);
  const who = actor(tenantId);

  const first = await service.issue(who, { processId: context.processId, chargeId: context.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });
  const second = await service.issue(who, { processId: context.processId, chargeId: context.chargeIds[1]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });
  assert.equal(first.replayed, false);
  assert.notEqual(first.document.id, second.document.id);
  assert.equal(first.document.totalAmount, "150.00");
  assert.equal(second.document.totalAmount, "50.00");
  assert.equal(first.document.status, "DRAFT");
  assert.equal(first.document.processId, context.processId);

  const statusFirst = await service.status(who, { processId: context.processId, chargeId: context.chargeIds[0]! });
  assert.equal(statusFirst.id, first.document.id);
  assert.equal(statusFirst.processId, context.processId);

  // Encargo zero: liquidado, mas não positivo ⇒ 422 e nenhuma reserva.
  const zeroChargeId = randomUUID();
  memoryChargeLists().charges.push({
    id: zeroChargeId, tenantId, processId: context.processId, kind: "ADJUSTMENT", quantity: "1.00",
    unitAmount: "0.00", totalAmount: "0.00", currency: "BRL", settledAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
  });
  await expectReason(service.issue(who, { processId: context.processId, chargeId: zeroChargeId }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` }), "non_positive_amount");

  // CT-e: classificação is_cte ⇒ 422 e nenhuma reserva.
  // O duble so e chamado pelo worker: duas notas pendentes geram dois despachos; nada para zero/CT-e.
  const confirmedXml = captureNationalWrite(getMemoryFiscalDocumentRepositoryForTests());
  assert.ok(first.document.dpsId && second.document.dpsId);
  const confirmations = [nationalConfirmation(first.document.dpsId, "101"), nationalConfirmation(second.document.dpsId, "102")];
  stub.issueOutcomes.push(...confirmations);
  const firstRun = await service.dispatchNextPending(tenantId);
  const secondRun = await service.dispatchNextPending(tenantId);
  const idleRun = await service.dispatchNextPending(tenantId);
  assert.deepEqual(firstRun, { documentId: first.document.id, outcome: "confirmed" });
  assert.deepEqual(secondRun, { documentId: second.document.id, outcome: "confirmed" });
  assert.equal(idleRun.outcome, "idle");
  assert.equal(stub.requests.length, 2);
  const dispatched = await service.status(who, { processId: context.processId, chargeId: context.chargeIds[0]! });
  assert.equal(dispatched.status, "CONFIRMED");
  assert.equal(dispatched.dispatchState, "DONE");
  assert.equal(dispatched.accessKey, confirmations[0]?.accessKey);
  assert.equal(confirmedXml.get(first.document.id), confirmations[0]?.xml);
  assert.equal(confirmedXml.get(second.document.id), confirmations[1]?.xml);
  assert.ok(dispatched.issuedAt);

  // CT-e: classificacao is_cte da 422 e nenhuma reserva. O segundo tenant NAO reseteia o runtime: o reset
  // apagaria as notas de tenantId e o ensaio de despacho acima perderia o objeto medido.
  const cteTenant = randomUUID();
  const cteContext = await makeReleasedProcess(cteTenant, ["150.00"]);
  await seedActiveFiscalConfiguration(cteTenant, cteContext.yardId, { isCte: true });
  await seedPartyRole(cteTenant, cteContext.processId, "OWNER");
  const cteService = makeService(stub);
  await expectReason(cteService.issue(actor(cteTenant), { processId: cteContext.processId, chargeId: cteContext.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` }), "cte_route_confirmation_required");
  const cteRun = await cteService.dispatchNextPending(cteTenant);
  assert.equal(cteRun.outcome, "idle");
  assert.equal(stub.requests.length, 2, "zero/CT-e nunca chegam ao duble");
});

// ── T-02 (memória) ─ body forjado não muda o valor; configuração DRAFT bloqueia sem reserva ────────────────────
test("T-02: amount forjado no body é ignorado e regra DRAFT bloqueia sem reserva nem despacho", async () => {
  const tenantId = await resetAll();
  const context = await makeReleasedProcess(tenantId, ["150.00"]);
  await seedActiveFiscalConfiguration(tenantId, context.yardId);
  await seedPartyRole(tenantId, context.processId, "OWNER");
  const stub = new IssuerStub();
  const service = makeService(stub);
  const who = actor(tenantId);

  const issued = await service.issue(who, { processId: context.processId, chargeId: context.chargeIds[0]! }, {
    recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
    amount: "1.00", total_amount: "999999.99", totalAmount: 999999.99, currency: "USD", status: "CONFIRMED",
  });
  assert.equal(issued.document.totalAmount, "150.00", "o valor vem do ledger persistido, nunca do body");
  assert.equal(issued.document.currency, "BRL");
  assert.equal(issued.document.status, "DRAFT");
  assert.equal(issued.document.serviceSnapshot.amountCents, "15000");
  assert.equal(issued.document.serviceSnapshot.issCents, "750");

  // Configuração DRAFT (M07-01 como está na main) ⇒ 422 sem reserva nem despacho.
  const draftTenant = await resetAll();
  const draftContext = await makeReleasedProcess(draftTenant, ["150.00"]);
  await seedActiveFiscalConfiguration(draftTenant, draftContext.yardId, { keepDraft: true });
  await seedPartyRole(draftTenant, draftContext.processId, "OWNER");
  const draftService = makeService(stub);
  await expectReason(draftService.issue(actor(draftTenant), { processId: draftContext.processId, chargeId: draftContext.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` }), "fiscal_classification_missing");
  assert.equal(await getMemoryFiscalDocumentRepositoryForTests().findByCharge(draftTenant, draftContext.processId, draftContext.chargeIds[0]!), undefined);
  assert.equal(stub.requests.length, 0);
});

function recipientFixtures() {
  const complete = makeSnapshot();
  const address = complete.contacts[0]!;
  return {
    complete,
    incomplete: makeSnapshot({
      displayName: "  ", documentKey: "123",
      contacts: [{ ...address, street: " ", neighborhood: "", city: "", state: "sp", postalCode: "123", ibgeCode: "456" }],
    }),
    noAddress: makeSnapshot({ contacts: [] }),
    noIbge: makeSnapshot({ contacts: [{ ...address, ibgeCode: undefined }] }),
    foreign: makeSnapshot({ documentType: "FOREIGN", documentKey: "EXT-123", contacts: [] }),
  };
}

test("T-02C0-TOMADOR: coletor devolve só a condição e os campos na ordem do POST", () => {
  const fixtures = recipientFixtures();
  const now = new Date();
  const role = {
    id: randomUUID(), tenantId: randomUUID(), processId: randomUUID(), partyId: randomUUID(),
    role: "OWNER", source: "test", effectiveAt: now, createdAt: now,
  };
  const gaps = (snapshot: PartyRoleSnapshot) => fiscalDocumentValidators.collectRecipientGaps({ ...role, snapshot });

  assert.deepEqual(gaps(fixtures.complete), { foreign: false, missing: [] });
  assert.deepEqual(gaps(fixtures.noIbge), { foreign: false, missing: ["ibgeCode"] });
  assert.deepEqual(gaps(fixtures.incomplete), {
    foreign: false, missing: ["displayName", "document", "street", "neighborhood", "city", "state", "postalCode", "ibgeCode"],
  });
  assert.deepEqual(gaps(fixtures.noAddress), { foreign: false, missing: ["address"] });
  assert.deepEqual(gaps(fixtures.foreign), { foreign: true, missing: [] });
});

test("T-02C0-TOMADOR: emissão preserva o 422 e não grava documento na recusa", async () => {
  const tenantId = await resetAll();
  const fixtures = recipientFixtures();
  const stub = new IssuerStub();
  const service = makeService(stub);
  const documents = getMemoryFiscalDocumentRepositoryForTests();
  const incomplete = {
    statusCode: 422, code: "FISCAL_RECIPIENT_INCOMPLETE", reason: "recipient_fields_missing",
  };
  const cases = [
    [fixtures.noIbge, { ...incomplete, message: "Recipient fiscal data is missing or invalid: ibgeCode." }],
    [fixtures.incomplete, {
      ...incomplete,
      message: "Recipient fiscal data is missing or invalid: displayName, document, street, neighborhood, city, state, postalCode, ibgeCode.",
    }],
    [fixtures.noAddress, { ...incomplete, message: "Recipient fiscal data is missing or invalid: address." }],
    [fixtures.foreign, {
      statusCode: 422, code: "FISCAL_RECIPIENT_PENDING_REVIEW", reason: "foreign_recipient_fiscal_review",
      message: "A emissão de NFS-e para tomador estrangeiro aguarda orientação fiscal.",
    }],
  ] as const;

  await seedFiscalCatalog(tenantId);
  for (const [snapshot, expected] of cases) {
    const context = await makeReleasedProcess(tenantId, ["150.00"]);
    await seedYardTaxRule(tenantId, context.yardId);
    await seedPartyRole(tenantId, context.processId, "OWNER", snapshot);
    const target = { processId: context.processId, chargeId: context.chargeIds[0]! };
    const issue = service.issue(actor(tenantId), target, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });
    await assert.rejects(issue, expected);
    assert.deepEqual(await documents.listByProcessIds(tenantId, [context.processId]), []);
    assert.equal(stub.calls.length, 0);
  }
});

// ── T-03 ─ tomador por papel, independente de quem retira; validações sem eco de PII ───────────────────────────
test("T-03: OWNER/ATTORNEY/DRIVER emitem; retirante não muda o tomador; CPF/CEP/IBGE inválidos dão 422 com nome de campo", async () => {
  const tenantId = await resetAll();
  const context = await makeReleasedProcess(tenantId, ["150.00", "50.00", "25.00"]);
  await seedActiveFiscalConfiguration(tenantId, context.yardId);
  await seedPartyRole(tenantId, context.processId, "OWNER", { displayName: "Proprietário Owner" });
  await seedPartyRole(tenantId, context.processId, "ATTORNEY", { displayName: "Procuradora Advogada", documentType: "CNPJ", documentKey: VALID_CNPJ });
  await seedPartyRole(tenantId, context.processId, "DRIVER", { displayName: "Condutor Motorista" });
  const stub = new IssuerStub();
  const service = makeService(stub);
  const who = actor(tenantId);

  for (const [index, role] of (["OWNER", "ATTORNEY", "DRIVER"] as const).entries()) {
    const issued = await service.issue(who, { processId: context.processId, chargeId: context.chargeIds[index]! }, { recipientRole: role, client_action_id: `ca-${randomUUID()}` });
    assert.equal(issued.document.recipientRole, role);
  }
  const attorney = await service.status(who, { processId: context.processId, chargeId: context.chargeIds[1]! });
  assert.equal(attorney.recipientSnapshot.displayName, "Procuradora Advogada", "o tomador é o papel escolhido, não quem retirou (Retirante Diferente)");
  assert.equal(attorney.recipientSnapshot.documentType, "CNPJ");

  // Número vazio ⇒ S/N.
  const snContext = await makeReleasedProcess(tenantId, ["10.00"]);
  await seedYardTaxRule(tenantId, snContext.yardId);
  await seedPartyRole(tenantId, snContext.processId, "OWNER", {
    contacts: [{ kind: "ADDRESS", source: "test", street: "Rua Sem Número", number: "", neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308" }],
  });
  const snIssued = await service.issue(who, { processId: snContext.processId, chargeId: snContext.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });
  assert.equal(snIssued.document.recipientSnapshot.number, "S/N");

  // CPF inválido ⇒ 422 com nome do campo e SEM eco do documento.
  const badCpfContext = await makeReleasedProcess(tenantId, ["10.00"]);
  await seedYardTaxRule(tenantId, badCpfContext.yardId);
  await seedPartyRole(tenantId, badCpfContext.processId, "OWNER", { documentKey: "39053344706" });
  const badCpfError = await captureReasonError(service.issue(who, { processId: badCpfContext.processId, chargeId: badCpfContext.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` }), "recipient_fields_missing");
  assert.match(badCpfError.message, /document/);
  assert.equal(badCpfError.message.includes("39053344706"), false, "a mensagem nunca ecoa PII");

  // CEP com 7 dígitos e IBGE com 6 dígitos ⇒ 422 nomeando os campos.
  const badAddressContext = await makeReleasedProcess(tenantId, ["10.00"]);
  await seedYardTaxRule(tenantId, badAddressContext.yardId);
  await seedPartyRole(tenantId, badAddressContext.processId, "OWNER", {
    contacts: [{ kind: "ADDRESS", source: "test", street: "Rua A", number: "1", neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "0131000", ibgeCode: "355030" }],
  });
  const badAddressError = await captureReasonError(service.issue(who, { processId: badAddressContext.processId, chargeId: badAddressContext.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` }), "recipient_fields_missing");
  assert.match(badAddressError.message, /postalCode/);
  assert.match(badAddressError.message, /ibgeCode/);

  // Estrangeiro (P1 sem resposta) ⇒ 422 revisão fiscal, sem emitir.
  const foreignContext = await makeReleasedProcess(tenantId, ["10.00"]);
  await seedYardTaxRule(tenantId, foreignContext.yardId);
  await seedPartyRole(tenantId, foreignContext.processId, "OWNER", { documentType: "FOREIGN", documentKey: "X12345", documentCountry: "US" });
  await expectReason(service.issue(who, { processId: foreignContext.processId, chargeId: foreignContext.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` }), "foreign_recipient_fiscal_review");

  // Papel ausente no processo ⇒ 422 recipient_missing.
  const missingContext = await makeReleasedProcess(tenantId, ["10.00"]);
  await seedYardTaxRule(tenantId, missingContext.yardId);
  await expectReason(service.issue(who, { processId: missingContext.processId, chargeId: missingContext.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` }), "recipient_missing");
});

// ── T-05 (memória) ─ falha/timeout preservam a nota com estado honesto; lookup antes de reenvio ────────────────
test("T-05: rejeição e timeout depois do aceite mantêm resposta/estado coerentes; reenvio só após lookup; segredo ausente", async () => {
  const tenantId = await resetAll();
  const context = await makeReleasedProcess(tenantId, ["150.00", "50.00", "25.00"]);
  await seedActiveFiscalConfiguration(tenantId, context.yardId);
  await seedPartyRole(tenantId, context.processId, "OWNER");
  const stub = new IssuerStub();
  const service = makeService(stub);
  const who = actor(tenantId);

  const rejectedDocument = await service.issue(who, { processId: context.processId, chargeId: context.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });
  const timedOutDocument = await service.issue(who, { processId: context.processId, chargeId: context.chargeIds[1]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });
  const crashedDocument = await service.issue(who, { processId: context.processId, chargeId: context.chargeIds[2]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });

  // Rejeição inequívoca depois do envio: a nota permanece no histórico e libera a cobrança.
  stub.issueOutcomes.push({ kind: "rejected", code: "provider_schema_invalid" });
  const rejectedRun = await service.dispatchNextPending(tenantId);
  assert.equal(rejectedRun.outcome, "rejected");
  await assert.rejects(
    service.status(who, { processId: context.processId, chargeId: context.chargeIds[0]! }),
    (error: unknown) => error !== null && typeof error === "object" && "statusCode" in error && error.statusCode === 404 && "code" in error && error.code === "NOT_FOUND" && "reason" in error && error.reason === "document_not_found",
  );
  const rejectedAfter = await service.read(who, rejectedDocument.document.id);
  assert.equal(rejectedAfter.id, rejectedDocument.document.id);
  assert.equal(rejectedAfter.status, "REJECTED");
  assert.equal(rejectedAfter.failureCode, "provider_schema_invalid");

  // Timeout depois do envio ⇒ UNKNOWN (nunca erro definitivo), exclusividade preservada.
  stub.issueOutcomes.push("throw");
  const timeoutRun = await service.dispatchNextPending(tenantId);
  assert.equal(timeoutRun.outcome, "unknown");
  const unknownAfter = await service.status(who, { processId: context.processId, chargeId: context.chargeIds[1]! });
  assert.equal(unknownAfter.id, timedOutDocument.document.id);
  assert.equal(unknownAfter.status, "UNKNOWN");
  assert.equal(unknownAfter.dispatchState, "UNKNOWN");
  await expectReason(service.issue(who, { processId: context.processId, chargeId: context.chargeIds[1]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` }), "document_exists");

  // Reenvio do UNKNOWN: só a ausência da mesma DPS libera um novo envio com identidade estável.
  const confirmedXml = captureNationalWrite(getMemoryFiscalDocumentRepositoryForTests());
  assert.ok(timedOutDocument.document.dpsId && crashedDocument.document.dpsId);
  const recoveredConfirmation = nationalConfirmation(timedOutDocument.document.dpsId, "103");
  const lookupConfirmation = nationalConfirmation(crashedDocument.document.dpsId, "104");
  const issuesBefore = stub.calls.filter((call) => call.kind === "issue").length;
  stub.lookupResults.push({ kind: "not_found", dpsId: recoveredConfirmation.dpsId });
  stub.issueOutcomes.push(recoveredConfirmation);
  const resolvedRun = await service.resolveStalledDispatch(tenantId);
  assert.equal(resolvedRun.outcome, "confirmed");
  const callOrder = stub.calls.slice(issuesBefore).map((call) => call.kind);
  assert.deepEqual(callOrder.slice(0, 2), ["lookup", "issue"], "lookup antes do reenvio");
  assert.equal(stub.calls.filter((call) => call.kind === "lookup").pop()?.dpsId, recoveredConfirmation.dpsId);
  assert.equal(stub.calls.filter((call) => call.kind === "issue").pop()?.stableKey, stub.requests[issuesBefore - 1]?.stableKey);
  const recovered = await service.status(who, { processId: context.processId, chargeId: context.chargeIds[1]! });
  assert.equal(recovered.status, "CONFIRMED");
  assert.equal(recovered.dispatchState, "DONE");
  assert.equal(recovered.accessKey, recoveredConfirmation.accessKey);

  // Lookup acha o registro no provedor ⇒ reconcilia sem reenviar.
  stub.issueOutcomes.push("throw");
  await service.dispatchNextPending(tenantId);
  const issuesBeforeLookup = stub.calls.filter((call) => call.kind === "issue").length;
  stub.lookupResults.push(lookupConfirmation);
  const lookupRun = await service.resolveStalledDispatch(tenantId);
  assert.equal(lookupRun.outcome, "confirmed");
  assert.equal(stub.calls.filter((call) => call.kind === "issue").length, issuesBeforeLookup, "achou no provedor ⇒ nenhum reenvio");
  const reconciled = await service.status(who, { processId: context.processId, chargeId: context.chargeIds[2]! });
  assert.equal(reconciled.status, "CONFIRMED");
  assert.equal(reconciled.dispatchState, "DONE");
  assert.equal(reconciled.accessKey, lookupConfirmation.accessKey);
  assert.equal(confirmedXml.get(recovered.id), recoveredConfirmation.xml);
  assert.equal(confirmedXml.get(reconciled.id), lookupConfirmation.xml);

  // Segredo e PII nunca aparecem na resposta pública.
  const publicJson = JSON.stringify(toFiscalDocumentDto(reconciled));
  assert.equal(publicJson.includes("secret://"), false);
  assert.equal(publicJson.includes(SECRET_REF), false);
  assert.equal(publicJson.includes(VALID_CPF), false);
  assert.deepEqual(Object.keys(JSON.parse(publicJson)).sort(), ["currency", "id", "recipientRole", "status", "totalAmount"]);
  // O pedido ao provedor carrega a referência opaca, nunca o segredo em si.
  assert.equal(stub.requests.every((request) => request.issuer.credentialSecretRef === SECRET_REF), true);
});

// ── T-05 (memória) ─ emissor FECHADO (produção hoje): reserva volta a PENDING, nada é enviado ──────────────────
test("T-05b: com o emissor fechado o despacho para em PENDING e nenhuma chamada externa acontece", async () => {
  const tenantId = await resetAll();
  const context = await makeReleasedProcess(tenantId, ["150.00"]);
  await seedActiveFiscalConfiguration(tenantId, context.yardId);
  await seedPartyRole(tenantId, context.processId, "OWNER");
  const stub = new IssuerStub();
  stub.issueOutcomes.push("closed");
  const service = makeService(stub);
  const issued = await service.issue(actor(tenantId), { processId: context.processId, chargeId: context.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });
  const run = await service.dispatchNextPending(tenantId);
  assert.equal(run.outcome, "closed");
  const document = await getMemoryFiscalDocumentRepositoryForTests().findByCharge(tenantId, context.processId, context.chargeIds[0]!);
  assert.equal(document?.id, issued.document.id);
  assert.equal(document?.dispatchState, "PENDING", "intenção preservada, despacho parado");
  assert.equal(document?.status, "DRAFT");
});

// ── T-06 (memória) ─ três organizações, corpo forjado e dois pátios ────────────────────────────────────────────
test("T-06: três tenants isolados; processo/encargo alheio dão 404; tenant do corpo é ignorado; dois pátios coexistem", async () => {
  const tenantA = await resetAll();
  const contextA = await makeReleasedProcess(tenantA, ["150.00"]);
  await seedActiveFiscalConfiguration(tenantA, contextA.yardId);
  await seedPartyRole(tenantA, contextA.processId, "OWNER");
  const tenantB = randomUUID();
  const contextB = await makeReleasedProcess(tenantB, ["150.00"]);
  await seedActiveFiscalConfiguration(tenantB, contextB.yardId);
  await seedPartyRole(tenantB, contextB.processId, "OWNER");
  const tenantC = randomUUID();

  const stub = new IssuerStub();
  const service = makeService(stub);
  const whoA = actor(tenantA);

  const issuedA = await service.issue(whoA, { processId: contextA.processId, chargeId: contextA.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });
  assert.equal(issuedA.document.tenantId, tenantA);

  // B tenta o processo de A ⇒ 404 uniforme.
  await expectReason(service.issue(actor(tenantB), { processId: contextA.processId, chargeId: contextA.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` }), "process_not_found");
  await expectReason(service.status(actor(tenantB), { processId: contextA.processId, chargeId: contextA.chargeIds[0]! }), "process_not_found");
  // C (sem nada) também ⇒ 404.
  await expectReason(service.status(actor(tenantC), { processId: contextA.processId, chargeId: contextA.chargeIds[0]! }), "process_not_found");
  // Encargo de B no processo de A ⇒ 404.
  await expectReason(service.issue(whoA, { processId: contextA.processId, chargeId: contextB.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` }), "charge_not_found");
  // Tenant forjado no corpo é ignorado.
  const forgedContext = await makeReleasedProcess(tenantA, ["20.00"]);
  await seedYardTaxRule(tenantA, forgedContext.yardId);
  await seedPartyRole(tenantA, forgedContext.processId, "OWNER");
  const forged = await service.issue(whoA, { processId: forgedContext.processId, chargeId: forgedContext.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`, tenant_id: tenantB });
  assert.equal(forged.document.tenantId, tenantA);
  const forgedStatus = await service.status(whoA, { processId: forgedContext.processId, chargeId: forgedContext.chargeIds[0]! });
  assert.equal(forgedStatus.id, forged.document.id);
  assert.equal(forgedStatus.tenantId, tenantA);
  // Ausencia de documento no processo: GET responde 404 document_not_found, sem vazar existencia alheia.
  const emptyContext = await makeReleasedProcess(tenantA, ["40.00"]);
  await expectReason(service.status(whoA, { processId: emptyContext.processId, chargeId: emptyContext.chargeIds[0]! }), "document_not_found");

  // Dois pátios do mesmo tenant: processos distintos emitem documentos distintos.
  const secondYardProcess = await makeReleasedProcess(tenantA, ["30.00"]);
  assert.notEqual(secondYardProcess.yardId, contextA.yardId);
  await seedYardTaxRule(tenantA, secondYardProcess.yardId);
  await seedPartyRole(tenantA, secondYardProcess.processId, "OWNER");
  const secondYardIssued = await service.issue(whoA, { processId: secondYardProcess.processId, chargeId: secondYardProcess.chargeIds[0]! }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });
  assert.equal(secondYardIssued.document.yardId, secondYardProcess.yardId);
  assert.notEqual(secondYardIssued.document.id, issuedA.document.id);
});
