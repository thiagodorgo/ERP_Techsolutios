import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const ORG_A = "00000000-0000-4000-8000-000000000001";
const ORG_B = "00000000-0000-4000-8000-000000000002";
const ORG_C = "00000000-0000-4000-8000-000000000003";
const SENTINELS_B = ["BBB9001", "CHASSIS_B_ONLY", "OWNER_B_ONLY", "12345678000200", "RECIPIENT_B_ONLY", "LEGAL_B_ONLY", "11999990002", "ADDRESS_B_ONLY"];
const SENTINELS_P2 = ["P2A9001", "CHASSIS_P2_ONLY", "OWNER_P2_ONLY", "RECIPIENT_P2_ONLY", "ADDRESS_P2_ONLY", "11999990022"];

type Row = { tenantId: string; processId: string; yardId: string; branchId: string; profileId: string };
type Fixture = { baseUrl: string; tenants: readonly Tenant[]; users: Map<string, User>; x1: Row; x2: Row; b1: Row; empty: Row };
let f: Fixture;
let server: Server;

function headers(tenantId: string, role: Role): Record<string, string> {
  return {
    "x-tenant-id": tenantId, "x-user-id": f.users.get(`${tenantId}:${role}`)!.id, "x-role": role,
    ...(role.startsWith("legacy_") ? { "x-screen-path": "/patios/liberacoes" } : {}),
  };
}

const SEM_PESSOAL = { "x-permissions": ROLE_PERMISSIONS.manager.filter((p) => p !== "parties:read_personal").join(",") };
async function getTerm(row: Row, tenantId = row.tenantId, role: Role = "manager", extra: Record<string, string> = {}) {
  const response = await fetch(`${f.baseUrl}/api/v1/impound-processes/${row.processId}/release/term`, {
    headers: { ...headers(tenantId, role), ...extra },
  });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as Record<string, any> };
}

