import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { PrismaClient } from "@prisma/client";
import { PrismaEmailChangeRepository } from "../src/modules/auth/repositories/email-change.repository.js";
import { cleanupIdentityFixture, createOrgWithUser } from "./helpers/auth-identity-fixture.js";
import { createCensusPrismaClient } from "./helpers/census-db.js";

// AJUSTE-PEQUENO-SEM-EMENDA (dado, G3 do voto jtrocaemail-2612): a confirmação reconfere a users.manage
// EFETIVA de quem pediu (o próprio predicado da rota: papéis + concessões − negações, fail-closed para
// inativo). O papel do fixture nascia nu; recebe a permissão como o bootstrap real da organização recebe
// (role_permissions). Sem mudança de regra nem de asserção.
const darUsersManageAoPapel = async (db: PrismaClient, roleId: string): Promise<void> => {
  const permissao = await db.permission.findUniqueOrThrow({ where: { key: "users.manage" } });
  await db.rolePermission.create({ data: { role_id: roleId, permission_id: permissao.id } });
};

test("confirmação muda usuário e credencial, revoga sessão e aceita o link uma vez", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatório");
  const db = createCensusPrismaClient(connectionString);
  const suffix = randomUUID();
  let tenantId: string | undefined;
  try {
    const org = await createOrgWithUser(db, { name: "Teste troca", slug: `troca-${suffix}`, email: `${suffix}@example.test`, password: "TesteSenha123!", roleKey: "tenant_admin" });
    await darUsersManageAoPapel(db, org.roleId);
    tenantId = org.tenantId;
    const target = await db.user.create({ data: { tenant_id: org.tenantId, name: "Pessoa teste", email: `alvo-${suffix}@example.test` } });
    await db.localAuthCredential.create({ data: { tenant_id: org.tenantId, user_id: target.id, email: target.email, password_hash: "fixture", password_algorithm: "fixture" } });
    const session = await db.authSession.create({ data: { tenant_id: org.tenantId, user_id: target.id, refresh_token_hash: suffix, expires_at: new Date(Date.now() + 3600000) } });
    const repo = new PrismaEmailChangeRepository(db);
    const hash = createHash("sha256").update(suffix).digest("hex");
    const email = `novo-${suffix}@example.test`;
    const now = new Date();
    const input = { tenantId: org.tenantId, userId: target.id, actorUserId: org.userId, newEmail: email };
    const previousHash = createHash("sha256").update(`previous-${suffix}`).digest("hex");
    const cancelledHash = createHash("sha256").update(`cancelled-${suffix}`).digest("hex");
    const expiredHash = createHash("sha256").update(`expired-${suffix}`).digest("hex");
    await repo.replace({ ...input, tokenHash: expiredHash, expiresAt: new Date(now.getTime() - 1) });
    assert.equal(await repo.confirm({ tenantId: org.tenantId, tokenHash: expiredHash, now }), false);
    await repo.replace({ ...input, tokenHash: cancelledHash, expiresAt: new Date(now.getTime() + 3600000) });
    await repo.cancel(org.tenantId, target.id, org.userId);
    assert.equal(await repo.confirm({ tenantId: org.tenantId, tokenHash: cancelledHash, now }), false);
    await repo.replace({ ...input, tokenHash: previousHash, expiresAt: new Date(now.getTime() + 3600000) });
    await assert.rejects(repo.replace({ ...input, actorUserId: target.id, tokenHash: hash, expiresAt: new Date(now.getTime() + 3600000) }), (error: unknown) => (error as { reason?: string }).reason === "self_change_forbidden");
    await repo.replace({ tenantId: org.tenantId, userId: target.id, actorUserId: org.userId, newEmail: email, tokenHash: hash, expiresAt: new Date(now.getTime() + 3600000) });
    assert.equal(await repo.confirm({ tenantId: org.tenantId, tokenHash: previousHash, now }), false);
    assert.equal(await repo.confirm({ tenantId: org.tenantId, tokenHash: hash, now }), true);
    assert.equal(await repo.confirm({ tenantId: org.tenantId, tokenHash: hash, now }), false);
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: target.id } })).email, email);
    assert.equal((await db.localAuthCredential.findUniqueOrThrow({ where: { tenant_id_user_id: { tenant_id: org.tenantId, user_id: target.id } } })).email, email);
    assert.ok((await db.authSession.findUniqueOrThrow({ where: { id: session.id } })).revoked_at);
  } finally {
    if (tenantId) await cleanupIdentityFixture(db, [tenantId]);
    await db.$disconnect();
  }
});

