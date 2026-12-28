import { seedDbDailyPricing } from "./helpers/daily-pricing.js";
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-SEG-RECORTE-PATIO F10d — o perfil de jurisdição é cadastro da organização (PP-SEG-UNIDADE-PERFIL-VISIBILIDADE,
// "Preferência; todos leem"): quem tem a permissão lê, mesmo com um pátio ou uma autoridade só; criar e alterar exige
// ORGANIZATION. App, router e serviço default de produção, sobre papel NOSUPERUSER NOBYPASSRLS e duas organizações.
// Todo ator tem as TRÊS chaves da rota (jurisdiction:read/create/update): o 403 daqui é de alcance, não de RBAC, e por
// isso cada recusa confere também o motivo `org_scope_forbidden`.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-F10d-DB requires DATABASE_URL", { skip: "PostgreSQL test database required" });
} else {
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let base = "";
  const q = async <T>(sql: string, ...args: unknown[]) => (await admin.$queryRawUnsafe(sql, ...args)) as T[];

  type Fixture = {
    tenant: string;
    otherTenant: string;
    userYard: string;
    userBranch: string;
    userAuthority: string;
    userNone: string;
    userOrg: string;
    authority1: string;
    authority2: string;
    otherProfile: string;
  };
  let fixture: Fixture;

  async function seed(): Promise<Fixture> {
    const tag = randomUUID().slice(0, 8);
    const one = async (sql: string, ...args: unknown[]) => (await q<{ id: string }>(sql, ...args))[0]!.id;
    const tenant = await one("INSERT INTO tenants (name,slug) VALUES ($1,$1) RETURNING id::text", `f10d-${tag}`);
    const otherTenant = await one("INSERT INTO tenants (name,slug) VALUES ($1,$1) RETURNING id::text", `f10d-outra-${tag}`);
    const branch = await one("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,'Filial F10d',$2) RETURNING id::text", tenant, `B${tag}`);
    const yardA = await one("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio A','Rua A') RETURNING id::text", tenant, branch);
    const daily = await seedDbDailyPricing(admin, tenant);
    const otherDaily = await seedDbDailyPricing(admin, otherTenant);
    const profile = (tenantId: string, name: string) =>
      one("INSERT INTO jurisdiction_profiles (tenant_id,name,scope,daily_service_catalog_id) VALUES ($1::uuid,$2,'PUBLIC_AGREEMENT',$3::uuid) RETURNING id::text", tenantId, name, tenantId === tenant ? daily : otherDaily);
    const authority1 = await profile(tenant, "Autoridade 1");
    const authority2 = await profile(tenant, "Autoridade 2");
    const otherProfile = await profile(otherTenant, "Autoridade 2");
    const rbacRole = await one("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'tenant_admin','Admin F10d','TENANT') RETURNING id::text", tenant);
    for (const permission of ["jurisdiction:read", "jurisdiction:create", "jurisdiction:update"]) {
      await q("INSERT INTO permissions (key,description) VALUES ($1,$1) ON CONFLICT (key) DO NOTHING", permission);
      const permissionId = await one("SELECT id::text FROM permissions WHERE key=$1", permission);
      await q("INSERT INTO role_permissions (role_id,permission_id) VALUES ($1::uuid,$2::uuid)", rbacRole, permissionId);
    }
    async function user(name: string, grant?: { type: string; column?: "branch_id" | "yard_id" | "jurisdiction_profile_id"; id?: string }) {
      const id = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,$2,$3,'ACTIVE') RETURNING id::text", tenant, name, `f10d-${name}-${tag}@example.com`);
      await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenant, id, rbacRole);
      if (grant?.column) {
        await q(`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,${grant.column},created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$2::uuid,$2::uuid)`, tenant, id, grant.type, grant.id);
      } else if (grant) {
        await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$2::uuid,$2::uuid)", tenant, id, grant.type);
      }
      return id;
    }
    return {
      tenant,
      otherTenant,
      userYard: await user("patio", { type: "YARD", column: "yard_id", id: yardA }),
      userBranch: await user("filial", { type: "BRANCH", column: "branch_id", id: branch }),
      userAuthority: await user("autoridade", { type: "AUTHORITY", column: "jurisdiction_profile_id", id: authority1 }),
      userNone: await user("sem-concessao"),
      userOrg: await user("organizacao", { type: "ORGANIZATION" }),
      authority1,
      authority2,
      otherProfile,
    };
  }

  type Reply = { status: number; body: { data?: any; error?: { code?: string; reason?: string; message?: string }; [key: string]: unknown } };

  async function request(user: string, method: string, path: string, body?: unknown): Promise<Reply> {
    const response = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { "x-tenant-id": fixture.tenant, "x-user-id": user, "x-role": "tenant_admin", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Reply["body"] };
  }

  // Estado inteiro que uma escrita de perfil poderia tocar, nas DUAS organizações: linhas, auditoria e caixa de saída.
  async function state() {
    const tenants = [fixture.tenant, fixture.otherTenant];
    const [profiles, audits, outbox] = await Promise.all([
      q("SELECT to_jsonb(p) AS row FROM jurisdiction_profiles p WHERE tenant_id = ANY($1::uuid[]) ORDER BY id", tenants),
      q("SELECT to_jsonb(a) AS row FROM audit_logs a WHERE tenant_id = ANY($1::uuid[]) ORDER BY id", tenants),
      q("SELECT to_jsonb(o) AS row FROM impound_outbox_events o WHERE tenant_id = ANY($1::uuid[]) ORDER BY id", tenants),
    ]);
    return { profiles, audits, outbox };
  }

  const restricted = () => [
    ["pátio", fixture.userYard],
    ["filial", fixture.userBranch],
    ["autoridade", fixture.userAuthority],
  ] as const;

  function assertOrgScopeForbidden(reply: Reply, label: string) {
    assert.equal(reply.status, 403, `${label}: ${JSON.stringify(reply.body)}`);
    assert.equal(reply.body.error?.code, "FORBIDDEN", label);
    assert.equal(reply.body.error?.reason, "org_scope_forbidden", label);
  }

  const errorOf = (reply: Reply) => ({ code: reply.body.error?.code, reason: reply.body.error?.reason, message: reply.body.error?.message });

  test("T-F10d-WIRE-DB setup: app real, serviço default Prisma e papel sem bypass", async () => {
    role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url));
    const [posture] = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    fixture = await seed();
    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    const [{ createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test("T-F10d-WIRE-DB: o default de produção liga o leitor canônico — ORGANIZATION altera (200) e o ator de pátio não (403)", async () => {
    const org = await request(fixture.userOrg, "PATCH", `/jurisdiction-profiles/${fixture.authority1}`, { notes: "ligação" });
    assert.equal(org.status, 200, JSON.stringify(org.body));
    assertOrgScopeForbidden(await request(fixture.userYard, "PATCH", `/jurisdiction-profiles/${fixture.authority1}`, { notes: "x" }), "pátio");
  });

  test("T-F10d-DB/read-org-catalog: alcance de pátio ou filial lê os perfis legados aplicáveis a todos", async () => {
    const queries = ["", "?scope=PUBLIC_AGREEMENT", "?active=true", "?search=Autoridade%202", "?limit=1&offset=1", "?scope=PRIVATE_CONTRACT", "?active=false"];
    for (const [label, user] of restricted().slice(0, 2)) {
      const one = await request(user, "GET", `/jurisdiction-profiles/${fixture.authority2}`);
      assert.equal(one.status, 200, `${label}: ${JSON.stringify(one.body)}`);
      assert.equal(one.body.data.id, fixture.authority2);
      const list = await request(user, "GET", "/jurisdiction-profiles");
      assert.equal(list.status, 200, `${label}: ${JSON.stringify(list.body)}`);
      const text = JSON.stringify(list.body);
      assert.ok(text.includes(fixture.authority1) && text.includes(fixture.authority2), `${label}: lista sem os dois perfis: ${text}`);
      assert.equal(text.includes(fixture.otherProfile), false, `${label}: perfil de outra organização na lista`);
      for (const query of queries) {
        const restrictedList = await request(user, "GET", `/jurisdiction-profiles${query}`);
        const orgList = await request(fixture.userOrg, "GET", `/jurisdiction-profiles${query}`);
        assert.equal(restrictedList.status, 200, `${label} ${query}`);
        assert.equal(orgList.status, 200, `organização ${query}`);
        const restrictedItems = restrictedList.body.items as Record<string, unknown>[];
        const orgItems = orgList.body.items as Record<string, unknown>[];
        for (const item of restrictedItems) {
          assert.equal(Object.hasOwn(item, "dailyCoverageGaps"), false, `${label} ${query}`);
        }
        for (const item of orgItems) {
          assert.equal(Object.hasOwn(item, "dailyCoverageGaps"), true, `organização ${query}`);
        }
        const comparableOrgList = {
          ...orgList,
          body: {
            ...orgList.body,
            items: orgItems.map(({ dailyCoverageGaps: _gaps, ...item }) => item),
          },
        };
        assert.deepEqual(restrictedList, comparableOrgList, `${label} ${query}`);
      }
      assert.equal((await request(user, "GET", "/jurisdiction-defaults?scope=PUBLIC_AGREEMENT")).status, 200, `${label}: defaults`);
    }
    const semPatio = await request(fixture.userAuthority, "GET", `/jurisdiction-profiles/${fixture.authority2}`);
    assert.equal(semPatio.status, 404);
    const listaSemPatio = await request(fixture.userAuthority, "GET", "/jurisdiction-profiles");
    assert.equal(listaSemPatio.status, 200);
    assert.deepEqual(listaSemPatio.body.data?.items ?? (listaSemPatio.body as any).items, []);
  });

  test("T-F10d-DB/post-403: pátio, filial e autoridade, com a chave da rota, não criam perfil; nada é gravado", async () => {
    const before = await state();
    for (const [label, user] of restricted()) {
      const valid = await request(user, "POST", "/jurisdiction-profiles", { name: `Perfil do ${label}`, scope: "PUBLIC_AGREEMENT" });
      assertOrgScopeForbidden(valid, label);
      // O portão vem antes do parse: corpo inválido e nome repetido não mudam a resposta.
      for (const body of [{}, { name: "Autoridade 1", scope: "PUBLIC_AGREEMENT" }, { name: "x", scope: "invalido" }]) {
        const reply = await request(user, "POST", "/jurisdiction-profiles", body);
        assertOrgScopeForbidden(reply, `${label} ${JSON.stringify(body)}`);
        assert.deepEqual(errorOf(reply), errorOf(valid));
      }
    }
    assert.deepEqual(await state(), before);
  });

  test("T-F10d-DB/patch-403: ninguém sem ORGANIZATION altera, nem a autoridade o próprio perfil; recusa igual para id existente ou não", async () => {
    const before = await state();
    const ids = [fixture.authority1, fixture.authority2, fixture.otherProfile, randomUUID(), "nao-e-uuid"];
    for (const [label, user] of restricted()) {
      const replies: Reply[] = [];
      for (const id of ids) {
        for (const body of [{ daily_cap: "UNLIMITED", owner_notif_days: 1 }, { active: false }, { owner_notif_days: -1 }]) {
          const reply = await request(user, "PATCH", `/jurisdiction-profiles/${id}`, body);
          assertOrgScopeForbidden(reply, `${label} ${id} ${JSON.stringify(body)}`);
          replies.push(reply);
        }
      }
      for (const reply of replies) assert.deepEqual(errorOf(reply), errorOf(replies[0]!));
    }
    assert.deepEqual(await state(), before);
  });

  test("T-F10d-DB/no-grant: sem concessão nenhuma, a chave ainda lê (200) e não escreve (403)", async () => {
    const before = await state();
    assert.equal((await request(fixture.userNone, "GET", "/jurisdiction-profiles")).status, 200);
    assert.equal((await request(fixture.userNone, "GET", `/jurisdiction-profiles/${fixture.authority2}`)).status, 200);
    assertOrgScopeForbidden(await request(fixture.userNone, "POST", "/jurisdiction-profiles", { name: "Sem concessão", scope: "PUBLIC_AGREEMENT" }), "POST");
    assertOrgScopeForbidden(await request(fixture.userNone, "PATCH", `/jurisdiction-profiles/${fixture.authority1}`, { active: false }), "PATCH");
    assert.deepEqual(await state(), before);
  });

  test("T-F10d-DB/org-write: ORGANIZATION cria e altera, com a linha e a auditoria gravadas", async () => {
    const before = await state();
    const created = await request(fixture.userOrg, "POST", "/jurisdiction-profiles", { name: "Perfil da organização", scope: "PRIVATE_CONTRACT", appliesToAllYards: true });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.data.id as string;
    const updated = await request(fixture.userOrg, "PATCH", `/jurisdiction-profiles/${id}`, { owner_notif_days: 7 });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    const [row] = await q<{ owner_notif_days: number; tenant_id: string }>("SELECT owner_notif_days,tenant_id::text FROM jurisdiction_profiles WHERE id=$1::uuid", id);
    assert.deepEqual(row, { owner_notif_days: 7, tenant_id: fixture.tenant });
    // Controle positivo do SELECT antes/depois das recusas: a escrita aceita aparece na auditoria que ele lê.
    const audits = await q<{ action: string }>("SELECT action FROM audit_logs WHERE tenant_id=$1::uuid AND entity_id=$2 ORDER BY created_at", fixture.tenant, id);
    assert.deepEqual(audits.map((item) => item.action), ["jurisdiction_profile.created", "jurisdiction_profile.updated"]);
    assert.equal((await state()).profiles.length, before.profiles.length + 1);
  });

  test("T-F10d-DB/other-org: perfil de outra organização é 404 na leitura e na escrita, igual ao inexistente", async () => {
    const before = await state();
    for (const user of [fixture.userYard, fixture.userAuthority, fixture.userOrg]) {
      const other = await request(user, "GET", `/jurisdiction-profiles/${fixture.otherProfile}`);
      const unknown = await request(user, "GET", `/jurisdiction-profiles/${randomUUID()}`);
      assert.equal(other.status, 404, JSON.stringify(other.body));
      assert.equal(unknown.status, 404);
      assert.deepEqual(errorOf(other), errorOf(unknown));
    }
    const other = await request(fixture.userOrg, "PATCH", `/jurisdiction-profiles/${fixture.otherProfile}`, { active: false });
    const unknown = await request(fixture.userOrg, "PATCH", `/jurisdiction-profiles/${randomUUID()}`, { active: false });
    assert.equal(other.status, 404, JSON.stringify(other.body));
    assert.deepEqual(errorOf(other), errorOf(unknown));
    assert.deepEqual(await state(), before);
  });

  test("T-F10d-NO-READER-DB: sem leitor, leitura e escrita respondem 503; portal segue", async () => {
    const [{ JurisdictionService }, { RlsPrismaJurisdictionRepository }] = await Promise.all([
      import("../src/modules/jurisdiction/jurisdiction.service.js"),
      import("../src/modules/jurisdiction/jurisdiction-prisma.repository.js"),
    ]);
    const service = new JurisdictionService(new RlsPrismaJurisdictionRepository(role!.client));
    const actor = { tenantId: fixture.tenant, userId: fixture.userOrg, roles: ["tenant_admin"], permissions: [] } as never;
    const unavailable = (error: unknown) =>
      (error as { statusCode?: number }).statusCode === 503 && (error as { reason?: string }).reason === "scope_reader_unavailable";
    const before = await state();
    await assert.rejects(service.create(actor, { name: "Sem leitor", scope: "PUBLIC_AGREEMENT", appliesToAllYards: true }), unavailable);
    await assert.rejects(service.updateWithChanges(actor, fixture.authority1, { active: false }), unavailable);
    await assert.rejects(service.update(actor, fixture.authority1, { active: false }), unavailable);
    assert.deepEqual(await state(), before);
    await assert.rejects(service.get(actor, fixture.authority2), unavailable);
    await assert.rejects(service.list(actor, {}), unavailable);
    assert.equal((await service.getPortalProfile(fixture.tenant, fixture.authority1))?.ownerNotifDays !== undefined, true);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role?.drop();
    await admin.$disconnect();
  });
}
