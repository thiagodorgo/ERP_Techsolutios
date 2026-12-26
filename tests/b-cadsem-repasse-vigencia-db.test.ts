import "dotenv/config";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório para o teste de banco");

test("perfil não publica partes de outro pátio ou sem conta confirmada", async () => {
  const db = createPrismaClient(url);
  const role = await createEphemeralRole(db, url);
  const tenantId = randomUUID(), userId = randomUUID(), yardA = randomUUID(), yardB = randomUUID(), suffix = randomUUID();
  try {
    await db.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,'Organização',$2)", tenantId, `f18-${suffix}`);
    await db.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,'Usuário',$3)", userId, tenantId, `f18-${suffix}@example.test`);
  await db.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by,updated_at) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid,now())", tenantId, userId);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: tenantId, userId: userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
    await db.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,name,address) VALUES ($1::uuid,$3::uuid,'A','Endereço'),($2::uuid,$3::uuid,'B','Endereço')", yardA, yardB, tenantId);
    const actor = { tenantId, userId };
    const service = new PayoutService(new RlsPrismaPayoutRepository(role.client));
    await assert.rejects(service.createRecipient(actor, { yardId: yardA, displayName: "Sem vigência" }), { statusCode: 422, reason: "payout_recipient_vigency_required" });
    const other = await service.createRecipient(actor, { yardId: yardB, displayName: "Outro", effectiveFrom: "2026-01-01", paymentAccountRef: "conta" });
    await assert.rejects(service.createRecipient(actor, { yardId: yardB, displayName: "Outro", effectiveFrom: "2026-01-01" }), { statusCode: 409, reason: "payout_recipient_name_exists" });
    await service.confirmRecipientAccount(actor, other.id);
    const pending = await service.createRecipient(actor, { yardId: yardA, displayName: "Pendente", effectiveFrom: "2026-01-01" });
    const publish = (recipientId: string) => service.publishYardPayoutProfile(actor, { yardId: yardA, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId, percentage: "100" }] });
    await assert.rejects(publish(other.id), { reason: "payout_share_recipient_out_of_yard", statusCode: 422 });
    await assert.rejects(publish(pending.id), { reason: "payout_share_recipient_not_confirmed", statusCode: 422 });
    assert.equal(await db.yardPayoutProfile.count({ where: { tenant_id: tenantId, yard_id: yardA } }), 0);
  } finally {
    await role.drop();
    await db.$disconnect();
  }
});
