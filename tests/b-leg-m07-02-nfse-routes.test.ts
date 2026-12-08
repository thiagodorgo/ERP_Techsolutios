// B-LEG-M07-02a - T-09 (rota) e contrato HTTP da NFS-e por encargo do patio.
// O produto real e exercitado de ponta a ponta: src/app.ts -> fiscal.routes.ts -> middleware de tenant e
// RBAC -> FiscalDocumentController -> FiscalDocumentService -> repositorio. O cenario (processo liberado
// com encargo liquidado, papel de tomador e configuracao fiscal ACTIVE) e montado nos repositorios de
// memoria do proprio produto; nenhuma assercao depende de duble do objeto testado.
// P2 SEM resposta do dono (plano 11): a matriz nao distribui fiscal_documents:issue a papel canonico,
// entao a rota e fail-closed e somente o complemento legado JA EXISTENTE consegue emitir.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import type { PartyRoleSnapshot } from "../src/modules/parties/process-party.types.js";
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
  return charge.settle(who, processId, {
    account_id: account.id,
    payment_method: "cash",
    amount: ((due?.dueCents ?? 0) / 100).toFixed(2),
    client_action_id: randomUUID(),
  });
}

const ISSUE_ROLE = "legacy_complement_issue_fiscal_document";
const VALID_CPF = "39053344705";
const SECRET_REF = "secret://fiscal/ensaio-m0702a-rota";
const ALLOWLIST = ["currency", "id", "recipientRole", "status", "totalAmount"];

type SeededProcess = {
  readonly processId: string;
  readonly yardId: string;
  readonly chargeIds: string[];
  readonly unsettledChargeId: string;
};

type Context = {
  readonly baseUrl: string;
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly issuer: User;
  readonly issuerB: User;
  readonly manager: User;
  readonly auditor: User;
  readonly viewer: User;
  readonly processA: SeededProcess;
  readonly processB: SeededProcess;
};

// Dependencias de memoria usadas SO para montar o cenario; o que e medido passa por HTTP.
type Deps = {
  impound: any;
  yards: any;
  charges: any;
  releaseRepo: any;
  releaseService: any;
  chargeService: any;
  partyRoles: any;
  fiscal: any;
};

type HttpResponse = { status: number; body: any };

const nfsePath = (processId: string, chargeId: string) => `/api/v1/impound-processes/${processId}/charges/${chargeId}/nfse`;

