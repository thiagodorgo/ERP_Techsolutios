import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { cleanupIdentityFixture, closeServer, createEphemeralRole, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import type { Role } from "../src/modules/core-saas/permissions/catalog.js";

const connectionString = process.env.DATABASE_URL;
const grantPermission = "users.read";

if (!connectionString) {
  test("T-6 · exige Postgres migrado", { skip: "Defina DATABASE_URL." }, () => {});
} else {
  test("T-6 · proteção do gestor do grupo nas rotas de usuários", { timeout: 180_000 }, async (t) => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.LOG_LEVEL ??= "silent";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString);
    const runtime = await createEphemeralRole(admin, connectionString);
    (globalThis as { prisma?: PrismaClient }).prisma = runtime.client;
    const tenantIds: string[] = [];
    const groupIds: string[] = [];
    let server: Server | undefined;

    try {
      const posture = await runtime.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
        SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
      `;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const [{ createApp }, { signAccessToken }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos] = await Promise.all([
        import("../src/app.js"),
        import("../src/modules/auth/index.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/core-saas/repositories/index.js"),
      ]);
      const client = runtime.client;
      const store = new PrismaCoreSaasStore(
        client,
        new repos.TenantRepository(client),
        new repos.UserRepository(client),
        new repos.RoleRepository(client),
        new repos.UserRoleRepository(client),
        new repos.AuditLogRepository(client),
      );
      server = createApp(new PrismaCoreSaasService(store, client)).listen(0, "127.0.0.1");
      const base = await getBaseUrl(server);

      const permissions = new Map<string, string>();
      for (const key of ["users.manage", "users:grant_organization_view", grantPermission]) {
        const permission = await admin.permission.upsert({ where: { key }, create: { key, description: key }, update: {} });
        permissions.set(key, permission.id);
      }
      const viewRole = await ensureSharedGlobalRole(admin, { key: "organization_view" });
      await ensureSharedGlobalRole(admin, { key: "operator" });
      const platform = await admin.tenant.upsert({
        where: { slug: "platform" },
        create: { slug: "platform", name: "Platform" },
        update: {},
      });

      async function fixture(mark: "live" | "other" | "revoked" | "ended" | "deleted", options: {
        hasView?: boolean;
        invisible?: boolean;
        self?: boolean;
      } = {}) {
        const suffix = randomUUID();
        const tenant = await admin.tenant.create({ data: { name: "Organização de teste", slug: "t6-" + suffix } });
        const tenantId = tenant.id;
        tenantIds.push(tenantId);
        const group = await admin.economicGroup.create({
          data: { name: "Grupo " + suffix, deleted_at: mark === "deleted" ? new Date() : null },
        });
        groupIds.push(group.id);
        await admin.economicGroupMember.create({
          data: {
            tenant_id: tenantId,
            group_id: group.id,
            valid_from: new Date("2000-01-01"),
            valid_to: mark === "ended" ? new Date("2000-01-02") : null,
          },
        });
        let markGroupId = group.id;
        if (mark === "other") {
          const other = await admin.economicGroup.create({ data: { name: "Outro grupo " + suffix } });
          groupIds.push(other.id);
          markGroupId = other.id;
        }

        const branches = await admin.branch.createManyAndReturn({
          data: ["A", "B"].map((code) => ({ tenant_id: tenantId, name: code, code })),
        });
        const branchA = branches.find(({ code }) => code === "A")!.id;
        const branchB = branches.find(({ code }) => code === "B")!.id;
        const roles = new Map<Role, string>();
        for (const key of ["tenant_admin", "platform_admin", "field_technician"] as const) {
          const role = await admin.role.create({ data: { tenant_id: tenantId, key, name: key, scope: key === "platform_admin" ? "platform" : "tenant" } });
          roles.set(key, role.id);
          if (key === "tenant_admin" || key === "platform_admin") {
            await admin.rolePermission.createMany({
              data: ["users.manage", "users:grant_organization_view", grantPermission].map((permission) => ({
                role_id: role.id, permission_id: permissions.get(permission)!,
              })),
            });
          }
        }
        async function addUser(name: string, keys: Role[], branchId: string | null) {
          const email = name + "-" + suffix + "@example.test";
          const user = await admin.user.create({ data: { tenant_id: tenantId, name, email } });
          await admin.userRoleAssignment.createMany({
            data: keys.map((key) => ({ tenant_id: tenantId, user_id: user.id, role_id: roles.get(key)! })),
          });
          await admin.userAccessScope.create({
            data: {
              tenant_id: tenantId, user_id: user.id, scope_type: branchId ? "BRANCH" : "ORGANIZATION",
              branch_id: branchId, created_by: user.id, updated_by: user.id,
            },
          });
          const session = await admin.authSession.create({
            data: {
              tenant_id: tenantId, user_id: user.id,
              refresh_token_hash: createHash("sha256").update(randomUUID()).digest("hex"),
              expires_at: new Date(Date.now() + 600_000),
            },
          });
          const token = await signAccessToken({ tenant_id: tenantId, user_id: user.id, email, roles: keys, session_id: session.id });
          return { id: user.id, token };
        }

        const actor = await addUser("admin", ["tenant_admin"], options.invisible ? branchA : null);
        const target = await addUser("gestor", [options.self ? "tenant_admin" : "field_technician"], options.invisible ? branchB : null);
        const platformActor = await addUser("plataforma", ["platform_admin", "tenant_admin"], null);
        const identity = await admin.authIdentity.create({ data: { id: randomUUID() } });
        await admin.authIdentityLink.create({
          data: { identity_id: identity.id, tenant_id: tenantId, user_id: target.id, attached_via: "backfill" },
        });
        await admin.economicGroupManager.create({
          data: {
            tenant_id: platform.id, group_id: markGroupId, identity_id: identity.id,
            revoked_at: mark === "revoked" ? new Date() : null,
          },
        });
        if (options.hasView) {
          await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: target.id, role_id: viewRole.id } });
        }
        const grant = await admin.userPermissionGrant.create({
          data: {
            tenant_id: tenantId, user_id: target.id, permission_id: permissions.get(grantPermission)!,
            effect: "deny", reason: "Fixture da revogação", starts_at: new Date("2000-01-01"),
            created_by: actor.id, updated_by: actor.id,
          },
        });
        const targetWhere = { tenant_id: tenantId, user_id: target.id };
        const snapshot = () => Promise.all([
          admin.user.findFirstOrThrow({ where: { tenant_id: tenantId, id: target.id } }),
          admin.userRoleAssignment.findMany({ where: targetWhere, orderBy: { id: "asc" } }),
          admin.userAccessScope.findMany({ where: targetWhere, orderBy: { id: "asc" } }),
          admin.userPermissionGrant.findMany({ where: targetWhere, orderBy: { id: "asc" } }),
          admin.authSession.findMany({ where: targetWhere, orderBy: { id: "asc" } }),
        ]);
        const targetRoles = [options.self ? "tenant_admin" : "field_technician", ...(options.hasView ? ["organization_view"] : [])];
        const targetScopes = options.invisible
          ? [{ scopeType: "BRANCH", resourceId: branchB }]
          : [{ scopeType: "ORGANIZATION" }];
        return { actor, target, platformActor, grant, branchA, tenantId, snapshot, targetRoles, targetScopes };
      }

      type Fixture = Awaited<ReturnType<typeof fixture>>;
      type Operation = { name: string; method: string; status: number; suffix?: (f: Fixture) => string; body?: (f: Fixture) => unknown; hasView?: boolean };
      const patch: Operation = { name: "PATCH situação, perfis e nome", method: "PATCH", status: 200, body: (f) => ({ status: "inactive", roles: ["operator"], name: "Nome alterado", expected_roles: f.targetRoles }) };
      const operations: Operation[] = [
        patch,
        { name: "PUT alcance", method: "PUT", status: 200, suffix: () => "/access-scope", body: (f) => ({ expected_scopes: f.targetScopes, scopes: [{ scopeType: "BRANCH", resourceId: f.branchA }] }) },
        { name: "POST liberação", method: "POST", status: 200, suffix: () => "/permission-grants", body: () => ({ permission: grantPermission, effect: "deny", reason: "Alteração de teste" }) },
        { name: "DELETE liberação", method: "DELETE", status: 204, suffix: (f) => "/permission-grants/" + f.grant.id, body: () => ({ reason: "Revogação de teste" }) },
        { name: "PUT visão", method: "PUT", status: 200, suffix: () => "/organization-view" },
        { name: "DELETE visão", method: "DELETE", status: 200, suffix: () => "/organization-view", hasView: true },
      ];
      async function request(op: Operation, f: Fixture, token: string, status: number, reason?: string) {
        const response = await fetch(base + "/api/v1/users/" + f.target.id + (op.suffix?.(f) ?? ""), {
          method: op.method,
          headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: op.body ? JSON.stringify(op.body(f)) : undefined,
          signal: AbortSignal.timeout(15_000),
        });
        const body = await response.text();
        assert.equal(response.status, status, body);
        if (reason) assert.equal(JSON.parse(body).error?.reason, reason, body);
      }

      for (const op of operations) {
        await t.test("403 · " + op.name, async () => {
          const f = await fixture("live", op);
          const before = await f.snapshot();
          await request(op, f, f.actor.token, 403, "target_not_manageable");
          assert.deepEqual(await f.snapshot(), before);
        });
        await t.test("404 · " + op.name, async () => {
          const f = await fixture("live", { hasView: op.hasView, invisible: true });
          const before = await f.snapshot();
          await request(op, f, f.actor.token, 404, "user_not_found");
          assert.deepEqual(await f.snapshot(), before);
        });
        await t.test("plataforma · " + op.name, async () => {
          const f = await fixture("live", op);
          const before = await f.snapshot();
          await request(op, f, f.platformActor.token, op.status);
          assert.notDeepEqual(await f.snapshot(), before);
        });
      }
      for (const [mark, title] of [["other", "outro grupo"], ["revoked", "marca retirada"], ["ended", "vínculo encerrado"], ["deleted", "grupo removido"]] as const) {
        await t.test("200 · " + title, async () => {
          const f = await fixture(mark);
          await request(patch, f, f.actor.token, 200);
          assert.equal((await f.snapshot())[0].status, "inactive");
        });
      }
      await t.test("o próprio gestor pode renomear e continua sem poder se desativar", async () => {
        const f = await fixture("live", { self: true });
        await request({ ...patch, body: () => ({ name: "Meu novo nome" }) }, f, f.target.token, 200);
        const before = await f.snapshot();
        await request(patch, f, f.target.token, 409, "cannot_deactivate_self");
        assert.deepEqual(await f.snapshot(), before);
      });
      await t.test("PATCH com autor identificado exige o ator autenticado", async () => {
        const f = await fixture("live");
        const before = await f.snapshot();
        await assert.rejects(
          store.updateUser({ tenantId: f.tenantId, userId: f.target.id, actorUserId: f.actor.id, name: "Novo nome" }),
          { statusCode: 403, reason: "target_not_manageable" },
        );
        assert.deepEqual(await f.snapshot(), before);
      });
      await t.test("PATCH interno sem autor pode atualizar o alvo", async () => {
        const f = await fixture("live");
        await store.updateUser({ tenantId: f.tenantId, userId: f.target.id, name: "Nome interno" });
        assert.equal((await f.snapshot())[0].name, "Nome interno");
      });
      await t.test("alcance igual mantém as linhas", async () => {
        const f = await fixture("live");
        const before = await f.snapshot();
        await request({ ...operations[1]!, body: () => ({ expected_scopes: f.targetScopes, scopes: [{ scopeType: "ORGANIZATION" }] }) }, f, f.actor.token, 200);
        assert.deepEqual(await f.snapshot(), before);
      });
    } finally {
      try {
        if (server) await closeServer(server);
        await admin.economicGroupManager.deleteMany({ where: { group_id: { in: groupIds } } });
        await admin.economicGroupMember.deleteMany({ where: { group_id: { in: groupIds } } });
        await admin.userPermissionGrant.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.branch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await cleanupIdentityFixture(admin, tenantIds);
        await admin.economicGroup.deleteMany({ where: { id: { in: groupIds } } });
      } finally {
        await runtime.drop();
        await admin.$disconnect();
      }
    }
  });
}
