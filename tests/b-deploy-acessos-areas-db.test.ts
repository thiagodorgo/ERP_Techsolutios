import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { conferInitialAccess, processInitialFile, renderInitialAccess } from "../scripts/acessos-iniciais.js";
import { PLATFORM_ONLY_SCREEN_KEYS } from "../src/modules/core-saas/permissions/fleet-grant-authority.js";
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

async function removeSeed(db: PrismaClient, tenantId: string) {
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
    await tx.userPermissionGrant.deleteMany({ where: { tenant_id: tenantId } });
    await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
    await tx.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
    await tx.role.deleteMany({ where: { tenant_id: tenantId } });
    await tx.user.deleteMany({ where: { tenant_id: tenantId } });
    await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
    await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
    await tx.tenant.delete({ where: { id: tenantId } });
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
    for (const tenantId of tenantIds) await removeSeed(db, tenantId);
    await db.$disconnect();
  }
});

async function withOrganization(
  run: (db: PrismaClient, fixture: Awaited<ReturnType<typeof seed>>, banco: string) => Promise<void>,
) {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL obrigatório no job postgres");
  const db = createPrismaClient(url);
  let tenantId: string | undefined;
  try {
    const fixture = await seed(db);
    tenantId = fixture.org.id;
    await run(db, fixture, decodeURIComponent(new URL(url).pathname.slice(1)));
  } finally {
    try {
      if (tenantId) await removeSeed(db, tenantId);
    } finally {
      await db.$disconnect();
    }
  }
}

function approvedFile(tenantId: string, rows: string[]) {
  const bytes = Buffer.from(["organizacao;pessoa;perfis;alcance;recursos;motivo;proposta;avisos", ...rows, ""].join("\n"));
  return { tenantId, bytes, resumo: createHash("sha256").update(bytes).digest("hex") };
}

test("T-29 a conferência acusa área aberta e avisa área trancada", () => withOrganization(async (db, { org, admin, yard, suffix }, banco) => {
  const [operator, finance] = await withTenantRls(db, org.id, async (tx) => {
    const people = [];
    for (const [name, key] of [["Operador", "work_orders:read"], ["Financeiro", "financial_entries:read"]]) {
      const person = await tx.user.create({
        data: { tenant_id: org.id, name, email: `${name}-${suffix}@example.invalid`, status: "active" },
      });
      const permission = await tx.permission.upsert({ where: { key }, create: { key, description: key }, update: {} });
      await tx.userPermissionGrant.create({ data: {
        tenant_id: org.id, user_id: person.id, permission_id: permission.id, effect: "allow",
        created_by: admin.id, updated_by: admin.id, reason: "Permissão individual de teste",
        starts_at: new Date("2020-01-01"), expires_at: new Date("2099-01-01"),
      } });
      people.push(person);
    }
    return people;
  });
  const target = { banco, organizacaoEsperada: org.id };
  const file = approvedFile(org.id, [
    `${org.id};${admin.id};tenant_admin;ORGANIZACAO;;empresa inteira;;`,
    ...[operator, finance].map(({ id }) => `${org.id};${id};;RESTRITO;YARD:${yard.id};pátio aprovado;;`),
  ]);
  await processInitialFile(db, target, file, { operatorId: admin.id, authorization: "Lista sintética aprovada" });
  const ids = new Set([admin.id, operator.id, finance.id]);

  const result = await conferInitialAccess(db, target, [file]);
  assert.equal(result.code, 1);
  const open = result.openAreas.filter(({ personId }) => ids.has(personId));
  assert.ok(open.some(({ personId, area, owner }) =>
    personId === operator.id && area === "ordens-de-servico" && owner === "B-SEG-OS-PATIO"));
  assert.deepEqual([...new Set(open.map(({ personId }) => personId))], [operator.id]);
  assert.ok(result.closedAreas.some(({ personId, area }) => personId === finance.id && area === "financeiro"));
  assert.ok(result.closedAreas.every(({ personId }) => personId !== admin.id));
  assert.deepEqual(result.divergentPeople.filter((id) => ids.has(id)), []);

  const view = await renderInitialAccess(db, target, file.bytes);
  const restricted = view["Vê estes pátios"] as { pessoa: string; "fica sem": string[]; "pode ver a mais": string[] }[];
  assert.ok(restricted.find(({ pessoa }) => pessoa === operator.name)?.["pode ver a mais"].includes("ordens-de-servico"));
  assert.ok(restricted.find(({ pessoa }) => pessoa === finance.name)?.["fica sem"].includes("financeiro"));

  await withTenantRls(db, org.id, (tx) => tx.userPermissionGrant.updateMany({
    where: { tenant_id: org.id, user_id: operator.id }, data: { revoked_at: new Date() },
  }));
  const closedOnly = await conferInitialAccess(db, target, [file]);
  assert.deepEqual(closedOnly.openAreas.filter(({ personId }) => ids.has(personId)), []);
  assert.ok(closedOnly.closedAreas.some(({ personId, area }) => personId === finance.id && area === "financeiro"));
  if (closedOnly.missingOrganizations.length === 0) assert.equal(closedOnly.code, 0);
}));