before(async () => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, branches, yards, impounds, releases, parties, processParties] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/yard/yard.service.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/release/release.service.js"),
    import("../src/modules/parties/party.service.js"),
    import("../src/modules/parties/process-party.service.js"),
  ]);
  branches.resetBranchRuntimeForTests();
  impounds.resetImpoundRuntimeForTests();
  releases.resetReleaseRuntimeForTests();
  parties.resetPartyRuntimeForTests();
  processParties.resetProcessPartyRuntimeForTests();
  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  const tenants = [ORG_A, ORG_B, ORG_C].map((id, i) => store.saveTenant({ id, name: `Organização fictícia ${i}`, status: "active", modules: ["dashboard", "patios"], createdAt: new Date("2026-01-01T00:00:00.000Z") }));
  const users = new Map<string, User>();
  for (const tenant of tenants) {
    for (const role of Object.keys(ROLE_PERMISSIONS) as Role[]) {
      const input = { tenantId: tenant.id, name: `Usuário ${role}`, email: `${role}-${tenant.id.slice(-1)}@example.test`, roles: [role] as Role[] };
      const user = role === "super_admin" || role === "platform_admin"
        ? store.saveUser({ id: randomUUID(), ...input, branchIds: [], teams: [], status: "active", createdAt: new Date("2026-01-01T00:00:00.000Z") })
        : core.createUser(input);
      users.set(`${tenant.id}:${role}`, user);
    }
  }
  const branchRepo = branches.getMemoryBranchRepositoryForTests();
  const yardRepo = yards.getMemoryYardRepositoryForTests();
  const impoundRepo = impounds.getMemoryImpoundRepositoryForTests();
  const releaseRepo = releases.getMemoryReleaseRepositoryForTests();
  const partyRepo = parties.getMemoryPartyRepositoryForTests();
  const partyRoles = processParties.getMemoryProcessPartyRoleRepositoryForTests();
  const makeRow = async (tenantId: string, tag: string, withBranch = true, withOwner = true): Promise<Row> => {
    const profileId = randomUUID();
    const branch = withBranch ? await branchRepo.create({ tenantId, name: `Filial ${tag}`, code: `BR-${tag}`, kind: "FILIAL", status: "active", cnpj: "99888777000166", tradeName: null, stateRegistration: null, phone: `119999900${tag === "B" ? "02" : "01"}`, companyEmail: null, postalCode: null, street: `Rua ${tag}`, number: "10", complement: null, district: `Bairro ${tag}`, city: "Cidade", cityIbge: null, state: "SP", contactName: null, contactEmail: null, contactPhone: null, accountantName: null, accountantEmail: null, accountantPhone: null, logoAttachmentId: null } as never) : undefined;
    const yard = await yardRepo.createYard({ tenantId, branchId: branch?.id, name: `Pátio ${tag}`, address: tag === "B" ? "ADDRESS_B_ONLY" : tag === "P2" ? "ADDRESS_P2_ONLY" : `Rua ${tag}, 10`, timezone: "America/Sao_Paulo", street: `Rua ${tag}`, addressNumber: "10", addressNeighborhood: `Bairro ${tag}`, addressCity: "Cidade", addressState: "SP", phone: tag === "B" ? "11999990002" : tag === "P2" ? "11999990022" : "11999990001" });
    const plate = tag === "B" ? "BBB9001" : tag === "P2" ? "P2A9001" : `AAA${tag}001`;
    const process = await impoundRepo.createProcess({ tenantId, profileId, yardId: yard.id, vehicleUnidentified: false, vehiclePlate: plate, vehicleChassis: tag === "B" ? "CHASSIS_B_ONLY" : tag === "P2" ? "CHASSIS_P2_ONLY" : "CHASSIS_A_ONLY", ownerName: tag === "B" ? "OWNER_B_ONLY" : tag === "P2" ? "OWNER_P2_ONLY" : "OWNER_A_ONLY", originAuthority: `Autoridade ${tag}`, openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: null }, occurredAt: new Date("2026-01-02T02:00:00.000Z") } });
    await impoundRepo.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date("2026-01-02T02:30:00.000Z") } });
    await impoundRepo.applyTransition({ tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date("2026-01-02T03:00:00.000Z") } });
    await releaseRepo.startReleaseAtomic({ tenantId, processId: process.id, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [], occurredAt: new Date("2026-01-03T12:00:00.000Z"), chargeBasis: { expectedDailyCount: 0, enteredAt: process.enteredAt ?? null, frozenAt: null }, recipientName: withOwner ? tag === "B" ? "RECIPIENT_B_ONLY" : tag === "P2" ? "RECIPIENT_P2_ONLY" : "RECIPIENT_A_ONLY" : undefined, recipientDocument: withOwner ? "98765432100" : undefined });
    if (withOwner) {
      await partyRoles.create({ tenantId, processId: process.id, partyId: randomUUID(), role: "OWNER", source: "test", snapshot: { displayName: process.ownerName!, documentType: "CPF", documentKey: "12345678901", documents: [], contacts: [], recordedAt: "2026-01-02T02:00:00.000Z" } });
    }
    return { tenantId, processId: process.id, yardId: yard.id, branchId: branch?.id ?? "", profileId };
  };
  const x1 = await makeRow(ORG_A, "A");
  const x2 = await makeRow(ORG_A, "P2");
  const b1 = await makeRow(ORG_B, "B");
  const empty = await makeRow(ORG_C, "C", false, false);
  const recipient = await partyRepo.create({ tenantId: ORG_A, kind: "PERSON", displayName: "RECIPIENT_A_ONLY", documentType: "CPF", documentKey: "98765432100", identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [{ kind: "PHONE", source: "test", phone: "11999990011" }], kinds: ["PERSON"] });
  const viewA = await releaseRepo.getActiveReleaseView(ORG_A, x1.processId);
  await releaseRepo.setRecipient({ tenantId: ORG_A, processId: x1.processId, releaseId: viewA!.release.id, recipientPartyId: recipient.id });
  const foreign = await partyRepo.create({ tenantId: ORG_A, kind: "PERSON", displayName: "RECIPIENT_P2_ONLY", documentType: "FOREIGN", documentKey: "PASS-123", identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: ["PERSON"] });
  const viewP2 = await releaseRepo.getActiveReleaseView(ORG_A, x2.processId);
  await releaseRepo.setRecipient({ tenantId: ORG_A, processId: x2.processId, releaseId: viewP2!.release.id, recipientPartyId: foreign.id, recipientDocument: "PASS-123" });
  for (const [tenantId, name, document] of [[ORG_A, "LEGAL_A_ONLY", "11222333000181"], [ORG_B, "LEGAL_B_ONLY", "12345678000200"]]) {
    const party = await partyRepo.create({ tenantId: tenantId!, kind: "COMPANY", displayName: name!, documentType: "CNPJ", documentKey: document!, identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: ["ORGANIZATION"] });
    await partyRepo.linkLegalParty(tenantId!, party.id, { type: "ORGANIZATION" });
  }
  server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  const address = server.address() as AddressInfo;
  f = { baseUrl: `http://127.0.0.1:${address.port}`, tenants, users, x1, x2, b1, empty };
});

