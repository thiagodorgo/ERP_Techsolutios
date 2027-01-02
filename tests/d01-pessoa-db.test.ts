import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

const url = process.env.DATABASE_URL;
test("D01-DB · rota individual, política persistida, gestor vigente e histórico atômico", { skip: !url && "requer banco migrado na janela", timeout: 900_000 }, async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  const db = createPrismaClient(url!);
  const original = (globalThis as { prisma?: unknown }).prisma;
  (globalThis as { prisma?: unknown }).prisma = db;
  const tenantIds: string[] = [];
  const roleIds: string[] = [];
  let groupId: string | undefined;
  let otherGroupId: string | undefined;
  const identityId = randomUUID();
  let server: import("node:http").Server | undefined;
  try {
    const [{ default: express }, { attachAuthenticatedActor, signAccessToken }, { tenantContextMiddleware },
      { createPersistentAuthorizationResolver, createPersistentRbacContextMiddleware }, { createUsersRouter },
      { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos, { getBaseUrl, closeServer }] = await Promise.all([
      import("express"), import("../src/modules/auth/index.js"),
      import("../src/modules/core-saas/middleware/tenant-context.middleware.js"),
      import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
      import("../src/modules/core-saas/routes/users.routes.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"), import("./helpers/auth-identity-fixture.js"),
    ]);
    await t.test("T-DB-0 · migração aditiva mantém coluna de política nullable em JSONB", async () => {
      const definition = await db.$queryRaw<Array<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>>`
        SELECT column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'user_permission_grants' AND column_name = 'access_policy'
      `;
      assert.deepEqual(definition, [{ column_name: "access_policy", data_type: "jsonb", is_nullable: "YES", column_default: null }]);
    });
    const tenant = await db.tenant.create({ data: { name: "Teste de acesso individual", slug: `d01-pessoa-${randomUUID()}` } });
    tenantIds.push(tenant.id);
    const other = await db.tenant.create({ data: { name: "Outro grupo de teste", slug: `d01-outro-${randomUUID()}` } });
    tenantIds.push(other.id);
    const actor = await db.user.create({ data: { tenant_id: tenant.id, name: "Administrador de teste", email: `${randomUUID()}@example.test`, status: "active" } });
    const target = await db.user.create({ data: { tenant_id: tenant.id, name: "Operador de teste", email: `${randomUUID()}@example.test`, status: "active" } });
    const outside = await db.user.create({ data: { tenant_id: other.id, name: "Pessoa externa de teste", email: `${randomUUID()}@example.test`, status: "active" } });
    const role = await db.role.create({ data: { tenant_id: tenant.id, key: "tenant_admin", scope: "tenant", name: "Administrador de teste" } });
    roleIds.push(role.id);
    const targetRole = await db.role.create({ data: { tenant_id: tenant.id, key: "operator", scope: "tenant", name: "Operador de teste" } });
    roleIds.push(targetRole.id);
    const keys = ["users.read", "users.manage", "inventory_items:read", "inventory_items:create", "screen:inventory.items"];
    for (const key of keys) {
      const permission = await db.permission.upsert({ where: { key }, update: {}, create: { key, description: key } });
      await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    await db.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: actor.id, role_id: role.id } });
    await db.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: target.id, role_id: targetRole.id } });
    for (const user of [actor, target]) await db.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: actor.id, updated_by: actor.id } });
    await db.authIdentity.create({ data: { id: identityId } });
    await db.authIdentityLink.create({ data: { identity_id: identityId, tenant_id: tenant.id, user_id: actor.id, attached_via: "backfill" } });
    const group = await db.economicGroup.create({ data: { name: `Grupo de teste individual ${randomUUID()}` } });
    groupId = group.id;
    await db.economicGroupMember.create({ data: { tenant_id: tenant.id, group_id: group.id, valid_from: new Date("2020-01-01T00:00:00Z") } });
    const otherGroup = await db.economicGroup.create({ data: { name: `Outro grupo independente de teste ${randomUUID()}` } });
    otherGroupId = otherGroup.id;
    await db.economicGroupMember.create({ data: { tenant_id: other.id, group_id: otherGroup.id, valid_from: new Date("2020-01-01T00:00:00Z") } });
    const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(db, new repos.TenantRepository(db), new repos.UserRepository(db), new repos.RoleRepository(db), new repos.UserRoleRepository(db), new repos.AuditLogRepository(db)), db);
    const resolver = createPersistentAuthorizationResolver(db);
    const app = express();
    app.use(express.json());
    app.use("/users", attachAuthenticatedActor(), tenantContextMiddleware,
      createPersistentRbacContextMiddleware({ resolveAuthorization: resolver }), createUsersRouter(service));
    server = app.listen(0, "127.0.0.1");
    const base = await getBaseUrl(server);
    const token = await signAccessToken({ user_id: actor.id, tenant_id: tenant.id, email: actor.email, roles: ["tenant_admin"] });
    const call = async (userId: string, body: unknown, method = "POST", grantId?: string) => {
      const response = await fetch(`${base}/users/${userId}/permission-grants${grantId ? `/${grantId}` : ""}`, { method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, body: response.status === 204 ? null : await response.json() };
    };
    const input = { permission: "screen:inventory.items", effect: "allow", accessMode: "use", reason: "Acesso para trabalho", expiresAt: "2090-01-01T00:00:00Z" };
    const snapshot = async () => ({ grants: await db.userPermissionGrant.findMany({ where: { tenant_id: { in: tenantIds } }, orderBy: { id: "asc" } }),
      audits: await db.auditLog.findMany({ where: { tenant_id: { in: tenantIds }, action: { startsWith: "user_permission_grant." } }, orderBy: { id: "asc" } }),
      sessions: await db.authSession.findMany({ where: { tenant_id: { in: tenantIds } }, orderBy: { id: "asc" } }) });
    await t.test("T-DB-1 · autoconcessão recusada não altera banco", async () => {
      const before = await snapshot();
      const result = await call(actor.id, input);
      assert.equal(result.status, 403, JSON.stringify(result.body));
      assert.equal(result.body.error.reason, "individual_grant_self_forbidden");
      assert.deepEqual(await snapshot(), before);
    });
    await t.test("T-DB-2 · só concede o que tem; outra organização é 404", async () => {
      const before = await snapshot();
      assert.equal((await call(target.id, { permission: "cheques:read", effect: "allow", reason: "Teste", expiresAt: "2090-01-01T00:00:00Z" })).status, 403);
      assert.equal((await call(outside.id, input)).status, 404);
      assert.deepEqual(await snapshot(), before);
    });
    let grantId = "";
    await t.test("T-DB-3 · Usar grava ações e motivo no mesmo registro e na auditoria", async () => {
      const result = await call(target.id, input);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      grantId = result.body.data.id;
      const rows = await db.userPermissionGrant.findMany({ where: { tenant_id: tenant.id, user_id: target.id } });
      assert.equal(rows.length, 1);
      const policy = rows[0].access_policy as { mode: string; allow: string[] };
      assert.equal(policy.mode, "use");
      assert.ok(policy.allow.includes("inventory_items:create"));
      assert.ok((await resolver({ tenantId: tenant.id, userId: target.id })).permissions.includes("inventory_items:create"));
      const audits = (await snapshot()).audits;
      assert.equal(audits.length, 1);
      assert.equal(audits[0].actor_user_id, actor.id);
      const after = (audits[0].metadata as { after: { accessPolicy: unknown; reason: string } }).after;
      assert.equal(after.reason, input.reason);
      assert.deepEqual(after.accessPolicy, policy);
    });
    await t.test("T-DB-4 · Ver retira escrita; restaurar retira todas as ações extras", async () => {
      assert.equal((await call(target.id, { ...input, accessMode: "view" })).status, 200);
      const view = await resolver({ tenantId: tenant.id, userId: target.id });
      assert.ok(view.permissions.includes("inventory_items:read"));
      assert.ok(!view.permissions.includes("inventory_items:create"));
      assert.equal((await call(target.id, { reason: "Restaurar padrão" }, "DELETE", grantId)).status, 204);
      assert.ok(!(await resolver({ tenantId: tenant.id, userId: target.id })).permissions.includes("inventory_items:read"));
      assert.equal((await snapshot()).audits.length, 3);
    });
    await t.test("T-DB-6 · restaurar Ver não libera escrita que o autor perdeu", async () => {
      const operation = await call(target.id, { permission: "inventory_items:create", effect: "allow", reason: "Operação anterior", expiresAt: input.expiresAt });
      assert.equal(operation.status, 200, JSON.stringify(operation.body));
      const readOnly = await call(target.id, { ...input, accessMode: "view" });
      assert.equal(readOnly.status, 200, JSON.stringify(readOnly.body));
      const permission = await db.permission.findUniqueOrThrow({ where: { key: "inventory_items:create" } });
      await db.rolePermission.deleteMany({ where: { role_id: role.id, permission_id: permission.id } });
      try {
        const before = await snapshot();
        const denied = await call(target.id, { reason: "Restaurar" }, "DELETE", readOnly.body.data.id);
        assert.equal(denied.status, 403, JSON.stringify(denied.body));
        assert.deepEqual(await snapshot(), before);
      } finally {
        await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
      assert.equal((await call(target.id, { reason: "Restaurar com autoridade" }, "DELETE", readOnly.body.data.id)).status, 204);
      assert.equal((await call(target.id, { reason: "Retirar operação extra" }, "DELETE", operation.body.data.id)).status, 204);
    });
    await t.test("T-DB-7 · bloquear e restaurar tela retira e devolve somente ações autorizadas", async () => {
      assert.equal((await call(target.id, input)).status, 200);
      const blocked = await call(target.id, { ...input, effect: "deny", reason: "Retirar acesso" });
      assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
      const closed = await resolver({ tenantId: tenant.id, userId: target.id });
      assert.ok(!closed.permissions.includes("inventory_items:read"));
      assert.ok(!closed.permissions.includes("inventory_items:create"));
      assert.equal((await call(target.id, { reason: "Restaurar o que possuo" }, "DELETE", blocked.body.data.id)).status, 204);
      assert.ok((await resolver({ tenantId: tenant.id, userId: target.id })).permissions.includes("inventory_items:create"));
    });
    await t.test("T-DB-8 · encurtar restrição existente exige posse da escrita que reaparece", async () => {
      const operation = await call(target.id, { permission: "inventory_items:create", effect: "allow", reason: "Operação", expiresAt: input.expiresAt });
      assert.equal(operation.status, 200, JSON.stringify(operation.body));
      const readOnly = await call(target.id, { ...input, accessMode: "view" });
      assert.equal(readOnly.status, 200, JSON.stringify(readOnly.body));
      const permission = await db.permission.findUniqueOrThrow({ where: { key: "inventory_items:create" } });
      await db.rolePermission.deleteMany({ where: { role_id: role.id, permission_id: permission.id } });
      try {
        const before = await snapshot();
        const denied = await call(target.id, { ...input, accessMode: "view", expiresAt: "2030-01-01T00:00:00Z" });
        assert.equal(denied.status, 403, JSON.stringify(denied.body));
        assert.deepEqual(await snapshot(), before);
      } finally {
        await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
      assert.equal((await call(target.id, { reason: "Retirar consulta" }, "DELETE", readOnly.body.data.id)).status, 204);
      assert.equal((await call(target.id, { reason: "Retirar operação" }, "DELETE", operation.body.data.id)).status, 204);
    });
    await t.test("T-DB-5 · só a marca vigente do gestor libera para si e acima do próprio perfil", async () => {
      // A organização da plataforma pode não existir ainda na fatia do CI: o teste não depende de outra suíte criá-la.
      const platform = await db.tenant.upsert({ where: { slug: "platform" }, update: {}, create: { name: "Plataforma", slug: "platform" } });
      const mark = await db.economicGroupManager.create({ data: { tenant_id: platform.id, group_id: group.id, identity_id: identityId, origin_tenant_id: tenant.id, origin_user_id: actor.id } });
      assert.equal((await call(actor.id, { permission: "cheques:read", effect: "allow", reason: "Gestor do grupo", expiresAt: "2090-01-01T00:00:00Z" })).status, 200);
      // D01-FROTAFIM: o mesmo fluxo persistido confirma Frota e Rastreamento com marca vigente.
      for (const userId of [actor.id, target.id]) {
        for (const permission of ["screen:fleet.fuel", "screen:telemetry.rastreamento"]) {
          for (const accessMode of ["view", "use"]) {
            const granted = await call(userId, { permission, effect: "allow", accessMode,
              reason: "Gestor concede acesso individual", expiresAt: "2090-01-01T00:00:00Z" });
            assert.equal(granted.status, 200, JSON.stringify(granted.body));
            assert.equal(granted.body.data.accessPolicy.mode, accessMode);
            assert.ok(granted.body.data.accessPolicy.allow.includes(permission));
            const read = permission === "screen:fleet.fuel" ? "fuel_logs:read" : "telemetry:read";
            assert.ok(granted.body.data.accessPolicy.allow.includes(read));
            const effective = await resolver({ tenantId: tenant.id, userId });
            assert.ok(effective.permissions.includes(read));
            if (permission === "screen:fleet.fuel") {
              assert.equal(effective.permissions.includes("fuel_logs:create"), accessMode === "use");
            }
          }
        }
      }
      const before = await snapshot();
      assert.equal((await call(actor.id, { permission: "cheques:read", effect: "allow", reason: "Sem prazo" })).status, 400);
      assert.deepEqual(await snapshot(), before);
      await db.economicGroupManager.update({ where: { id: mark.id }, data: { revoked_at: new Date() } });
      assert.equal((await call(actor.id, input)).status, 403);
    });
    await closeServer(server); server = undefined;
  } finally {
    try {
    if (server) await new Promise<void>((resolve, reject) => { server!.close((error) => error ? reject(error) : resolve()); server!.closeAllConnections(); });
    if (groupId) {
      await db.economicGroupManager.deleteMany({ where: { group_id: groupId, identity_id: identityId } });
      await db.economicGroupMember.deleteMany({ where: { group_id: groupId, tenant_id: { in: tenantIds } } });
      await db.economicGroup.deleteMany({ where: { id: groupId } });
    }
    if (otherGroupId) {
      await db.economicGroupMember.deleteMany({ where: { group_id: otherGroupId, tenant_id: { in: tenantIds } } });
      await db.economicGroup.deleteMany({ where: { id: otherGroupId } });
    }
    const where = { tenant_id: { in: tenantIds } };
    await db.userPermissionGrant.deleteMany({ where });
    await db.authSession.deleteMany({ where });
    await db.auditLog.deleteMany({ where });
    await db.userAccessScope.deleteMany({ where });
    await db.userRoleAssignment.deleteMany({ where });
    await db.rolePermission.deleteMany({ where: { role_id: { in: roleIds } } });
    await db.role.deleteMany({ where });
    await db.authIdentityLink.deleteMany({ where });
    await db.authIdentity.deleteMany({ where: { id: identityId } });
    await db.user.deleteMany({ where });
    await db.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    } finally {
      (globalThis as { prisma?: unknown }).prisma = original;
      await db.$disconnect();
    }
  }
});
