import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-F04b-DB requires DATABASE_URL", { skip: "PostgreSQL test database required" });
} else {
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let base = "";
  const q = async <T>(sql: string, ...args: unknown[]) => (await admin.$queryRawUnsafe(sql, ...args)) as T[];
  type Fixture = { tenant: string; userA: string; userOrg: string; userNone: string; userBranch: string; userAdmin: string; a: string; b: string; other: string; roleA: string; roleB: string; party: string };
  let fixture: Fixture;

  async function seed(): Promise<Fixture> {
    const tag = randomUUID().slice(0, 8);
    const [tenant] = await q<{ id: string }>("INSERT INTO tenants (name,slug) VALUES ($1,$1) RETURNING id::text", `f04b-${tag}`);
    const [otherTenant] = await q<{ id: string }>("INSERT INTO tenants (name,slug) VALUES ($1,$1) RETURNING id::text", `f04b-other-${tag}`);
    const [branch] = await q<{ id: string }>("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,'Filial F04b',$2) RETURNING id::text", tenant.id, `B${tag}`);
    const [yardA] = await q<{ id: string }>("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio A','Rua A') RETURNING id::text", tenant.id, branch.id);
    const [yardB] = await q<{ id: string }>("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio B','Rua B') RETURNING id::text", tenant.id, branch.id);
    const [profile] = await q<{ id: string }>("INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Perfil F04b','PUBLIC_AGREEMENT') RETURNING id::text", tenant.id);
    const [profileOther] = await q<{ id: string }>("INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Perfil F04b','PUBLIC_AGREEMENT') RETURNING id::text", otherTenant.id);
    const otherBranch = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, otherTenant.id);
    const [yardOther] = await q<{ id: string }>("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio C','Rua C') RETURNING id::text", otherTenant.id, otherBranch);
    async function process(tenantId: string, profileId: string, yardId: string, suffix: string) {
      const [row] = await q<{ id: string }>("INSERT INTO impound_processes (tenant_id,profile_id,yard_id,vehicle_plate,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'Autoridade F04b',true,'Teste','ACTIVE_CUSTODY',now()) RETURNING id::text", tenantId, profileId, yardId, `F04${suffix}${tag}`);
      return row.id;
    }
    const a = await process(tenant.id, profile.id, yardA.id, "A");
    const b = await process(tenant.id, profile.id, yardB.id, "B");
    const other = await process(otherTenant.id, profileOther.id, yardOther.id, "C");
    const [party] = await q<{ id: string }>("INSERT INTO parties (tenant_id,kind,display_name,document_type,identity_confidence) VALUES ($1::uuid,'PERSON','Pessoa F04b','NONE','PROVISIONAL') RETURNING id::text", tenant.id);
    async function processRole(processId: string, kind: string) {
      const [row] = await q<{ id: string }>("INSERT INTO process_party_roles (tenant_id,process_id,party_id,role,snapshot,source) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5::jsonb,'test') RETURNING id::text", tenant.id, processId, party.id, kind, JSON.stringify({ displayName: "Pessoa F04b", documentType: "NONE", documents: [], contacts: [] }));
      return row.id;
    }
    const roleA = await processRole(a, "DRIVER");
    const roleB = await processRole(b, "DRIVER");
    const [rbacRole] = await q<{ id: string }>("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'tenant_admin','Admin F04b','TENANT') RETURNING id::text", tenant.id);
    // Administrador sem alcance gravado vê a empresa inteira: quem é restrito sem linha gravada usa o gestor.
    const [managerRole] = await q<{ id: string }>("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'manager','Gestor F04b','TENANT') RETURNING id::text", tenant.id);
    for (const permission of ["impound:read", "impound:update", "release:process"]) {
      await q("INSERT INTO permissions (key,description) VALUES ($1,$1) ON CONFLICT (key) DO NOTHING", permission);
      const [p] = await q<{ id: string }>("SELECT id::text FROM permissions WHERE key=$1", permission);
      for (const role of [rbacRole, managerRole]) await q("INSERT INTO role_permissions (role_id,permission_id) VALUES ($1::uuid,$2::uuid)", role.id, p.id);
    }
    async function user(name: string, branchId?: string, roleId = rbacRole.id) {
      const [row] = await q<{ id: string }>("INSERT INTO users (tenant_id,branch_id,name,email,status) VALUES ($1::uuid,$2::uuid,$3,$4,'ACTIVE') RETURNING id::text", tenant.id, branchId ?? null, name, `f04b-${name}-${tag}`);
      await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenant.id, row.id, roleId);
      return row.id;
    }
    const userA = await user("a");
    const userOrg = await user("org");
    const userNone = await user("none", undefined, managerRole.id);
    const userAdmin = await user("admin");
    const userBranch = await user("branch", branch.id, managerRole.id);
    await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'YARD',$3::uuid,$2::uuid,$2::uuid)", tenant.id, userA, yardA.id);
    await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid)", tenant.id, userOrg);
    return { tenant: tenant.id, userA, userOrg, userNone, userBranch, userAdmin, a, b, other, roleA, roleB, party: party.id };
  }

  async function request(user: string, method: string, path: string, body?: unknown) {
    const response = await fetch(`${base}/api/v1${path}`, { method, headers: { "x-tenant-id": fixture.tenant, "x-user-id": user, "x-role": "tenant_admin", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  }

  test("T-F04b-WIRE-DB setup: app real/default Prisma e papel sem bypass", async () => {
    role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url));
    const [posture] = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    fixture = await seed();
    process.env.LOG_LEVEL = "silent";
    const [{ createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("../src/modules/core-saas/services/core-saas.service.js"), import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test("T-F04b-WIRE-DB/default: ambos os defaults devolvem A=200 com reader do mesmo client", async () => {
    const party = await request(fixture.userA, "GET", `/impound-processes/${fixture.a}/parties`);
    const document = await request(fixture.userA, "GET", `/impound-processes/${fixture.a}/exit-documents/prints`);
    assert.equal(party.status, 200, JSON.stringify(party.body));
    assert.equal(document.status, 200, JSON.stringify(document.body));
  });

  test("T-F04b-DB/list e parity: A=200, B/other/unknown=404, sem concessão=404, ORG e BRANCH derivados=200", async () => {
    const path = (id: string) => `/impound-processes/${id}/parties`;
    const own = await request(fixture.userA, "GET", path(fixture.a));
    assert.equal(own.status, 200, JSON.stringify(own.body));
    const denied = await Promise.all([fixture.b, fixture.other, randomUUID()].map((id) => request(fixture.userA, "GET", path(id))));
    denied.forEach((item) => assert.equal(item.status, 404, JSON.stringify(item.body)));
    assert.deepEqual(denied[0]!.body, denied[1]!.body);
    assert.deepEqual(denied[0]!.body, denied[2]!.body);
    assert.equal((await request(fixture.userNone, "GET", path(fixture.a))).status, 404);
    assert.equal((await request(fixture.userOrg, "GET", path(fixture.b))).status, 200);
    assert.equal((await request(fixture.userBranch, "GET", path(fixture.b))).status, 200);
    for (const user of [fixture.userA, fixture.userOrg, fixture.userBranch]) {
      for (const id of [fixture.a, fixture.b]) {
        const list = await request(user, "GET", path(id));
        const insights = await request(user, "GET", `${path(id)}/insights`);
        assert.equal(list.status, insights.status, `T-F04b-DB/parity ${user}/${id}`);
      }
    }
  });

  test("T-F04b-DB/admin sem alcance gravado: empresa inteira só na própria organização", async () => {
    const path = (id: string) => `/impound-processes/${id}/parties`;
    for (const id of [fixture.a, fixture.b]) assert.equal((await request(fixture.userAdmin, "GET", path(id))).status, 200);
    assert.equal((await request(fixture.userAdmin, "GET", path(fixture.other))).status, 404);
    // O administrador com o pátio A gravado continua sem ver o B.
    assert.equal((await request(fixture.userA, "GET", path(fixture.b))).status, 404);
  });

  test("T-F04b-DB/register e end: B responde 404 sem escrita", async () => {
    const before = await q<{ count: number }>("SELECT count(*)::int AS count FROM process_party_roles WHERE tenant_id=$1::uuid AND process_id=$2::uuid", fixture.tenant, fixture.b);
    const registered = await request(fixture.userA, "POST", `/impound-processes/${fixture.b}/parties`, { role: "OWNER", party_id: fixture.party });
    const ended = await request(fixture.userA, "POST", `/impound-processes/${fixture.b}/parties/${fixture.roleB}/end`, {});
    assert.equal(registered.status, 404, JSON.stringify(registered.body));
    assert.equal(ended.status, 404, JSON.stringify(ended.body));
    assert.deepEqual(registered.body, ended.body);
    const afterCount = await q<{ count: number }>("SELECT count(*)::int AS count FROM process_party_roles WHERE tenant_id=$1::uuid AND process_id=$2::uuid", fixture.tenant, fixture.b);
    assert.deepEqual(afterCount, before);
    const [row] = await q<{ ended_at: Date | null }>("SELECT ended_at FROM process_party_roles WHERE id=$1::uuid", fixture.roleB);
    assert.equal(row.ended_at, null);
    const ownRegister = await request(fixture.userA, "POST", `/impound-processes/${fixture.a}/parties`, { role: "OWNER", party_id: fixture.party });
    assert.equal(ownRegister.status, 201, JSON.stringify(ownRegister.body));
  });

  test("T-F04b-DB/document: issue, print e prints de B respondem 404 sem registro", async () => {
    const root = (id: string) => `/impound-processes/${id}/exit-documents`;
    const before = await q<{ count: number }>("SELECT count(*)::int AS count FROM process_document_prints WHERE tenant_id=$1::uuid AND process_id=$2::uuid", fixture.tenant, fixture.b);
    const calls = await Promise.all([
      request(fixture.userA, "GET", `${root(fixture.b)}/driver-term`),
      request(fixture.userA, "POST", `${root(fixture.b)}/driver-term/prints`, {}),
      request(fixture.userA, "GET", `${root(fixture.b)}/prints`),
    ]);
    calls.forEach((item) => assert.equal(item.status, 404, JSON.stringify(item.body)));
    assert.deepEqual(calls[0]!.body, calls[1]!.body);
    assert.deepEqual(calls[0]!.body, calls[2]!.body);
    const afterCount = await q<{ count: number }>("SELECT count(*)::int AS count FROM process_document_prints WHERE tenant_id=$1::uuid AND process_id=$2::uuid", fixture.tenant, fixture.b);
    assert.deepEqual(afterCount, before);
    assert.equal((await request(fixture.userA, "GET", `${root(fixture.a)}/prints`)).status, 200);
    const ownIssue = await request(fixture.userA, "GET", `${root(fixture.a)}/driver-term`);
    assert.equal(ownIssue.status, 200, JSON.stringify(ownIssue.body));
    const ownPrint = await request(fixture.userA, "POST", `${root(fixture.a)}/driver-term/prints`, {});
    assert.equal(ownPrint.status, 409, JSON.stringify(ownPrint.body));
    assert.equal(ownPrint.body.error.reason, "versioned_document_required");
    const ownEnd = await request(fixture.userA, "POST", `/impound-processes/${fixture.a}/parties/${fixture.roleA}/end`, {});
    assert.equal(ownEnd.status, 200, JSON.stringify(ownEnd.body));
  });

  test("T-F04b-NO-READER-DB: serviços Prisma sem reader respondem 503 sem consulta delegada nem escrita", async () => {
    const [{ ProcessPartyService }, { ProcessDocumentService }, { PartyService }, { RlsPrismaProcessPartyRoleRepository }, { RlsPrismaPartyRepository }, { RlsPrismaImpoundRepository }, { RlsPrismaProcessDocumentPrintRepository }, { RlsPrismaReleaseRepository }] = await Promise.all([
      import("../src/modules/parties/process-party.service.js"), import("../src/modules/parties/process-document.service.js"), import("../src/modules/parties/party.service.js"),
      import("../src/modules/parties/process-party-prisma.repository.js"), import("../src/modules/parties/party-prisma.repository.js"), import("../src/modules/impound/impound-prisma.repository.js"),
      import("../src/modules/parties/process-document-prisma.repository.js"), import("../src/modules/release/release-prisma.repository.js"),
    ]);
    const client = role!.client;
    const parties = new RlsPrismaPartyRepository(client);
    const roles = new RlsPrismaProcessPartyRoleRepository(client);
    const impound = new RlsPrismaImpoundRepository(client);
    const party = new ProcessPartyService(roles, new PartyService(parties), parties, impound);
    const document = new ProcessDocumentService(new RlsPrismaProcessDocumentPrintRepository(client), roles, parties, impound, new RlsPrismaReleaseRepository(client));
    const counts = async () => ({
      roles: (await q<{ count: number }>("SELECT count(*)::int AS count FROM process_party_roles WHERE tenant_id=$1::uuid", fixture.tenant))[0]!.count,
      ended: (await q<{ count: number }>("SELECT count(*)::int AS count FROM process_party_roles WHERE tenant_id=$1::uuid AND ended_at IS NOT NULL", fixture.tenant))[0]!.count,
      prints: (await q<{ count: number }>("SELECT count(*)::int AS count FROM process_document_prints WHERE tenant_id=$1::uuid", fixture.tenant))[0]!.count,
    });
    const before = await counts();
    const orgActor = { tenantId: fixture.tenant, userId: fixture.userOrg, roles: ["tenant_admin"], permissions: ["impound:read", "impound:update", "release:process", "parties:read_personal"] };
    const unavailable = (error: unknown) => (error as { statusCode?: number }).statusCode === 503 && (error as { code?: string }).code === "SCOPE_READER_UNAVAILABLE";
    for (const id of [fixture.a, fixture.b]) {
      await assert.rejects(party.list(orgActor, id), unavailable);
      await assert.rejects(party.insights(orgActor, id), unavailable);
      await assert.rejects(party.register(orgActor, id, { role: "OWNER", party_id: fixture.party }), unavailable);
      await assert.rejects(party.end(orgActor, id, id === fixture.a ? fixture.roleA : fixture.roleB), unavailable);
      await assert.rejects(document.issue(orgActor, id, "DRIVER_TERM", {}), unavailable);
      await assert.rejects(document.registerPrint(orgActor, id, "DRIVER_TERM", {}), unavailable);
      await assert.rejects(document.listPrints(orgActor, id, {}), unavailable);
    }
    assert.deepEqual(await counts(), before);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role?.drop();
    await admin.$disconnect();
  });
}