after(async () => { if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); });

test("T-F2a-01: resposta tem só a allowlist do termo", async () => {
  const got = await getTerm(f.x1);
  assert.equal(got.status, 200);
  const data = got.body.data;
  assert.deepEqual(Object.keys(data), ["kind", "titleVariant", "issuer", "letterhead", "vehicle", "recipient", "yard", "amount", "charges", "personalDataMasked"]);
  assert.deepEqual(Object.keys(data.issuer), ["legalName", "document", "configured"]);
  assert.deepEqual(Object.keys(data.letterhead), ["source", "branchId", "hasLogo", "address", "phone", "email"]);
  assert.deepEqual(Object.keys(data.vehicle), ["enteredDate", "enteredTime", "origin", "removalDocumentNumber", "typeName", "plate", "brand", "model", "color", "chassis", "renavam", "ownerName", "ownerDocument"]);
  assert.deepEqual(Object.keys(data.recipient), ["name", "document", "documentKind", "phone"]);
  assert.deepEqual(Object.keys(data.yard), ["addressLine", "neighborhood", "cityState", "city", "timeZone"]);
  assert.equal(data.yard.timeZone, "America/Sao_Paulo");
  assert.deepEqual(Object.keys(data.amount), ["receivedTotal", "paidAt", "releasedAt"]);
});

test("T-F2a-02: dado pessoal novo é mascarado sem permissão e auditado em claro", async () => {
  const { getMemoryPartyRepositoryForTests } = await import("../src/modules/parties/party.service.js");
  const accesses = getMemoryPartyRepositoryForTests().accesses;
  accesses.length = 0;
  const masked = await getTerm(f.x1, ORG_A, "manager", SEM_PESSOAL);
  assert.equal(masked.status, 200);
  assert.equal(masked.body.data.vehicle.ownerDocument, "********901");
  assert.equal(masked.body.data.recipient.phone, "********011");
  assert.equal(masked.body.data.personalDataMasked, true);
  assert.equal(accesses.length, 0);
  const clear = await getTerm(f.x1, ORG_A, "tenant_admin");
  assert.equal(clear.status, 200);
  assert.equal(clear.body.data.vehicle.ownerDocument, "12345678901");
  assert.equal(clear.body.data.recipient.phone, "11999990011");
  assert.equal(clear.body.data.personalDataMasked, false);
  assert.equal(accesses.length, 1);
  assert.equal(accesses[0]!.fieldClass, "PERSONAL_DATA");
});

test("T-F2a-03: outra organização e processo inexistente têm corpo idêntico sem sentinelas", async () => {
  const got = await getTerm(f.b1, ORG_A);
  const absent = await getTerm({ ...f.b1, processId: randomUUID() }, ORG_A);
  for (const sentinel of SENTINELS_B) assert.equal(got.text.includes(sentinel), false, sentinel);
  assert.deepEqual(got.body, absent.body);
  assert.equal(got.status, 404);
  assert.equal((await getTerm(f.b1, ORG_B)).status, 200);
});

test("T-F2a-04: papel sem impound:read é negado no middleware", async () => {
  const got = await getTerm(f.x1, ORG_A, "inventory");
  assert.equal(got.status, 403);
  assert.equal(got.body.error.reason, "permission_required");
});

