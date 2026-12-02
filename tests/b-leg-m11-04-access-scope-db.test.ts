import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  RlsUserAccessScopeRepository,
  UserAccessScopeRepository,
} from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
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
        await admin.yard.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.team.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.branch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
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
      assert.deepEqual(new Set(rows.map((row) => row.scope_type)), new Set(["ORGANIZATION", "BRANCH", "YARD", "TEAM", "AUTHORITY"]));
    }

    assert.equal(
      await adminRepository.findByIdForTenant(fixtures[1]!.scopeIds[0]!, fixtures[0]!.tenantId),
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

    assert.equal(visible.own.length, 5);
    assert.deepEqual(visible.forgedHeader, []);

    const effectiveRows = await new RlsUserAccessScopeRepository(role.client).listByUserForTenant(
      fixtures[0]!.userId,
      fixtures[0]!.tenantId,
    );
    assert.ok(
      effectiveRows.some(
        (row) => row.scope_type === "YARD" && row.yard_id === fixtures[0]!.siblingYardId,
      ),
      "grant de filial materializa também o pátio irmão da mesma filial",
    );
    assert.equal(
      effectiveRows.some(
        (row) => row.scope_type === "YARD" && row.yard_id === fixtures[1]!.yardId,
      ),
      false,
      "grant de filial nunca materializa pátio de outra organização",
    );

    const legacyUser = await admin.user.create({
      data: {
        tenant_id: fixtures[0]!.tenantId,
        branch_id: fixtures[0]!.branchId,
        name: "Usuário sintético com recorte legado",
        email: `legacy-scope-${randomUUID()}@example.invalid`,
      },
    });
    const legacyRows = await new RlsUserAccessScopeRepository(role.client).listByUserForTenant(
      legacyUser.id,
      fixtures[0]!.tenantId,
    );
    assert.ok(
      legacyRows.some(
        (row) => row.scope_type === "BRANCH" && row.branch_id === fixtures[0]!.branchId,
      ),
      "usuário ainda não recortado na tabela nova preserva a filial legada",
    );
    assert.ok(
      legacyRows.some(
        (row) => row.scope_type === "YARD" && row.yard_id === fixtures[0]!.siblingYardId,
      ),
      "filial legada materializa seus pátios sem ampliar para a organização",
    );

    await assert.rejects(
      admin.userAccessScope.create({
        data: {
          tenant_id: fixtures[0]!.tenantId,
          user_id: fixtures[0]!.userId,
          scope_type: "BRANCH",
          branch_id: fixtures[1]!.branchId,
          created_by: fixtures[0]!.userId,
          updated_by: fixtures[0]!.userId,
        },
      }),
      /foreign key|constraint/i,
    );
    await assert.rejects(
      admin.userAccessScope.create({
        data: {
          tenant_id: fixtures[0]!.tenantId,
          user_id: fixtures[0]!.userId,
          scope_type: "YARD",
          branch_id: fixtures[0]!.branchId,
          yard_id: fixtures[0]!.yardId,
          created_by: fixtures[0]!.userId,
          updated_by: fixtures[0]!.userId,
        },
      }),
      /check|constraint/i,
    );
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
  const branch = await admin.branch.create({ data: { tenant_id: tenant.id, name: `Filial ${tag}`, code: `F-${suffix}` } });
  const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: `Pátio ${tag}`, address: "Endereço sintético" } });
  const siblingYard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: `Pátio irmão ${tag}`, address: "Endereço sintético" } });
  const team = await admin.team.create({ data: { tenant_id: tenant.id, name: `Setor ${tag}-${suffix}` } });
  const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: `Autoridade ${tag}-${suffix}`, scope: "MUNICIPAL" } });
  const scopes = await Promise.all([
    admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } }),
    admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "BRANCH", branch_id: branch.id, created_by: user.id, updated_by: user.id } }),
    admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "YARD", yard_id: yard.id, created_by: user.id, updated_by: user.id } }),
    admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "TEAM", team_id: team.id, created_by: user.id, updated_by: user.id } }),
    admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "AUTHORITY", jurisdiction_profile_id: profile.id, created_by: user.id, updated_by: user.id } }),
  ]);

  return { tenantId: tenant.id, userId: user.id, branchId: branch.id, yardId: yard.id, siblingYardId: siblingYard.id, scopeIds: scopes.map((scope) => scope.id) };
}
