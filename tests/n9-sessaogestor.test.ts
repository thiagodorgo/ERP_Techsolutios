import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { createAuthRouter } from "../src/modules/auth/routes/auth.routes.js";
import { createSessionAdminRouter } from "../src/modules/auth/routes/session-admin.routes.js";
import { AccountSecurityService, type AccountSecurityRepository } from "../src/modules/auth/services/account-security.service.js";
import { SessionAdminService } from "../src/modules/auth/services/session-admin.service.js";
import { signAccessToken } from "../src/modules/auth/index.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { CoreSaasError } from "../src/modules/core-saas/types/core-saas.types.js";
import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";

const tenantId = randomUUID();
const groupId = randomUUID();
const identityId = randomUUID();
const ordinaryIdentity = randomUUID();
const manager = randomUUID();
const admin = randomUUID();
const ordinary = randomUUID();
const hidden = randomUUID();

for (const operation of ["revoke", "invite"] as const) {
  test(`N9 · ${operation} · alcance, proteção e auditoria do gestor`, async (t) => {
    const scopes = getMemoryUserAccessScopeStoreForTests();
    const sessions = new Map<string, string>([manager, ordinary, hidden].map((id) => [id, randomUUID()]));
    const writes: string[] = [];
    const deliveries: string[] = [];
    const audits: { action: string; entity_id: string; actor_user_id: string; metadata: Record<string, unknown> }[] = [];
    let probes = 0;
    let failAudit = false;
    let changedLink = false;
    const audit = () => ({
      create: async (data: typeof audits[number]) => {
        if (failAudit) throw new Error("Falha de auditoria");
        audits.push(data);
        return { ...data, id: randomUUID(), created_at: new Date() };
      },
    });
    const tx = {
      $executeRaw: async () => 1,
      // Ninguém aqui foi designado para confirmar troca de provedor: a recusa vem da gestão do grupo.
      providerChangeConfirmer: { findFirst: async () => null },
      $queryRaw: async (parts: TemplateStringsArray, ...values: string[]) => {
        const sql = parts.join("?");
        if (sql.includes("FROM users") && sql.includes("FOR NO KEY UPDATE")) return [{ id: values[1] }];
        if (sql.includes("FROM trusted_browsers")) return [];
        if (sql.includes("economic_group_members")) {
          probes++;
          return [{ tenantId, groupId, validFrom: "2000-01-01", validTo: null }];
        }
        if (sql.includes("FROM economic_groups")) return [{ id: groupId }];
        if (sql.includes("current_setting")) return [{ tenantId, identityId: null }];
        if (sql.includes("FROM auth_identity_links")) {
          if (changedLink && sql.includes("FOR UPDATE")) return [{ identity_id: identityId }];
          return [{ identity_id: values[1] === ordinary ? ordinaryIdentity : identityId }];
        }
        if (sql.includes("FROM economic_group_managers")) {
          return values[0] === identityId ? [{ identityId }] : [];
        }
        throw new Error(sql);
      },
      authSession: {
        findFirst: async ({ where }: { where: { id: string } }) => {
          const user = [...sessions].find(([, id]) => id === where.id);
          return user ? { user_id: user[0] } : null;
        },
        updateMany: async ({ where }: { where: { id: string } }) => {
          writes.push(where.id);
          return { count: 1 };
        },
      },
    };
    const sessionService = new SessionAdminService(
      async (_tenant, work) => work(tx as never),
      audit as never,
      async (_tx, _actor, userId) => ({ read: userId !== hidden, manage: userId !== hidden }),
    );
    const repository = {
      runInvitationUnit: async (_input: object, work: (repo: unknown, client: unknown, writer: unknown) => Promise<unknown>) => work(repository, tx, audit()),
      readPasswordSetupState: async () => "provisional",
      findSecurityUserById: async (_tenant: string, userId: string) => ({
        tenantId, userId, email: "alvo@example.test", userStatus: "active", tenantStatus: "active",
      }),
      replaceInvitation: async ({ userId }: { userId: string }) => { writes.push(userId); },
    };
    const security = new AccountSecurityService(repository as unknown as AccountSecurityRepository, {
      isAvailable: () => true,
      deliverInvitation: async ({ userId }) => { deliveries.push(userId); },
      deliverPasswordRecovery: async () => {},
    }, "test-secret-for-invitation-only-123456");
    const app = express();
    app.use("/auth", createAuthRouter({
      getAccountSecurityService: async () => security,
      getCoreSaasService: async () => ({
        getUserForTenant: (id: string) => {
          if (!sessions.has(id)) throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", "Missing");
        },
      }) as never,
      resolvePersistentAuthorization: async () => ({ roles: ["tenant_admin"], permissions: ["users.manage"] }) as never,
    }));
    app.use(attachAuthenticatedActor(), createSessionAdminRouter(async () => sessionService));
    const server = app.listen(0, "127.0.0.1");
    t.after(async () => {
      scopes.reset();
      await closeServer(server);
    });
    const base = await getBaseUrl(server);
    async function call(userId: string, target: string, role = "tenant_admin") {
      const token = await signAccessToken({ tenant_id: tenantId, user_id: userId, email: "ator@example.test", roles: [role] });
      const path = operation === "revoke" ? `/sessions/${sessions.get(target) ?? target}/revoke` : `/auth/users/${target}/invite`;
      return requestJson(base, path, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: {} });
    }
    for (const userId of [admin, manager]) {
      await scopes.replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
    }
    await scopes.replace({ tenantId, userId: admin, actorUserId: admin, scopes: [{ scopeType: "BRANCH", resourceId: randomUUID() }] });
    const absent = await call(admin, randomUUID());
    const invisible = await call(admin, hidden);
    assert.equal(absent.status, 404);
    assert.deepEqual(invisible, absent);
    assert.equal(probes, 0);
    await scopes.replace({ tenantId, userId: admin, actorUserId: admin, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
    const denied = await call(admin, manager);
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.error?.reason, "target_not_manageable");
    assert.deepEqual(writes, []);
    assert.deepEqual(deliveries, []);
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.actor_user_id, admin);
    assert.equal(audits[0]!.entity_id, manager);
    assert.equal(audits[0]!.action, operation === "revoke" ? "user.session_revoke_denied" : "user.invitation_resend_denied");
    assert.equal(audits[0]!.metadata.outcome, "denied");
    assert.equal(audits[0]!.metadata.reason, "target_not_manageable");
    failAudit = true;
    assert.equal((await call(admin, manager)).status, 503);
    assert.deepEqual(writes, []);
    assert.deepEqual(deliveries, []);
    failAudit = false;
    changedLink = true;
    assert.equal((await call(admin, ordinary)).status, 503);
    assert.deepEqual(writes, []);
    assert.deepEqual(deliveries, []);
    changedLink = false;
    const success = operation === "revoke" ? 200 : 202;
    assert.equal((await call(admin, ordinary)).status, success);
    assert.equal((await call(manager, manager)).status, success);
    assert.deepEqual(writes, [ordinary, manager].map((id) => operation === "revoke" ? sessions.get(id) : id));
    assert.deepEqual(deliveries, operation === "invite" ? [ordinary, manager] : []);
    assert.equal((await call(admin, manager, "platform_admin")).status, success);
  });
}