test("endereço do timbre usa separadores do molde na filial e no pátio", async () => {
  assert.equal((await getTerm(f.x1)).body.data.letterhead.address, "Rua A, 10 - Bairro A - Cidade - SP");
  assert.equal((await getTerm(f.empty)).body.data.letterhead.address, "Rua C, 10 - Bairro C - Cidade - SP");
});
test("T-F2a-05: emitente usa pessoa jurídica da organização, não CNPJ da filial", async () => {
  const a = await getTerm(f.x1);
  assert.equal(a.status, 200);
  assert.equal(a.body.data.issuer.legalName, "LEGAL_A_ONLY");
  assert.equal(a.body.data.issuer.document, "11222333000181");
  assert.notEqual(a.body.data.issuer.document, "99888777000166");
  const c = await getTerm(f.empty);
  assert.equal(c.status, 200);
  assert.deepEqual(c.body.data.issuer, { legalName: "", document: "", configured: false });
});

test("T-F2a-06: pátio sem filial usa seus dados e devolve termo completo", async () => {
  const withBranch = await getTerm(f.x1);
  const { getMemoryBranchRepositoryForTests } = await import("../src/modules/branches/branch.service.js");
  const repo = getMemoryBranchRepositoryForTests();
  const original = repo.findById.bind(repo);
  let branchLookups = 0;
  repo.findById = async (tenantId, branchId) => { branchLookups += 1; return original(tenantId, branchId); };
  let withoutBranch;
  try { withoutBranch = await getTerm(f.empty); }
  finally { repo.findById = original; }
  assert.equal(withBranch.status, 200);
  assert.equal(withoutBranch.status, 200);
  assert.equal(branchLookups, 0, "pátio sem filial não consulta filial inexistente");
  assert.equal(withBranch.body.data.letterhead.source, "BRANCH");
  assert.equal(withoutBranch.body.data.letterhead.source, "YARD");
  assert.equal(withoutBranch.body.data.letterhead.hasLogo, false);
  assert.equal(withoutBranch.body.data.letterhead.branchId, null);
  assert.equal(withoutBranch.status, 200);
});

test("T-F2a-07: ausências legítimas viram vazio ou null", async () => {
  const got = await getTerm(f.empty);
  assert.equal(got.status, 200);
  assert.equal(got.body.data.vehicle.ownerDocument, "");
  assert.equal(got.body.data.vehicle.typeName, "");
  assert.equal(got.body.data.recipient.name, "");
  assert.equal(got.body.data.recipient.phone, "");
  assert.equal(got.body.data.amount.paidAt, null);
});

test("T-F2a-08: parte estrangeira altera só o tipo do documento", async () => {
  const got = await getTerm(f.x2);
  assert.equal(got.status, 200);
  assert.equal(got.body.data.recipient.documentKind, "FOREIGN");
  assert.equal(got.body.data.recipient.document, "PASS-123");
});

test("T-F2a-09: FOR_REPAIR usa o total quitado da liberação", async () => {
  const { getMemoryReleaseRepositoryForTests } = await import("../src/modules/release/release.service.js");
  const view = await getMemoryReleaseRepositoryForTests().getActiveReleaseView(ORG_A, f.x2.processId);
  assert.ok(view);
  const release = view.release as { kind: string; settledTotal?: string };
  const previousKind = release.kind;
  const previousTotal = release.settledTotal;
  try {
    release.kind = "FOR_REPAIR";
    release.settledTotal = "151.25";
    const got = await getTerm(f.x2);
    assert.equal(got.status, 200);
    assert.equal(got.body.data.kind, "FOR_REPAIR");
    assert.equal(got.body.data.amount.receivedTotal, "151.25");
  } finally {
    release.kind = previousKind;
    release.settledTotal = previousTotal;
  }
});

test("T-F2a-10: hora de entrada respeita o fuso do pátio perto da meia-noite", async () => {
  const got = await getTerm(f.x1);
  assert.equal(got.status, 200);
  assert.equal(got.body.data.vehicle.enteredDate, "01/01/2026");
  assert.equal(got.body.data.vehicle.enteredTime, "23:30");
});

test("T-F2a-11: operador de liberação lê o termo, mas não o cadastro do pátio", async () => {
  const got = await getTerm(f.x1, ORG_A, "legacy_release_operator");
  assert.equal(got.status, 200);
  const response = await fetch(`${f.baseUrl}/api/v1/yards/${f.x1.yardId}`, { headers: headers(ORG_A, "legacy_release_operator") });
  assert.equal(response.status, 403);
});

