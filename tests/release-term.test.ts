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
    const branch = withBranch ? await branchRepo.create({ tenantId, name: `Filial ${tag}`, code: `BR-${tag}`, kind: "FILIAL", status: "active", cnpj: "11222333000181", tradeName: null, stateRegistration: null, phone: `119999900${tag === "B" ? "02" : "01"}`, companyEmail: null, postalCode: null, street: `Rua ${tag}`, number: "10", complement: null, district: `Bairro ${tag}`, city: "Cidade", cityIbge: null, state: "SP", contactName: null, contactEmail: null, contactPhone: null, accountantName: null, accountantEmail: null, accountantPhone: null, logoAttachmentId: null } as never) : undefined;
    const yard = await yardRepo.createYard({ tenantId, branchId: branch?.id, name: `Pátio ${tag}`, address: tag === "B" ? "ADDRESS_B_ONLY" : tag === "P2" ? "ADDRESS_P2_ONLY" : `Rua ${tag}, 10`, timezone: "America/Sao_Paulo", street: `Rua ${tag}`, addressNumber: "10", addressNeighborhood: `Bairro ${tag}`, addressCity: "Cidade", addressState: "SP", phone: tag === "B" ? "11999990002" : tag === "P2" ? "11999990022" : "11999990001" });
    const plate = tag === "B" ? "BBB9001" : tag === "P2" ? "P2A9001" : `AAA${tag}001`;
    const process = await impoundRepo.createProcess({ tenantId, profileId, yardId: yard.id, vehicleUnidentified: false, vehiclePlate: plate, vehicleChassis: tag === "B" ? "CHASSIS_B_ONLY" : tag === "P2" ? "CHASSIS_P2_ONLY" : "CHASSIS_A_ONLY", ownerName: tag === "B" ? "OWNER_B_ONLY" : tag === "P2" ? "OWNER_P2_ONLY" : "OWNER_A_ONLY", originAuthority: `Autoridade ${tag}`, openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: null }, occurredAt: new Date("2026-01-02T02:00:00.000Z") } });
    await impoundRepo.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date("2026-01-02T02:30:00.000Z") } });
    await impoundRepo.applyTransition({ tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date("2026-01-02T03:00:00.000Z") } });
    await releaseRepo.startReleaseAtomic({ tenantId, processId: process.id, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [], occurredAt: new Date("2026-01-03T12:00:00.000Z"), chargeBasis: { expectedDailyCount: 0, enteredAt: process.enteredAt ?? null, frozenAt: null }, recipientName: tag === "B" ? "RECIPIENT_B_ONLY" : tag === "P2" ? "RECIPIENT_P2_ONLY" : "RECIPIENT_A_ONLY", recipientDocument: "12345678901" });
    if (withOwner) {
      await partyRoles.create({ tenantId, processId: process.id, partyId: randomUUID(), role: "OWNER", source: "test", snapshot: { displayName: process.ownerName!, documentType: "CPF", documentKey: "12345678901", documents: [], contacts: [], recordedAt: "2026-01-02T02:00:00.000Z" } });
    }
    return { tenantId, processId: process.id, yardId: yard.id, branchId: branch?.id ?? "", profileId };
  };
  const x1 = await makeRow(ORG_A, "A");
  const x2 = await makeRow(ORG_A, "P2");
  const b1 = await makeRow(ORG_B, "B");
  const empty = await makeRow(ORG_C, "C", false, false);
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
  assert.deepEqual(Object.keys(data), ["kind", "titleVariant", "issuer", "letterhead", "vehicle", "recipient", "yard", "amount", "personalDataMasked"]);
  assert.deepEqual(Object.keys(data.issuer), ["legalName", "document", "configured"]);
  assert.deepEqual(Object.keys(data.letterhead), ["source", "branchId", "hasLogo", "address", "phone", "email"]);
  assert.deepEqual(Object.keys(data.vehicle), ["enteredDate", "enteredTime", "origin", "removalDocumentNumber", "typeName", "plate", "brand", "model", "color", "chassis", "renavam", "ownerName", "ownerDocument"]);
  assert.deepEqual(Object.keys(data.recipient), ["name", "document", "documentKind", "phone"]);
  assert.deepEqual(Object.keys(data.yard), ["addressLine", "neighborhood", "cityState", "city"]);
  assert.deepEqual(Object.keys(data.amount), ["receivedTotal", "paidAt", "releasedAt"]);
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
  const got = await getTerm(f.x1, ORG_A, "finance");
  assert.equal(got.status, 403);
  assert.equal(got.body.error.reason, "permission_required");
});

test("T-F2a-05: emitente usa pessoa jurídica da organização, não CNPJ da filial", async () => {
  const a = await getTerm(f.x1);
  assert.equal(a.status, 200);
  assert.equal(a.body.data.issuer.legalName, "LEGAL_A_ONLY");
  assert.equal(a.body.data.issuer.document, "11222333000181");
  const c = await getTerm(f.empty);
  assert.equal(c.status, 200);
  assert.deepEqual(c.body.data.issuer, { legalName: "", document: "", configured: false });
});

test("T-F2a-06: pátio sem filial usa seus dados e devolve termo completo", async () => {
  const withBranch = await getTerm(f.x1);
  const withoutBranch = await getTerm(f.empty);
  assert.equal(withBranch.status, 200);
  assert.equal(withoutBranch.status, 200);
  assert.equal(withBranch.body.data.letterhead.source, "BRANCH");
  assert.equal(withoutBranch.body.data.letterhead.source, "YARD");
  assert.equal(withoutBranch.body.data.letterhead.hasLogo, false);
  assert.equal(withoutBranch.body.data.letterhead.branchId, null);
  assert.equal(withoutBranch.status, 200);
});

test("T-F2a-12: outro pátio da mesma organização não revela sentinelas", async () => {
  const { setMemoryReleaseTermAccessScopesForTests } = await import("../src/modules/release/release.service.js");
  const userId = f.users.get(`${ORG_A}:legacy_yard_operator`)!.id;
  setMemoryReleaseTermAccessScopesForTests({ listByUserForTenant: async (id) => id === userId ? [{ scope_type: "YARD", yard_id: f.x1.yardId }] : [{ scope_type: "ORGANIZATION" }] });
  try {
    const own = await getTerm(f.x1, ORG_A, "legacy_yard_operator");
    assert.equal(own.status, 200);
    const got = await getTerm(f.x2, ORG_A, "legacy_yard_operator");
    for (const sentinel of SENTINELS_P2) assert.equal(got.text.includes(sentinel), false, sentinel);
    assert.equal(got.status, 404);
  } finally {
    setMemoryReleaseTermAccessScopesForTests({ listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  }
});
