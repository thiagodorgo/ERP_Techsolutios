import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { AuthorityRemovalQueueService } from "../src/modules/authority/authority-removal-queue.service.js";
import { parseRemovalRequest } from "../src/modules/authority/authority-removal.validators.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

test("T-39 location_note preserva endereço e texto livre integrais", () => {
  const longAddress = "A".repeat(500);
  const longFreeText = "B".repeat(500);
  const parsed = parseRemovalRequest({ plate: "ABC1D23", location: { address: longAddress }, freeText: longFreeText });
  assert.ok(parsed.locationNote?.includes(longFreeText));
  assert.ok((parsed.locationNote?.length ?? 0) > 500, "T-39: concatenação não é cortada em 500");
});

if (!connectionString) {
  test("04b-1 fila exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  test("T-09/T-11/T-15/T-15b/T-17/T-38/T-39 fila, receive e preferência preservam os contratos", async () => {
    const { prisma: admin } = await import("../src/database/prisma.js");
    const seeded = await seed(admin);
    const role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url, { max: 4 }));
    try {
      const service = new AuthorityRemovalQueueService(role.client);
      const actor = { tenantId: seeded.tenantId, userId: seeded.userId, canReceive: true, canReadPersonal: false };
      const page = await service.list(actor, { limit: 20, offset: 0 });
      assert.equal(page.total, 2);
      assert.deepEqual(page.items.map((item) => item.id), [seeded.newerCallId, seeded.olderCallId]);
      assert.deepEqual(Object.keys(page.items[0]).sort(), [
        "address", "authorityName", "authorityUnitId", "authorityUnitName", "city", "hasNewInfo", "id", "joinedCount", "occurrenceType", "ownerName",
        "pendingFields", "plate", "receivedAt", "requestedAt", "state", "status", "towKmToDelivery", "towType", "updatedAt", "vehicleColor", "vehicleModel",
        "vehicleQuantity", "workOrderId", "yardId", "yardName",
      ].sort());
      assert.equal(page.items[0].yardId, seeded.yardId);
      assert.equal(page.items[0].yardName, "Pátio 04b");
      assert.deepEqual(page.items.map((item) => item.towKmToDelivery), ["12.5", null], "a distância gravada na OS; sem OS, nula");

      const filtered = await service.list(actor, { status: "OPEN", towType: "GUINCHO", limit: 20, offset: 0 });
      assert.equal(filtered.total, 1);
      assert.equal(filtered.items[0]?.id, seeded.newerCallId);

      const version = new Date((await service.get(actor, seeded.newerCallId)).updatedAt);
      const received = await service.receive(actor, seeded.newerCallId, version);
      assert.equal(received.status, "RECEIVED");
      await assert.rejects(service.receive(actor, seeded.newerCallId), { statusCode: 409, reason: "call_already_received" });
      await assert.rejects(service.receive(actor, randomUUID()), { statusCode: 404, reason: "authority_removal_not_found" });

      const [stored] = await admin.$queryRawUnsafe<Array<{ status: string; received_by: string; audits: number }>>(
        `SELECT r.status, r.received_by,
           (SELECT count(*)::int FROM audit_logs a WHERE a.tenant_id=r.tenant_id AND a.entity_id=r.id::text AND a.action='authority_removal.received') AS audits
         FROM authority_removal_requests r WHERE r.tenant_id=$1::uuid AND r.id=$2::uuid`,
        seeded.tenantId,
        seeded.newerCallId,
      );
      assert.deepEqual(stored, { status: "RECEIVED", received_by: seeded.userId, audits: 1 });

      assert.deepEqual(await service.getPreference(actor), { alarmSound: false });
      assert.deepEqual(await service.savePreference(actor, { alarmSound: true }), { alarmSound: true });
      const [prefs] = await admin.$queryRawUnsafe<Array<{ ui_preferences: Record<string, unknown> }>>(
        "SELECT ui_preferences FROM users WHERE tenant_id=$1::uuid AND id=$2::uuid",
        seeded.tenantId,
        seeded.userId,
      );
      assert.deepEqual(prefs.ui_preferences, { partyRegistry: { compact: true }, authorityRemovals: { alarmSound: true } });

    } finally {
      await role.drop();
      await cleanup(admin, seeded.tenantId);
    }
  });
}

