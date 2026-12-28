import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  test("T-26 · ficha fiscal em PostgreSQL", { skip: "Roda na janela backend-postgres." });
} else {
  test("T-26 · rota real usa papel fiscal, organização e pátio persistidos", async (t) => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL ??= "silent";
    const { prisma } = await import("../src/database/prisma.js");
    const { createApp } = await import("../src/app.js");
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
    const { PrismaCoreSaasStore } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");
    const organizations: string[] = [];
    t.after(async () => {
      try {
        for (const tenantId of organizations) {
          await prisma.$transaction(async (tx) => {
            await tx.impoundRelease.deleteMany({ where: { tenant_id: tenantId } });
            await tx.processCharge.deleteMany({ where: { tenant_id: tenantId } });
            await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
            await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
            await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
            await tx.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
            await tx.rolePermission.deleteMany({ where: { role: { tenant_id: tenantId } } });
            await tx.role.deleteMany({ where: { tenant_id: tenantId } });
            await tx.user.deleteMany({ where: { tenant_id: tenantId } });
            await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
            await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
            await tx.tenant.delete({ where: { id: tenantId } });
          });
        }
      } finally {
        await prisma.$disconnect();
      }
    });

    async function organization() {
      const tenant = await prisma.tenant.create({
        data: { name: "Organização fiscal sintética", slug: randomUUID(), modules: ["patios"] },
      });
      organizations.push(tenant.id);
      return tenant.id;
    }
    const tenantId = await organization();
    const otherTenantId = await organization();
    const firstYard = await prisma.yard.create({ data: { tenant_id: tenantId, name: "Pátio Um", address: "Rua Um", city_ibge_code: "3550308" } });
    const secondYard = await prisma.yard.create({ data: { tenant_id: tenantId, name: "Pátio Dois", address: "Rua Dois", city_ibge_code: "3550308" } });
    const foreignYard = await prisma.yard.create({ data: { tenant_id: otherTenantId, name: "Pátio Três", address: "Rua Três", city_ibge_code: "3550308" } });
    const profile = await prisma.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    const at = new Date();
    const [custodyProcess] = await prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (
        tenant_id, profile_id, yard_id, origin_authority, status,
        vehicle_unidentified, unidentified_reason, entered_at, removal_document_number
      ) VALUES (
        ${tenantId}::uuid, ${profile.id}::uuid, ${firstYard.id}::uuid, 'Autoridade', 'RELEASED',
        true, 'Vistoria', ${at}, ${randomUUID()}
      ) RETURNING id
    `;
    assert.ok(custodyProcess);
    await prisma.impoundRelease.create({
      data: { tenant_id: tenantId, process_id: custodyProcess.id, status: "COMPLETED", released_at: at, settled_total: "848.02" },
    });
    await prisma.processCharge.createMany({
      data: [
        { tenant_id: tenantId, process_id: custodyProcess.id, kind: "ADDITIONAL", description: "Estadia",
          unit_amount: "848.02", total_amount: "848.02", settled_at: at },
        { tenant_id: tenantId, process_id: custodyProcess.id, kind: "ADDITIONAL", description: "Serviço em aberto",
          unit_amount: "86.42", total_amount: "86.42" },
      ],
    });
    async function role(org: string, key: "auditor" | "support", permissionKey: string) {
      const permission = await prisma.permission.upsert({
        where: { key: permissionKey }, create: { key: permissionKey, description: permissionKey }, update: {},
      });
      const record = await prisma.role.create({ data: { tenant_id: org, key, name: key, scope: "tenant" } });
      await prisma.rolePermission.create({ data: { role_id: record.id, permission_id: permission.id } });
      return record;
    }
    const auditor = await role(tenantId, "auditor", "fiscal_documents:read");
    const support = await role(tenantId, "support", "impound:read");
    const foreignAuditor = await role(otherTenantId, "auditor", "fiscal_documents:read");
    async function actor(role: { id: string; key: string }, yard: { id: string; tenant_id: string }) {
      const email = `fiscal-${randomUUID()}@example.invalid`;
      const user = await prisma.user.create({ data: { tenant_id: yard.tenant_id, name: "Leitor fiscal", email, status: "active" } });
      await prisma.userRoleAssignment.create({ data: { tenant_id: yard.tenant_id, user_id: user.id, role_id: role.id } });
      await prisma.userAccessScope.create({ data: {
        tenant_id: yard.tenant_id, user_id: user.id, scope_type: "YARD", yard_id: yard.id, created_by: user.id, updated_by: user.id,
      } });
      return signAccessToken({ user_id: user.id, tenant_id: yard.tenant_id, email, roles: [role.key] });
    }
    const inScope = await actor(auditor, firstYard);
    const outsideYard = await actor(auditor, secondYard);
    const outsideOrg = await actor(foreignAuditor, foreignYard);
    const withoutPermission = await actor(support, firstYard);
    const server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(prisma), prisma)).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes`;
      async function read(token: string, id = custodyProcess.id) {
        const response = await fetch(`${baseUrl}/${id}/nfse`, {
          headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
        });
        return { status: response.status, body: await response.json() };
      }

      const allowed = await read(inScope);
      assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
      const { data } = allowed.body;
      assert.deepEqual([data.settledTotal, data.withNoteTotal, data.withoutNoteTotal, data.reconciled], ["848.02", "848.02", "86.42", false]);
      assert.equal(data.counts.to_issue, 1);
      assert.equal(data.counts.none, 1);
      assert.deepEqual(data.emission, { enabled: false, reason: "provider_not_configured" });

      assert.equal((await read(withoutPermission)).status, 403);
      const unknown = await read(inScope, randomUUID());
      assert.equal(unknown.status, 404);
      assert.deepEqual(await read(outsideYard), unknown);
      assert.deepEqual(await read(outsideOrg), unknown);
      assert.equal(await prisma.fiscalDocument.count({ where: { tenant_id: tenantId, process_id: custodyProcess.id } }), 0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
}
