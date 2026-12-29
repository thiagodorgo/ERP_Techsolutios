import "dotenv/config";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const url = process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório para o teste de banco");

test("T-60/T-82: repasse com vigência e perfil com recebedor confirmado do próprio pátio", async () => {
  const db = createPrismaClient(url);
  const role = await createEphemeralRole(db, url);
  const tenantId = randomUUID(), userId = randomUUID(), yardA = randomUUID(), yardB = randomUUID(), suffix = randomUUID();
  try {
    await db.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,'Organização',$2)", tenantId, `f18-${suffix}`);
    await db.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,'Usuário',$3)", userId, tenantId, `f18-${suffix}@example.test`);
  await db.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by,updated_at) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid,now())", tenantId, userId);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: tenantId, userId: userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
    const branchId = await insertFilialSql(db, tenantId);
    await db.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,name,address,branch_id) VALUES ($1::uuid,$3::uuid,'A','Endereço',$4::uuid),($2::uuid,$3::uuid,'B','Endereço',$4::uuid)", yardA, yardB, tenantId, branchId);
    const actor = { tenantId, userId };
    const service = new PayoutService(new RlsPrismaPayoutRepository(role.client));
    await assert.rejects(service.createRecipient(actor, { yardId: yardA, displayName: "Sem vigência" }), { statusCode: 422, reason: "payout_recipient_vigency_required" });
    const other = await service.createRecipient(actor, { yardId: yardB, displayName: "Outro", effectiveFrom: "2026-01-01", paymentAccountRef: "conta" });
    await assert.rejects(service.createRecipient(actor, { yardId: yardB, displayName: "Outro", paymentAccountRef: "conta-sintetica", effectiveFrom: "2026-01-01" }), { statusCode: 409, reason: "payout_recipient_name_exists" });
    await service.confirmRecipientAccount(actor, other.id);
    const ruleInput = { yardId: yardB, recipientId: other.id, scope: "YARD" as const, percentage: "10", reason: "Vigência expressa" };
    const noRules = { tenant_id: tenantId, yard_id: yardB };
    await assert.rejects(service.createDraftRule(actor, ruleInput), { statusCode: 422, reason: "payout_rule_vigency_required" });
    assert.equal(await db.payoutRule.count({ where: noRules }), 0);
    const date = new Date("2026-01-01T00:00:00Z");
    const draft = await service.createDraftRule(actor, { ...ruleInput, effectiveFrom: date });
    const stored = await db.payoutRule.findUniqueOrThrow({ where: { id: draft.id } });
    assert.equal(stored.status, "DRAFT");
    assert.deepEqual(stored.effective_from, date);
    const pending = await service.createRecipient(actor, { yardId: yardA, displayName: "Pendente", paymentAccountRef: "conta-sintetica", effectiveFrom: "2026-01-01" });
    const publish = (recipientId: string) => service.publishYardPayoutProfile(actor, { yardId: yardA, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId, percentage: "100" }] });
    await assert.rejects(publish(other.id), { reason: "payout_share_recipient_out_of_yard", statusCode: 422 });
    await assert.rejects(publish(pending.id), { reason: "payout_share_recipient_not_confirmed", statusCode: 422 });
    const where = { tenant_id: tenantId, yard_id: yardA };
    assert.equal(await db.yardPayoutProfile.count({ where }), 0);

    await service.confirmRecipientAccount(actor, pending.id, "conta-opaca");
    const activeProfile = await publish(pending.id);
    await assert.rejects(publish(other.id), { reason: "payout_share_recipient_out_of_yard", statusCode: 422 });
    assert.equal(await db.yardPayoutProfile.count({ where }), 1);
    assert.equal((await db.yardPayoutProfile.findFirstOrThrow({ where: { ...where, status: "ACTIVE" } })).id, activeProfile.id);
  } finally {
    await role.drop();
    await db.$disconnect();
  }
});
