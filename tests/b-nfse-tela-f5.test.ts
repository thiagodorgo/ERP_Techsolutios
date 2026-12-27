// B-NFSE-TELA · F5 (memória) — o filtro `archived` da lista global de documentos fiscais (GET /fiscal/documents).
// T-51 (CA-51): nota arquivada sai dos itens, da contagem e do resumo; com `archived=true` só ela aparece; o pátio fora
// do recorte continua fora nos dois modos; valor inválido de `archived` dá 422 `list_query_invalid`.
// Vermelho-controle: na ref (sem o filtro), a arquivada soma no total.
import assert from "node:assert/strict";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { getMemoryFiscalLinkStore, getMemoryFiscalRepositoryForTests } from "../src/modules/fiscal/fiscal.service.js";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const { FiscalDocumentService, createMemoryFiscalDocumentService, getMemoryFiscalDocumentRepositoryForTests, resetFiscalDocumentRuntimeForTests } = await import("../src/modules/fiscal/fiscal-document.service.js");
const { resetFiscalRuntimeForTests } = await import("../src/modules/fiscal/fiscal.service.js");
const { InMemoryFiscalDocumentRepository, assertChargeAcceptsNewDocument } = await import("../src/modules/fiscal/fiscal-document.repository.js");
const { parseNfseIssueBody } = await import("../src/modules/fiscal/fiscal-document.validators.js");

function actor(tenantId: string) {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["fiscal_documents:read"] };
}

function seedDoc(tenantId: string, fields: { yardId: string; status: string; totalAmount: string; archivedAt?: Date | null; createdAt?: Date }) {
  return {
    id: randomUUID(),
    tenantId,
    processId: randomUUID(),
    chargeId: randomUUID(),
    yardId: fields.yardId,
    documentType: "NFSE",
    status: fields.status,
    number: null,
    totalAmount: fields.totalAmount,
    currency: "BRL",
    recipientRole: "OWNER",
    recipientSnapshot: { partyId: randomUUID(), displayName: "Tomador", documentType: "CPF", documentKey: "39053344705" },
    classificationId: randomUUID(),
    taxRuleId: randomUUID(),
    issuerSettingId: randomUUID(),
    serviceSnapshot: { serviceCode: "06.04", description: "Estadia" },
    actorId: randomUUID(),
    clientActionId: `ca-${randomUUID()}`,
    payloadDigest: "digest",
    dispatchState: "DONE",
    externalId: null,
    issuedAt: null,
    archivedAt: fields.archivedAt ?? null,
    createdAt: fields.createdAt ?? new Date(),
    updatedAt: new Date(),
  };
}

test("T-51 memória: arquivada fica fora dos itens, da contagem e do resumo; archived=true mostra só ela (M51)", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  const now = Date.now();
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "REJECTED", totalAmount: "40.00", createdAt: new Date(now - 1000) }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "REJECTED", totalAmount: "7.00", archivedAt: new Date(now - 500), createdAt: new Date(now - 2000) }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "CONFIRMED", totalAmount: "250.00", createdAt: new Date(now - 3000) }) as never);
  const service = createMemoryFiscalDocumentService();
  const who = actor(tenantId);

  const normal = await service.listFiscalDocuments(who, {});
  assert.equal(normal.pagination.totalItems, 2, "a arquivada não conta na paginação");
  assert.equal(normal.items.length, 2, "nem aparece nos itens");
  assert.equal(normal.summary.total, 2, "nem no total do resumo");
  assert.equal(normal.summary.byStatus.REJECTED, 1, "nem na contagem por situação");
  assert.equal(normal.summary.totalAmount, "290.00", "nem na soma");

  const archived = await service.listFiscalDocuments(who, { archived: "true" });
  assert.equal(archived.pagination.totalItems, 1, "com archived=true só a arquivada");
  assert.equal(archived.items[0]!.totalAmount, "7.00");
  assert.equal(archived.summary.total, 1, "o resumo acompanha");
  assert.equal(archived.summary.byStatus.CONFIRMED, 0);
  assert.equal(archived.summary.totalAmount, "7.00");

  for (const bad of ["false", "1", "sim", "TRUE"]) {
    await assert.rejects(service.listFiscalDocuments(who, { archived: bad }), (error: { reason?: string; statusCode?: number }) => error.reason === "list_query_invalid" && error.statusCode === 422, `archived=${bad}`);
  }
});

