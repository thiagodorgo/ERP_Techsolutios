import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaNotificationDispatchRepository } from "../src/modules/impound/impound.notification-dispatch-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M08-05 decisões 19/12 exigem DATABASE_URL", { skip: "Defina DATABASE_URL para T-1912-03-DB e T-1912-05-DB." });
} else {
  const db = createPrismaClient(connectionString);
  after(async () => db.$disconnect());

  async function seed(tag: string) {
    const tenantId = randomUUID();
    const profileId = randomUUID();
    const processId = randomUUID();
    const notificationId = randomUUID();
    const userId = randomUUID();
    await db.$executeRawUnsafe(`INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3)`, tenantId, `Org ${tag}`, `m0805-${tag}-${tenantId.slice(0, 8)}`);
    await db.$executeRawUnsafe(
      `INSERT INTO jurisdiction_profiles (id,tenant_id,name,scope) VALUES ($1::uuid,$2::uuid,$3,'PUBLIC_AGREEMENT')`,
      profileId,
      tenantId,
      `Perfil ${tag}`,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO impound_processes (id,tenant_id,profile_id,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at,custody_seq_head,custody_hash_head)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'Autoridade sintética',true,'Teste','ACTIVE_CUSTODY',now()-interval '100 days',0,$4)`,
      processId,
      tenantId,
      profileId,
      "0".repeat(64),
    );
    await db.$executeRawUnsafe(
      `INSERT INTO process_notifications (id,tenant_id,process_id,kind,status,due_at,issued_at,channel)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'OWNER_INITIAL','ISSUED',now()-interval '80 days',now()-interval '70 days','POSTAL')`,
      notificationId,
      tenantId,
      processId,
    );
    await db.$executeRawUnsafe(`INSERT INTO users (id,tenant_id,name,email,status) VALUES ($1::uuid,$2::uuid,$3,$4,'ACTIVE')`, userId, tenantId, `Usuário ${tag}`, `m0805-${tag}-${userId.slice(0, 8)}@example.test`);
    return { tenantId, profileId, processId, notificationId, userId };
  }

  test("T-1912-03-DB PHONE_MESSAGE persiste data/autor sem AR e o repositório isola organização", async () => {
    const a = await seed("a");
    const b = await seed("b");
    await db.$executeRawUnsafe(
      `INSERT INTO process_notification_dispatches (tenant_id,process_id,notification_id,sequence,channel,sent_at,created_by)
       VALUES ($1::uuid,$2::uuid,$3::uuid,1,'PHONE_MESSAGE',now()-interval '2 days',$4::uuid)`,
      a.tenantId,
      a.processId,
      a.notificationId,
      a.userId,
    );
    const role = await createEphemeralRole(db, connectionString);
    try {
      const [who] = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper AS su, rolbypassrls AS by FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ su: boolean; by: boolean }>;
      assert.deepEqual(who, { su: false, by: false });
      const repository = new RlsPrismaNotificationDispatchRepository(role.client);
      const own = await repository.list(a.tenantId, a.processId, a.notificationId);
      assert.equal(own.length, 1);
      assert.equal(own[0]?.channel, "PHONE_MESSAGE");
      assert.equal(own[0]?.createdBy, a.userId);
      assert.equal(own[0]?.arNumber, undefined);
      assert.equal((await repository.list(b.tenantId, a.processId, a.notificationId)).length, 0);
    } finally {
      await role.drop();
    }
  });

  test("T-1912-05-DB SNE preserva sent_at e returned_at distintos para o gate jurídico", async () => {
    const row = await seed("sne");
    const result = await db.$queryRawUnsafe<Array<{ sent_at: Date; returned_at: Date }>>(
      `INSERT INTO process_notification_dispatches
        (tenant_id,process_id,notification_id,sequence,channel,ar_number,sent_at,returned_at,result,returned_by,created_by)
       VALUES ($1::uuid,$2::uuid,$3::uuid,1,'SNE','SNE123',now()-interval '70 days',now()-interval '65 days','REFUSED',$4::uuid,$4::uuid)
       RETURNING sent_at,returned_at`,
      row.tenantId,
      row.processId,
      row.notificationId,
      row.userId,
    );
    assert.ok(result[0]);
    assert.notEqual(result[0].sent_at.toISOString(), result[0].returned_at.toISOString());
  });
}
