import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-SEG-RECORTE-PATIO F10c — unidade de autoridade é cadastro da organização: quem tem a permissão lê todas
// (`default_yard_id` é só preferência) e só o alcance ORGANIZATION cria e altera. App, rota, serviço default
// e papel de banco são os de produção; todo ator daqui TEM as três chaves da rota, então o 403 é do alcance.
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-F10c-DB requires DATABASE_URL", { skip: "PostgreSQL test database required" });
} else {
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let base = "";
  const q = async <T>(sql: string, ...args: unknown[]) => (await admin.$queryRawUnsafe(sql, ...args)) as T[];
  const insert = async (sql: string, ...args: unknown[]) => (await q<{ id: string }>(`${sql} RETURNING id::text`, ...args))[0]!.id;

  type Fixture = {
    tenant: string;
    otherTenant: string;
    yard: string;
    branch: string;
    authority: string;
    org: string;
    none: string;
    yardB: string;
    unitA: string;
    unitB: string;
    unitPlain: string;
    unitOther: string;
  };
  let fixture: Fixture;

  async function seed(): Promise<Fixture> {
    const tag = randomUUID().slice(0, 8);
    const tenant = await insert("INSERT INTO tenants (name,slug) VALUES ($1,$1)", `f10c-${tag}`);
    const otherTenant = await insert("INSERT INTO tenants (name,slug) VALUES ($1,$1)", `f10c-other-${tag}`);
    const branch = await insert("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,'Filial F10c',$2)", tenant, `B${tag}`);
    const yardA = await insert("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio A','Rua A')", tenant, branch);
    const branchB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant);
    const yardB = await insert("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio B','Rua B')", tenant, branchB);
    const profile = await insert("INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Perfil F10c','PUBLIC_AGREEMENT')", tenant);

    const rbacRole = await insert("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'tenant_admin','Admin F10c','TENANT')", tenant);
    // Mesmas chaves, sem ser o administrador: o administrador SEM acesso gravado vale como empresa inteira (T-24 do bloco).
    const plainRole = await insert("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'unidades_f10c','Unidades F10c','TENANT')", tenant);
    for (const permission of ["authority_units:read", "authority_units:create", "authority_units:update", "screen:registry.authorityUnits"]) {
      await q("INSERT INTO permissions (key,description) VALUES ($1,$1) ON CONFLICT (key) DO NOTHING", permission);
      for (const roleId of [rbacRole, plainRole]) await q("INSERT INTO role_permissions (role_id,permission_id) SELECT $1::uuid,id FROM permissions WHERE key=$2", roleId, permission);
    }
    async function user(name: string, scope?: { type: string; column?: string; id?: string }, roleId = rbacRole) {
      const id = await insert("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,$2,$3,'ACTIVE')", tenant, name, `f10c-${name}-${tag}`);
      await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenant, id, roleId);
      if (scope?.column) {
        await q(`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,${scope.column},created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$2::uuid,$2::uuid)`, tenant, id, scope.type, scope.id);
      } else if (scope) {
        await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$2::uuid,$2::uuid)", tenant, id, scope.type);
      }
      return id;
    }
    const unit = (tenantId: string, name: string, yardId: string | null) =>
      insert("INSERT INTO authority_units (tenant_id,kind,name,default_yard_id,is_active) VALUES ($1::uuid,'ORGAO',$2,$3::uuid,true)", tenantId, name, yardId);

    return {
      tenant,
      otherTenant,
      yardB,
      yard: await user("yard", { type: "YARD", column: "yard_id", id: yardA }),
      branch: await user("branch", { type: "BRANCH", column: "branch_id", id: branch }),
      authority: await user("authority", { type: "AUTHORITY", column: "jurisdiction_profile_id", id: profile }),
      org: await user("org", { type: "ORGANIZATION" }),
      none: await user("none", undefined, plainRole),
      unitA: await unit(tenant, "Unidade do pátio A", yardA),
      unitB: await unit(tenant, "Unidade do pátio B", yardB),
      unitPlain: await unit(tenant, "Unidade sem pátio", null),
      unitOther: await unit(otherTenant, "Unidade de outra organização", null),
    };
  }

  type Reply = { status: number; body: { data?: unknown; error?: { code?: string; reason?: string; message?: string } } };
  async function request(user: string, method: string, path: string, body?: unknown): Promise<Reply> {
    const response = await fetch(`${base}/api/v1/authority-units${path}`, {
      method,
      headers: { "x-tenant-id": fixture.tenant, "x-user-id": user, "x-role": "tenant_admin", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Reply["body"] };
  }

  // Estado que nenhuma escrita recusada pode mudar: as unidades das duas organizações, a auditoria e as outbox.
  async function snapshot() {
    const tenants = [fixture.tenant, fixture.otherTenant];
    const count = async (table: string) =>
      (await q<{ count: number }>(`SELECT count(*)::int AS count FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, tenants))[0]!.count;
    return {
      units: await q<Record<string, unknown>>("SELECT to_jsonb(u) AS row FROM authority_units u WHERE tenant_id = ANY($1::uuid[]) ORDER BY id", tenants),
      audit: await count("audit_logs"),
      impoundOutbox: await count("impound_outbox_events"),
      chargeOutbox: await count("patio_charge_outbox"),
      auctionOutbox: await count("auction_lot_dispatch_outboxes"),
      billingOutbox: await count("billing_outbox"),
    };
  }
  const auditActions = async (action: string, unitId: string) =>
    (await q<{ count: number }>("SELECT count(*)::int AS count FROM audit_logs WHERE tenant_id=$1::uuid AND action=$2 AND entity_id=$3", fixture.tenant, action, unitId))[0]!.count;
  const restricted = () => ({ yard: fixture.yard, branch: fixture.branch, authority: fixture.authority });
  const outcome = (reply: Reply) => ({ status: reply.status, reason: reply.body.error?.reason });

  test("T-F10c-WIRE-DB/setup: app e serviço default reais sob papel sem bypass de RLS", async () => {
    role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url));
    const [posture] = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
    );
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    fixture = await seed();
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

  test("T-F10c-DB/read-org-catalog: quem só tem o pátio A lê a unidade do pátio B e a lista inteira da organização", async () => {
    const expected = [fixture.unitA, fixture.unitB, fixture.unitPlain].sort();
    for (const [name, user] of Object.entries({ ...restricted(), org: fixture.org })) {
      const list = await request(user, "GET", "");
      assert.equal(list.status, 200, `${name}: ${JSON.stringify(list.body)}`);
      assert.deepEqual((list.body.data as Array<{ id: string }>).map((unit) => unit.id).sort(), expected, `lista de ${name}`);
      const detail = await request(user, "GET", `/${fixture.unitB}`);
      assert.equal(detail.status, 200, `${name}: ${JSON.stringify(detail.body)}`);
      assert.equal((detail.body.data as { defaultYardId: string }).defaultYardId, fixture.yardB);
    }
  });

  test("T-F10c-DB/post-403: pátio, filial e autoridade com a chave não criam unidade nem deixam rastro", async () => {
    const before = await snapshot();
    for (const [name, user] of Object.entries(restricted())) {
      const created = await request(user, "POST", "", { kind: "ORGAO", name: "Criação indevida" });
      assert.deepEqual(outcome(created), { status: 403, reason: "org_scope_forbidden" }, `POST de ${name}: ${JSON.stringify(created.body)}`);
      // O portão vem antes do parse: corpo inválido não muda a recusa.
      const invalid = await request(user, "POST", "", {});
      assert.deepEqual(invalid, created, `POST inválido de ${name}`);
    }
    assert.deepEqual(await snapshot(), before);
  });

  test("T-F10c-DB/patch-403: pátio, filial e autoridade não alteram; a recusa é igual para id existente, alheio ou inexistente", async () => {
    const before = await snapshot();
    for (const [name, user] of Object.entries(restricted())) {
      const own = await request(user, "PATCH", `/${fixture.unitA}`, { name: "Alteração indevida" });
      assert.deepEqual(outcome(own), { status: 403, reason: "org_scope_forbidden" }, `PATCH de ${name}: ${JSON.stringify(own.body)}`);
      for (const id of [fixture.unitB, fixture.unitOther, randomUUID()]) {
        assert.deepEqual(await request(user, "PATCH", `/${id}`, { is_active: false }), own, `PATCH de ${name} em ${id}`);
      }
      assert.deepEqual(await request(user, "PATCH", `/${fixture.unitA}`, { kind: "INVALIDO" }), own, `PATCH inválido de ${name}`);
    }
    assert.deepEqual(await snapshot(), before);
  });

  test("T-F10c-DB/no-grant: sem concessão de alcance lê 200 e escreve 403 sem efeito", async () => {
    const before = await snapshot();
    const list = await request(fixture.none, "GET", "");
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.equal((list.body.data as unknown[]).length, 3);
    assert.equal((await request(fixture.none, "GET", `/${fixture.unitB}`)).status, 200);
    assert.deepEqual(outcome(await request(fixture.none, "POST", "", { kind: "ORGAO", name: "Sem concessão" })), { status: 403, reason: "org_scope_forbidden" });
    assert.deepEqual(outcome(await request(fixture.none, "PATCH", `/${fixture.unitA}`, { name: "Sem concessão" })), { status: 403, reason: "org_scope_forbidden" });
    assert.deepEqual(await snapshot(), before);
  });

  test("T-F10c-DB/other-org-404: organização inteira segue sem ver nem alterar unidade de outra organização", async () => {
    const before = await snapshot();
    const missing = randomUUID();
    for (const method of ["GET", "PATCH"]) {
      const body = method === "PATCH" ? { name: "Invasão" } : undefined;
      const foreign = await request(fixture.org, method, `/${fixture.unitOther}`, body);
      assert.equal(foreign.status, 404, JSON.stringify(foreign.body));
      assert.deepEqual(foreign, await request(fixture.org, method, `/${missing}`, body), `${method}: alheio igual a inexistente`);
    }
    assert.equal((await request(fixture.yard, "GET", `/${fixture.unitOther}`)).status, 404);
    assert.deepEqual(await snapshot(), before);
  });

  test("T-F10c-WIRE-DB/no-reader: sem leitor a escrita responde 503 sem efeito e a leitura segue aberta", async () => {
    const [{ default: express }, { attachAuthenticatedActor }, { createAuthorityUnitRouter }, { AuthorityUnitService }, { PrismaAuthorityUnitRepository }] = await Promise.all([
      import("express"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/authority/authority-unit.routes.js"),
      import("../src/modules/authority/authority-unit.service.js"),
      import("../src/modules/authority/authority-unit.repository.js"),
    ]);
    const service = new AuthorityUnitService(new PrismaAuthorityUnitRepository(role!.client));
    const app = express();
    app.use(express.json());
    app.use("/api/v1", attachAuthenticatedActor(), createAuthorityUnitRouter(async () => service));
    const bare = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => bare.once("listening", resolve));
    const realBase = base;
    base = `http://127.0.0.1:${(bare.address() as AddressInfo).port}`;
    try {
      const before = await snapshot();
      for (const user of [fixture.org, fixture.yard]) {
        assert.deepEqual(outcome(await request(user, "POST", "", { kind: "ORGAO", name: "Sem leitor" })), { status: 503, reason: "scope_reader_unavailable" });
        assert.deepEqual(outcome(await request(user, "PATCH", `/${fixture.unitA}`, { name: "Sem leitor" })), { status: 503, reason: "scope_reader_unavailable" });
        assert.equal((await request(user, "GET", "")).status, 200);
        assert.equal((await request(user, "GET", `/${fixture.unitB}`)).status, 200);
      }
      assert.deepEqual(await snapshot(), before);
    } finally {
      base = realBase;
      await new Promise<void>((resolve) => bare.close(() => resolve()));
    }
  });

  test("T-F10c-WIRE-DB/default: o serviço default de produção lê o alcance do banco e a organização inteira cria", async () => {
    const created = await request(fixture.org, "POST", "", { kind: "ORGAO", name: "Unidade criada pelo default", default_yard_id: fixture.yardB });
    assert.equal(created.status, 201, JSON.stringify(created.body));
  });

  test("T-F10c-DB/org-write: organização inteira cria, altera e desativa, com auditoria gravada", async () => {
    const created = await request(fixture.org, "POST", "", { kind: "ORGAO", name: "Órgão novo", default_yard_id: fixture.yardB });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = (created.body.data as { id: string }).id;
    const updated = await request(fixture.org, "PATCH", `/${id}`, { name: "Órgão renomeado", is_active: false });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    const [row] = await q<{ name: string; is_active: boolean; default_yard_id: string }>("SELECT name,is_active,default_yard_id::text FROM authority_units WHERE id=$1::uuid", id);
    assert.deepEqual(row, { name: "Órgão renomeado", is_active: false, default_yard_id: fixture.yardB });
    // Prova também que a contagem de auditoria dos casos recusados mede a tabela certa.
    assert.equal(await auditActions("authority_unit.created", id), 1);
    assert.equal(await auditActions("authority_unit.updated", id), 1);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role?.drop();
    await admin.$disconnect();
  });
}
