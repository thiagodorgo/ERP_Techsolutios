import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { cleanupIdentityFixture, createOrgWithUser } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const connectionString = process.env.DATABASE_URL;

test(
  "T-E3-db · o padrão do perfil ignora o deny individual e preserva papéis e estado do usuário",
  { skip: !connectionString && "Defina DATABASE_URL e aplique as migrações." },
  async () => {
    assert.ok(connectionString);
    const [{ createPrismaClient }, { createPersistentAuthorizationResolver }] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
    ]);
    const client = createPrismaClient(connectionString);
    const tenantIds: string[] = [];

    try {
      const slug = `padrao-perfil-${randomUUID()}`;
      const { tenantId, userId, roleId } = await createOrgWithUser(client, {
        name: "Padrão do perfil",
        slug,
        email: `${slug}@example.test`,
        password: "Fixture-padrao-perfil-42!",
        roleKey: "support",
      });
      tenantIds.push(tenantId);

      const screen = "screen:registry.parties";
      const permission = await ensurePermission(client, screen);
      await client.rolePermission.create({
        data: { role_id: roleId, permission_id: permission.id },
      });

      const input = { tenantId, userId };
      const resolveNormal = createPersistentAuthorizationResolver(client);
      const resolveAdjusted = createPersistentAuthorizationResolver(client, { ignoreIndividualGrants: false });
      const resolveProfile = createPersistentAuthorizationResolver(client, { ignoreIndividualGrants: true });
      const beforeGrant = await resolveNormal(input);
      assert.deepEqual(beforeGrant, {
        roles: ["support"],
        permissions: [screen],
        deniedPermissions: [],
        source: "persistent_rbac",
      });

      await client.userPermissionGrant.create({
        data: {
          tenant_id: tenantId,
          user_id: userId,
          permission_id: permission.id,
          effect: "deny",
          starts_at: new Date("2020-01-01T00:00:00.000Z"),
          reason: "Desabilitar a tela para este usuário",
          created_by: userId,
          updated_by: userId,
        },
      });

      const adjusted = await resolveNormal(input);
      assert.deepEqual(adjusted, {
        ...beforeGrant,
        permissions: [],
        deniedPermissions: [screen],
      });
      assert.equal(JSON.stringify(await resolveAdjusted(input)), JSON.stringify(adjusted));

      const profile = await resolveProfile(input);
      assert.deepEqual(profile, beforeGrant, "o deny vigente muda apenas o resultado normal");

      const closed = { roles: [], permissions: [], source: "persistent_rbac" };
      await client.localAuthCredential.update({
        where: { tenant_id_user_id: { tenant_id: tenantId, user_id: userId } },
        data: { must_change_password: true },
      });
      assert.deepEqual(await resolveNormal(input), closed, "senha provisória no modo normal");
      assert.deepEqual(await resolveProfile(input), closed, "senha provisória no padrão do perfil");

      await client.localAuthCredential.update({
        where: { tenant_id_user_id: { tenant_id: tenantId, user_id: userId } },
        data: { must_change_password: false },
      });
      await client.user.update({ where: { id: userId }, data: { status: "inactive" } });
      assert.deepEqual(await resolveNormal(input), closed, "usuário inativo no modo normal");
      assert.deepEqual(await resolveProfile(input), closed, "usuário inativo no padrão do perfil");
    } finally {
      try {
        if (tenantIds.length > 0) {
          await client.userPermissionGrant.deleteMany({ where: { tenant_id: { in: tenantIds } } });
          await cleanupIdentityFixture(client, tenantIds);
        }
      } finally {
        await client.$disconnect();
      }
    }
  },
);