test("T-51 memória: o pátio fora do recorte continua fora nos dois modos", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardA = randomUUID();
  const yardB = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardA, status: "REJECTED", totalAmount: "5.00", archivedAt: new Date() }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardB, status: "REJECTED", totalAmount: "9.00", archivedAt: new Date() }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardB, status: "CONFIRMED", totalAmount: "11.00" }) as never);
  const service = createMemoryFiscalDocumentService();
  const who = actor(tenantId);

  const onlyA = await service.listFiscalDocuments(who, { archived: "true", yardId: yardA });
  assert.equal(onlyA.pagination.totalItems, 1);
  assert.equal(onlyA.items[0]!.yardId, yardA);
  const live = await service.listFiscalDocuments(who, { yardId: yardA });
  assert.equal(live.pagination.totalItems, 0, "a arquivada do pátio A não volta no modo normal");
});

// ---------------------------------------------------------------------------------------------------------------------
// T-58 (G-1 da revisão do PR 1083) — a regra da reemissão mora no SERVIDOR: emitir para um serviço cuja última nota foi
// cancelada só passa com `reissue: true`. O serviço e o repositório são os do produto; só o ledger e a configuração
// fiscal são dublês. Vermelho-controle: no head da revisão, o pedido comum grava a segunda nota.

