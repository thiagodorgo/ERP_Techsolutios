import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { AuthorityRemovalQueueService } from "../src/modules/authority/authority-removal-queue.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("04b-1 corrida exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  test("T-12 duas conexões produzem um vencedor, um conflito e uma auditoria", async () => {
    const { prisma: admin } = await import("../src/database/prisma.js");
    const suffix = randomUUID().slice(0, 8);
    const tenant = await admin.tenant.create({ data: { name: `M09 04b race ${suffix}`, slug: `m09-04b-race-${suffix}` } });
    const seeded = await withTenantRls(admin, tenant.id, async (tx) => {
      const [user] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO users (tenant_id,name,email) VALUES (${tenant.id}::uuid,'Operador race',${`race-${suffix}@example.test`}) RETURNING id
      `;
      await tx.$executeRaw`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES (${tenant.id}::uuid,${user.id}::uuid,'ORGANIZATION',${user.id}::uuid,${user.id}::uuid)`;
      // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
      const [unit] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO authority_units (tenant_id,kind,name) VALUES (${tenant.id}::uuid,'ORGAO',${`Unidade race ${suffix}`}) RETURNING id
      `;
      const [credential] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO authority_credentials (tenant_id,authority_name,username,password_hash,authority_unit_id) VALUES (${tenant.id}::uuid,'Órgão race',${`race-org-${suffix}`},'scrypt$1024$8$1$c2FsdA$aGFzaA',${unit!.id}::uuid) RETURNING id
      `;
      const [workOrder] = await tx.$queryRaw<Array<{ id: string }>>`INSERT INTO work_orders (tenant_id,code,title) VALUES (${tenant.id}::uuid,${`RAC-${suffix}`},'OS race') RETURNING id`;
      const callId = randomUUID();
      await tx.$executeRaw`INSERT INTO authority_removal_requests (id,tenant_id,credential_id,work_order_id,plate,status) VALUES (${callId}::uuid,${tenant.id}::uuid,${credential.id}::uuid,${workOrder.id}::uuid,'RAC1A11','OPEN')`;
      return { userId: user.id, callId };
    });
    const role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url, { max: 4 }));
    try {
      const service = new AuthorityRemovalQueueService(role.client);
      const actor = { tenantId: tenant.id, userId: seeded.userId, canReceive: true, canReadPersonal: false };
      const version = new Date((await service.get(actor, seeded.callId)).updatedAt);
      const results = await Promise.allSettled([service.receive(actor, seeded.callId, version), service.receive(actor, seeded.callId, version)]);
      assert.deepEqual(results.map((result) => (result.status === "fulfilled" ? result.value.status : result.reason.reason)).sort(), ["RECEIVED", "call_already_received"]);
      const [state] = await admin.$queryRawUnsafe<Array<{ status: string; received_by: string; audits: number }>>(
        `SELECT r.status,r.received_by,(SELECT count(*)::int FROM audit_logs a WHERE a.tenant_id=r.tenant_id AND a.entity_id=r.id::text) audits
           FROM authority_removal_requests r WHERE r.tenant_id=$1::uuid AND r.id=$2::uuid`, tenant.id, seeded.callId,
      );
      assert.deepEqual(state, { status: "RECEIVED", received_by: seeded.userId, audits: 1 });
    } finally {
      await role.drop();
      await withTenantRls(admin, tenant.id, async (tx) => {
        await tx.auditLog.deleteMany({ where: { tenant_id: tenant.id } });
        await tx.authorityRemovalRequest.deleteMany({ where: { tenant_id: tenant.id } });
        await tx.workOrder.deleteMany({ where: { tenant_id: tenant.id } });
        await tx.userAccessScope.deleteMany({ where: { tenant_id: tenant.id } });
        await tx.authorityCredential.deleteMany({ where: { tenant_id: tenant.id } });
        await tx.authorityUnit.deleteMany({ where: { tenant_id: tenant.id } });
        await tx.user.deleteMany({ where: { tenant_id: tenant.id } });
      });
      await admin.tenant.delete({ where: { id: tenant.id } });
    }
  });
}
