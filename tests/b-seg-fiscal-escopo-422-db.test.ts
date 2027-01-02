import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-SEG-FISCAL-ESCOPO-ANTES-DO-422 (F2) — prova no Postgres, por HTTP, sob papel efêmero NOSUPERUSER
// NOBYPASSRLS: o GET e o POST da NFS-e conferem o escopo do ator antes do 422 `yard_required`. O restrito, o
// gestor do grupo sem ORGANIZATION e quem é de outra organização recebem, no processo sem pátio e no processo
// de outro pátio, o mesmo corpo do processo desconhecido; o 422 fica só para quem tem a organização inteira.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";
import { PrismaClient } from "@prisma/client";

import { createPgAdapter, createPrismaClient } from "../src/database/pg-connection.js";
import { createPersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { PrismaFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document-prisma.repository.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { createFiscalRouter } from "../src/modules/fiscal/fiscal.routes.js";
import { PrismaFiscalOrgAuthorizer, PrismaFiscalYardAuthorizer } from "../src/modules/fiscal/fiscal.service.js";
import type { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import type { ProcessPartyRoleRepository } from "../src/modules/parties/process-party.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;

type Item = { process: string; charge: string };
type ActorName = "restrito" | "org" | "gestor" | "estranho";
type Response = { status: number; body: unknown };

if (!url) {
  test("B-SEG-FISCAL-ESCOPO-ANTES-DO-422 -db exige DATABASE_URL", { skip: "backend-postgres" });
} else {
  test("T-FE-DB-01 papel sem bypass: restrito, organização inteira, gestor e outra organização no processo sem pátio", () => runCase(async ({ call, snapshot, items }) => {
    const before = await snapshot();
    for (const method of ["GET", "POST"] as const) {
      const unknownA = await call("restrito", method, { process: randomUUID(), charge: items.semA.charge });
      assert.equal(unknownA.status, 404, `${method}: processo desconhecido`);
      assert.equal((unknownA.body as { error: { reason: string } }).error.reason, "process_not_found");

      // CA-01: o restrito não distingue o processo sem pátio do desconhecido.
      assert.deepEqual(await call("restrito", method, items.semA), unknownA, `${method}: restrito × sem pátio`);
      // CA-05: o gestor do grupo (marca vigente, sem ORGANIZATION) também não.
      assert.deepEqual(await call("gestor", method, items.semA), await call("gestor", method, { process: randomUUID(), charge: items.semA.charge }), `${method}: gestor × sem pátio`);
      // CA-05: quem é de outra organização não vê o processo sem pátio de A, nem o da própria organização sem ORGANIZATION.
      const unknownB = await call("estranho", method, { process: randomUUID(), charge: items.semA.charge });
      assert.deepEqual(await call("estranho", method, items.semA), unknownB, `${method}: outra organização × sem pátio de A`);
      assert.deepEqual(await call("estranho", method, items.semB), unknownB, `${method}: estranho × sem pátio de B`);
      // J1-2: a organização inteira de A nunca recebe o 422 da organização B.
      assert.deepEqual(await call("org", method, items.semB), await call("org", method, { process: randomUUID(), charge: items.semB.charge }), `${method}: org de A × sem pátio de B`);

      // CA-02: só a organização inteira recebe o 422.
      const whole = await call("org", method, items.semA);
      assert.equal(whole.status, 422, `${method}: organização inteira: ${JSON.stringify(whole.body)}`);
      assert.equal((whole.body as { error: { reason: string } }).error.reason, "yard_required");
    }
    // CA-05: o gestor segue alcançando o pátio do grupo (A2): passa do escopo e chega ao "sem documento".
    const viaGroup = await call("gestor", "GET", items.a2);
    assert.equal(viaGroup.status, 404);
    assert.equal((viaGroup.body as { error: { reason: string } }).error.reason, "document_not_found", JSON.stringify(viaGroup.body));
    const ownYard = await call("restrito", "GET", items.a1);
    assert.equal((ownYard.body as { error: { reason: string } }).error.reason, "document_not_found", "o restrito segue no próprio pátio");
    assert.deepEqual(await snapshot(), before, "nada foi gravado");
  }));

  test("T-FE-DB-02 papel sem bypass: restrito em processo de outro pátio recebe o 404 do processo desconhecido no GET e no POST", () => runCase(async ({ call, snapshot, items }) => {
    const before = await snapshot();
    for (const method of ["GET", "POST"] as const) {
      const unknown = await call("restrito", method, { process: randomUUID(), charge: items.a2.charge });
      const outside = await call("restrito", method, items.a2);
      assert.equal(outside.status, 404, `${method}: ${JSON.stringify(outside.body)}`);
      assert.deepEqual(outside, unknown, `${method}: pátio fora do escopo × desconhecido`);
      assert.equal((outside.body as { error: { reason: string } }).error.reason, "process_not_found", method);
    }
    assert.deepEqual(await snapshot(), before, "nada foi gravado");
  }));
}

type Context = {
  call: (who: ActorName, method: "GET" | "POST", item: Item) => Promise<Response>;
  snapshot: () => Promise<unknown>;
  items: { a1: Item; a2: Item; semA: Item; semB: Item };
};

async function runCase(body: (ctx: Context) => Promise<void>): Promise<void> {
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url!, (roleUrl) => new PrismaClient({ adapter: createPgAdapter(roleUrl) }));
  let server: Server | undefined;
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const group = randomUUID();
  const yardA1 = randomUUID();
  const yardA2 = randomUUID();
  const users: Record<ActorName, { id: string; tenantId: string }> = {
    restrito: { id: randomUUID(), tenantId: tenantA },
    org: { id: randomUUID(), tenantId: tenantA },
    gestor: { id: randomUUID(), tenantId: tenantA },
    estranho: { id: randomUUID(), tenantId: tenantB },
  };
  const items = {
    a1: { process: randomUUID(), charge: randomUUID() },
    a2: { process: randomUUID(), charge: randomUUID() },
    semA: { process: randomUUID(), charge: randomUUID() },
    semB: { process: randomUUID(), charge: randomUUID() },
  };
  let identity: string | undefined;
  try {
    const current = await role.client.$queryRawUnsafe<Array<{ current_user: string }>>("SELECT current_user");
    const flags = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName,
    );
    assert.equal(current[0]?.current_user, role.roleName);
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);

    await admin.$executeRawUnsafe("INSERT INTO economic_groups (id, name) VALUES ($1::uuid, 'Grupo fiscal sintético')", group);
    for (const [tenant, slug] of [[tenantA, "a"], [tenantB, "b"]] as const) {
      await admin.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, 'Organização fiscal sintética', $2)", tenant, `segfiscal-${slug}-${tenant.slice(0, 8)}`);
    }
    for (const [name, user] of Object.entries(users)) {
      await admin.$executeRawUnsafe(
        "INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, $3, $4, 'active')",
        user.id, user.tenantId, `Ator fiscal ${name}`, `segfiscal-${user.id}@example.invalid`,
      );
    }
    const roleIds = { [tenantA]: await provisionFiscalRole(admin, tenantA), [tenantB]: await provisionFiscalRole(admin, tenantB) };
    for (const user of Object.values(users)) {
      await admin.$executeRawUnsafe("INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)", user.tenantId, user.id, roleIds[user.tenantId]);
    }
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantA);
    for (const yard of [yardA1, yardA2]) {
      await admin.$executeRawUnsafe("INSERT INTO yards (id, tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Pátio sintético', 'Rua sintética, 1')", yard, tenantA, branchId);
    }
    // Escopos: restrito e gestor só no A1; org com a organização inteira de A; o estranho sem concessão em B.
    for (const user of [users.restrito, users.gestor]) {
      await admin.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)",
        tenantA, user.id, yardA1,
      );
    }
    await admin.$executeRawUnsafe(
      "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)",
      tenantA, users.org.id,
    );
    // Gestor do grupo com marca vigente: A é membro do grupo e a identidade do gestor tem a marca.
    await admin.$executeRawUnsafe(
      "INSERT INTO economic_group_members (tenant_id, group_id, valid_from, valid_to) VALUES ($1::uuid, $2::uuid, '2020-01-01'::date, '2030-01-01'::date)",
      tenantA, group,
    );
    identity = randomUUID();
    await admin.authIdentity.create({ data: { id: identity } });
    await admin.authIdentityLink.create({ data: { identity_id: identity, tenant_id: tenantA, user_id: users.gestor.id, attached_via: "backfill" } });
    await admin.economicGroupManager.create({ data: { tenant_id: tenantA, group_id: group, identity_id: identity } });

    const profiles = { [tenantA]: randomUUID(), [tenantB]: randomUUID() };
    for (const [tenant, profile] of Object.entries(profiles)) {
      await admin.$executeRawUnsafe("INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, 'Perfil sintético', 'PUBLIC_AGREEMENT')", profile, tenant);
    }
    for (const [tenant, item, yard] of [[tenantA, items.a1, yardA1], [tenantA, items.a2, yardA2], [tenantA, items.semA, null], [tenantB, items.semB, null]] as const) {
      await admin.$executeRawUnsafe(
        "INSERT INTO impound_processes (id, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, yard_id, removal_document_number, custody_seq_head) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem placa', 'RELEASED', now(), $4::uuid, 'RM-1', 0)",
        item.process, tenant, profiles[tenant], yard,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO process_charges (id, tenant_id, process_id, kind, description, quantity, unit_amount, total_amount, currency, settled_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'REMOVAL', 'Encargo', 1, 100, 100, 'BRL', now())",
        item.charge, tenant, item.process,
      );
    }

    const service = new FiscalDocumentService(
      new PrismaFiscalDocumentRepository(role.client),
      {} as FiscalService,
      {} as ProcessPartyRoleRepository,
      new PrismaFiscalYardAuthorizer(role.client),
      undefined,
      undefined,
      undefined,
      new PrismaFiscalOrgAuthorizer(role.client),
    );
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
      const user = users[request.header("x-test-actor") as ActorName];
      request.actor = {
        tenantId: user.tenantId, userId: user.id, email: `segfiscal-${user.id}@example.invalid`, authType: "jwt",
        roles: ["finance"], permissions: [...FISCAL_KEYS],
      };
      next();
    });
    app.use("/api/v1", createFiscalRouter(undefined, async () => service, createPersistentAuthorizationResolver(role.client)));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call: Context["call"] = async (who, method, item) => {
      const response = await fetch(`${base}/api/v1/impound-processes/${item.process}/charges/${item.charge}/nfse`, {
        method,
        headers: { "x-test-actor": who, ...(method === "POST" ? { "content-type": "application/json" } : {}) },
        ...(method === "POST" ? { body: JSON.stringify({ recipientRole: "OWNER", client_action_id: `segfiscal-${randomUUID()}` }) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
      return { status: response.status, body: JSON.parse(await response.text()) as unknown };
    };
    const snapshot = async () => admin.$queryRawUnsafe(
      `SELECT (SELECT count(*)::int FROM fiscal_documents WHERE tenant_id IN ($1::uuid, $2::uuid)) AS documents,
              (SELECT count(*)::int FROM fiscal_document_events WHERE tenant_id IN ($1::uuid, $2::uuid)) AS events,
              (SELECT count(*)::int FROM fiscal_document_actions WHERE tenant_id IN ($1::uuid, $2::uuid)) AS actions,
              (SELECT count(*)::int FROM process_charges WHERE tenant_id IN ($1::uuid, $2::uuid)) AS charges`,
      tenantA, tenantB,
    );
    await body({ call, snapshot, items });
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    for (const tenant of [tenantA, tenantB]) await cleanup(admin, tenant);
    if (identity) await admin.$executeRawUnsafe("DELETE FROM auth_identities WHERE id = $1::uuid", identity);
    await admin.$executeRawUnsafe("DELETE FROM economic_groups WHERE id = $1::uuid", group);
    await role.drop();
    await admin.$disconnect();
  }
}

const FISCAL_KEYS = ["fiscal_documents:read", "fiscal_documents:issue", "screen:patios:processo:nfse"] as const;

async function provisionFiscalRole(db: ReturnType<typeof createPrismaClient>, tenant: string): Promise<string> {
  for (const key of FISCAL_KEYS) {
    await db.$executeRawUnsafe("INSERT INTO permissions (key, description) VALUES ($1, 'Chave fiscal sintética') ON CONFLICT (key) DO NOTHING", key);
  }
  const roleId = randomUUID();
  await db.$executeRawUnsafe("INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, 'finance', 'Financeiro', 'tenant')", roleId, tenant);
  await db.$executeRawUnsafe(
    "INSERT INTO role_permissions (role_id, permission_id) SELECT $1::uuid, id FROM permissions WHERE key = ANY($2::text[]) ON CONFLICT (role_id, permission_id) DO NOTHING",
    roleId, [...FISCAL_KEYS],
  );
  return roleId;
}

async function cleanup(db: ReturnType<typeof createPrismaClient>, tenant: string): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    for (const table of ["audit_logs", "economic_group_managers", "auth_identity_links", "fiscal_document_events", "fiscal_document_actions", "fiscal_documents", "process_charges", "impound_processes", "user_access_scopes", "user_role_assignments", "economic_group_members", "yards", "branches", "jurisdiction_profiles", "users"]) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenant);
    }
    await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)", tenant);
    await tx.$executeRawUnsafe("DELETE FROM roles WHERE tenant_id = $1::uuid", tenant);
  });
  await db.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenant);
  await db.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenant);
}