test("T-F2a-12: outro pátio da mesma organização não revela sentinelas", async () => {
  const { setMemoryReleaseTermAccessScopesForTests } = await import("../src/modules/release/release.service.js");
  const userId = f.users.get(`${ORG_A}:legacy_yard_operator`)!.id;
  setMemoryReleaseTermAccessScopesForTests({ listByUserForTenant: async (id) => id === userId ? [{ scope_type: "YARD", yard_id: f.x1.yardId }] : [{ scope_type: "ORGANIZATION" }] });
  try {
    const own = await getTerm(f.x1, ORG_A, "legacy_yard_operator");
    assert.equal(own.status, 200);
    const got = await getTerm(f.x2, ORG_A, "legacy_yard_operator");
    const absent = await getTerm({ ...f.x2, processId: randomUUID() }, ORG_A, "legacy_yard_operator");
    for (const sentinel of SENTINELS_P2) assert.equal(got.text.includes(sentinel), false, sentinel);
    assert.deepEqual(got.body, absent.body);
    assert.equal(got.status, 404);
    setMemoryReleaseTermAccessScopesForTests({ listByUserForTenant: async (id) => id === userId ? [{ scope_type: "YARD", yard_id: f.x1.yardId }, { scope_type: "YARD", yard_id: f.x2.yardId }] : [{ scope_type: "ORGANIZATION" }] });
    const granted = await getTerm(f.x2, ORG_A, "legacy_yard_operator");
    assert.equal(granted.status, 200);
    assert.equal(granted.body.data.vehicle.plate, "P2A9001");
  } finally {
    setMemoryReleaseTermAccessScopesForTests({ listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  }
});

test("T-F2a-13: autoridade, ausência de alçada e concessão total", async () => {
  const { setMemoryReleaseTermAccessScopesForTests } = await import("../src/modules/release/release.service.js");
  const userId = f.users.get(`${ORG_A}:manager`)!.id;
  try {
    setMemoryReleaseTermAccessScopesForTests({ listByUserForTenant: async (id) => id === userId ? [{ scope_type: "AUTHORITY", jurisdiction_profile_id: f.x1.profileId }] : [{ scope_type: "ORGANIZATION" }] });
    assert.equal((await getTerm(f.x1)).status, 200);
    assert.equal((await getTerm(f.x2)).status, 404);
    setMemoryReleaseTermAccessScopesForTests({ listByUserForTenant: async (id) => id === userId ? [] : [{ scope_type: "ORGANIZATION" }] });
    assert.equal((await getTerm(f.x1)).status, 404);
    setMemoryReleaseTermAccessScopesForTests({ listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
    assert.equal((await getTerm(f.x2)).status, 200);
  } finally {
    setMemoryReleaseTermAccessScopesForTests({ listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  }
});

test("T-F2a-14: matriz fechada dos 32 papéis deriva do catálogo", async () => {
  const roles = Object.keys(ROLE_PERMISSIONS) as Role[];
  assert.equal(roles.length, 32);
  const calculated = roles.filter((role) => ROLE_PERMISSIONS[role].includes("impound:read") && ROLE_PERMISSIONS[role].includes("release:process"));
  assert.deepEqual(calculated.sort(), ["tenant_admin", "platform_admin", "super_admin", "manager", "legacy_release_operator", "legacy_yard_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"].sort());
  for (const role of roles) {
    const got = await getTerm(f.x1, ORG_A, role);
    assert.equal(got.status, calculated.includes(role) ? 200 : 403, role);
    if (!calculated.includes(role)) assert.equal("data" in got.body, false, role);
  }
});

test("T-F2a-15: serviço sem leitores fecha pela rota antes de qualquer leitura", async () => {
  const positive = await getTerm(f.x1, ORG_A, "manager", SEM_PESSOAL);
  assert.equal(positive.status, 200);
  assert.equal(positive.body.data.vehicle.plate, "AAAA001");
  assert.equal(positive.body.data.vehicle.ownerDocument, "********901");
  assert.equal(positive.body.data.personalDataMasked, true);
  for (const raw of ["12345678901", "11999990011"]) assert.equal(positive.text.includes(raw), false);

  const express = (await import("express")).default;
  const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
  const { createReleaseRouter } = await import("../src/modules/release/release.routes.js");
  const { ReleaseService, getMemoryReleaseRepositoryForTests } = await import("../src/modules/release/release.service.js");
  const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
  const { createMemoryProcessPartyService } = await import("../src/modules/parties/process-party.service.js");
  const { getMemoryPartyRepositoryForTests } = await import("../src/modules/parties/party.service.js");
  const { ReleaseError } = await import("../src/modules/release/release.types.js");
  getMemoryPartyRepositoryForTests().accesses.length = 0;
  let reads = 0;
  const impound = getMemoryImpoundRepositoryForTests();
  const service = new ReleaseService(getMemoryReleaseRepositoryForTests(), {
    findProcessById: async (tenantId, id) => { reads += 1; return impound.findProcessById(tenantId, id); },
  }, (async () => undefined) as never, (async () => ({})) as never, createMemoryProcessPartyService());
  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), createReleaseRouter(async () => service));
  const local = app.listen(0);
  try {
    const url = `http://127.0.0.1:${(local.address() as AddressInfo).port}/api/v1/impound-processes/${f.x1.processId}/release/term`;
    const response = await fetch(url, { headers: headers(ORG_A, "manager") });
    const text = await response.text();
    for (const sentinel of ["AAAA001", "CHASSIS_A_ONLY", "OWNER_A_ONLY", "RECIPIENT_A_ONLY", "12345678901", "********901", "98765432100", "11999990011", "********011"]) {
      assert.equal(text.includes(sentinel), false, `${sentinel}; observed status ${response.status}`);
    }
    assert.deepEqual(JSON.parse(text), { error: { code: "RELEASE_TERM_UNAVAILABLE", reason: "term_unavailable", message: "Release term is unavailable." } });
    assert.equal(response.status, 503);
    assert.equal(reads, 0);
    assert.equal(getMemoryPartyRepositoryForTests().accesses.length, 0);
    await assert.rejects(() => service.getTerm({ tenantId: ORG_A, userId: f.users.get(`${ORG_A}:manager`)!.id, permissions: ROLE_PERMISSIONS.manager }, f.x1.processId), (error: unknown) => error instanceof ReleaseError && error.statusCode === 503 && error.reason === "term_unavailable");
  } finally {
    await new Promise<void>((resolve, reject) => local.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-F2a-16: perfil legado precisa da tela de liberações", async () => {
  for (const path of ["", "/patios/processos", "/patios/liberacoes"]) {
    // B-GRV-TELA-OPERACAO-PATIO: com a chave da tela a trava abre de qualquer página; sem ela, de nenhuma.
    const withKey = await getTerm(f.x1, ORG_A, "legacy_release_operator", { "x-screen-path": path });
    assert.notEqual(withKey.body.error?.reason, "screen_permission_required", path);
    const semTela = ROLE_PERMISSIONS.legacy_release_operator.filter((p) => !p.startsWith("screen:patios.")).join(",");
    const got = await getTerm(f.x1, ORG_A, "legacy_release_operator", { "x-screen-path": path, "x-permissions": semTela });
    assert.equal(got.status, 403);
    assert.equal(got.body.error.reason, "screen_permission_required");
  }
});

test("T-F2a-17: módulo de liberação não contém ramo de organização inteira", async () => {
  const { readFileSync } = await import("node:fs");
  const text = readFileSync(new URL("../src/modules/release/release.service.ts", import.meta.url), "utf8");
  assert.equal(text.includes("organizationWide"), false);
});

test("release term prefers current Party phone and falls back to recipient snapshot", async () => {
  const { getMemoryReleaseRepositoryForTests } = await import("../src/modules/release/release.service.js");
  const repo = getMemoryReleaseRepositoryForTests();
  const gravar = async (row: Row, recipientPhone: string) => {
    const view = await repo.getActiveReleaseView(ORG_A, row.processId);
    await repo.setRecipient({ tenantId: ORG_A, releaseId: view!.release.id, recipientPhone });
  };
  await gravar(f.x1, "11988887777");
  assert.equal((await getTerm(f.x1)).body.data.recipient.phone, "11999990011", "com contato corrente, vale o do cadastro");
  await gravar(f.x2, "11988887777");
  assert.equal((await getTerm(f.x2)).body.data.recipient.phone, "11988887777", "sem contato no cadastro, vale o retrato da liberação");
  assert.equal((await getTerm(f.x2, ORG_A, "manager", SEM_PESSOAL)).body.data.recipient.phone, "********777", "o retrato segue a mesma máscara");
});
