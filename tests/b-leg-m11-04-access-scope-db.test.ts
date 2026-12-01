import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { UserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M11-04 · isolamento real exige DATABASE_URL e banco migrado", {
    skip: "Executado no backend-postgres do CI.",
  });
} else {
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  const tenantIds: string[] = [];

  after(async () => {
    try {
      if (role) await role.drop();
      if (tenantIds.length > 0) {
        await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.user.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      }
    } finally {
      await admin.$disconnect();
    }
  });

  test("B-LEG-M11-04: três organizações e header divergente não atravessam o escopo", async () => {
    const fixtures = await Promise.all(["a", "b", "c"].map((tag) => createFixture(admin, tag)));
    tenantIds.push(...fixtures.map((fixture) => fixture.tenantId));
    role = await createEphemeralRole(admin, connectionString);

    const adminRepository = new UserAccessScopeRepository(admin);
    for (const fixture of fixtures) {
      const rows = await adminRepository.listByUserForTenant(fixture.userId, fixture.tenantId);
      assert.deepEqual(rows.map((row) => row.id), [fixture.scopeId]);
    }

    assert.equal(
      await adminRepository.findByIdForTenant(fixtures[1]!.scopeId, fixtures[0]!.tenantId),
      null,
      "conhecer o id de outra organização não autoriza a leitura",
    );

    const visible = await withTenantRls(role.client, fixtures[0]!.tenantId, async (tx) => {
      const repository = new UserAccessScopeRepository(tx);
      const own = await repository.listByUserForTenant(fixtures[0]!.userId, fixtures[0]!.tenantId);
      const forgedHeader = await repository.listByUserForTenant(
        fixtures[1]!.userId,
        fixtures[1]!.tenantId,
      );
      return { own, forgedHeader };
    });

    assert.deepEqual(visible.own.map((row) => row.id), [fixtures[0]!.scopeId]);
    assert.deepEqual(visible.forgedHeader, []);
  });
}

async function createFixture(admin: PrismaClient, tag: string) {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const tenant = await admin.tenant.create({
    data: { name: `Escopo sintético ${tag}-${suffix}`, slug: `scope-${tag}-${suffix}` },
  });
  const user = await admin.user.create({
    data: {
      tenant_id: tenant.id,
      name: `Usuário sintético ${tag}`,
      email: `scope-${tag}-${suffix}@example.invalid`,
    },
  });
  const scope = await admin.userAccessScope.create({
    data: {
      tenant_id: tenant.id,
      user_id: user.id,
      scope_type: "ORGANIZATION",
      created_by: user.id,
      updated_by: user.id,
    },
  });

  return { tenantId: tenant.id, userId: user.id, scopeId: scope.id };
}
