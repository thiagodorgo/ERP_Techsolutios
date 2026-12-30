import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const databaseUrl = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
const modules = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders", "patios"];

if (!databaseUrl) {
  test("T-6-1-db requer PostgreSQL migrado", { skip: "Defina DATABASE_URL." });
} else {
  const admin = createPrismaClient(databaseUrl);
  let role: EphemeralRole;
  let server: Server;
  let url: string;
  let first: Record<string, string>;
  let second: Record<string, string>;
  let reader: Record<string, string>;
  let otherYard: Record<string, string>;
  let otherOrg: Record<string, string>;
  let tenantId: string;
  let yardId: string;
  let profileId: string;
  const tag = randomUUID();

  before(async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    role = await createEphemeralRole(admin, databaseUrl);
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/index.js"),
    ]);
    const tenantA = await admin.tenant.create({ data: { name: "Recepção A", slug: `fp6-a-${tag}`, modules } });
    const tenantB = await admin.tenant.create({ data: { name: "Recepção B", slug: `fp6-b-${tag}`, modules } });
    tenantId = tenantA.id;
    const yardA = await createYard(tenantA.id);
    const yardB = await createYard(tenantA.id);
    const yardC = await createYard(tenantB.id);
    yardId = yardA.id;
    const [profile] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
      VALUES (${tenantId}::uuid, 'Perfil sintético', 'PUBLIC_AGREEMENT') RETURNING id
    `;
    profileId = profile!.id;

    async function operator(org: string, yard: string, name: string, canConfirm = true) {
      const key = canConfirm ? "legacy_yard_operator" : "support";
      const profile = await admin.role.upsert({
        where: { key_tenant_id: { key, tenant_id: org } },
        create: { tenant_id: org, key, name: key, scope: "tenant" },
        update: {},
      });
      for (const permissionKey of canConfirm ? ["impound:read", "impound:transition", "impound:receive"] : ["impound:read"]) {
        const permission = await admin.permission.upsert({ where: { key: permissionKey }, create: { key: permissionKey, description: permissionKey }, update: {} });
        await admin.rolePermission.upsert({
          where: { role_id_permission_id: { role_id: profile.id, permission_id: permission.id } },
          create: { role_id: profile.id, permission_id: permission.id },
          update: {},
        });
      }
      const email = `${randomUUID()}@reception.example.test`;
      const user = await admin.user.create({ data: { tenant_id: org, name, email, status: "active" } });
      await admin.userRoleAssignment.create({ data: { tenant_id: org, user_id: user.id, role_id: profile.id } });
      await admin.userAccessScope.create({ data: {
        tenant_id: org, user_id: user.id, scope_type: "YARD", yard_id: yard, created_by: user.id, updated_by: user.id,
      } });
      const token = await signAccessToken({ user_id: user.id, tenant_id: org, email, roles: [key] });
      return { authorization: `Bearer ${token}` };
    }

    first = await operator(tenantId, yardId, "Operador Um");
    second = await operator(tenantId, yardId, "Operador Dois");
    reader = await operator(tenantId, yardId, "Somente Leitura", false);
    otherYard = await operator(tenantId, yardB.id, "Outro Pátio");
    otherOrg = await operator(tenantB.id, yardC.id, "Outra Organização");
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client))
      .listen(0, "127.0.0.1");
    url = await getBaseUrl(server);
  });

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await admin.$disconnect();
  });

  async function createYard(org: string) {
    return admin.yard.create({ data: { tenant_id: org, branch_id: await insertFilialSql(admin, org), name: "Pátio sintético", address: "Endereço de teste" } });
  }

  async function processIn(status: "RECEPTION" | "ACTIVE_CUSTODY" = "RECEPTION") {
    const [row] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${tenantId}::uuid, ${profileId}::uuid, ${yardId}::uuid, ${`DOC${randomUUID().slice(0, 4).toUpperCase()}`},
        'Órgão de teste', ${status}, now())
      RETURNING id
    `;
    return row!.id;
  }

  const path = (id: string) => `/api/v1/impound-processes/${id}/reception-documents`;
  const read = (id: string, headers = first) => requestJson(url, path(id), { headers });
  const confirm = (id: string, headers = first, body: Record<string, unknown> = { paper: ["trv"], version: 0 }) =>
    requestJson(url, `${path(id)}/confirm`, { method: "POST", headers, body });

  test("T-6-1-db grava guia em papel com CRLV faltante e repete sem alterar a conferência", async () => {
    const id = await processIn();
    const saved = await confirm(id);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const data = saved.body.data as { items: unknown; paper: unknown; missing: unknown; missingCount: number; checkedBy: string; checkedAt: string; version: number };
    assert.deepEqual(data.items, [{ type: "crlv", present: false }, { type: "trv", present: true }]);
    assert.deepEqual(data.paper, ["trv"]);
    assert.deepEqual(data.missing, ["crlv"]);
    assert.equal(data.missingCount, 1);
    assert.equal(data.checkedBy, "Operador Um");
    assert.equal(new Date(data.checkedAt).toISOString(), data.checkedAt);
    assert.equal(data.version, 1);
    assert.deepEqual(await read(id), saved);
    assert.deepEqual(await confirm(id), saved);
    const audit = await admin.auditLog.findMany({
      where: { tenant_id: tenantId, entity_id: id, action: "impound.reception_documents_confirmed" },
      select: { metadata: true },
    });
    assert.deepEqual(audit, [{ metadata: {
      version: 1, checkedAt: data.checkedAt, crlvPresent: false, trvPresent: true, paper: ["trv"],
    } }]);
    const [state] = await admin.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
    `;
    assert.equal(state!.status, "RECEPTION");
  });

  test("T-6-1-db mostra presença de anexo vivo sem retornar dados do arquivo", async () => {
    const id = await processIn();
    await admin.$executeRaw`
      INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, file_name, metadata, deleted_at)
      VALUES
        (${tenantId}::uuid, 'custody_document', ${id}::uuid, 'local://teste', 'arquivo privado', '{"documentType":"trv"}', NULL),
        (${tenantId}::uuid, 'custody_document', ${id}::uuid, 'local://teste', 'arquivo excluído', '{"documentType":"crlv"}', now())
    `;
    const found = await read(id, reader);
    assert.equal(found.status, 200, JSON.stringify(found.body));
    assert.deepEqual(found.body.data, {
      items: [{ type: "crlv", present: false }, { type: "trv", present: true }],
      paper: [], missing: ["crlv"], missingCount: 1, checkedBy: null, checkedAt: null, version: 0,
    });
    assert.equal((await confirm(id, reader)).status, 403);
    assert.equal((await confirm(id, first, { paper: ["oficio"], version: 0 })).status, 400);
    assert.equal((await confirm(await processIn("ACTIVE_CUSTODY"))).status, 409);
  });

  test("T-6-1-db preserva o primeiro autor de confirmações simultâneas", async () => {
    const id = await processIn();
    const results = await Promise.all([confirm(id), confirm(id, second, { paper: ["crlv"], version: 0 })]);
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
    const winner = results.find(({ status }) => status === 200)!;
    assert.deepEqual(await read(id), winner);
  });

  test("T-6-1-db mantém o estado anterior quando a auditoria falha", async (t) => {
    const id = await processIn();
    const before = await read(id);
    assert.equal(before.status, 200, JSON.stringify(before.body));
    const { PrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const failedAudit = t.mock.method(PrismaImpoundRepository.prototype, "recordReceptionDocumentAudit", async () => {
      throw Object.assign(new Error("Falha sintética da auditoria"), { code: "ECONNREFUSED" });
    });
    assert.equal((await confirm(id)).status, 500);
    assert.equal(failedAudit.mock.callCount(), 1);
    assert.deepEqual(await read(id), before);
  });

  test("T-6-1-db usa o mesmo 404 para processo inexistente ou fora do alcance", async () => {
    const id = await processIn();
    const unknown = randomUUID();
    for (const headers of [otherYard, otherOrg]) {
      const missing = await read(unknown, headers);
      assert.equal(missing.status, 404);
      assert.deepEqual(await read(id, headers), missing);
      const missingWrite = await confirm(unknown, headers);
      assert.equal(missingWrite.status, 404);
      assert.deepEqual(await confirm(id, headers), missingWrite);
    }
    assert.equal(((await read(id)).body.data as { version: number }).version, 0);
  });
}