test("T-32 liberação antiga da organização barra a subida", () => withOrganization(async (db, { org, admin }, banco) => {
  const target = { banco, organizacaoEsperada: org.id };
  const file = approvedFile(org.id, [`${org.id};${admin.id};tenant_admin;ORGANIZACAO;;empresa inteira;;`]);
  await processInitialFile(db, target, file, { operatorId: admin.id, authorization: "Lista sintética aprovada" });
  const grantIds = await withTenantRls(db, org.id, async (tx) => {
    const ids = [];
    for (const key of PLATFORM_ONLY_SCREEN_KEYS) {
      const permission = await tx.permission.upsert({ where: { key }, create: { key, description: key }, update: {} });
      const grant = await tx.userPermissionGrant.create({ data: {
        tenant_id: org.id, user_id: admin.id, permission_id: permission.id, effect: "allow",
        created_by: admin.id, updated_by: admin.id, reason: "Liberação antiga sintética",
        starts_at: new Date("2020-01-01"),
      } });
      ids.push(grant.id);
    }
    return ids;
  });
  const snapshot = () => withTenantRls(db, org.id, (tx) => tx.userPermissionGrant.findMany({
    where: { tenant_id: org.id }, orderBy: { id: "asc" },
  }));
  const staleKeys = (result: Awaited<ReturnType<typeof conferInitialAccess>>) =>
    result.staleGrants.filter(({ personId }) => personId === admin.id).map(({ permission }) => permission).sort();
  const before = await snapshot();
  const blocked = await conferInitialAccess(db, target, [file]);
  assert.equal(blocked.code, 1);
  assert.deepEqual(staleKeys(blocked), [...PLATFORM_ONLY_SCREEN_KEYS].sort());
  assert.deepEqual(await snapshot(), before);

  await withTenantRls(db, org.id, async (tx) => {
    await tx.userPermissionGrant.updateMany({
      where: { tenant_id: org.id, id: { in: grantIds.slice(6) } }, data: { revoked_at: new Date() },
    });
    const updates = [
      { revoked_at: new Date() },
      { effect: "deny" },
      { created_by: null, updated_by: null, created_by_platform: admin.id, updated_by_platform: admin.id },
      { starts_at: new Date("2099-01-01") },
      { expires_at: new Date("2021-01-01") },
      // O PUT da plataforma renova o allow na mesma linha e conserva o criador original.
      { updated_by: null, updated_by_platform: admin.id },
    ];
    for (const [index, data] of updates.entries()) {
      await tx.userPermissionGrant.update({ where: { id: grantIds[index] }, data });
    }
  });
  const changed = await snapshot();
  const allowed = await conferInitialAccess(db, target, [file]);
  assert.deepEqual(staleKeys(allowed), []);
  if (allowed.missingOrganizations.length === 0) assert.equal(allowed.code, 0);
  assert.deepEqual(await snapshot(), changed);
}));