async function seed(admin: PrismaClient) {
  const suffix = randomUUID().slice(0, 8);
  const tenant = await admin.tenant.create({ data: { name: `M09 04b ${suffix}`, slug: `m09-04b-${suffix}` } });
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
  return withTenantRls(admin, tenant.id, async (tx) => {
    const [user] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id,name,email,ui_preferences)
      VALUES (${tenant.id}::uuid, 'Operador 04b', ${`operador-${suffix}@example.test`}, '{"partyRegistry":{"compact":true}}'::jsonb)
      RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by)
      VALUES (${tenant.id}::uuid, ${user.id}::uuid, 'ORGANIZATION', ${user.id}::uuid, ${user.id}::uuid)
    `;
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id,branch_id,name,address,active) VALUES (${tenant.id}::uuid,${branchId}::uuid,'Pátio 04b','Rua Teste',true) RETURNING id
    `;
    // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
    const [unit] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO authority_units (tenant_id,kind,name) VALUES (${tenant.id}::uuid,'ORGAO',${`Unidade 04b ${suffix}`}) RETURNING id
    `;
    const [credential] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO authority_credentials (tenant_id,authority_name,username,password_hash,authority_unit_id)
      VALUES (${tenant.id}::uuid,'Órgão 04b',${`org-${suffix}`},'scrypt$1024$8$1$c2FsdA$aGFzaA',${unit!.id}::uuid) RETURNING id
    `;
    // Aberto antes da triagem, já com OS: é aceito como está.
    const [workOrder] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO work_orders (tenant_id,code,title,tow_km_to_delivery) VALUES (${tenant.id}::uuid,${`04B-${suffix}`},'OS 04b',12.5) RETURNING id
    `;
    const olderCallId = randomUUID();
    const newerCallId = randomUUID();
    await tx.$executeRaw`
      INSERT INTO authority_removal_requests
        (id,tenant_id,credential_id,plate,status,requested_at,yard_id,tow_type,occurrence_type,city,state,address,vehicle_quantity,work_order_id)
      VALUES
        (${olderCallId}::uuid,${tenant.id}::uuid,${credential.id}::uuid,'OLD1A11','CANCELLED','2026-12-20T10:00:00Z',${yard.id}::uuid,'PLATAFORMA','APREENSAO','Cidade','SP','Rua 1',1,NULL),
        (${newerCallId}::uuid,${tenant.id}::uuid,${credential.id}::uuid,'NEW2B22','OPEN','2026-12-20T11:00:00Z',${yard.id}::uuid,'GUINCHO','ACIDENTE','Cidade','SP','Rua 2',2,${workOrder.id}::uuid)
    `;
    return { tenantId: tenant.id, userId: user.id, yardId: yard.id, olderCallId, newerCallId };
  });
}

async function cleanup(admin: PrismaClient, tenantId: string): Promise<void> {
  await withTenantRls(admin, tenantId, async (tx) => {
    await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
    await tx.authorityRemovalRequest.deleteMany({ where: { tenant_id: tenantId } });
    await tx.workOrder.deleteMany({ where: { tenant_id: tenantId } });
    await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
    await tx.authorityCredential.deleteMany({ where: { tenant_id: tenantId } });
    await tx.authorityUnit.deleteMany({ where: { tenant_id: tenantId } });
    await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
    await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
    await tx.user.deleteMany({ where: { tenant_id: tenantId } });
  });
  await admin.tenant.delete({ where: { id: tenantId } });
}
