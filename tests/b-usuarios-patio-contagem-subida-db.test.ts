import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { readEffectiveReachInTx } from "../src/modules/core-saas/access-scope/effective-reach.js";

test("F3: só zero administradores ativos sem alcance persistido libera a subida", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL obrigatório no job postgres");
  const db = createPrismaClient(url);
  const tenantIds: string[] = [];

  async function seedTenant() {
    const tag = randomUUID();
    const tenant = await db.tenant.create({
      data: { name: "Organização sintética", slug: `contagem-subida-${tag}` },
    });
    tenantIds.push(tenant.id);
    return withTenantRls(db, tenant.id, async (tx) => {
      const branch = await tx.branch.create({
        data: { tenant_id: tenant.id, name: "Filial sintética", code: tag.slice(0, 8) },
      });
      const admin = await tx.role.create({
        data: { tenant_id: tenant.id, key: "tenant_admin", name: "Administrador", scope: "tenant" },
      });
      const auxiliary = await tx.role.create({
        data: { tenant_id: tenant.id, key: "operator", name: "Operador", scope: "tenant" },
      });
      async function person(name: string, roles: string[], status = "active", branchId?: string) {
        const user = await tx.user.create({ data: {
          tenant_id: tenant.id, name, email: `${name}-${tag}@example.invalid`, status, branch_id: branchId,
        } });
        await tx.userRoleAssignment.createMany({
          data: roles.map((role_id) => ({ tenant_id: tenant.id, user_id: user.id, role_id })),
        });
        return user.id;
      }

      const missing = await person("sem-linha", [admin.id, auxiliary.id]);
      // Dois vínculos do papel canônico continuam sendo uma pessoa.
      await tx.userRoleAssignment.create({
        data: { tenant_id: tenant.id, user_id: missing, role_id: admin.id, branch_id: branch.id },
      });
      const inherited = await person("filial-legada", [admin.id], "active", branch.id);
      const recorded = await person("com-linha", [admin.id]);
      await person("inativo", [admin.id], "inactive");
      await person("operador", [auxiliary.id]);
      await tx.userAccessScope.create({
        data: {
          tenant_id: tenant.id, user_id: recorded, scope_type: "BRANCH", branch_id: branch.id,
          created_by: recorded, updated_by: recorded,
        },
      });
      return { tenantId: tenant.id, missing, inherited };
    });
  }

  try {
    const [{ banco }] = await db.$queryRaw<{ banco: string }[]>`SELECT current_database() AS banco`;
    const selected = await seedTenant();
    const other = await seedTenant();

    await withTenantRls(db, selected.tenantId, async (tx) => {
      for (const userId of [selected.missing, selected.inherited]) {
        const reach = await readEffectiveReachInTx(tx, { tenantId: selected.tenantId, userId });
        assert.equal(reach.organizationWide, true, "a compatibilidade concede alcance sem linha");
      }
    });

    function check(tenantId: string, active: number, unrecorded: number, code: number) {
      const result = spawnSync(process.execPath, [
        "--import", "tsx", "scripts/acessos-iniciais.ts",
        "--conferir", "--administradores-sem-alcance",
        "--banco", banco, "--organizacao-esperada", tenantId,
      ], { encoding: "utf8", timeout: 60_000 });
      assert.ifError(result.error);
      assert.equal(result.status, code, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), {
        code,
        administradoresAtivos: active,
        administradoresAtivosSemAlcanceGravado: unrecorded,
      });
    }

    function recordScope(userId: string) {
      return withTenantRls(db, selected.tenantId, (tx) => tx.userAccessScope.create({
        data: {
          tenant_id: selected.tenantId, user_id: userId, scope_type: "ORGANIZATION",
          created_by: userId, updated_by: userId,
        },
      }));
    }

    check(selected.tenantId, 3, 2, 1);
    await recordScope(selected.missing);
    check(selected.tenantId, 3, 1, 1);
    await recordScope(selected.inherited);
    check(selected.tenantId, 3, 0, 0);
    check(other.tenantId, 3, 2, 1);
  } finally {
    try {
      for (const tenantId of tenantIds) {
        await withTenantRls(db, tenantId, async (tx) => {
          await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
          await tx.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
          await tx.role.deleteMany({ where: { tenant_id: tenantId } });
          await tx.user.deleteMany({ where: { tenant_id: tenantId } });
          await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
          await tx.tenant.delete({ where: { id: tenantId } });
        });
      }
    } finally {
      await db.$disconnect();
    }
  }
});
