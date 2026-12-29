import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaImpoundPaymentRecoveryRepository } from "../src/modules/impound-payments/impound-payment.recovery.prisma.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
const configuredDatabaseUrl = process.env.DATABASE_URL;
assert.ok(configuredDatabaseUrl, "DATABASE_URL é obrigatória.");
const databaseUrl = configuredDatabaseUrl;
const admin = createPrismaClient(databaseUrl);
test.after(() => admin.$disconnect());

const created = new Date("2027-01-30T12:00:00Z");
const expires = new Date("2027-02-02T13:00:00Z");
const due = new Date("2027-02-02T11:30:00Z");

async function seed(db: typeof admin, nextCheckAt: Date, tenantId?: string) {
  const mark = randomUUID();
  const tenant = tenantId ?? (await db.tenant.create({ data: { name: mark, slug: mark }, select: { id: true } })).id;
  return withTenantRls(db, tenant, async tx => {
    const [actor] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email, status)
      VALUES (${tenant}::uuid, 'Operador', ${mark + "@example.invalid"}, 'active') RETURNING id
    `;
    const [account] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO financial_accounts (tenant_id, name) VALUES (${tenant}::uuid, ${mark}) RETURNING id
    `;
    const fixtureBranchId = await insertFilialSql(tx, tenant);
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, name, address, financial_account_id, branch_id)
      VALUES (${tenant}::uuid, ${mark}, 'Rua', ${account.id}::uuid, ${fixtureBranchId}::uuid) RETURNING id
    `;
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${tenant}::uuid, ${mark}, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id
    `;
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status)
      VALUES (${tenant}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Autoridade', true, 'Aguardando vistoria', 'ACTIVE_CUSTODY') RETURNING id
    `;
    const connection = (await tx.paymentConnection.findFirst({ where: { tenant_id: tenant, provider: "stripe" } })) ??
      (await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO payment_connections (tenant_id, provider, scope, methods)
        VALUES (${tenant}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id
      `)[0];
    await tx.$executeRaw`
      INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
      VALUES (${connection.id}::uuid, ${tenant}::uuid, 'payment', 'stripe', 'sandbox', 'Stripe teste', 'active', gen_random_uuid())
      ON CONFLICT (id) DO NOTHING
    `;
    const [intent] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_payment_intents (tenant_id, process_id, amount, methods, payer_name, payer_document,
        provider, payment_connection_id, expires_at, settled_charge_ids, created_by, created_at)
      VALUES (${tenant}::uuid, ${process.id}::uuid, 11, ARRAY['pix'], 'Pagador', '00000000000',
        'stripe', ${connection.id}::uuid, ${expires}, ARRAY[]::uuid[], ${actor.id}::uuid, ${created}) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id, next_check_at, created_at)
      VALUES (${intent.id}::uuid, ${tenant}::uuid, 'stripe', ${connection.id}::uuid, ${nextCheckAt}, ${created})
    `;
    return { tenant, actor, intent, yard };
  });
}

test("CA-7: revisão permanece sem público e entrega uma vez após atribuição", async t => {
  const role = await createEphemeralRole(admin, databaseUrl);
  t.after(() => role.drop());
  const db = role.client;
  const { tenant, actor, intent, yard } = await seed(db, due);
  const repo = new PrismaImpoundPaymentRecoveryRepository(db);
  const where = { tenant_id: tenant, intent_id: intent.id };
  const snapshot = () => withTenantRls(db, tenant, async tx => ({
    ref: await tx.impoundPaymentRef.findFirstOrThrow({ where }),
    intent: await tx.impoundPaymentIntent.findFirstOrThrow({ where: { tenant_id: tenant, id: intent.id } }),
  }));
  await withTenantRls(db, tenant, async tx => {
    await tx.impoundPaymentRef.updateMany({ where, data: {
      recovery_review_reason: "event_unproven", recovery_closed_at: due, next_check_at: null,
    } });
  });
  const before = await snapshot();
  const inbox = () => withTenantRls(db, tenant, tx => tx.notification.findMany({
    where: { tenant_id: tenant, type: "impound.payment_review" },
  }));
  await repo.notifyReviews(tenant);
  assert.deepEqual(await inbox(), []);
  await withTenantRls(db, tenant, async tx => {
    const finance = await tx.role.create({ data: { key: "finance", scope: "tenant", tenant_id: tenant, name: "Financeiro" } });
    await tx.userRoleAssignment.create({ data: { tenant_id: tenant, user_id: actor.id, role_id: finance.id } });
    await tx.userAccessScope.create({ data: {
      tenant_id: tenant, user_id: actor.id, scope_type: "YARD", yard_id: yard.id,
      created_by: actor.id, updated_by: actor.id,
    } });
  });
  await repo.notifyReviews(tenant);
  await repo.notifyReviews(tenant);
  const rows = await inbox();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].recipient_user_id, actor.id);
  assert.equal(rows[0].action_url, null);
  assert.deepEqual(rows[0].metadata, {});
  assert.deepEqual(await snapshot(), before);
});
