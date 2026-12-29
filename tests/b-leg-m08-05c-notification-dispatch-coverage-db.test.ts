import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaNotificationDispatchRepository } from "../src/modules/impound/impound.notification-dispatch-prisma.repository.js";
import { NotificationDispatchService } from "../src/modules/impound/impound.notification-dispatch.service.js";

const connection = process.env.DATABASE_URL;

if (!connection) {
  test("B-LEG-M08-05C · cobertura dos envios exige DATABASE_URL", { skip: "Defina DATABASE_URL." });
} else {
  const db = createPrismaClient(connection);
  after(() => db.$disconnect());
  const q = async <T = Record<string, unknown>>(sql: string, ...args: unknown[]) => (await db.$queryRawUnsafe(sql, ...args)) as T[];

  async function seed(tag: string) {
    const slug = `m0805c-${tag}-${randomUUID().slice(0, 8)}`;
    const [tenant] = await q<{ id: string }>(`INSERT INTO tenants (name, slug) VALUES ($1,$1) RETURNING id::text`, slug);
    const [profile] = await q<{ id: string }>(`INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Perfil','PUBLIC_AGREEMENT') RETURNING id::text`, tenant!.id);
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenant!.id);
    const [yard] = await q<{ id: string }>(`INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio','Endereço') RETURNING id::text`, tenant!.id, branchId);
    const [process] = await q<{ id: string }>(`INSERT INTO impound_processes (tenant_id,profile_id,yard_id,vehicle_plate,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at,custody_seq_head,custody_hash_head) VALUES ($1::uuid,$2::uuid,$3::uuid,'ABC1D23','Órgão',true,'Sintético','ACTIVE_CUSTODY',now(),1,$4) RETURNING id::text`, tenant!.id, profile!.id, yard!.id, "b".repeat(64));
    const [notification] = await q<{ id: string }>(`INSERT INTO process_notifications (tenant_id,process_id,kind,status,due_at,issued_at,channel) VALUES ($1::uuid,$2::uuid,'OWNER_INITIAL','ISSUED',now(),now(),'POSTAL') RETURNING id::text`, tenant!.id, process!.id);
    return { tenant: tenant!.id, process: process!.id, notification: notification!.id };
  }

  async function dispatch(s: Awaited<ReturnType<typeof seed>>, sequence: number, clientActionId: string) {
    const [row] = await q<{ id: string }>(`INSERT INTO process_notification_dispatches (tenant_id,process_id,notification_id,sequence,channel,sent_at,client_action_id) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'POSTAL',now(),$5::uuid) RETURNING id::text`, s.tenant, s.process, s.notification, sequence, clientActionId);
    return row!.id;
  }

  test("carta prévia com recipient_contact_id de outra pessoa/org → 422 recipient_contact_mismatch", async () => {
    const tenantId = randomUUID(); const processId = randomUUID(); const notificationId = randomUUID(); const roleId = randomUUID(); const correctContactId = randomUUID(); const foreignContactId = randomUUID();
    const notification = { id: notificationId, tenantId, processId, kind: "OWNER_INITIAL", status: "ISSUED", dueAt: new Date(), issuedAt: new Date(), channel: "POSTAL", createdAt: new Date(), updatedAt: new Date() };
    const notifications = { findNotificationById: async (tenant: string, id: string) => tenant === tenantId && id === notificationId ? notification : undefined };
    const recipients = {
      resolve: async (_tenant: string, _process: string, _role: string, contact?: string) => ({ partyId: randomUUID(), role: "OWNER", roleLabel: "Proprietário", contactId: contact ?? correctContactId, maskedLabel: "Proprietário · P. S.", hasAddress: contact !== foreignContactId, addressIsCurrent: contact !== foreignContactId }),
      listProcessRoles: async () => [{ id: roleId, role: "OWNER" }],
      loadLetterRecipient: async () => ({ partyId: randomUUID(), role: "OWNER", roleLabel: "Proprietário", contactId: correctContactId, maskedLabel: "Proprietário · P. S.", hasAddress: true, addressIsCurrent: true, name: "Pessoa sintética", address: { street: "Rua sintética", number: "10" }, documentType: null, documentNumber: null, phone: null }),
    };
    const service = new NotificationDispatchService({} as never, notifications as never, recipients as never, { loadForProcess: async () => undefined }, { findLegalParty: async () => undefined }, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
    const actor = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:notify"] };
    await assert.rejects(() => service.letter(actor, processId, notificationId, { recipient_role_id: roleId, recipient_contact_id: foreignContactId }, true), (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 422);
      assert.equal((error as { reason?: string }).reason, "recipient_contact_mismatch");
      return true;
    });
    assert.equal((await service.letter(actor, processId, notificationId, { recipient_role_id: roleId, recipient_contact_id: correctContactId }, true)).source, "preview");
  });

  test("list() devolve só tenant+processo+notificação, sequência desc", async () => {
    const a = await seed("list-a"); const b = await seed("list-b");
    const [otherNotification] = await q<{ id: string }>(`INSERT INTO process_notifications (tenant_id,process_id,kind,status,due_at,issued_at,channel) VALUES ($1::uuid,$2::uuid,'COMPLEMENTARY_EDICT','ISSUED',now(),now(),'EDICT') RETURNING id::text`, a.tenant, a.process);
    const first = await dispatch(a, 1, randomUUID());
    const second = await dispatch(a, 2, randomUUID());
    const otherDispatch = await dispatch({ ...a, notification: otherNotification!.id }, 1, randomUUID());
    await dispatch(b, 1, randomUUID());
    const rows = await new PrismaNotificationDispatchRepository(db).list(a.tenant, a.process, a.notification);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row.id), [second, first]);
    assert.ok(!rows.some((row) => row.id === otherDispatch));
    assert.deepEqual(rows.map((row) => row.sequence), [2, 1]);
    assert.ok(rows.every((row) => row.tenantId === a.tenant && row.processId === a.process && row.notificationId === a.notification));
  });

  test("findByClientAction é tenant-scoped", async () => {
    const a = await seed("client-a"); const b = await seed("client-b"); const clientActionId = randomUUID();
    await dispatch(b, 1, clientActionId);
    const repo = new PrismaNotificationDispatchRepository(db);
    assert.equal(await repo.findByClientAction(a.tenant, clientActionId), undefined);
    assert.equal((await repo.findByClientAction(b.tenant, clientActionId))?.tenantId, b.tenant);
  });
}
