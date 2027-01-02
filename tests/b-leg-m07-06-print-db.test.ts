import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";
import { PrismaClient } from "@prisma/client";

import { createPgAdapter, createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { createPersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { PrismaFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document-prisma.repository.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { createFiscalRouter } from "../src/modules/fiscal/fiscal.routes.js";
import { PrismaFiscalYardAuthorizer } from "../src/modules/fiscal/fiscal.service.js";
import type { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import type { ProcessPartyRoleRepository } from "../src/modules/parties/process-party.repository.js";
import type { NfseIssuerPort } from "../src/modules/fiscal/nfse-issuer.port.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
const GROUP = "00000000-0000-4000-8000-00000000000c";
const CONTROL_USER = "00000000-0000-4000-8000-00000000000b";

if (!url) {
  test("B-LEG-M07-06 -db exige DATABASE_URL", { skip: "backend-postgres" });
} else {
  test("T-GR-01 restrito a A sem marca não vê B", () => runGroupCase("none"));
  test("T-GR-02 gestor do grupo vigente vê B da organização", () => runGroupCase("active"));
  test("T-GR-03 marca revogada ou fora do dia retira alcance em B", async () => {
    await runGroupCase("revoked");
    await runGroupCase("future");
  });
  test("T-GR-04 marca de gestor não atravessa organização", () => runGroupCase("foreign"));
  test("T-01b serve PDF de CANCELLED do emissor original", () => runGroupCase("active", async ({ admin, tenantId, a, b, read, pdf, pdfCalls }) => {
    const original = (await admin.$queryRawUnsafe<Array<{ issuer_setting_id: string }>>("SELECT issuer_setting_id FROM fiscal_documents WHERE id=$1::uuid", a.document))[0]!.issuer_setting_id;
    await admin.$executeRawUnsafe("UPDATE fiscal_documents SET status='CANCELLED' WHERE id=$1::uuid", a.document);
    await admin.$executeRawUnsafe("UPDATE impound_processes SET yard_id=$1::uuid WHERE id=$2::uuid", b.yard, a.process);
    const result = await read(pdf(a));
    assert.equal(result.status, 200);
    assert.deepEqual(pdfCalls.at(-1), { tenantId, externalId: "external-1", issuerSettingId: original, yardId: a.yard });
  }));
  test("T-04 exige leitura fiscal e escopo do pátio atual", () => runGroupCase("none", async ({ admin, tenantId, userId, a, b, read, pdf, list }) => {
    assert.equal((await read(pdf(a))).status, 200, "finance tem read sem manage");
    assert.equal((await read(pdf(b))).status, 404, "pátio fora do escopo");
    await admin.$executeRawUnsafe(
      "INSERT INTO user_permission_grants (tenant_id,user_id,permission_id,effect,reason,created_by,updated_by) SELECT $1::uuid,$2::uuid,id,'deny','Recusa sintética',$2::uuid,$2::uuid FROM permissions WHERE key='fiscal_documents:read'",
      tenantId, userId,
    );
    for (const path of [pdf(a), list(a), `/fiscal/process-summaries?processIds=${a.process}`]) {
      const denied = await read(path);
      assert.equal(denied.status, 403);
      assert.equal((denied.body.error as { reason: string }).reason, "permission_required");
    }
  }));
  test("T-03 processo alheio desconhecido e id malformado têm o mesmo 404", () => runGroupCase("foreign", async ({ c, a, read, pdf }) => {
    const unknown = await read(pdf({ ...a, process: randomUUID() }));
    assert.deepEqual(await read(pdf(c)), unknown);
    assert.deepEqual(await read(pdf({ ...a, process: "not-a-uuid" })), unknown);
    assert.deepEqual(await read(pdf({ ...a, charge: "not-a-uuid" })), unknown);
  }));
  test("T-04b fora do pátio e pátio nulo respondem como processo desconhecido", () => runGroupCase("none", async ({ admin, b, a, read, pdf, list, pdfCalls }) => {
    const unknown = await read(pdf({ ...a, process: randomUUID() }));
    const beforeCalls = pdfCalls.length;
    assert.deepEqual(await read(pdf(b)), unknown);
    assert.deepEqual(await read(list(b)), unknown);
    await admin.$executeRawUnsafe("UPDATE impound_processes SET yard_id = NULL WHERE id = $1::uuid", b.process);
    assert.deepEqual(await read(pdf(b)), unknown);
    assert.deepEqual(await read(list(b)), unknown);
    assert.equal(pdfCalls.length, beforeCalls);
  }));
  test("T-05 mapeia o emissor fechado e a falha da porta", () => runGroupCase("none", async ({ a, read, pdf, setPdfMode }) => {
    setPdfMode("closed");
    const closed = await read(pdf(a));
    assert.equal(closed.status, 503);
    assert.equal((closed.body.error as { reason: string }).reason, "issuer_closed");
    setPdfMode("error");
    const unavailable = await read(pdf(a));
    assert.equal(unavailable.status, 503);
    assert.equal((unavailable.body.error as { reason: string }).reason, "issuer_unavailable");
  }));
  test("T-07 lista e resume uma página de cem processos", () => runGroupCase("none", async ({ a, b, read, list }) => {
    const rows = await read(list(a));
    assert.equal(rows.status, 200);
    assert.equal((rows.body as { data: Array<{ processId?: string }> }).data.length, 1);
    const one = await read(`/fiscal/process-summaries?processIds=${a.process}`);
    assert.equal(one.status, 200);
    const hundred = [a.process, ...Array.from({ length: 99 }, () => randomUUID())];
    assert.deepEqual(await read(`/fiscal/process-summaries?processIds=${hundred.join(",")}`), one);
    for (const ids of ["", "bad-id", Array.from({ length: 101 }, () => a.process).join(",")]) {
      const invalid = await read(`/fiscal/process-summaries?processIds=${ids}`);
      assert.equal(invalid.status, 400);
      assert.equal((invalid.body.error as { reason: string }).reason, "process_ids_invalid");
    }
    assert.equal((await read(list(b))).status, 404);
  }));
  test("T-07b transferência muda a visibilidade da lista e do resumo", () => runGroupCase("none", async ({ admin, tenantId, userId, a, b, read, pdf, list, pdfCalls }) => {
    await admin.$executeRawUnsafe("UPDATE impound_processes SET yard_id=$1::uuid WHERE id=$2::uuid", b.yard, a.process);
    const unknown = await read(pdf({ ...a, process: randomUUID() }));
    assert.deepEqual(await read(pdf(a)), unknown);
    assert.deepEqual(await read(list(a)), unknown);
    assert.deepEqual((await read(`/fiscal/process-summaries?processIds=${a.process}`)).body, { data: [] });
    await admin.$executeRawUnsafe("UPDATE user_access_scopes SET yard_id=$1::uuid WHERE tenant_id=$2::uuid AND user_id=$3::uuid", b.yard, tenantId, userId);
    assert.equal((await read(pdf(a))).status, 200);
    assert.equal((await read(list(a))).status, 200);
    assert.deepEqual((await read(`/fiscal/process-summaries?processIds=${a.process}`)).body, { data: [{ processId: a.process, documentTypes: ["NFSE"], canOpen: true }] });
    assert.equal(pdfCalls.at(-1)?.yardId, a.yard, "o emissor usa o pátio histórico da nota");
  }));
  test("T-08 GET repetido preserva o estado fiscal no sucesso e no erro", () => runGroupCase("none", async ({ admin, tenantId, a, read, pdf, list, setPdfMode }) => {
    const snapshot = async () => admin.$queryRawUnsafe<Array<Record<string, unknown>>>(
      "SELECT d.status, d.dispatch_state, d.external_id, d.issued_at, d.created_at, d.updated_at, c.total_amount, p.status AS process_status FROM fiscal_documents d JOIN process_charges c ON c.tenant_id=d.tenant_id AND c.id=d.charge_id JOIN impound_processes p ON p.tenant_id=d.tenant_id AND p.id=d.process_id WHERE d.tenant_id=$1::uuid ORDER BY d.id", tenantId,
    );
    const before = await snapshot();
    for (let i = 0; i < 3; i++) {
      assert.equal((await read(pdf(a))).status, 200);
      assert.equal((await read(list(a))).status, 200);
    }
    setPdfMode("closed");
    assert.equal((await read(pdf(a))).status, 503);
    assert.deepEqual(await snapshot(), before);
  }));
  test("T-09 RLS e rota respeitam a organização do ator", () => runGroupCase("foreign", async ({ role, tenantId, a, c, read, pdf }) => {
    const visible = await role.client.$queryRawUnsafe<Array<{ n: bigint }>>("SELECT count(*) AS n FROM fiscal_documents");
    assert.equal(Number(visible[0]?.n), 0, "sem GUC o papel restrito não vê documentos");
    const own = await withTenantRls(role.client, tenantId, (tx) => tx.$queryRawUnsafe<Array<{ id: string }>>("SELECT id FROM fiscal_documents"));
    assert.equal(own.length, 2);
    assert.ok(!own.some((row) => row.id === c.document));
    assert.equal((await read(pdf(a))).status, 200);
    const denied = await read(pdf(c));
    assert.equal(denied.status, 404);
  }));
  test("T-07c mede o predicado do lote na consulta executada", () => runGroupCase("foreign", async ({ a, b, c, tenantId, read, queries }) => {
    queries.length = 0;
    const response = await read(`/fiscal/process-summaries?processIds=${a.process},${b.process},${c.process}`);
    assert.equal(response.status, 200);
    assert.deepEqual((response.body as { data: Array<{ processId: string }> }).data.map((row) => row.processId).sort(), [a.process, b.process].sort());
    const documentQueries = queries.filter((event) => /FROM\s+fiscal_documents\s+d/i.test(event.query));
    assert.equal(documentQueries.length, 1, "uma consulta de dados para o lote");
    const sql = documentQueries[0]!.query.replace(/\s+/g, " ").trim();
    assert.match(sql, /JOIN impound_processes p ON p\.tenant_id = d\.tenant_id AND p\.id = d\.process_id/i);
    assert.match(sql, /WHERE d\.tenant_id = \$1::uuid AND d\.process_id IN/i);
    assert.ok(documentQueries[0]!.params.includes(tenantId), "tenant do ator ligado ao primeiro placeholder");
    for (const id of [a.process, b.process, c.process]) assert.ok(documentQueries[0]!.params.includes(id));
  }));

  type GroupCase = {
    admin: ReturnType<typeof createPrismaClient>;
    role: Awaited<ReturnType<typeof createEphemeralRole>>;
    tenantId: string;
    userId: string;
    a: Item;
    b: Item;
    c: Item;
    read: (path: string) => Promise<{ status: number; body: Record<string, unknown> }>;
    pdf: (item: Item) => string;
    list: (item: Item) => string;
    pdfCalls: Array<{ tenantId: string; externalId: string; issuerSettingId: string; yardId: string }>;
    queries: Array<{ query: string; params: string }>;
    setPdfMode: (mode: "ok" | "closed" | "error") => void;
  };

  async function runGroupCase(mode: "none" | "active" | "revoked" | "future" | "foreign", additional?: (ctx: GroupCase) => Promise<void>) {
    const admin = createPrismaClient(url);
    const role = await createEphemeralRole(admin, url, (roleUrl) => new PrismaClient({ adapter: createPgAdapter(roleUrl), log: [{ emit: "event", level: "query" }] }));
    const queries: GroupCase["queries"] = [];
    role.client.$on("query", (event) => queries.push({ query: event.query, params: event.params }));
    let server: Server | undefined;
    const tenantId = randomUUID();
    const userId = randomUUID();
    let identityId: string | undefined;
    const a = { yard: randomUUID(), process: randomUUID(), charge: randomUUID(), document: randomUUID() };
    const b = { yard: randomUUID(), process: randomUUID(), charge: randomUUID(), document: randomUUID() };
    const foreignTenant = mode === "foreign" ? randomUUID() : undefined;
    const c = { yard: randomUUID(), process: randomUUID(), charge: randomUUID(), document: randomUUID() };
    try {
      const identity = await role.client.$queryRawUnsafe<Array<{ current_user: string }>>("SELECT current_user");
      const flags = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName,
      );
      assert.equal(identity[0]?.current_user, role.roleName);
      assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
      identityId = await seed(admin, tenantId, userId, a, b, mode === "foreign" ? "active" : mode);
      if (foreignTenant) await seed(admin, foreignTenant, randomUUID(), c, { yard: randomUUID(), process: randomUUID(), charge: randomUUID(), document: randomUUID() }, "none", false);

      const pdfCalls: GroupCase["pdfCalls"] = [];
      let pdfMode: "ok" | "closed" | "error" = "ok";
      const issuer: NfseIssuerPort = {
        async issue() { return { kind: "accepted", externalId: "synthetic" }; },
        async lookup() { return { found: false }; },
        async fetchPdf(request) {
          pdfCalls.push(request);
          if (pdfMode === "closed") throw new (await import("../src/modules/fiscal/nfse-issuer.port.js")).NfseDispatchClosedError();
          if (pdfMode === "error") throw new Error("synthetic provider failure");
          return { bytes: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]) };
        },
      };

      const service = new FiscalDocumentService(
        new PrismaFiscalDocumentRepository(role.client),
        {} as FiscalService,
        {} as ProcessPartyRoleRepository,
        new PrismaFiscalYardAuthorizer(role.client),
        issuer,
      );
      const app = express();
      app.use((request, _response, next) => {
        request.actor = {
          tenantId, userId, email: `m0706-${userId}@example.invalid`, authType: "jwt",
          roles: ["finance"], permissions: ["fiscal_documents:read"],
        };
        next();
      });
      app.use("/api/v1", createFiscalRouter(undefined, async () => service, createPersistentAuthorizationResolver(role.client)));
      server = app.listen(0);
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const read = async (path: string) => {
        const response = await fetch(`${base}/api/v1${path}`);
        const raw = await response.text();
        let body: Record<string, unknown>;
        try { body = JSON.parse(raw) as Record<string, unknown>; }
        catch { body = { unregisteredRoute: response.status }; }
        return { status: response.status, body };
      };
      const pdf = (x: typeof a) => `/impound-processes/${x.process}/charges/${x.charge}/nfse/pdf`;
      const list = (x: typeof a) => `/impound-processes/${x.process}/fiscal-documents`;
      const unknown = await read(pdf({ ...a, process: randomUUID() }));
      const allowedPdf = await read(pdf(a));
      const allowed = await read(list(a));
      const deniedPdf = await read(pdf(b));
      const deniedList = await read(list(b));
      const summary = await read(`/fiscal/process-summaries?processIds=${a.process},${b.process}`);
      assert.equal(allowedPdf.status, 200, `PDF de A deve abrir: ${JSON.stringify(allowedPdf.body)}`);
      assert.equal(allowed.status, 200, `A deve abrir: ${JSON.stringify(allowed.body)}`);
      if (mode === "active" || mode === "foreign") {
        assert.equal(deniedPdf.status, 200, `gestor deve abrir B: ${JSON.stringify(deniedPdf.body)}`);
        assert.equal(deniedList.status, 200, `gestor deve listar B: ${JSON.stringify(deniedList.body)}`);
      } else {
        assert.equal(deniedPdf.status, 404);
        assert.deepEqual(deniedPdf.body, unknown.body);
        assert.equal(deniedList.status, 404);
        assert.deepEqual(deniedList.body, unknown.body);
      }
      assert.equal(summary.status, 200);
      assert.deepEqual(
        (summary.body as { data: Array<{ processId: string }> }).data.map((row) => row.processId).sort(),
        (mode === "active" || mode === "foreign" ? [a.process, b.process] : [a.process]).sort(),
      );
      if (foreignTenant) {
        const foreignPdf = await read(pdf(c));
        const foreignList = await read(list(c));
        const foreignSummary = await read(`/fiscal/process-summaries?processIds=${a.process},${b.process},${c.process}`);
        assert.deepEqual(foreignPdf, unknown);
        assert.deepEqual(foreignList, unknown);
        assert.deepEqual((foreignSummary.body as { data: Array<{ processId: string }> }).data.map((row) => row.processId).sort(), [a.process, b.process].sort());
      }
      await additional?.({ admin, role, tenantId, userId, a, b, c, read, pdf, list, pdfCalls, queries, setPdfMode: (next) => { pdfMode = next; } });
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
      if (foreignTenant) await cleanup(admin, foreignTenant, undefined, false);
      await cleanup(admin, tenantId, identityId);
      await role.drop();
      await admin.$disconnect();
    }
  }
}

type Item = { yard: string; process: string; charge: string; document: string };

async function provisionFiscalReaderRole(db: ReturnType<typeof createPrismaClient>, tenant: string): Promise<string> {
  await db.$executeRawUnsafe(
    "INSERT INTO permissions (key, description) VALUES ('fiscal_documents:read', 'Abrir e imprimir documento fiscal') ON CONFLICT (key) DO NOTHING",
  );
  const roleId = randomUUID();
  await db.$executeRawUnsafe(
    "INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, 'finance', 'Financeiro', 'tenant') ON CONFLICT (id) DO NOTHING",
    roleId, tenant,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO role_permissions (role_id, permission_id) SELECT $1::uuid, id FROM permissions WHERE key = 'fiscal_documents:read' ON CONFLICT (role_id, permission_id) DO NOTHING",
    roleId,
  );
  return roleId;
}

async function seed(db: ReturnType<typeof createPrismaClient>, tenant: string, user: string, a: Item, b: Item, mode: "none" | "active" | "revoked" | "future", createGroup = true): Promise<string | undefined> {
  const suffix = tenant.slice(0, 8);
  if (createGroup) await db.$executeRawUnsafe("INSERT INTO economic_groups (id, name) VALUES ($1::uuid, 'Grupo fiscal sintético')", GROUP);
  await db.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, 'Organização fiscal sintética', $2)", tenant, `m0706-${suffix}`);
  await db.$executeRawUnsafe(
    "INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, 'Leitor fiscal sintético', $3, 'active')",
    user, tenant, `m0706-${user}@example.invalid`,
  );
  if (createGroup) await db.$executeRawUnsafe(
    "INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, 'Controle de pátio sintético', $3, 'active')",
    CONTROL_USER, tenant, `m0706-${CONTROL_USER}@example.invalid`,
  );
  const financeRoleId = await provisionFiscalReaderRole(db, tenant);
  await db.$executeRawUnsafe(
    "INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)",
    tenant, user, financeRoleId,
  );
  if (createGroup) await db.$executeRawUnsafe(
    "INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)",
    tenant, CONTROL_USER, financeRoleId,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO economic_group_members (tenant_id, group_id, valid_from, valid_to) VALUES ($1::uuid,$2::uuid,$3::date,'2030-01-01')",
    tenant, GROUP, mode === "future" ? "2028-01-01" : "2020-01-01",
  );
  let identity: string | undefined;
  if (mode !== "none") {
    identity = randomUUID();
    await db.authIdentity.create({ data: { id: identity } });
    await db.authIdentityLink.create({ data: { identity_id: identity, tenant_id: tenant, user_id: user, attached_via: "backfill" } });
    const mark = await db.economicGroupManager.create({ data: { tenant_id: tenant, group_id: GROUP, identity_id: identity } });
    if (mode === "revoked") await db.economicGroupManager.update({ where: { id: mark.id }, data: { revoked_at: new Date("2026-01-01") } });
  }
  const profile = randomUUID();
  const classification = randomUUID();
  const taxRule = randomUUID();
  const issuer = randomUUID();
  await db.$executeRawUnsafe("INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid,$2::uuid,'Perfil sintético','PUBLIC_AGREEMENT')", profile, tenant);
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenant);
  for (const x of [a, b]) {
    await db.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$3::uuid,'Pátio sintético','Rua sintética, 1')", x.yard, tenant, branchId);
  }
  await db.$executeRawUnsafe(
    "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid,$2::uuid,'YARD',$3::uuid,$2::uuid,$2::uuid)",
    tenant, user, a.yard,
  );
  if (createGroup) await db.$executeRawUnsafe(
    "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid,$2::uuid,'YARD',$3::uuid,$2::uuid,$2::uuid)",
    tenant, CONTROL_USER, b.yard,
  );
  await db.$executeRawUnsafe("INSERT INTO fiscal_service_classifications (id,tenant_id,service_code,description,is_withheld,is_cte,status,approved_by,approved_at,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'06.04','Serviço sintético',false,false,'ACTIVE',$3::uuid,now(),$3::uuid,$3::uuid)", classification, tenant, user);
  await db.$executeRawUnsafe("INSERT INTO fiscal_tax_rules (id,tenant_id,yard_id,scope_type,tax_level,tax_code,rate_percent,regime,status,approved_by,approved_at,created_by) VALUES ($1::uuid,$2::uuid,$3::uuid,'YARD','MUNICIPAL','ISS',5,'1','ACTIVE',$4::uuid,now(),$4::uuid)", taxRule, tenant, a.yard, user);
  await db.$executeRawUnsafe("INSERT INTO tenant_fiscal_settings (id,tenant_id,scope_type,issuer_document,issuer_municipality_code,credential_secret_ref,status,approved_by,approved_at,created_by) VALUES ($1::uuid,$2::uuid,'TENANT','12345678000190','3550308','secret://synthetic','ACTIVE',$3::uuid,now(),$3::uuid)", issuer, tenant, user);
  for (const x of [a, b]) {
    await db.$executeRawUnsafe(
      "INSERT INTO impound_processes (id,tenant_id,profile_id,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at,yard_id,removal_document_number,custody_seq_head) VALUES ($1::uuid,$2::uuid,$3::uuid,'Autoridade',true,'Sem placa','RELEASED',now(),$4::uuid,'RM-1',0)",
      x.process, tenant, profile, x.yard,
    );
    await db.$executeRawUnsafe("INSERT INTO process_charges (id,tenant_id,process_id,kind,description,quantity,unit_amount,total_amount,currency,settled_at) VALUES ($1::uuid,$2::uuid,$3::uuid,'REMOVAL','Encargo',1,100,100,'BRL',now())", x.charge, tenant, x.process);
    await db.$executeRawUnsafe(
      "INSERT INTO fiscal_documents (id,tenant_id,process_id,charge_id,yard_id,status,total_amount,recipient_role,recipient_snapshot,classification_id,tax_rule_id,issuer_setting_id,service_snapshot,actor_id,client_action_id,payload_digest,dispatch_state,external_id,issued_at,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,'CONFIRMED',100,'OWNER','{}'::jsonb,$6::uuid,$7::uuid,$8::uuid,'{}'::jsonb,$9::uuid,$10,'digest','DONE','external-1',now(),$9::uuid,$9::uuid)",
      x.document, tenant, x.process, x.charge, x.yard, classification, taxRule, issuer, user, `action-${x.document}`,
    );
  }
  return identity;
}

async function cleanup(db: ReturnType<typeof createPrismaClient>, tenant: string, identity?: string, removeGroup = true): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    for (const table of ["audit_logs", "economic_group_managers", "auth_identity_links", "user_permission_grants", "fiscal_documents", "process_charges", "impound_processes", "user_access_scopes", "user_role_assignments", "economic_group_members", "fiscal_service_classifications", "fiscal_tax_rules", "tenant_fiscal_settings", "yards", "branches", "jurisdiction_profiles", "users"]) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenant);
    }
    await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)", tenant);
    await tx.$executeRawUnsafe("DELETE FROM roles WHERE tenant_id = $1::uuid", tenant);
  });
  await db.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenant);
  await db.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenant);
  if (identity) await db.$executeRawUnsafe("DELETE FROM auth_identities WHERE id = $1::uuid", identity);
  if (removeGroup) await db.$executeRawUnsafe("DELETE FROM economic_groups WHERE id = $1::uuid", GROUP);
}
