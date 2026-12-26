// B-SEG-RECORTE-PATIO F06 — documentos, impressões e ofícios recebidos do processo de custódia respeitam o pátio do ator.
// App real, composição de produção (defaults Prisma pelo singleton), papel NOSUPERUSER NOBYPASSRLS, pátios A e B na
// MESMA filial. Só dado fictício. Mutações: M06-D, M06-R e M-F06-WIRE (âncoras `segrecorte:F06` nos dois serviços).
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test, { after } from "node:test";

import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const connectionString = process.env.DATABASE_URL;
// Mesma trava das suítes M02-12: o drill da chave de impressão exige zero concessões dela no banco inteiro.
const PERMISSION_GRANT_TEST_LOCK = 21212;

if (!connectionString) {
  test("T-F06-DB requires DATABASE_URL", { skip: "PostgreSQL test database required" });
} else {
  const admin = createPrismaClient(connectionString);
  let permissionLock: pg.Client | undefined;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let base = "";
  let signToken: ((input: { user_id: string; tenant_id: string; email: string; roles: never }) => Promise<string>) | undefined;
  const q = async <T>(sql: string, ...args: unknown[]) => (await admin.$queryRawUnsafe(sql, ...args)) as T[];
  type Fixture = {
    tenant: string; otherTenant: string; userA: string; userOrg: string; userNone: string;
    a: string; b: string; other: string; documentA: string; documentB: string; receivedA: string; receivedB: string;
  };
  let fixture: Fixture;

  async function seed(): Promise<Fixture> {
    const tag = randomUUID().slice(0, 8);
    const one = async (sql: string, ...args: unknown[]) => (await q<{ id: string }>(sql, ...args))[0]!.id;
    const tenant = await one("INSERT INTO tenants (name,slug,modules) VALUES ($1,$1,ARRAY['patios']) RETURNING id::text", `f06-${tag}`);
    const otherTenant = await one("INSERT INTO tenants (name,slug) VALUES ($1,$1) RETURNING id::text", `f06-other-${tag}`);
    const branch = await one("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,'Filial F06',$2) RETURNING id::text", tenant, `B${tag}`);
    const yardA = await one("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio A','Rua A') RETURNING id::text", tenant, branch);
    const yardB = await one("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio B','Rua B') RETURNING id::text", tenant, branch);
    const yardOther = await one("INSERT INTO yards (tenant_id,name,address) VALUES ($1::uuid,'Pátio C','Rua C') RETURNING id::text", otherTenant);
    const profile = await one("INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Perfil F06','PUBLIC_AGREEMENT') RETURNING id::text", tenant);
    const profileOther = await one("INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Perfil F06','PUBLIC_AGREEMENT') RETURNING id::text", otherTenant);
    async function process(tenantId: string, profileId: string, yardId: string, suffix: string) {
      const party = await one("INSERT INTO parties (tenant_id,kind,display_name,document_type,identity_confidence) VALUES ($1::uuid,'PERSON','Pessoa F06','NONE','PROVISIONAL') RETURNING id::text", tenantId);
      const id = await one("INSERT INTO impound_processes (tenant_id,profile_id,yard_id,vehicle_plate,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'Autoridade F06',true,'Teste','ACTIVE_CUSTODY',now()) RETURNING id::text", tenantId, profileId, yardId, `F06${suffix}${tag}`);
      // Liberação concluída com pessoa vinculada nos dois pátios: sem o recorte, a emissão em B gravaria tudo.
      await q("INSERT INTO impound_releases (tenant_id,process_id,kind,status,recipient_name,recipient_relationship,recipient_party_id,released_at,settled_total,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'STANDARD','COMPLETED','PESSOA F06','OWNER',$3::uuid,now(),120.50,$1::uuid,$1::uuid)", tenantId, id, party);
      const document = await one("INSERT INTO impound_process_documents (tenant_id,process_id,document_id,document_type,title,payload,version,issued_at) VALUES ($1::uuid,$2::uuid,gen_random_uuid(),'RELEASE_RECEIPT','Termo F06','{\"recipientName\":\"PESSOA F06\"}'::jsonb,1,now()) RETURNING document_id::text AS id", tenantId, id);
      const received = await one("INSERT INTO impound_received_documents (tenant_id,process_id,received_on,description) VALUES ($1::uuid,$2::uuid,'2026-11-02','Ofício F06') RETURNING id::text", tenantId, id);
      return { id, document, received };
    }
    const a = await process(tenant, profile, yardA, "A");
    const b = await process(tenant, profile, yardB, "B");
    const other = await process(otherTenant, profileOther, yardOther, "C");
    const rbacRole = await one("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'tenant_admin','Admin F06','TENANT') RETURNING id::text", tenant);
    // Administrador sem alcance gravado vê a empresa inteira: quem é restrito sem linha gravada usa o gestor.
    const managerRole = await one("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'manager','Gestor F06','TENANT') RETURNING id::text", tenant);
    const permission = async (key: string) => (await ensurePermission(admin as never, key)).id;
    for (const key of ["impound:read", "impound:notify", "release:process"]) {
      for (const role of [rbacRole, managerRole]) await q("INSERT INTO role_permissions (role_id,permission_id) VALUES ($1::uuid,$2::uuid)", role, await permission(key));
    }
    const printPermission = await permission("screen:patios:termos:imprimir");
    async function user(name: string, roleId = rbacRole) {
      const id = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,$2,$3,'active') RETURNING id::text", tenant, name, `f06-${name}-${tag}@example.invalid`);
      await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenant, id, roleId);
      // A chave de impressão é só por concessão individual (nenhum papel a herda).
      await q("INSERT INTO user_permission_grants (tenant_id,user_id,permission_id,effect,expires_at,reason,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3::uuid,'allow',now() + interval '30 days','Concessão F06',$2::uuid,$2::uuid)", tenant, id, printPermission);
      return id;
    }
    const userA = await user("a");
    const userOrg = await user("org");
    const userNone = await user("none", managerRole);
    await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'YARD',$3::uuid,$2::uuid,$2::uuid)", tenant, userA, yardA);
    await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid)", tenant, userOrg);
    return { tenant, otherTenant, userA, userOrg, userNone, a: a.id, b: b.id, other: other.id, documentA: a.document, documentB: b.document, receivedA: a.received, receivedB: b.received };
  }

  // Token assinado, não cabeçalho de desenvolvimento: só pelo token o app resolve papel, chaves e concessão individual
  // DO BANCO e o portão de módulo lê a organização (`patios`). Pelo cabeçalho as chaves viriam do catálogo do papel,
  // que nunca inclui a de impressão: a rota de emissão responderia 403 antes de chegar ao recorte.
  async function request(user: string, method: string, path: string, body?: unknown) {
    const token = await signToken!({ user_id: user, tenant_id: fixture.tenant, email: "f06@example.invalid", roles: ["tenant_admin"] as never });
    const response = await fetch(`${base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
  }

  // Conteúdo das quatro tabelas que as rotas escrevem, nas duas organizações: recusa não muda nenhuma linha.
  async function snapshot(): Promise<Record<string, string>> {
    const result: Record<string, string> = {};
    for (const table of ["impound_process_documents", "process_document_prints", "party_data_access_logs", "impound_received_documents"]) {
      const [row] = await q<{ v: string }>(`SELECT count(*)::text || ':' || coalesce(md5(string_agg(t::text,'|' ORDER BY t::text)),'-') AS v FROM "${table}" t WHERE tenant_id = ANY($1::uuid[])`, [fixture.tenant, fixture.otherTenant]);
      result[table] = row!.v;
    }
    return result;
  }

  type Route = { readonly name: string; readonly method: string; readonly path: (processId: string, childId: string) => string; readonly body?: unknown };
  const documentRoutes: readonly Route[] = [
    { name: "lista", method: "GET", path: (id) => `/impound-processes/${id}/documents` },
    { name: "detalhe", method: "GET", path: (id, child) => `/impound-processes/${id}/documents/${child}` },
    { name: "versões", method: "GET", path: (id, child) => `/impound-processes/${id}/documents/${child}/versions` },
    { name: "criar", method: "POST", path: (id) => `/impound-processes/${id}/documents`, body: { documentType: "RELEASE_RECEIPT", title: "Termo F06" } },
    { name: "nova versão", method: "POST", path: (id, child) => `/impound-processes/${id}/documents/${child}/versions`, body: { reason: "Correção F06" } },
    { name: "emitir e imprimir", method: "POST", path: (id) => `/impound-processes/${id}/documents/RELEASE_RECEIPT/issue-and-print`, body: {} },
    { name: "etiqueta QR", method: "GET", path: (id) => `/impound-processes/${id}/qr-label` },
  ];
  const receivedRoutes: readonly Route[] = [
    { name: "lista", method: "GET", path: (id) => `/impound-processes/${id}/received-documents` },
    { name: "lista com anulados", method: "GET", path: (id) => `/impound-processes/${id}/received-documents?includeVoided=true` },
    { name: "criar", method: "POST", path: (id) => `/impound-processes/${id}/received-documents`, body: { receivedOn: "2026-11-03", description: "Ofício novo F06" } },
    { name: "anular", method: "POST", path: (id, child) => `/impound-processes/${id}/received-documents/${child}/void`, body: { reason: "Anulação F06" } },
  ];

  // Pátio B, outra organização, inexistente e ator sem concessão: o mesmo 404, byte a byte, e nenhuma linha escrita.
  async function assertDenied(routes: readonly Route[], childB: string, code: string): Promise<void> {
    for (const route of routes) {
      const before = await snapshot();
      const denied = [
        await request(fixture.userA, route.method, route.path(fixture.b, childB), route.body),
        await request(fixture.userA, route.method, route.path(fixture.other, childB), route.body),
        await request(fixture.userA, route.method, route.path(randomUUID(), childB), route.body),
      ];
      for (const item of denied) {
        assert.equal(item.status, 404, `${route.name}: ${JSON.stringify(item.body)}`);
        assert.deepEqual(item.body, { error: { code, reason: "process_not_found", message: "Custody process was not found." } }, route.name);
      }
      assert.deepEqual(await snapshot(), before, `${route.name}: recusa sem escrita, impressão nem registro de acesso`);
    }
  }

  async function assertNoGrant(routes: readonly Route[], childA: string): Promise<void> {
    for (const route of routes) {
      const before = await snapshot();
      const denied = await request(fixture.userNone, route.method, route.path(fixture.a, childA), route.body);
      assert.equal(denied.status, 404, `${route.name}: ${JSON.stringify(denied.body)}`);
      assert.equal(denied.body.error.reason, "process_not_found", `${route.name}: o 404 é do recorte, não falta de chave`);
      assert.deepEqual(await snapshot(), before, `${route.name}: sem concessão, nada muda`);
    }
  }

  test("T-F06-WIRE-DB setup: app real/default Prisma e papel sem bypass", async () => {
    permissionLock = new pg.Client({ connectionString });
    await permissionLock.connect();
    await permissionLock.query("SELECT pg_advisory_lock($1)", [PERMISSION_GRANT_TEST_LOCK]);
    role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url));
    const [posture] = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    fixture = await seed();
    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ||= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ||= "15m";
    const [{ createApp }, { signAccessToken }, { createCoreSaasService }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/auth/index.js"), import("../src/modules/core-saas/core-saas-runtime.js"),
    ]);
    signToken = signAccessToken as never;
    server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test("T-F06-WIRE-DB/default: os dois defaults devolvem A=200 com o leitor do mesmo cliente", async () => {
    const document = await request(fixture.userA, "GET", `/impound-processes/${fixture.a}/documents`);
    const received = await request(fixture.userA, "GET", `/impound-processes/${fixture.a}/received-documents`);
    assert.equal(document.status, 200, JSON.stringify(document.body));
    assert.equal(received.status, 200, JSON.stringify(received.body));
    assert.equal(document.body.items.length, 1);
    assert.equal(received.body.items.length, 1);
  });

  test("T-F06-DB/document-qr: B, outra organização e inexistente respondem o mesmo 404 sem escrita", async () => {
    await assertDenied(documentRoutes, fixture.documentB, "IMPOUND_NOT_FOUND");
    // O código emitido por quem alcança B não abre para o ator do pátio A: igual ao de um processo inexistente.
    const label = await request(fixture.userOrg, "GET", `/impound-processes/${fixture.b}/qr-label`);
    assert.equal(label.status, 200, JSON.stringify(label.body));
    const resolved = await request(fixture.userA, "GET", `/impound-qr/${encodeURIComponent(label.body.data.code)}`);
    assert.equal(resolved.status, 404, JSON.stringify(resolved.body));
    assert.equal(resolved.body.error.reason, "qr_process_not_found");
  });

  test("T-F06-DB/received: B, outra organização e inexistente respondem o mesmo 404 sem escrita", async () => {
    await assertDenied(receivedRoutes, fixture.receivedB, "IMPOUND_PROCESS_NOT_FOUND");
  });

  test("T-F06-DB/no-grant: ator sem concessão recebe 404 nas rotas do pátio A, sem escrita", async () => {
    await assertNoGrant(documentRoutes, fixture.documentA);
    await assertNoGrant(receivedRoutes, fixture.receivedA);
  });

  // Rota por rota: as mesmas chaves abrem A para o ator de A, e o ator ORGANIZATION usa em B exatamente as chamadas que
  // o ator de A teve recusadas. O 404 dos testes acima vem, então, do recorte, e não de permissão nem de dado ausente.
  test("T-F06-DB/own: o ator do pátio A usa as rotas de A; ORGANIZATION usa as mesmas rotas em B", async () => {
    const logs = async () => (await q<{ n: number }>("SELECT count(*)::int AS n FROM party_data_access_logs WHERE tenant_id=$1::uuid AND purpose='impound_document'", fixture.tenant))[0]!.n;
    assert.equal(await logs(), 0, "nenhuma recusa registrou acesso a dado pessoal");
    const cases = [[fixture.userA, fixture.a, fixture.documentA, fixture.receivedA], [fixture.userOrg, fixture.b, fixture.documentB, fixture.receivedB]] as const;
    for (const [user, processId, documentId, receivedId] of cases) {
      for (const [routes, child] of [[documentRoutes, documentId], [receivedRoutes, receivedId]] as const) {
        for (const route of routes) {
          const own = await request(user, route.method, route.path(processId, child), route.body);
          const expected = route.method === "GET" || route.name === "anular" ? 200 : 201;
          assert.equal(own.status, expected, `${route.name}: ${JSON.stringify(own.body)}`);
        }
      }
    }
    assert.equal(await logs(), 2, "cada emissão aceita (A e B) registrou um acesso");
  });

  test("T-F06-NO-READER-DB: serviços Prisma sem leitor respondem 503 sem escrita, mesmo para ORGANIZATION", async () => {
    const [{ ImpoundDocumentService }, { RlsPrismaImpoundDocumentRepository }, { ReceivedDocumentService }, { RlsPrismaReceivedDocumentRepository }] = await Promise.all([
      import("../src/modules/impound/impound.document.service.js"), import("../src/modules/impound/impound.document-prisma.repository.js"),
      import("../src/modules/impound/impound.received-document.service.js"), import("../src/modules/impound/impound.received-document-prisma.repository.js"),
    ]);
    const documents = new ImpoundDocumentService(new RlsPrismaImpoundDocumentRepository(role!.client));
    const received = new ReceivedDocumentService(new RlsPrismaReceivedDocumentRepository(role!.client));
    const actor = { tenantId: fixture.tenant, userId: fixture.userOrg, roles: ["tenant_admin"], permissions: ["impound:read", "impound:notify", "release:process"] } as never;
    const unavailable = (error: unknown) => (error as { statusCode?: number }).statusCode === 503 && (error as { reason?: string }).reason === "scope_reader_unavailable";
    const before = await snapshot();
    await assert.rejects(documents.listDocuments(actor, fixture.a), unavailable);
    await assert.rejects(documents.createDocument(actor, fixture.a, { documentType: "RELEASE_RECEIPT", title: "x" }), unavailable);
    await assert.rejects(documents.issueAndRegisterDocumentPrint(actor, fixture.a, "RELEASE_RECEIPT", {}), unavailable);
    await assert.rejects(received.list(actor, fixture.a, false), unavailable);
    await assert.rejects(received.create(actor, fixture.a, { receivedOn: "2026-11-03", description: "x" }), unavailable);
    await assert.rejects(received.voidDocument(actor, fixture.a, fixture.receivedA, { reason: "x" }), unavailable);
    assert.deepEqual(await snapshot(), before);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    try {
      if (fixture) await admin.userPermissionGrant.deleteMany({ where: { tenant_id: fixture.tenant } });
      await role?.drop();
    } finally {
      await permissionLock?.end(); // fechar a sessão solta a trava
      await admin.$disconnect();
    }
  });
}
