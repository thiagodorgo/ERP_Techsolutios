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
  test("04b-1 isolamento exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  test("T-10'/T-41/T-42/T-44/T-45 união Y1/Y2 sem vazamento entre organizações", async () => {
    const { prisma: admin } = await import("../src/database/prisma.js");
    const a = await seedTenant(admin, "a", true);
    const b = await seedTenant(admin, "b", false);
    const role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url, { max: 4 }));
    try {
      const service = new AuthorityRemovalQueueService(role.client);
      const actorY1 = { tenantId: a.tenantId, userId: a.userY1, canReceive: true, canReadPersonal: false };
      const actorY2 = { tenantId: a.tenantId, userId: a.userY2, canReceive: true, canReadPersonal: false };
      const actorY3 = { tenantId: a.tenantId, userId: a.userY3, canReceive: true, canReadPersonal: false };
      const actorY1Y2 = { tenantId: a.tenantId, userId: a.userY1Y2, canReceive: true, canReadPersonal: false };
      const actorTeam = { tenantId: a.tenantId, userId: a.userTeam, canReceive: true, canReadPersonal: false };
      const actorOrg = { tenantId: a.tenantId, userId: a.userOrg, canReceive: true, canReadPersonal: false };

      const pageY1 = await service.list(actorY1, { status: "OPEN", limit: 20, offset: 0 });
      const pageY2 = await service.list(actorY2, { status: "OPEN", limit: 20, offset: 0 });
      assert.deepEqual(new Set(pageY1.items.map((item) => item.id)), new Set([a.call1, a.call2]));
      // Os dois chamados estão ativos em Y1. A custódia em Y2 não muda o pátio responsável.
      assert.deepEqual(pageY2.items, []);
      assert.equal(pageY1.total, 2);
      assert.equal(pageY2.total, 0);
      const pageY1Y2 = await service.list(actorY1Y2, { status: "OPEN", limit: 20, offset: 0 });
      assert.deepEqual(new Set(pageY1Y2.items.map((item) => item.id)), new Set([a.call1, a.call2]));
      assert.equal(pageY1Y2.total, 2);
      assert.ok(pageY1.items.every((item) => item.yardId === a.y1 && item.yardName === "Y1"), "DTO escolhido→fallback");
      assert.equal((await service.list(actorY3, { status: "OPEN", limit: 20, offset: 0 })).total, 0);
      assert.equal((await service.list(actorTeam, { status: "OPEN", limit: 20, offset: 0 })).total, 0);
      assert.equal((await service.list(actorOrg, { status: "OPEN", limit: 20, offset: 0 })).total, 3);

      await assert.rejects(service.receive(actorTeam, a.call1), { statusCode: 404, reason: "authority_removal_not_found" });
      assert.equal((await service.receive(actorY1, a.call1, new Date((await service.get(actorY1, a.call1)).updatedAt))).status, "RECEIVED");
      await assert.rejects(service.receive(actorY2, a.call2), { statusCode: 404, reason: "authority_removal_not_found" });
      assert.equal((await service.receive(actorY1Y2, a.call2, new Date((await service.get(actorY1Y2, a.call2)).updatedAt))).status, "RECEIVED");
      await assert.rejects(service.receive(actorY3, a.noYardCall), { statusCode: 404, reason: "authority_removal_not_found" });
      await assert.rejects(service.receive(actorOrg, b.call1), { statusCode: 404, reason: "authority_removal_not_found" });

      const [foreign] = await admin.$queryRawUnsafe<Array<{ status: string; received_at: Date | null; received_by: string | null }>>(
        "SELECT status,received_at,received_by FROM authority_removal_requests WHERE tenant_id=$1::uuid AND id=$2::uuid",
        b.tenantId,
        b.call1,
      );
      assert.deepEqual(foreign, { status: "OPEN", received_at: null, received_by: null });
    } finally {
      await role.drop();
      await cleanup(admin, a.tenantId);
      await cleanup(admin, b.tenantId);
    }
  });

  // A1 (conf1025) — 404 uniforme fora do alcance também para chamado NÃO aberto de outro pátio (E3-3 itens 3/6,
  // E4-2 item 5, CA-07): o estado do chamado alheio não pode vazar (antes: already_received para RECEIVED/CANCELLED).
  test("A1 chamado RECEIVED/CANCELLED de outro pátio dá not_found sem escrita; dentro do alcance segue already_received", async () => {
    const { prisma: admin } = await import("../src/database/prisma.js");
    const a = await seedTenant(admin, "a1", false);
    const received = randomUUID();
    const cancelled = randomUUID();
    await withTenantRls(admin, a.tenantId, async (tx) => {
      const [credential] = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM authority_credentials WHERE tenant_id = ${a.tenantId}::uuid LIMIT 1`;
      await tx.$executeRaw`INSERT INTO authority_removal_requests (id,tenant_id,credential_id,yard_id,plate,status,received_at,received_by) VALUES (${received}::uuid,${a.tenantId}::uuid,${credential.id}::uuid,${a.y2}::uuid,'REC2A22','RECEIVED',now(),${a.userOrg}::uuid)`;
      await tx.$executeRaw`INSERT INTO authority_removal_requests (id,tenant_id,credential_id,yard_id,plate,status) VALUES (${cancelled}::uuid,${a.tenantId}::uuid,${credential.id}::uuid,${a.y2}::uuid,'CAN2A22','CANCELLED')`;
    });
    const role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url, { max: 4 }));
    const snapshot = async (id: string) => admin.$queryRawUnsafe<Array<Record<string, unknown>>>(
      "SELECT status,received_at,received_by,updated_at,(SELECT count(*)::int FROM audit_logs l WHERE l.tenant_id=r.tenant_id AND l.entity_id=r.id::text) AS audits FROM authority_removal_requests r WHERE r.tenant_id=$1::uuid AND r.id=$2::uuid",
      a.tenantId,
      id,
    );
    try {
      const service = new AuthorityRemovalQueueService(role.client);
      const actorY1 = { tenantId: a.tenantId, userId: a.userY1, canReceive: true, canReadPersonal: false };
      const actorY2 = { tenantId: a.tenantId, userId: a.userY2, canReceive: true, canReadPersonal: false };
      for (const id of [received, cancelled]) {
        const before = await snapshot(id);
        await assert.rejects(service.receive(actorY1, id), { statusCode: 404, reason: "authority_removal_not_found" }, "pátio alheio: mesmo resultado do id inexistente");
        assert.deepEqual(await snapshot(id), before, "linha e auditoria intactas");
      }
      await assert.rejects(service.receive(actorY1, randomUUID()), { statusCode: 404, reason: "authority_removal_not_found" });
      await assert.rejects(service.receive(actorY2, received), { statusCode: 409, reason: "call_already_received" }, "dentro do alcance o conflito continua visível");
    } finally {
      await role.drop();
      await cleanup(admin, a.tenantId);
    }
  });
}

async function seedTenant(admin: PrismaClient, label: string, divergent: boolean) {
  const suffix = randomUUID().slice(0, 8);
  const tenant = await admin.tenant.create({ data: { name: `M09 ${label} ${suffix}`, slug: `m09-${label}-${suffix}` } });
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
  return withTenantRls(admin, tenant.id, async (tx) => {
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES (${tenant.id}::uuid,${`Perfil ${label}`},'PUBLIC_AGREEMENT') RETURNING id
    `;
    const yards = await tx.$queryRaw<Array<{ id: string; name: string }>>`
      INSERT INTO yards (tenant_id,branch_id,name,address) VALUES
        (${tenant.id}::uuid,${branchId}::uuid,'Y1','Rua 1'),(${tenant.id}::uuid,${branchId}::uuid,'Y2','Rua 2'),(${tenant.id}::uuid,${branchId}::uuid,'Y3','Rua 3') RETURNING id,name
    `;
    const y1 = yards.find((yard) => yard.name === "Y1")!.id;
    const y2 = yards.find((yard) => yard.name === "Y2")!.id;
    const y3 = yards.find((yard) => yard.name === "Y3")!.id;
    const team = await tx.team.create({ data: { tenant_id: tenant.id, name: `Equipe ${suffix}` } });
    const users: Record<string, string> = {};
    for (const scope of ["Y1", "Y2", "Y3", "Y1Y2", "TEAM", "ORG"] as const) {
      const [user] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO users (tenant_id,name,email) VALUES (${tenant.id}::uuid,${`U ${scope}`},${`${label}-${scope}-${suffix}@example.test`}) RETURNING id
      `;
      users[scope] = user.id;
      if (scope === "ORG") {
        await tx.$executeRaw`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES (${tenant.id}::uuid,${user.id}::uuid,'ORGANIZATION',${user.id}::uuid,${user.id}::uuid)`;
      } else if (scope === "TEAM") {
        await tx.$executeRaw`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,team_id,created_by,updated_by) VALUES (${tenant.id}::uuid,${user.id}::uuid,'TEAM',${team.id}::uuid,${user.id}::uuid,${user.id}::uuid)`;
      } else {
        const yardIds = scope === "Y1Y2" ? [y1, y2] : [scope === "Y1" ? y1 : scope === "Y2" ? y2 : y3];
        for (const yardId of yardIds) {
          await tx.$executeRaw`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES (${tenant.id}::uuid,${user.id}::uuid,'YARD',${yardId}::uuid,${user.id}::uuid,${user.id}::uuid)`;
        }
      }
    }
    // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
    const [unit] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO authority_units (tenant_id,kind,name) VALUES (${tenant.id}::uuid,'ORGAO',${`Unidade ${label} ${suffix}`}) RETURNING id
    `;
    const [credential] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO authority_credentials (tenant_id,authority_name,username,password_hash,authority_unit_id) VALUES (${tenant.id}::uuid,${`Órgão ${label}`},${`org-${label}-${suffix}`},'scrypt$1024$8$1$c2FsdA$aGFzaA',${unit!.id}::uuid) RETURNING id
    `;
    const call1 = randomUUID();
    const call2 = randomUUID();
    const noYardCall = randomUUID();
    if (divergent) {
      for (const [index, callId] of [[1, call1], [2, call2]] as const) {
        const [workOrder] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO work_orders (tenant_id,code,title,team_id) VALUES (${tenant.id}::uuid,${`04B-${suffix}-${index}`},${`OS ${index}`},${team.id}::uuid) RETURNING id
        `;
        await tx.$executeRaw`
          INSERT INTO impound_processes (tenant_id,profile_id,service_order_id,yard_id,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at,vehicle_plate)
          VALUES (${tenant.id}::uuid,${profile.id}::uuid,${workOrder.id}::uuid,${y2}::uuid,'Autoridade',false,NULL,'ACTIVE_CUSTODY',now(),${`ABC${index}D23`})
        `;
        await tx.$executeRaw`INSERT INTO authority_removal_requests (id,tenant_id,credential_id,work_order_id,yard_id,plate,status) VALUES (${callId}::uuid,${tenant.id}::uuid,${credential.id}::uuid,${workOrder.id}::uuid,${y1}::uuid,${`DIV${index}A1${index}`},'OPEN')`;
      }
      await tx.$executeRaw`INSERT INTO authority_removal_requests (id,tenant_id,credential_id,plate,status) VALUES (${noYardCall}::uuid,${tenant.id}::uuid,${credential.id}::uuid,'NOP1A11','OPEN')`;
    } else {
      await tx.$executeRaw`INSERT INTO authority_removal_requests (id,tenant_id,credential_id,yard_id,plate,status) VALUES (${call1}::uuid,${tenant.id}::uuid,${credential.id}::uuid,${y1}::uuid,'FOR1A11','OPEN')`;
    }
    return { tenantId: tenant.id, userY1: users.Y1, userY2: users.Y2, userY3: users.Y3, userY1Y2: users.Y1Y2, userTeam: users.TEAM, userOrg: users.ORG, y1, y2, y3, call1, call2, noYardCall };
  });
}

async function cleanup(admin: PrismaClient, tenantId: string): Promise<void> {
  await admin.auditLog.deleteMany({ where: { tenant_id: tenantId } });
  await admin.authorityRemovalRequest.deleteMany({ where: { tenant_id: tenantId } });
  await admin.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
  await admin.workOrder.deleteMany({ where: { tenant_id: tenantId } });
  await admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
  await admin.team.deleteMany({ where: { tenant_id: tenantId } });
  await admin.authorityCredential.deleteMany({ where: { tenant_id: tenantId } });
  await admin.authorityUnit.deleteMany({ where: { tenant_id: tenantId } });
  await admin.user.deleteMany({ where: { tenant_id: tenantId } });
  await admin.yard.deleteMany({ where: { tenant_id: tenantId } });
  await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
  await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
  await admin.tenant.delete({ where: { id: tenantId } });
}