test("pedidos concorrentes e confirmação concorrente preservam um único pedido ativo", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatório");
  const db = createCensusPrismaClient(connectionString);
  const suffix = randomUUID();
  let tenantId: string | undefined;
  try {
    const org = await createOrgWithUser(db, { name: "Teste concorrência", slug: `troca-corrida-${suffix}`, email: `${suffix}@example.test`, password: "TesteSenha123!", roleKey: "tenant_admin" });
    await darUsersManageAoPapel(db, org.roleId);
    tenantId = org.tenantId;
    const target = await db.user.create({ data: { tenant_id: org.tenantId, name: "Pessoa teste", email: `alvo-${suffix}@example.test` } });
    const repo = new PrismaEmailChangeRepository(db);
    const now = new Date();
    const hashes = ["a", "b", "c"].map((part) => createHash("sha256").update(`${part}-${suffix}`).digest("hex"));
    const input = { tenantId: org.tenantId, userId: target.id, actorUserId: org.userId, expiresAt: new Date(now.getTime() + 3600000) };
    await Promise.all(hashes.slice(0, 2).map((tokenHash, index) => repo.replace({ ...input, tokenHash, newEmail: `novo${index}-${suffix}@example.test` })));
    const results = await Promise.all(hashes.slice(0, 2).map((tokenHash) => repo.confirm({ tenantId: org.tenantId, tokenHash, now })));
    assert.equal(results.filter(Boolean).length, 1);

    const oldHash = hashes[2]!;
    await repo.replace({ ...input, tokenHash: oldHash, newEmail: `antigo-${suffix}@example.test` });
    const nextHash = createHash("sha256").update(`d-${suffix}`).digest("hex");
    await Promise.all([
      repo.replace({ ...input, tokenHash: nextHash, newEmail: `final-${suffix}@example.test` }),
      repo.confirm({ tenantId: org.tenantId, tokenHash: oldHash, now }),
    ]);
    assert.equal(await repo.confirm({ tenantId: org.tenantId, tokenHash: oldHash, now }), false);
    assert.equal(await repo.confirm({ tenantId: org.tenantId, tokenHash: nextHash, now }), true);
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: target.id } })).email, `final-${suffix}@example.test`);
  } finally {
    if (tenantId) await cleanupIdentityFixture(db, [tenantId]);
    await db.$disconnect();
  }
});

test("endereço ocupado depois do pedido deixa confirmação e sessão intactas", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatório");
  const db = createCensusPrismaClient(connectionString);
  const suffix = randomUUID();
  let tenantId: string | undefined;
  try {
    const org = await createOrgWithUser(db, { name: "Teste conflito", slug: `troca-conflito-${suffix}`, email: `${suffix}@example.test`, password: "TesteSenha123!", roleKey: "tenant_admin" });
    await darUsersManageAoPapel(db, org.roleId);
    tenantId = org.tenantId;
    const target = await db.user.create({ data: { tenant_id: tenantId, name: "Pessoa", email: `alvo-${suffix}@example.test` } });
    const session = await db.authSession.create({ data: { tenant_id: tenantId, user_id: target.id, refresh_token_hash: suffix, expires_at: new Date(Date.now() + 3600000) } });
    const repo = new PrismaEmailChangeRepository(db);
    const tokenHash = createHash("sha256").update(suffix).digest("hex");
    const email = `ocupado-${suffix}@example.test`;
    await repo.replace({ tenantId, userId: target.id, actorUserId: org.userId, newEmail: email, tokenHash, expiresAt: new Date(Date.now() + 3600000) });
    await db.user.create({ data: { tenant_id: tenantId, name: "Outra pessoa", email } });
    await assert.rejects(repo.confirm({ tenantId, tokenHash, now: new Date() }), (error: any) => error.statusCode === 409 && error.reason === "email_already_used");
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: target.id } })).email, target.email);
    assert.equal((await db.authSession.findUniqueOrThrow({ where: { id: session.id } })).revoked_at, null);
    const changes = await db.$queryRaw<Array<{ used_at: Date | null }>>`SELECT used_at FROM user_email_changes WHERE tenant_id = ${tenantId}::uuid AND token_hash = ${tokenHash}`;
    assert.equal(changes[0]?.used_at, null);
  } finally {
    if (tenantId) await cleanupIdentityFixture(db, [tenantId]);
    await db.$disconnect();
  }
});