async function issueHarness() {
  const tenantId = randomUUID();
  const processId = randomUUID();
  const { id: yardId } = await getMemoryYardRepositoryForTests().createYard({
    tenantId, name: "Pátio do ensaio de reemissão", address: "Rua de Teste", timezone: "America/Sao_Paulo", cityIbgeCode: "3550308",
  });
  const who = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["fiscal_documents:issue"] };
  const documents = new InMemoryFiscalDocumentRepository({
    loadProcess: async () => ({ status: "RELEASED", yardId, removalDocumentNumber: null }),
    loadCharge: async (_tenant, _process, chargeId) => ({ id: chargeId, kind: "ADDITIONAL", totalAmount: "150.00", currency: "BRL", description: null, refDate: null, settledAt: new Date(),
      fiscalOrigin: { kind: "ADDITIONAL", serviceCatalogId: null, tariffId: null, billingMode: null } }),
    loadYard: async () => ({ id: yardId, cityIbgeCode: "3550308" }),
  });
  const active = { status: "ACTIVE", approvedBy: who.userId, approvedAt: new Date() };
  const fiscal = getMemoryFiscalRepositoryForTests();
  const classification = await fiscal.createServiceClassification({
    tenantId, createdBy: who.userId, serviceCode: "06.04", description: "Encargo adicional", isCte: false,
    isWithheld: false, allBranches: true, effectiveFrom: "2020-01-01",
  });
  fiscal.changeMunicipalClassification(who, classification.id, {
    serviceMunicipalityCode: "3550308", municipalServiceCode: "14.01",
    municipalSourceRef: "https://municipio.example/diario/2026-01/lei-1#14.01",
  });
  fiscal.changeMunicipalClassification(who, classification.id, active);
  await getMemoryFiscalLinkStore().run(who, (session) => session.saveLink(
    yardId, { kind: "ADDITIONAL", serviceCatalogId: null }, classification.id,
  ));
  const taxRule = { ...active, id: randomUUID(), yardId, scopeType: "YARD", taxLevel: "MUNICIPAL", regime: "1", ratePercent: "5", taxCode: "ISS" };
  const issuer = { ...active, id: randomUUID(), scopeType: "TENANT", issuerDocument: "12345678000190", dpsSeries: "00001", issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://fiscal/ensaio" };
  const role = {
    role: "OWNER", partyId: randomUUID(), effectiveAt: new Date(),
    snapshot: {
      displayName: "Tomador Sintético", documentType: "CPF", documentKey: "39053344705",
      contacts: [{ kind: "ADDRESS", street: "Rua das Flores", number: "120", neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308" }],
    },
  };
  const service = new FiscalDocumentService(
    documents,
    { list: async () => ({ serviceClassifications: [classification], taxRules: [taxRule], issuerSettings: [issuer] }), resolveIssuerSetting: async () => issuer } as never,
    { findActiveByRole: async () => [role] } as never,
    { assertAccess: async () => undefined } as never,
  );
  const issue = (chargeId: string, extra: Record<string, unknown> = {}) =>
    service.issue(who, { processId, chargeId }, { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`, ...extra });
  const setStatus = (documentId: string, status: string, extra: Record<string, unknown> = {}) =>
    assert.ok(documents.applyActionAtomically(tenantId, documentId, () => true, (current) => ({ ...current, status: status as never, ...extra })));
  const count = async () => (await documents.listPaginated(tenantId, { page: 1, pageSize: 100, scopeYardIds: null, now: new Date() })).summary.total;
  return { issue, setStatus, count };
}

const reasonIs = (reason: string, statusCode: number) => (error: { reason?: string; statusCode?: number }) => error.reason === reason && error.statusCode === statusCode;

test("T-58 memória: última nota cancelada — o pedido comum recebe 409 reissue_required e não grava; com reissue: true, passa (M60)", async () => {
  const { issue, setStatus, count } = await issueHarness();
  const chargeId = randomUUID();
  const first = (await issue(chargeId)).document;
  assert.equal(first.status, "DRAFT", "a primeira nota sai sem reissue, como hoje");
  setStatus(first.id, "CANCELLED");
  await assert.rejects(issue(chargeId), reasonIs("reissue_required", 409), "sem a intenção");
  await assert.rejects(issue(chargeId, { reissue: false }), reasonIs("reissue_required", 409), "reissue: false é o pedido comum");
  assert.equal(await count(), 1, "a recusa não grava nada");
  const second = await issue(chargeId, { reissue: true });
  assert.equal(second.document.status, "DRAFT");
  assert.notEqual(second.document.id, first.id);
  await assert.rejects(issue(chargeId, { reissue: true }), reasonIs("document_exists", 409), "a intenção não fura a nota viva");
  assert.equal(await count(), 2);
});

test("T-58 memória: a recusa é só daquele serviço; os outros do lote saem", async () => {
  const { issue, setStatus } = await issueHarness();
  const [cancelled, fresh, rejected] = [randomUUID(), randomUUID(), randomUUID()];
  setStatus((await issue(cancelled)).document.id, "CANCELLED");
  setStatus((await issue(rejected)).document.id, "REJECTED");
  const results = await Promise.allSettled([issue(cancelled), issue(fresh), issue(rejected)]);
  assert.deepEqual(results.map((result) => result.status), ["rejected", "fulfilled", "fulfilled"]);
});

test("T-58 memória: a repetição da mesma chave devolve a mesma nota, mesmo depois de cancelada; não nasce outra", async () => {
  const { issue, setStatus, count } = await issueHarness();
  const chargeId = randomUUID();
  const key = { client_action_id: `ca-${randomUUID()}` };
  const first = await issue(chargeId, key);
  setStatus(first.document.id, "CANCELLED");
  const replay = await issue(chargeId, key);
  assert.equal(replay.replayed, true);
  assert.equal(replay.document.id, first.document.id);
  assert.equal(await count(), 1);
});

test("T-58 puro: 'última nota' é a mais nova não arquivada, e qualquer viva recusa antes", () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 11, 22, 10, minutes));
  const row = (id: string, status: string, minutes: number, archivedAt: Date | null = null) => ({ id, status: status as never, createdAt: at(minutes), archivedAt });
  assert.doesNotThrow(() => assertChargeAcceptsNewDocument([], false), "sem nota nenhuma");
  assert.doesNotThrow(() => assertChargeAcceptsNewDocument([row("a", "REJECTED", 1)], false), "rejeitada segue como hoje");
  assert.doesNotThrow(() => assertChargeAcceptsNewDocument([row("a", "CANCELLED", 1), row("b", "REJECTED", 2)], false), "a última é a rejeitada");
  assert.throws(() => assertChargeAcceptsNewDocument([row("b", "CANCELLED", 2), row("a", "REJECTED", 1)], false), reasonIs("reissue_required", 409), "a última é a cancelada");
  assert.throws(() => assertChargeAcceptsNewDocument([row("a", "CANCELLED", 1), row("b", "REJECTED", 2, at(3))], false), reasonIs("reissue_required", 409), "a rejeitada arquivada saiu da lista: vale a cancelada");
  for (const status of ["DRAFT", "PROCESSING", "UNKNOWN", "CONFIRMED", "CANCELLING"]) {
    assert.throws(() => assertChargeAcceptsNewDocument([row("b", status, 1), row("a", "CANCELLED", 2)], true), reasonIs("document_exists", 409), status);
  }
});

test("T-58 validador: reissue só aceita booleano; ausente é pedido comum", () => {
  const body = { recipientRole: "OWNER", client_action_id: "ca-12345678" };
  assert.equal(parseNfseIssueBody(body).reissue, false);
  assert.equal(parseNfseIssueBody({ ...body, reissue: false }).reissue, false);
  assert.equal(parseNfseIssueBody({ ...body, reissue: true }).reissue, true);
  for (const bad of ["true", 1, null, {}, []]) {
    assert.throws(() => parseNfseIssueBody({ ...body, reissue: bad }), reasonIs("reissue_invalid", 400), JSON.stringify(bad));
  }
});
