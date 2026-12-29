import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { env } from "../src/config/env.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { createPersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { createPrismaFiscalManualDocumentService } from "../src/modules/fiscal/fiscal-manual-document.service.js";
import { createFiscalRouter } from "../src/modules/fiscal/fiscal.routes.js";
import { closeServer, createEphemeralRole, getBaseUrl } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
const keys = ["fiscal_documents:read", "fiscal_documents:issue", "screen:patios:processo:nfse"] as const;

test("A1–A5 -db: rota usa concessões persistidas, pátio atual e trilha única", { skip: url ? false : "backend-postgres" }, async (t) => {
  const db = createPrismaClient(url);
  const runtime = await createEphemeralRole(db, url!);
  const prismaGlobal = globalThis as { prisma?: typeof runtime.client };
  const previousPrisma = prismaGlobal.prisma;
  prismaGlobal.prisma = runtime.client;
  const tenantId = randomUUID();
  const userId = randomUUID();
  const roleId = randomUUID();
  const sessionId = randomUUID();
  const profileId = randomUUID();
  const firstYard = randomUUID();
  const secondYard = randomUUID();
  const processId = randomUUID();
  const otherYardProcessId = randomUUID();
  const email = `manual-${userId}@example.invalid`;
  const path = `/api/v1/impound-processes/${processId}/manual-fiscal-documents`;
  const body = {
    documentType: "CTE", documentNumber: "00042", issueDate: "2026-12-26",
    documentUrl: "https://notas.exemplo.gov.br/consulta", notes: "Observação de teste",
    justification: "Conferida com prestador", client_action_id: "manual-db-registro",
  };
  const app = express();
  app.use(express.json());
  const service = createPrismaFiscalManualDocumentService(runtime.client);
  app.use("/api/v1", attachAuthenticatedActor(), createFiscalRouter(
    undefined, undefined, createPersistentAuthorizationResolver(runtime.client), async () => service,
  ));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const [privileges] = await runtime.client.$queryRaw<Array<{ name: string; superuser: boolean; bypassrls: boolean }>>`
      SELECT current_user AS name, rolsuper AS superuser, rolbypassrls AS bypassrls
      FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(privileges, { name: runtime.roleName, superuser: false, bypassrls: false });
    await db.tenant.create({ data: {
      id: tenantId, name: "Organização fiscal de teste", slug: `manual-${tenantId}`, modules: ["patios"],
    } });
    await withTenantRls(db, tenantId, async (tx) => {
      await tx.user.create({ data: { id: userId, tenant_id: tenantId, name: "Emissor de teste", email, status: "active" } });
      await tx.authSession.create({ data: {
        id: sessionId, tenant_id: tenantId, user_id: userId,
        refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000),
      } });
      for (const yard of [firstYard, secondYard]) {
        await tx.yard.create({ data: { id: yard, tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio de teste", address: "Rua de teste" } });
      }
      await tx.$executeRaw`INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope)
        VALUES (${profileId}::uuid, ${tenantId}::uuid, 'Perfil fiscal', 'PUBLIC_AGREEMENT')`;
      for (const [id, yard] of [[processId, firstYard], [otherYardProcessId, secondYard]]) {
        await tx.$executeRaw`INSERT INTO impound_processes (id, tenant_id, profile_id, origin_authority, vehicle_unidentified,
          unidentified_reason, status, entered_at, yard_id, removal_document_number, custody_seq_head)
          VALUES (${id}::uuid, ${tenantId}::uuid, ${profileId}::uuid, 'Autoridade de teste', true,
          'Sem identificação', 'CLOSED', now(), ${yard}::uuid, ${id}, 0)`;
      }
      await tx.$executeRaw`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
        VALUES (${tenantId}::uuid, ${userId}::uuid, 'YARD', ${firstYard}::uuid, ${userId}::uuid, ${userId}::uuid)`;
      await tx.role.create({
        data: { id: roleId, tenant_id: tenantId, key: "finance", name: "Financeiro de teste", scope: "tenant" },
      });
      await tx.$executeRaw`INSERT INTO user_role_assignments (tenant_id, user_id, role_id)
        VALUES (${tenantId}::uuid, ${userId}::uuid, ${roleId}::uuid)`;
    });
    for (const key of keys) {
      await db.$executeRaw`INSERT INTO permissions (key, description) VALUES (${key}, 'Chave fiscal')
        ON CONFLICT (key) DO NOTHING`;
    }
    await db.$executeRaw`INSERT INTO role_permissions (role_id, permission_id)
      SELECT ${roleId}::uuid, id FROM permissions WHERE key IN (${keys[0]}, ${keys[1]})`;
    const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email, roles: ["finance"], session_id: sessionId });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    async function call(method: "POST" | "GET", target: string, payload?: unknown, origin = base) {
      const response = await fetch(origin + target, {
        method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
      return { status: response.status, body: await response.json() };
    }
    async function snapshot() {
      return withTenantRls(db, tenantId, async (tx) => ({
        documents: await tx.fiscalManualDocument.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
        trail: await tx.auditLog.findMany({ where: { tenant_id: tenantId, entity: "fiscal_manual_document" },
          select: { action: true, metadata: true }, orderBy: [{ action: "asc" }, { id: "asc" }] }),
      }));
    }

    assert.equal((await call("POST", path, body)).status, 403);
    assert.deepEqual(await call("GET", path), { status: 200, body: { data: [] } });
    assert.deepEqual(await snapshot(), { documents: [], trail: [] });
    await db.$executeRaw`INSERT INTO role_permissions (role_id, permission_id)
      SELECT ${roleId}::uuid, id FROM permissions WHERE key = ${keys[2]}`;
    const invalid = await call("POST", path, { ...body, justification: "" });
    assert.equal(invalid.status, 422);
    assert.deepEqual(await snapshot(), { documents: [], trail: [] });
    const created = await call("POST", path, body);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const replay = await call("POST", path, body);
    assert.equal(replay.status, 201);
    assert.deepEqual(replay.body.data, { ...created.body.data, replayed: true });
    const target = `${path}/${created.body.data.id}/void`;
    const before = await snapshot();
    assert.equal(before.documents.length, 1);
    assert.deepEqual(before.trail, [{ action: "fiscal.manual_document.registered",
      metadata: { status: "REGISTERED", documentType: "CTE", justification: body.justification } }]);
    for (const [input, reason] of [
      [{ ...body, justification: "Justificativa diferente" }, "idempotency_conflict"],
      [{ ...body, client_action_id: "manual-db-duplicado" }, "duplicate_document_number"],
    ] as const) {
      const refused = await call("POST", path, input);
      assert.equal(refused.status, 409);
      assert.equal(refused.body.error.reason, reason);
      assert.deepEqual(await snapshot(), before);
    }
    const voidBody = { reason: "Lançamento em duplicidade", client_action_id: "manual-db-anula" };
    await withTenantRls(db, tenantId, (tx) => tx.impoundProcess.updateMany({
      where: { id: processId, tenant_id: tenantId }, data: { yard_id: secondYard },
    }));
    const missingPath = `/api/v1/impound-processes/${randomUUID()}/manual-fiscal-documents`;
    const outside = await call("POST", target, voidBody);
    assert.equal(outside.status, 404);
    assert.deepEqual(outside, await call("POST", `${missingPath}/${created.body.data.id}/void`, voidBody));
    assert.deepEqual(await call("GET", path), await call("GET", missingPath));
    assert.deepEqual(await snapshot(), before);

    await withTenantRls(db, tenantId, (tx) => tx.impoundProcess.updateMany({
      where: { id: processId, tenant_id: tenantId }, data: { yard_id: firstYard },
    }));
    assert.equal((await call("POST", target, voidBody)).status, 200);
    const after = await snapshot();
    assert.equal(after.documents[0]?.status, "VOIDED");
    assert.deepEqual(after.trail, [...before.trail, { action: "fiscal.manual_document.voided",
      metadata: { status: "VOIDED", justification: voidBody.reason } }]);

    await t.test("G1: app completo libera lançar, listar e anular no próprio pátio", async () => {
      const previousPersistence = env.CORE_SAAS_PERSISTENCE;
      env.CORE_SAAS_PERSISTENCE = "prisma";
      try {
        const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }] = await Promise.all([
          import("../src/app.js"),
          import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
          import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        ]);
        const appServer = createApp(new PrismaCoreSaasService(
          new PrismaCoreSaasStore(runtime.client), runtime.client,
        )).listen(0, "127.0.0.1");
        try {
          const origin = await getBaseUrl(appServer);
          const registerBody = { ...body, documentNumber: "00043", client_action_id: "manual-app-registro" };
          const cancelBody = { ...voidBody, client_action_id: "manual-app-anula" };
          const registered = await call("POST", path, registerBody, origin);
          assert.equal(registered.status, 201, `POST manual no pátio A: ${JSON.stringify(registered.body)}`);
          const documentId = registered.body.data.id;
          const listed = await call("GET", path, undefined, origin);
          assert.equal(listed.status, 200, `GET manual no pátio A: ${JSON.stringify(listed.body)}`);
          assert.ok(listed.body.data.some((document: { id: string }) => document.id === documentId));

          const beforeRefusals = await snapshot();
          const otherProcess = `/api/v1/impound-processes/${otherYardProcessId}`;
          const otherPath = `${otherProcess}/manual-fiscal-documents`;
          const refusedNeighbor = await call("GET", `${otherProcess}/fiscal-documents`, undefined, origin);
          assert.deepEqual([refusedNeighbor.status, refusedNeighbor.body.error?.reason], [404, "process_not_found"]);
          for (const [label, method, targetPath, input, reason] of [
            ["GET", "GET", otherPath, undefined, "process_not_found"],
            ["POST", "POST", otherPath, { ...registerBody, documentNumber: "00044", client_action_id: "manual-app-patio-b" }, "process_not_found"],
            ["POST void", "POST", `${otherPath}/${documentId}/void`, cancelBody, "document_not_found"],
          ] as const) {
            const refused = await call(method, targetPath, input, origin);
            assert.deepEqual([refused.status, refused.body.error?.reason], [404, reason], `${label} manual no pátio B`);
            assert.deepEqual(refused, await call(method, targetPath.replace(otherPath, missingPath), input, origin));
            assert.deepEqual(await snapshot(), beforeRefusals);
          }

          const cancelled = await call("POST", `${path}/${documentId}/void`, cancelBody, origin);
          assert.equal(cancelled.status, 200, `POST void no pátio A: ${JSON.stringify(cancelled.body)}`);
          assert.equal(cancelled.body.data.status, "VOIDED");
          assert.equal((await snapshot()).documents.find((document) => document.id === documentId)?.status, "VOIDED");
        } finally {
          await closeServer(appServer);
        }
      } finally {
        env.CORE_SAAS_PERSISTENCE = previousPersistence;
      }
    });
  } finally {
    prismaGlobal.prisma = previousPrisma;
    try {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await withTenantRls(db, tenantId, async (tx) => {
        const where = { tenant_id: tenantId };
        await tx.auditLog.deleteMany({ where });
        await tx.fiscalManualDocument.deleteMany({ where });
        await tx.impoundProcess.deleteMany({ where });
        await tx.userAccessScope.deleteMany({ where });
        await tx.userRoleAssignment.deleteMany({ where });
        await tx.authSession.deleteMany({ where });
        await tx.$executeRaw`DELETE FROM role_permissions WHERE role_id IN
          (SELECT id FROM roles WHERE tenant_id = ${tenantId}::uuid AND id = ${roleId}::uuid)`;
        await tx.role.deleteMany({ where: { tenant_id: tenantId, id: roleId } });
        await tx.yard.deleteMany({ where });
        await tx.user.deleteMany({ where });
        await tx.$executeRaw`DELETE FROM jurisdiction_profiles WHERE tenant_id = ${tenantId}::uuid AND id = ${profileId}::uuid`;
      });
      await db.branch.deleteMany({ where: { tenant_id: tenantId } });
      await db.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      try { await runtime.drop(); } finally { await db.$disconnect(); }
    }
  }
});