test("T-09 rota: papel canonico recebe 403 (rota fail-closed) e o complemento legado existente emite 202", async () => {
  await withApi(async ({ baseUrl, tenantA, issuer, manager, auditor, viewer, processA }) => {
    const body = { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` };
    // Fail-closed: nenhum destes papeis carrega fiscal_documents:issue e a rota recusa antes de tocar o banco.
    for (const role of ["manager", "auditor", "viewer", "finance", "operator", "support", "inventory"]) {
      const denied = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "POST", headers(tenantA, userFor(role), role), body);
      assert.equal(denied.status, 403, `papel ${role} nao pode emitir`);
      assert.equal(denied.body.error.reason, "permission_required");
    }

    // DIVERGENCIA MEDIDA na origin/main (f6c722ac) e registrada no diario: ao contrario do que o plano 4
    // supoe, ROLE_PERMISSIONS JA distribui fiscal_documents:issue ao tenant_admin. Este bloco NAO cria grant
    // nenhum (P2 segue sem resposta), entao o comportamento e o do catalogo pre-existente. A assercao abaixo
    // prende essa realidade: se P2 vier a restringir, este teste avisa em vez de deixar a mudanca passar calada.
    const adminIssue = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[1]!), "POST", headers(tenantA, userFor("tenant_admin"), "tenant_admin"), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(adminIssue.status, 202, "tenant_admin ja traz issue no catalogo da main (divergencia registrada)");

    const issued = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), body);
    assert.equal(issued.status, 202);
    assert.equal(issued.body.data.status, "DRAFT");
    assert.equal(issued.body.data.recipientRole, "OWNER");
    assert.equal(issued.body.data.totalAmount, "150.00", "o valor vem do ledger persistido, nunca do body");
    assert.deepEqual(Object.keys(issued.body.data).sort(), ALLOWLIST);

    // Sem permissao de leitura o GET tambem e recusado; auditor e manager leem.
    const readDenied = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "GET", headers(tenantA, viewer, "viewer"), undefined);
    assert.equal(readDenied.status, 403);
    const readAuditor = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "GET", headers(tenantA, auditor, "auditor"), undefined);
    assert.equal(readAuditor.status, 200);
    assert.equal(readAuditor.body.data.id, issued.body.data.id);
    assert.deepEqual(Object.keys(readAuditor.body.data).sort(), ALLOWLIST);
  });
});

test("T-09 rota: body forjado nao muda dinheiro nem estado; validacao do pedido responde 400 com o nome do campo", async () => {
  await withApi(async ({ baseUrl, tenantA, issuer, processA }) => {
    const forged = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
      amount: "1.00", total_amount: "999999.99", totalAmount: 999999.99, currency: "USD", status: "CONFIRMED", tenant_id: randomUUID(),
    });
    assert.equal(forged.status, 202);
    assert.equal(forged.body.data.totalAmount, "150.00");
    assert.equal(forged.body.data.currency, "BRL");
    assert.equal(forged.body.data.status, "DRAFT");

    const invalidRole = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[1]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "STRANGER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(invalidRole.status, 400);
    assert.equal(invalidRole.body.error.reason, "invalid_enum");

    const shortKey = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[1]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: "curto",
    });
    assert.equal(shortKey.status, 400);
    assert.equal(shortKey.body.error.reason, "client_action_id_required");
  });
});

test("A5 rota: replay devolve o mesmo documento; mesma chave com payload diferente da 409; encargo ja com nota da 409", async () => {
  await withApi(async ({ baseUrl, tenantA, issuer, processA }) => {
    const clientId = `ca-${randomUUID()}`;
    const target = nfsePath(processA.processId, processA.chargeIds[0]!);
    const first = await call(baseUrl, target, "POST", headers(tenantA, issuer, ISSUE_ROLE), { recipientRole: "OWNER", client_action_id: clientId });
    assert.equal(first.status, 202);
    const replay = await call(baseUrl, target, "POST", headers(tenantA, issuer, ISSUE_ROLE), { recipientRole: "OWNER", client_action_id: clientId });
    assert.equal(replay.status, 202);
    assert.equal(replay.body.data.id, first.body.data.id, "replay nao cria segunda nota");

    const conflicting = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[1]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: clientId,
    });
    assert.equal(conflicting.status, 409);
    assert.equal(conflicting.body.error.reason, "idempotency_conflict");

    const duplicated = await call(baseUrl, target, "POST", headers(tenantA, issuer, ISSUE_ROLE), { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });
    assert.equal(duplicated.status, 409);
    assert.equal(duplicated.body.error.reason, "document_exists");
  });
});

test("A8 rota: outro tenant e encargo alheio dao 404 uniforme; encargo nao liquidado da 422 sem reservar", async () => {
  await withApi(async ({ baseUrl, tenantA, tenantB, issuer, issuerB, manager, processA, processB }) => {
    const crossTenant = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "POST", headers(tenantB, issuerB, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(crossTenant.status, 404, "crossTenant: " + JSON.stringify(crossTenant.body));
    assert.equal(crossTenant.body.error.reason, "process_not_found");

    const foreignCharge = await call(baseUrl, nfsePath(processA.processId, processB.chargeIds[0]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(foreignCharge.status, 404);
    assert.equal(foreignCharge.body.error.reason, "charge_not_found");

    const unsettled = await call(baseUrl, nfsePath(processA.processId, processA.unsettledChargeId), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(unsettled.status, 422);
    assert.equal(unsettled.body.error.reason, "charge_not_settled");

    const missingDocument = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[1]!), "GET", headers(tenantA, manager, "manager"), undefined);
    assert.equal(missingDocument.status, 404, "missingDocument: " + JSON.stringify(missingDocument.body));
    assert.equal(missingDocument.body.error.reason, "document_not_found");

    const unknownProcess = await call(baseUrl, nfsePath(randomUUID(), randomUUID()), "GET", headers(tenantA, manager, "manager"), undefined);
    assert.equal(unknownProcess.status, 404, "unknownProcess: " + JSON.stringify(unknownProcess.body));
    assert.equal(unknownProcess.body.error.reason, "process_not_found");
  });
});

test("A7 rota: resposta e auditoria nunca vazam PII, segredo, chave de storage ou tenant_id", async () => {
  await withApi(async ({ baseUrl, tenantA, issuer, manager, processA }) => {
    const issued = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(issued.status, 202);
    // O complemento que emite NAO carrega fiscal_documents:read: emitir e ler sao chaves distintas.
    const readDenied = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "GET", headers(tenantA, issuer, ISSUE_ROLE), undefined);
    assert.equal(readDenied.status, 403, "readDenied: " + JSON.stringify(readDenied.body));
    assert.equal(readDenied.body.error.reason, "permission_required");
    const read = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "GET", headers(tenantA, manager, "manager"), undefined);
    assert.equal(read.status, 200, "read: " + JSON.stringify(read.body));
    for (const response of [issued, read]) {
      const raw = JSON.stringify(response.body);
      assert.equal(raw.includes(SECRET_REF), false, "a referencia da credencial nunca sai");
      assert.equal(raw.includes("secret://"), false);
      assert.equal(raw.includes(VALID_CPF), false, "o documento do tomador nunca sai");
      assert.equal(raw.includes(tenantA.id), false, "tenant_id nunca sai em resposta publica");
      assert.equal(raw.includes("credentialSecretRef"), false);
      assert.equal(raw.includes("payloadDigest"), false);
      assert.equal(raw.includes("documentKey"), false);
      assert.equal(raw.includes("postalCode"), false);
      assert.deepEqual(Object.keys(response.body.data).sort(), ALLOWLIST);
    }
  });
});

async function withApi(callback: (context: Context) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  const [
    { createApp },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
    impoundModule,
    yardModule,
    chargeModule,
    releaseModule,
    priceTableModule,
    tariffModule,
    partyModule,
    fiscalModule,
    fiscalDocumentModule,
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/yard/yard.service.js"),
    import("../src/modules/charging/charge.service.js"),
    import("../src/modules/release/release.service.js"),
    import("../src/modules/price-tables/price-table.service.js"),
    import("../src/modules/tariffs/tariff.service.js"),
    import("../src/modules/parties/process-party.service.js"),
    import("../src/modules/fiscal/fiscal.service.js"),
    import("../src/modules/fiscal/fiscal-document.service.js"),
  ]);

  impoundModule.resetImpoundRuntimeForTests();
  chargeModule.resetChargeRuntimeForTests();
  releaseModule.resetReleaseRuntimeForTests();
  priceTableModule.resetPriceTableRuntimeForTests();
  tariffModule.resetTariffRuntimeForTests();
  partyModule.resetProcessPartyRuntimeForTests();
  fiscalModule.resetFiscalRuntimeForTests();
  fiscalDocumentModule.resetFiscalDocumentRuntimeForTests();

  const deps: Deps = {
    impound: impoundModule.getMemoryImpoundRepositoryForTests(),
    yards: yardModule.getMemoryYardRepositoryForTests(),
    charges: chargeModule.getMemoryChargeRepositoryForTests(),
    releaseRepo: releaseModule.getMemoryReleaseRepositoryForTests(),
    releaseService: releaseModule.createMemoryReleaseService(),
    chargeService: chargeModule.createMemoryChargeService(),
    partyRoles: partyModule.getMemoryProcessPartyRoleRepositoryForTests(),
    fiscal: fiscalModule.getMemoryFiscalRepositoryForTests(),
  };

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organizacao Fiscal A", modules: ["patios"] });
  const tenantB = core.createTenant({ name: "Organizacao Fiscal B", modules: ["patios"] });
  const make = (tenant: Tenant, suffix: string, role: string): User =>
    core.createUser({ tenantId: tenant.id, name: `Usuario ${suffix}`, email: `nfse-${suffix.toLowerCase()}@example.invalid`, roles: [role] });

  const issuer = make(tenantA, "EMIT-A", ISSUE_ROLE);
  const issuerB = make(tenantB, "EMIT-B", ISSUE_ROLE);
  const manager = make(tenantA, "GEST-A", "manager");
  const auditor = make(tenantA, "AUDIT-A", "auditor");
  const viewer = make(tenantA, "VIEW-A", "viewer");

  const processA = await seedReleasedProcess(deps, tenantA.id, ["150.00", "50.00"]);
  const processB = await seedReleasedProcess(deps, tenantB.id, ["150.00"]);
  await seedActiveFiscalConfiguration(deps, tenantA.id, processA.yardId);
  await seedActiveFiscalConfiguration(deps, tenantB.id, processB.yardId);
  await seedPartyRole(deps, tenantA.id, processA.processId, "OWNER", { displayName: "Proprietario A" });
  await seedPartyRole(deps, tenantA.id, processA.processId, "ATTORNEY", { displayName: "Procuradora A", documentType: "CNPJ", documentKey: "11222333000181" });
  await seedPartyRole(deps, tenantB.id, processB.processId, "OWNER", { displayName: "Proprietario B" });

  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await callback({ baseUrl, tenantA, tenantB, issuer, issuerB, manager, auditor, viewer, processA, processB });
  } finally {
    await close(server);
    impoundModule.resetImpoundRuntimeForTests();
    chargeModule.resetChargeRuntimeForTests();
    releaseModule.resetReleaseRuntimeForTests();
    partyModule.resetProcessPartyRuntimeForTests();
    fiscalModule.resetFiscalRuntimeForTests();
    fiscalDocumentModule.resetFiscalDocumentRuntimeForTests();
  }
}

// Processo do patio ate RELEASED com encargos liquidados, mais um encargo NAO liquidado (422 charge_not_settled).
async function seedReleasedProcess(deps: Deps, tenantId: string, amounts: readonly string[]): Promise<SeededProcess> {
  const profileId = randomUUID();
  const process = await deps.impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria",
    completedAt: new Date(),
    actorId: undefined,
  });
  await deps.impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  await deps.impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  const yard = await deps.yards.createYard({ tenantId, name: "Patio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo", cityIbgeCode: "3550308" });
  const area = await deps.yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q1" });
  const spot = await deps.yards.createSpot({ tenantId, areaId: area.id, code: "S-1" });
  await deps.impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: new Date() });
  deps.charges.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
  });
  deps.releaseRepo.setProfileRequirementsForTests(tenantId, profileId, []);

  const chargeIds: string[] = [];
  for (const [index, amount] of amounts.entries()) {
    const charge = await deps.charges.createManualCharge({
      tenantId,
      processId: process.id,
      kind: index === 0 ? "REMOVAL" : "ADDITIONAL",
      description: index === 0 ? "Remocao" : "Encargo adicional",
      quantity: "1.00",
      unitAmount: amount,
      totalAmount: amount,
      currency: "BRL",
      occurredAt: new Date(),
    });
    chargeIds.push(charge.id);
  }

  const who = {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"] as const,
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:settle"],
  };
  await deps.releaseService.start(who, process.id, { recipient_name: "Retirante Diferente" });
  await quitFull(deps.chargeService, tenantId, process.id, who);
  await deps.releaseService.approve(who, process.id, { authority_reference: "OFICIO-2026-0001" });
  await deps.releaseService.consume(who, process.id);

  const unsettled = await deps.charges.createManualCharge({
    tenantId,
    processId: process.id,
    kind: "ADDITIONAL",
    description: "Encargo nao liquidado",
    quantity: "1.00",
    unitAmount: "70.00",
    totalAmount: "70.00",
    currency: "BRL",
    occurredAt: new Date(),
  });

  return { processId: process.id, yardId: yard.id, chargeIds, unsettledChargeId: unsettled.id };
}

// D1: perfil fiscal por patio - classificacao unica ACTIVE (vinculo do P3 sem resposta), regra municipal
// aprovada do patio e emissor com credencial opaca. Tudo ACTIVE de proposito: o que a main tem e DRAFT.
async function seedActiveFiscalConfiguration(deps: Deps, tenantId: string, yardId: string): Promise<void> {
  const classification = await deps.fiscal.createServiceClassification({
    tenantId, createdBy: randomUUID(), serviceCode: "06.04", description: "Estadia e remocao de veiculos",
    isWithheld: false, isCte: false,
  });
  const taxRule = await deps.fiscal.createTaxRule({
    tenantId, createdBy: randomUUID(), scopeType: "YARD", yardId, taxLevel: "MUNICIPAL",
    taxCode: "ISS", ratePercent: "5", regime: "1",
  });
  const issuerSetting = await deps.fiscal.createIssuerSetting({
    tenantId, createdBy: randomUUID(), scopeType: "TENANT", issuerDocument: "12345678000190",
    issuerMunicipalityCode: "3550308", credentialSecretRef: SECRET_REF,
  });
  activate(classification);
  activate(taxRule, { approvedBy: randomUUID(), approvedAt: new Date() });
  activate(issuerSetting);
}

function activate<T>(record: T, extra: Record<string, unknown> = {}): T {
  const mutable = record as unknown as Record<string, unknown>;
  mutable.status = "ACTIVE";
  Object.assign(mutable, extra);
  return record;
}

function snapshot(overrides: Partial<PartyRoleSnapshot> = {}): PartyRoleSnapshot {
  return {
    displayName: "Proprietario Sintetico",
    documentType: "CPF",
    documentKey: VALID_CPF,
    documents: [],
    contacts: [{
      kind: "ADDRESS", source: "test", street: "Rua das Flores", number: "120",
      neighborhood: "Centro", city: "Sao Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308",
    }],
    recordedAt: new Date().toISOString(),
    ...overrides,
  };
}

async function seedPartyRole(deps: Deps, tenantId: string, processId: string, role: string, overrides: Partial<PartyRoleSnapshot> = {}): Promise<void> {
  await deps.partyRoles.create({ tenantId, processId, partyId: randomUUID(), role, source: "test", snapshot: snapshot(overrides) });
}

const USERS: Record<string, User> = {};
function userFor(role: string): User {
  USERS[role] ??= { id: randomUUID(), tenantId: "", name: role, email: `${role}@example.invalid` } as unknown as User;
  return USERS[role];
}

function headers(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
}

async function call(baseUrl: string, path: string, method: string, requestHeaders: Record<string, string>, body?: unknown): Promise<HttpResponse> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
