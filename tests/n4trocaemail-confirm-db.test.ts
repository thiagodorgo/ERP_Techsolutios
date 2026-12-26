import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { PrismaEmailChangeRepository } from "../src/modules/auth/repositories/email-change.repository.js";
import { cleanupIdentityFixture, createOrgWithUser } from "./helpers/auth-identity-fixture.js";

test("confirmação muda usuário e credencial, revoga sessão e aceita o link uma vez", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatório");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const suffix = randomUUID();
  let tenantId: string | undefined;
  try {
    const org = await createOrgWithUser(db, { name: "Teste troca", slug: `troca-${suffix}`, email: `${suffix}@example.test`, password: "TesteSenha123!" });
    tenantId = org.tenantId;
    const session = await db.authSession.create({ data: { tenant_id: org.tenantId, user_id: org.userId, refresh_token_hash: suffix, expires_at: new Date(Date.now() + 3600000) } });
    const repo = new PrismaEmailChangeRepository(db);
    const hash = createHash("sha256").update(suffix).digest("hex");
    const email = `novo-${suffix}@example.test`;
    const now = new Date();
    await repo.replace({ tenantId: org.tenantId, userId: org.userId, actorUserId: org.userId, newEmail: email, tokenHash: hash, expiresAt: new Date(now.getTime() + 3600000) });
    assert.equal(await repo.confirm({ tenantId: org.tenantId, tokenHash: hash, now }), true);
    assert.equal(await repo.confirm({ tenantId: org.tenantId, tokenHash: hash, now }), false);
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: org.userId } })).email, email);
    assert.equal((await db.localAuthCredential.findUniqueOrThrow({ where: { tenant_id_user_id: { tenant_id: org.tenantId, user_id: org.userId } } })).email, email);
    assert.ok((await db.authSession.findUniqueOrThrow({ where: { id: session.id } })).revoked_at);
  } finally {
    if (tenantId) await cleanupIdentityFixture(db, [tenantId]);
    await db.$disconnect();
  }
});
