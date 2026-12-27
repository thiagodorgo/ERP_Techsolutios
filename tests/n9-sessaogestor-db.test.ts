import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import express from "express";

import {
  cleanupIdentityFixture, closeServer, createEphemeralRole, createOrgWithUser, getBaseUrl, requestJson,
} from "./helpers/auth-identity-fixture.js";

test("N9 · sessões e convites do gestor em duas organizações do grupo e uma externa", { timeout: 180_000 }, async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "O teste exige PostgreSQL migrado");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin = createPrismaClient(url);
  const runtime = await createEphemeralRole(admin, url);
  const client = runtime.client;
  (globalThis as { prisma?: PrismaClient }).prisma = client;
  const tenantIds: string[] = [];
  const roleIds: string[] = [];
  const groupIds: string[] = [];
  let server: Server | undefined;
  try {
    assert.deepEqual(await client.$queryRaw`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `, [{ rolsuper: false, rolbypassrls: false }]);

    const [
      { signAccessToken, createAuthRouter }, { attachAuthenticatedActor }, { createSessionAdminRouter },
      { AccountSecurityService }, { PrismaAccountSecurityRepository }, { PrismaCoreSaasService },
      { PrismaCoreSaasStore }, repos, { createPersistentAuthorizationResolver },
    ] = await Promise.all([
      import("../src/modules/auth/index.js"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/routes/session-admin.routes.js"),
      import("../src/modules/auth/services/account-security.service.js"),
      import("../src/modules/auth/repositories/account-security.repository.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
    ]);
    const core = new PrismaCoreSaasService(new PrismaCoreSaasStore(
      client, new repos.TenantRepository(client), new repos.UserRepository(client),
      new repos.RoleRepository(client), new repos.UserRoleRepository(client), new repos.AuditLogRepository(client),
    ), client);
    const deliveries: string[] = [];
    const security = new AccountSecurityService(new PrismaAccountSecurityRepository(client), {
      isAvailable: () => true,
      deliverInvitation: async ({ userId }) => { deliveries.push(userId); },
      deliverPasswordRecovery: async () => {},
    }, "test-secret-for-invitation-only-123456");
    const app = express();
    app.use("/auth", createAuthRouter({
      getCoreSaasService: async () => core,
      getAccountSecurityService: async () => security,
      resolvePersistentAuthorization: createPersistentAuthorizationResolver(client),
    }));
    app.use(attachAuthenticatedActor(), createSessionAdminRouter());
    server = app.listen(0, "127.0.0.1");
    const base = await getBaseUrl(server);
    const platform = await admin.tenant.upsert({
      where: { slug: "platform" }, create: { slug: "platform", name: "Platform" }, update: {},
    });
    const identity = await admin.authIdentity.create({ data: { id: randomUUID() } });
    const group = await admin.economicGroup.create({ data: { name: randomUUID() } });
    groupIds.push(group.id);
    await admin.economicGroupManager.create({
      data: { tenant_id: platform.id, group_id: group.id, identity_id: identity.id },
    });
    const permissions = await Promise.all(["users.manage", "sessions:revoke"].map((key) =>
      admin.permission.upsert({ where: { key }, create: { key, description: key }, update: {} }),
    ));

    async function organization(member: boolean) {
      const slug = "n9-" + randomUUID();
      const org = await createOrgWithUser(admin, {
        name: slug, slug, roleKey: "tenant_admin", email: slug + "@example.test", password: "Teste-N9-123456!",
      });
      tenantIds.push(org.tenantId);
      roleIds.push(org.roleId);
      const tenant_id = org.tenantId;
      if (member) {
        await admin.economicGroupMember.create({
          data: { tenant_id, group_id: group.id, valid_from: new Date("2000-01-01") },
        });
        await admin.authIdentityLink.create({
          data: { tenant_id, user_id: org.userId, identity_id: identity.id, attached_via: "backfill" },
        });
      }
      await admin.rolePermission.createMany({
        data: permissions.map(({ id }) => ({ role_id: org.roleId, permission_id: id })),
      });
      const actor = await admin.user.create({
        data: { tenant_id, name: "Administração", email: "admin-" + slug + "@example.test" },
      });
      await admin.userRoleAssignment.create({ data: { tenant_id, user_id: actor.id, role_id: org.roleId } });
      await admin.userAccessScope.createMany({
        data: [actor.id, org.userId].map((user_id) => ({
          tenant_id, user_id, scope_type: "ORGANIZATION", created_by: user_id, updated_by: user_id,
        })),
      });
      const target = { tenant_id, user_id: org.userId };
      await admin.localAuthCredential.updateMany({ where: target, data: { must_change_password: true } });
      const expires_at = new Date(Date.now() + 600_000);
      const hash = () => createHash("sha256").update(randomUUID()).digest("hex");
      const session = await admin.authSession.create({ data: { ...target, expires_at, refresh_token_hash: hash() } });
      const login = await admin.authSession.create({
        data: { tenant_id, user_id: actor.id, expires_at, refresh_token_hash: hash() },
      });
      const token = await signAccessToken({
        tenant_id, user_id: actor.id, email: actor.email, roles: ["tenant_admin"], session_id: login.id,
      });
      const invitation = await admin.userInvitation.create({
        data: { ...target, email: org.email, expires_at, token_hash: hash(), created_by: actor.id },
      });
      const snapshot = () => Promise.all([
        admin.authSession.findFirstOrThrow({ where: { ...target, id: session.id } }),
        admin.userInvitation.findMany({ where: target, orderBy: { id: "asc" } }),
      ]);
      return { tenant_id, actor, token, session, invitation, target, snapshot };
    }

    const first = await organization(true);
    const second = await organization(true);
    const outside = await organization(false);
    const paths = (org: typeof first) => [
      `/sessions/${org.session.id}/revoke`, `/auth/users/${org.target.user_id}/invite`,
    ];
    const call = (org: typeof first, path: string) => requestJson(base, path, {
      method: "POST", headers: { authorization: `Bearer ${org.token}` }, body: {},
    });
    const before = await Promise.all([first.snapshot(), second.snapshot()]);
    for (const org of [first, second]) {
      for (const path of paths(org)) {
        const response = await call(org, path);
        assert.equal(response.status, 403, JSON.stringify(response.body));
        assert.equal(response.body.error?.reason, "target_not_manageable");
      }
      const denied = await admin.auditLog.findMany({
        where: { tenant_id: org.tenant_id, actor_user_id: org.actor.id, entity: "user", entity_id: org.target.user_id },
      });
      assert.deepEqual(denied.map(({ action }) => action).sort(), ["user.invitation_resend_denied", "user.session_revoke_denied"]);
      for (const entry of denied) {
        assert.match(JSON.stringify(entry.metadata), /"outcome":"denied"/);
        assert.match(JSON.stringify(entry.metadata), /"reason":"target_not_manageable"/);
      }
    }
    for (const path of paths(first)) {
      const response = await call(outside, path);
      assert.equal(response.status, 404);
      assert.deepEqual(response, await call(outside, path.replace(/[-a-f0-9]{36}/, randomUUID())));
    }
    assert.deepEqual(await Promise.all([first.snapshot(), second.snapshot()]), before);
    assert.deepEqual(deliveries, []);
    const [revoke, invite] = paths(outside);
    assert.equal((await call(outside, revoke!)).status, 200);
    assert.equal((await call(outside, invite!)).status, 202);
    assert.deepEqual(deliveries, [outside.target.user_id]);
    const [revoked, invitations] = await outside.snapshot();
    assert.ok(revoked.revoked_at);
    assert.equal(invitations.length, 2);
    assert.ok(invitations.find(({ id }) => id === outside.invitation.id)?.revoked_at);
    assert.equal(invitations.filter(({ revoked_at }) => revoked_at === null).length, 1);
  } finally {
    if (server) await closeServer(server);
    try {
      await admin.economicGroupManager.deleteMany({ where: { group_id: { in: groupIds } } });
      await admin.economicGroupMember.deleteMany({ where: { group_id: { in: groupIds } } });
      await admin.economicGroup.deleteMany({ where: { id: { in: groupIds } } });
      await admin.userInvitation.deleteMany({ where: { tenant_id: { in: tenantIds } } });
      await admin.rolePermission.deleteMany({ where: { role_id: { in: roleIds } } });
      await cleanupIdentityFixture(admin, tenantIds);
    } finally {
      await runtime.drop();
      await admin.$disconnect();
    }
  }
});
