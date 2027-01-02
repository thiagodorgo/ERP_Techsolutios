import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { closeServer, createEphemeralRole, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const connection = process.env.DATABASE_URL;
assert.ok(connection, "DATABASE_URL do PostgreSQL descartável é obrigatório");

test("T-04: promoção exige pátio no pedido e na execução, e herda sua filial", { timeout: 180_000 }, async (t) => {
  Object.assign(process.env, {
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    JWT_SECRET: "dev-only-change-me",
    JWT_EXPIRES_IN: "15m",
    CORE_SAAS_PERSISTENCE: "prisma",
  });
  const admin = createPrismaClient(connection!);
  let tenantId: string | undefined;
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  let server: Server | undefined;
  try {
    role = await createEphemeralRole(admin, connection!);
    const [posture] = await role.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken },
      { legacyArchivePromotionHash }, { parseLegacyPromotionRequest }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/services/jwt.service.js"),
      import("../src/modules/legacy-archive/legacy-archive.audit.js"),
      import("../src/modules/legacy-archive/legacy-archive-promotion.validators.js"),
    ]);
    const tag = randomUUID().slice(0, 8);
    const tenant = await admin.tenant.create({ data: { name: `Promoção ${tag}`, slug: `promo-patio-${tag}`, modules: ["patios"] } });
    tenantId = tenant.id;
    const requester = await admin.user.create({ data: { tenant_id: tenant.id, name: "Solicitante sintético", email: `solicitante-${tag}@example.test`, status: "active" } });
    const approver = await admin.user.create({ data: { tenant_id: tenant.id, name: "Aprovador sintético", email: `aprovador-${tag}@example.test`, status: "active" } });
    const sharedRole = await ensureSharedGlobalRole(admin, { key: "tenant_admin", scope: "tenant" });
    await admin.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: requester.id, role_id: sharedRole.id } });
    for (const key of ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:promote", "impound:create"]) {
      const permission = await ensurePermission(admin, key);
      await admin.userPermissionGrant.create({ data: {
        tenant_id: tenant.id, user_id: requester.id, permission_id: permission.id, effect: "allow",
        reason: "Teste sintético", expires_at: new Date(Date.now() + 3_600_000), created_by: requester.id, updated_by: requester.id,
      } });
    }
    await admin.userAccessScope.create({ data: {
      tenant_id: tenant.id, user_id: requester.id, scope_type: "ORGANIZATION", created_by: requester.id, updated_by: requester.id,
    } });
    const session = await admin.authSession.create({ data: {
      tenant_id: tenant.id, user_id: requester.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000),
    } });
    const token = await signAccessToken({ user_id: requester.id, tenant_id: tenant.id, email: requester.email, roles: ["tenant_admin"], session_id: session.id });
    const branch = await admin.branch.create({ data: { tenant_id: tenant.id, name: `Filial ${tag}`, code: `FIL-${tag}` } });
    const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: `Pátio ${tag}`, address: "Rua Exemplo, 1" } });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: `Perfil ${tag}`, scope: "PUBLIC_AGREEMENT" } });

    const makeRecord = async () => admin.historicalRecord.create({ data: {
      tenant_id: tenant.id, source_system: "patio_legacy", source_table: "veiculos", source_key: randomUUID(),
      record_class: "historical", period_state: "closed", payload: {}, payload_schema_version: "veiculos@1",
    } });
    const body = (recordId: string, yardId?: string) => ({
      screen: "yard", record_id: recordId, motivo: "Reconhecimento do registro sintético",
      target: { profile_id: profile.id, ...(yardId ? { yard_id: yardId } : {}), vehicle_plate: "ABC1D23", vehicle_unidentified: false, origin_authority: "Autoridade sintética" },
    });
    const approvalFor = async (recordId: string, input: ReturnType<typeof body>) => {
      const parsed = parseLegacyPromotionRequest(input);
      return admin.operationalApproval.create({ data: {
        tenant_id: tenant.id, entity_type: "legacy_archive_promotion",
        entity_id: legacyArchivePromotionHash(recordId, parsed.motivo, parsed.target),
        status: "approved", requested_by_user_id: requester.id, pending_reason: parsed.motivo,
        decided_by_user_id: approver.id, decided_at: new Date(),
      } });
    };
    const counts = () => withTenantRls(role!.client, tenant.id, async (tx) => ({
      approvals: await tx.operationalApproval.count({ where: { tenant_id: tenant.id } }),
      processes: await tx.impoundProcess.count({ where: { tenant_id: tenant.id } }),
      identities: await tx.thirdPartyVehicleIdentity.count({ where: { tenant_id: tenant.id } }),
      events: await tx.custodyEvent.count({ where: { tenant_id: tenant.id } }),
      links: await tx.historicalLink.count({ where: { tenant_id: tenant.id } }),
      audits: await tx.auditLog.count({ where: { tenant_id: tenant.id } }),
    }));
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    const baseUrl = await getBaseUrl(server);
    const post = async (path: string, input: object) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(input),
      });
      const text = await response.text();
      return { status: response.status, text, body: JSON.parse(text) as { data?: { process_id?: string }; error?: { reason?: string; message?: string } } };
    };
    const check422 = (reply: Awaited<ReturnType<typeof post>>) => {
      assert.equal(reply.status, 422, reply.text);
      assert.equal(reply.body.error?.reason, "promotion_yard_required");
      assert.equal(reply.body.error?.message, "Escolha o pátio.");
    };

    await t.test("T-04a: pedido sem pátio não grava aprovação", async () => {
      const record = await makeRecord();
      const before = await counts();
      const reply = await post("/api/v1/approvals/legacy-archive-promotions", body(record.id));
      const after = await counts();
      assert.deepEqual({ status: reply.status, counts: after }, { status: 422, counts: before }, reply.text);
      check422(reply);
    });
    await t.test("T-04b: aprovação válida do alvo não grava execução sem pátio", async () => {
      const record = await makeRecord();
      const input = body(record.id);
      const approval = await approvalFor(record.id, input);
      const before = await counts();
      const reply = await post(`/api/v1/legacy-archive/records/${record.id}/promotions`, { ...input, approval_id: approval.id });
      const after = await counts();
      assert.deepEqual({ status: reply.status, counts: after }, { status: 422, counts: before }, reply.text);
      check422(reply);
    });
    await t.test("T-04c: promoção válida grava pátio e filial", async () => {
      const record = await makeRecord();
      const input = body(record.id, yard.id);
      const approval = await approvalFor(record.id, input);
      const reply = await post(`/api/v1/legacy-archive/records/${record.id}/promotions`, { ...input, approval_id: approval.id });
      assert.equal(reply.status, 201, reply.text);
      assert.ok(reply.body.data?.process_id);
      const process = await withTenantRls(role!.client, tenant.id, (tx) => tx.impoundProcess.findFirst({
        where: { tenant_id: tenant.id, id: reply.body.data!.process_id }, select: { yard_id: true, branch_id: true },
      }));
      assert.deepEqual(process, { yard_id: yard.id, branch_id: branch.id });
    });
  } finally {
    try {
      if (server) await closeServer(server);
      if (tenantId) await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await sweepTenant(tx as never, tenantId!, []);
      }, { timeout: 60_000 });
    } finally {
      try { await role?.drop(); } finally { await admin.$disconnect(); }
    }
  }
});
