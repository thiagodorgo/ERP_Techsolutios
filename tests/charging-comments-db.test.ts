import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("T-38 requires DATABASE_URL", { skip: "PostgreSQL fixture required" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  const [{ createPgAdapter }, { PrismaClient }, { ChargeCommentsService, PrismaCommentRepository }] = await Promise.all([
    import("../src/database/pg-connection.js"), import("@prisma/client"), import("../src/modules/charging/charge.comments.js"),
  ]);
  const admin = new PrismaClient({ adapter: createPgAdapter(connectionString) });

  test("T-38: migração íntegra, RLS runtime, CHECK e trigger append-only", async () => {
    const triggerName = "process_charge_comments_block_mutation";
    const migration = await admin.$queryRaw<Array<{ migration_name: string }>>`
      SELECT migration_name FROM _prisma_migrations
      WHERE migration_name = '20261206130000_m03_03d_charge_comments' AND finished_at IS NOT NULL`;
    assert.equal(migration.length, 1, "migration drill applied");
    const catalog = await admin.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.process_charge_comments'::regclass`;
    assert.deepEqual(catalog[0], { relrowsecurity: true, relforcerowsecurity: true });
    const trigger = await admin.$queryRaw<Array<{ name: string; definition: string }>>`
      SELECT tgname AS name, pg_get_triggerdef(oid) AS definition FROM pg_trigger
      WHERE tgrelid = 'public.process_charge_comments'::regclass AND NOT tgisinternal`;
    assert.deepEqual(trigger.map((row) => row.name), [triggerName]);
    assert.equal(trigger[0]!.definition, "CREATE TRIGGER process_charge_comments_block_mutation BEFORE DELETE OR UPDATE ON public.process_charge_comments FOR EACH ROW EXECUTE FUNCTION block_process_charge_comment_mutation()");
    const check = await admin.$queryRaw<Array<{ name: string; definition: string }>>`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = 'public.process_charge_comments'::regclass AND conname = 'process_charge_comments_body_chk'`;
    assert.equal(check.length, 1);
    assert.match(check[0]!.definition.replace(/\s+/g, " "), /char_length\(body\).*>= 1.*char_length\(body\).*<= 2000/);

    const chargeProcess = await admin.$queryRaw<Array<{ name: string; definition: string }>>`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = 'public.process_charge_comments'::regclass AND conname = 'process_charge_comments_charge_process_fkey'`;
    assert.deepEqual(chargeProcess, [{
      name: "process_charge_comments_charge_process_fkey",
      definition: "FOREIGN KEY (tenant_id, process_id, charge_id) REFERENCES process_charges(tenant_id, process_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    }]);

    const tenantIds: string[] = [];
    let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
    try {
      async function seed(label: string) {
        const slug = `m0303d-${label}-${randomUUID().slice(0, 8)}`;
        const tenant = await admin.tenant.create({ data: { name: slug, slug } });
        tenantIds.push(tenant.id);
        const user = await admin.user.create({ data: { tenant_id: tenant.id, name: label, email: `${slug}@example.com` } });
        // recorte-patio-03r semente: concessão ORGANIZATION ao ator (só semente; nenhuma asserção muda).
        await admin.$executeRaw`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
          VALUES (${tenant.id}::uuid, ${user.id}::uuid, 'ORGANIZATION', ${user.id}::uuid, ${user.id}::uuid)`;
        const profile = await admin.jurisdictionProfile.create({ data: {
          tenant_id: tenant.id, name: slug, scope: "PUBLIC_AGREEMENT", owner_notif_days: 5,
          notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15,
          daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [],
        } });
        const process = await admin.impoundProcess.create({ data: {
          tenant_id: tenant.id, profile_id: profile.id, origin_authority: "Autoridade",
          status: "IN_REMOVAL", vehicle_unidentified: true, unidentified_reason: "Aguardando vistoria",
          regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
          regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
          regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
        } });
        return { tenantId: tenant.id, userId: user.id, processId: process.id };
      }
      const a = await seed("A");
      const b = await seed("B");
      role = await createEphemeralRole(admin, connectionString);
      const service = new ChargeCommentsService(new PrismaCommentRepository(role.client));
      const actor = { tenantId: a.tenantId, userId: a.userId, roles: ["manager"] as const,
        permissions: ["charging:create", "charging:read"] as const };
      const created = await service.create(actor, a.processId, { body: "texto probatório", alert: true });
      assert.equal(created.body, "texto probatório");
      assert.equal(created.authorName, "A");
      assert.equal((await service.list(actor, a.processId)).length, 1);
      await assert.rejects(service.list(actor, b.processId), (error: any) => error.reason === "process_not_found");
      await assert.rejects(service.create(actor, b.processId, { body: "cruzado" }), (error: any) => error.reason === "process_not_found");
      // Cartão: o que chega ao banco já vai mascarado; o comentário antigo sai mascarado na leitura e não é regravado.
      const withCard = await service.create(actor, a.processId, { body: "pago 4111\n1111\n1111\n1111, proc. 0001234-56.2026.8.26.0100" });
      const safe = "pago ****\n****\n****\n1111, proc. 0001234-56.2026.8.26.0100";
      assert.equal(withCard.body, safe);
      const storedBody = async (id: string) => (await admin.processChargeComment.findFirstOrThrow({ where: { id } })).body;
      assert.equal(await storedBody(withCard.id), safe);
      const old = await admin.processChargeComment.create({ data: { tenant_id: a.tenantId, process_id: a.processId, author_user_id: a.userId, body: "antigo 4111 1111 1111 1111" } });
      const listed = await service.list(actor, a.processId);
      assert.equal(listed.find((item) => item.id === old.id)?.body, "antigo **** **** **** 1111");
      assert.equal(listed.find((item) => item.id === withCard.id)?.body, safe);
      assert.equal(await storedBody(old.id), "antigo 4111 1111 1111 1111");
      const source = await admin.impoundProcess.findUniqueOrThrow({ where: { id: a.processId } });
      const otherProcess = await admin.impoundProcess.create({ data: {
        tenant_id: a.tenantId, profile_id: source.profile_id, origin_authority: "Autoridade",
        vehicle_unidentified: true, unidentified_reason: "Aguardando vistoria", status: "IN_REMOVAL",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } });
      const charge = await admin.processCharge.create({ data: {
        tenant_id: a.tenantId, process_id: otherProcess.id, kind: "ADDITIONAL",
        unit_amount: "7.00", total_amount: "7.00",
      } });
      await assert.rejects(admin.$executeRaw`
        INSERT INTO process_charge_comments (tenant_id, process_id, author_user_id, body, charge_id)
        VALUES (${a.tenantId}::uuid, ${a.processId}::uuid, ${a.userId}::uuid, 'Observação', ${charge.id}::uuid)
      `, (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /23503/);
        assert.match(error.message, /process_charge_comments_charge_process_fkey/);
        return true;
      });
      const matching = await service.create(actor, otherProcess.id, { body: "Observação", chargeId: charge.id });
      assert.equal(matching.chargeId, charge.id);
      const directCross = await role.client.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${b.tenantId}, true)`;
        return tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM process_charge_comments WHERE tenant_id = ${a.tenantId}::uuid`;
      });
      assert.deepEqual(directCross, []);
      await assert.rejects(admin.$executeRaw`UPDATE process_charge_comments SET body = 'editado' WHERE id = ${created.id}::uuid`);
      await assert.rejects(admin.$executeRaw`DELETE FROM process_charge_comments WHERE id = ${created.id}::uuid`);
      await assert.rejects(admin.$executeRaw`INSERT INTO process_charge_comments (tenant_id, process_id, author_user_id, body)
        VALUES (${a.tenantId}::uuid, ${a.processId}::uuid, ${a.userId}::uuid, '')`);
    } finally {
      if (role) await role.drop();
      for (const tenantId of tenantIds) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          for (const table of ["process_charge_comments", "process_charges", "impound_processes", "jurisdiction_profiles", "user_access_scopes", "users"]) {
            await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
          }
          await tx.$executeRaw`DELETE FROM tenants WHERE id = ${tenantId}::uuid`;
        });
      }
      await admin.$disconnect();
    }
  });
}
