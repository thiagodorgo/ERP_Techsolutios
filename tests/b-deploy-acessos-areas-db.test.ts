import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { conferInitialAccess, processInitialFile } from "../scripts/acessos-iniciais.js";
import type { PrismaClient } from "@prisma/client";

async function seed(db: PrismaClient) {
  const suffix = randomUUID();
  const org = await db.tenant.create({ data: { slug: `t30-${suffix}`, name: "Organização sintética" } });
  return withTenantRls(db, org.id, async (tx) => {
    const branch = await tx.branch.create({ data: { tenant_id: org.id, name: "Filial", code: suffix.slice(0, 8) } });
    const yard = await tx.yard.create({ data: { tenant_id: org.id, branch_id: branch.id, name: "Pátio", address: "Endereço sintético" } });
    const admin = await tx.user.create({ data: { tenant_id: org.id, name: "Admin", email: `admin-${suffix}@example.invalid`, status: "active" } });
    const role = await tx.role.create({ data: { tenant_id: org.id, key: "tenant_admin", name: "Administrador", scope: "tenant" } });
    await tx.userRoleAssignment.create({ data: { tenant_id: org.id, user_id: admin.id, role_id: role.id } });
    return { org, branch, yard, admin, suffix };
  });
}

test("T-30 pessoa criada depois da aprovação barra a subida", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL obrigatório no job postgres");
  const db = createPrismaClient(url);
  const tenantIds: string[] = [];
  try {
    const a = await seed(db); tenantIds.push(a.org.id);
    const b = await seed(db); tenantIds.push(b.org.id);
    const target = { banco: decodeURIComponent(new URL(url).pathname.slice(1)), organizacaoEsperada: a.org.id };
    const files = [a, b].map(({ org, admin }) => {
      const bytes = Buffer.from(`organizacao;pessoa;perfis;alcance;recursos;motivo;proposta;avisos\n${org.id};${admin.id};tenant_admin;ORGANIZACAO;;empresa inteira;;\n`);
      return { tenantId: org.id, bytes, resumo: createHash("sha256").update(bytes).digest("hex") };
    });
    const inactive = await withTenantRls(db, a.org.id, (tx) => tx.user.create({ data: {
      tenant_id: a.org.id, name: "Inativa", email: `inactive-${a.suffix}@example.invalid`, status: "inactive",
    } }));
    for (const [index, org] of [a, b].entries()) {
      await processInitialFile(db, { ...target, organizacaoEsperada: org.org.id }, files[index], {
        operatorId: org.admin.id, authorization: "Aprovação sintética do lote de teste",
      });
    }
    const snapshot = async () => Promise.all(tenantIds.map((tenantId) => withTenantRls(db, tenantId, async (tx) => ({
      scopes: await tx.userAccessScope.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      audit: await tx.auditLog.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    }))));
    const check = async (expected: string[]) => {
      const before = await snapshot();
      const result = await conferInitialAccess(db, target, files);
      const people = (await Promise.all(tenantIds.map((tenantId) => withTenantRls(db, tenantId,
        (tx) => tx.user.findMany({ where: { tenant_id: tenantId }, select: { id: true } }))))).flat();
      const personIds = new Set(people.map(({ id }) => id));
      if (expected.length) assert.equal(result.code, 1);
      assert.deepEqual(result.missingOrganizations.filter((id) => tenantIds.includes(id)), []);
      assert.deepEqual(result.divergentPeople.filter((id) => personIds.has(id)), expected);
      assert.deepEqual(await snapshot(), before);
    };
    await t.test("controle com pessoa inativa", async () => { await check([]); });
    for (const hasBranch of [true, false]) {
      await t.test(`pessoa ativa nova ${hasBranch ? "com" : "sem"} filial e com alcance`, async () => {
        const person = await withTenantRls(db, a.org.id, async (tx) => {
          const user = await tx.user.create({ data: { tenant_id: a.org.id, name: "Nova", email: `new-${randomUUID()}@example.invalid`, status: "active", branch_id: hasBranch ? a.branch.id : null } });
          await tx.userAccessScope.create({ data: { tenant_id: a.org.id, user_id: user.id, scope_type: "YARD", yard_id: a.yard.id, created_by: a.admin.id, updated_by: a.admin.id } });
          return user;
        });
        await check([person.id]);
        await withTenantRls(db, a.org.id, (tx) => tx.user.update({ where: { id: person.id }, data: { status: "inactive" } }));
        await check([]);
      });
    }
    await t.test("reativação depois da aprovação", async () => {
      await withTenantRls(db, a.org.id, (tx) => tx.user.update({ where: { id: inactive.id }, data: { status: "active" } }));
      await check([inactive.id]);
    });
  } finally {
    for (const tenantId of tenantIds) await withTenantRls(db, tenantId, async (tx) => {
      await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
      await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
      await tx.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
      await tx.role.deleteMany({ where: { tenant_id: tenantId } });
      await tx.user.deleteMany({ where: { tenant_id: tenantId } });
      await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
      await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
      await tx.tenant.delete({ where: { id: tenantId } });
    });
    await db.$disconnect();
  }
});
