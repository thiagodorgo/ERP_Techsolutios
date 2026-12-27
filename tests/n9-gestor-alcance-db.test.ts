import "./helpers/forcar-prisma.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import type { Prisma } from "@prisma/client";

import { call, desmontarArnes, montarArnes, type Arnes } from "./bapporg2s_familia-helper.js";
import { novaOrganizacao, novoUsuario, papelGlobal } from "./helpers/users-seg-desativado-sessao.js";

const GROUPS = "/api/v1/platform/billing/economic-groups";
let h: Arnes;
let platformId: string;
let platformHeaders: Record<string, string>;

before(async () => {
  assert.ok(process.env.DATABASE_URL);
  h = await montarArnes(process.env.DATABASE_URL);
  await papelGlobal(h, "tenant_admin", "tenant");
  await papelGlobal(h, "field_technician", "tenant");
  platformId = (await h.admin.tenant.upsert({
    where: { slug: "platform" }, update: {}, create: { slug: "platform", name: "Plataforma" },
  })).id;
  const { id: roleId } = await papelGlobal(h, "super_admin");
  for (const key of ["platform:billing:manage", "platform:billing:read", "platform:users:create_admin", "platform:tenants:create"]) {
    const { id: permissionId } = await h.admin.permission.upsert({
      where: { key }, update: {}, create: { key, description: key },
    });
    await h.admin.rolePermission.upsert({
      where: { role_id_permission_id: { role_id: roleId, permission_id: permissionId } },
      create: { role_id: roleId, permission_id: permissionId }, update: {},
    });
  }
  const email = `gestor-plataforma-${randomUUID()}@example.invalid`;
  const user = await h.admin.user.create({ data: {
    tenant_id: platformId, email, name: "Operador de plataforma", status: "active",
  } });
  await h.admin.userRoleAssignment.create({ data: { tenant_id: platformId, user_id: user.id, role_id: roleId } });
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  platformHeaders = {
    authorization: `Bearer ${await signAccessToken({ user_id: user.id, tenant_id: platformId, email, roles: ["super_admin"] })}`,
  };
});

after(async () => {
  if (!h) return;
  await h.admin.economicGroupManager.deleteMany({
    where: { tenant_id: platformId, group_id: { in: h.groupIds } },
  });
  await desmontarArnes(h);
});

async function organization(email?: string) {
  return novaOrganizacao(h, "alcance", { roleKey: "tenant_admin", email });
}

async function link(tenantId: string, userId: string, identityId?: string, mode = "backfill") {
  const id = identityId ?? (await h.admin.authIdentity.create({ data: { id: randomUUID() } })).id;
  await h.admin.authIdentityLink.upsert({
    where: { tenant_id_user_id: { tenant_id: tenantId, user_id: userId } },
    create: { tenant_id: tenantId, user_id: userId, identity_id: id, attached_via: mode },
    update: { identity_id: id, attached_via: mode },
  });
  return id;
}

async function scenario(originEmail?: string) {
  const [origin, second, third, outside] = await Promise.all([
    organization(originEmail), organization(), organization(), organization(),
  ]);
  const identity = await link(origin.tenantId, origin.userId);
  await h.admin.user.updateMany({
    where: { id: origin.userId, tenant_id: origin.tenantId },
    data: { created_at: new Date("2024-01-01T00:00:00Z") },
  });
  const group = await h.admin.economicGroup.create({ data: { name: `Grupo ${randomUUID()}` } });
  h.groupIds.push(group.id);
  await h.admin.economicGroupMember.createMany({ data: [origin, second, third].map((org) => ({
    tenant_id: org.tenantId, group_id: group.id, valid_from: new Date("2024-01-01T00:00:00Z"),
  })) });
  return { origin, second, third, outside, identity, groupId: group.id, path: `${GROUPS}/${group.id}/managers` };
}

function post(path: string, body: unknown = {}) {
  return call(h, path, { method: "POST", headers: platformHeaders, body });
}

function select(organizationId: string, userId: string, reason = "Gestão da empresa inteira") {
  return { organizationId, userId, reason };
}

async function orgName(tenantId: string) {
  return (await h.admin.tenant.findUniqueOrThrow({ where: { id: tenantId } })).name;
}

async function snapshot(groupId: string, tenantIds: string[]) {
  return {
    marks: await h.admin.economicGroupManager.findMany({ where: { group_id: groupId }, orderBy: { id: "asc" } }),
    accounts: await h.admin.user.findMany({ where: { tenant_id: { in: tenantIds } }, orderBy: { id: "asc" } }),
    grants: await h.admin.userCreationLog.findMany({ where: { tenant_id: { in: tenantIds } }, orderBy: { seq: "asc" } }),
    sessions: await h.admin.authSession.findMany({ where: { tenant_id: { in: tenantIds } }, orderBy: { id: "asc" } }),
    links: await h.admin.authIdentityLink.findMany({ where: { tenant_id: { in: tenantIds } }, orderBy: { id: "asc" } }),
    organizationTrails: await h.admin.auditLog.findMany({ where: { tenant_id: { in: tenantIds } }, orderBy: { id: "asc" } }),
    platformTrails: await h.admin.platformAuditLog.findMany({
      where: { tenant_id: { in: tenantIds }, entity: "economic_group_manager" }, orderBy: { id: "asc" },
    }),
  };
}

test("T-7B/T-7C · nomeação inicial usa o par persistido e retomada não duplica", async () => {
  const s = await scenario();
  await link(s.origin.tenantId, s.origin.userId, s.identity, "religacao");
  await link(s.second.tenantId, s.second.userId, s.identity);
  const branch = await h.admin.branch.create({ data: { tenant_id: s.second.tenantId, name: "Filial", code: "F1" } });
  const scope = await h.admin.userAccessScope.create({ data: {
    tenant_id: s.second.tenantId, user_id: s.second.userId, scope_type: "BRANCH",
    branch_id: branch.id, created_by: s.second.userId, updated_by: s.second.userId,
  } });
  const { status, body } = await post(s.path);
  assert.equal(status, 201, JSON.stringify(body));
  const byName = new Map(body.access.map((outcome: { organizationName: string; status: string }) => [outcome.organizationName, outcome.status]));
  assert.equal(byName.size, 3);
  assert.equal(byName.get(await orgName(s.origin.tenantId)), "done");
  assert.equal(byName.get(await orgName(s.second.tenantId)), "manual_review");
  assert.equal(byName.get(await orgName(s.third.tenantId)), "done");
  const tenantIds = [s.origin, s.second, s.third, s.outside].map(({ tenantId }) => tenantId);
  const beforeRepeat = await snapshot(s.groupId, tenantIds);
  const repeated = await post(s.path);
  assert.equal(repeated.status, 409);
  assert.equal(repeated.body.error.reason, "already_group_manager");
  assert.deepEqual(await snapshot(s.groupId, tenantIds), beforeRepeat);
  assert.equal(beforeRepeat.grants.length, 1);
  const [grant] = beforeRepeat.grants;
  assert.equal(grant.tenant_id, s.third.tenantId);
  assert.equal(grant.origin_tenant_id, s.origin.tenantId);
  assert.equal(grant.group_manager_grant_id, body.data.managerId);
  assert.equal(beforeRepeat.links.find((row) => row.user_id === grant.user_id)?.attached_via, "concessao");
  const newUser = await h.admin.user.findFirstOrThrow({ where: { tenant_id: s.third.tenantId, id: grant.user_id! } });
  assert.equal(newUser.email, s.origin.email);
  assert.equal(await h.admin.userAccessScope.count({ where: {
    tenant_id: s.third.tenantId, user_id: newUser.id, scope_type: "ORGANIZATION",
  } }), 1);
  const detailPath = `${GROUPS}/${s.groupId}`;
  const current = await call(h, detailPath, { headers: platformHeaders });
  assert.equal(current.status, 200);
  assert.equal(current.body.data.managerAccessPending, true);
  await h.admin.userAccessScope.delete({ where: { id: scope.id } });
  const resumed = await post(s.path, { resumePendingAccess: true });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.deepEqual(resumed.body.access.map((entry: { status: string }) => entry.status), ["done", "done", "done"]);
  assert.deepEqual(await snapshot(s.groupId, tenantIds), beforeRepeat);
  const complete = await call(h, detailPath, { headers: platformHeaders });
  assert.equal(complete.body.data.managerAccessPending, false);
});

test("T-7E · falha de alcance na sucessão reverte marca, contas, sessões e trilhas", async () => {
  const s = await scenario();
  const seeded = await post(s.path);
  assert.equal(seeded.status, 201, JSON.stringify(seeded.body));
  const next = await novoUsuario(h, s.second.tenantId, "novo-gestor", "tenant_admin");
  await link(s.second.tenantId, next.userId);
  const conflict = await h.admin.user.create({ data: {
    tenant_id: s.third.tenantId, name: "Conta independente", email: next.email, status: "active",
  } });
  await link(s.third.tenantId, conflict.id);
  const tenants = [s.origin.tenantId, s.second.tenantId, s.third.tenantId];
  const beforeSwap = await snapshot(s.groupId, tenants);
  const refused = await post(s.path, select(s.second.tenantId, next.userId));
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error.reason, "group_manager_access_incomplete");
  assert.deepEqual(await snapshot(s.groupId, tenants), beforeSwap);
});

test("T-7B · retomada recusa marca ausente, legado, ambiguidade e credencial ausente", async () => {
  const s = await scenario();
  const command = { resumePendingAccess: true };
  const tenants = [s.origin.tenantId, s.second.tenantId, s.third.tenantId];
  const rejected = async (reason: string) => {
    const original = await snapshot(s.groupId, tenants);
    const refusal = await post(s.path, command);
    assert.equal(refusal.status, 409, JSON.stringify(refusal.body));
    assert.equal(refusal.body.error.reason, reason);
    assert.deepEqual(await snapshot(s.groupId, tenants), original);
  };
  await rejected("group_manager_required");
  const mark = await h.admin.economicGroupManager.create({ data: {
    tenant_id: platformId, group_id: s.groupId, identity_id: s.identity,
  } });
  await rejected("group_manager_origin_invalid");
  const secondIdentity = await link(s.second.tenantId, s.second.userId);
  const extra = await h.admin.economicGroupManager.create({ data: {
    tenant_id: platformId, group_id: s.groupId, identity_id: secondIdentity,
    origin_tenant_id: s.second.tenantId, origin_user_id: s.second.userId,
  } });
  await rejected("group_manager_origin_ambiguous");
  await h.admin.economicGroupManager.updateMany({
    where: { tenant_id: platformId, id: extra.id }, data: { revoked_at: new Date() },
  });
  await h.admin.economicGroupManager.updateMany({
    where: { tenant_id: platformId, id: mark.id }, data: {
      origin_tenant_id: s.origin.tenantId, origin_user_id: s.origin.userId,
    },
  });
  await link(s.origin.tenantId, s.origin.userId);
  await rejected("group_manager_origin_invalid");
  await link(s.origin.tenantId, s.origin.userId, s.identity);
  await novoUsuario(h, s.origin.tenantId, "outra-credencial", "tenant_admin");
  await h.admin.localAuthCredential.deleteMany({ where: { tenant_id: s.origin.tenantId, user_id: s.origin.userId } });
  await rejected("group_manager_origin_invalid");
});

test("T-7E · sucessão recusa origem ou destino que dependeria da marca revogada", async () => {
  for (const dependency of ["origin", "destination"] as const) {
    const s = await scenario();
    const initial = await post(s.path);
    assert.equal(initial.status, 201, JSON.stringify(initial.body));
    const destinations = [s.origin.tenantId, s.second.tenantId, s.third.tenantId];
    const generated = await h.admin.userCreationLog.findFirstOrThrow({ where: {
      tenant_id: s.third.tenantId, group_manager_grant_id: initial.body.data.managerId,
    } });
    const next = dependency === "origin" ? {
      tenantId: s.third.tenantId, userId: generated.user_id!,
    } : { tenantId: s.second.tenantId, userId: (await novoUsuario(h, s.second.tenantId, "sucessor", "tenant_admin")).userId };
    const nextIdentity = await link(next.tenantId, next.userId);
    if (dependency === "destination") {
      await link(s.third.tenantId, generated.user_id!, nextIdentity, "religacao");
    } else {
      const email = `origem-religada-${randomUUID()}@example.invalid`;
      const where = { tenant_id: next.tenantId, user_id: next.userId };
      await h.admin.user.updateMany({ where: { tenant_id: next.tenantId, id: next.userId }, data: { email } });
      await h.admin.localAuthCredential.updateMany({ where, data: { email } });
    }
    const original = await snapshot(s.groupId, destinations);
    const refusal = await post(s.path, select(next.tenantId, next.userId));
    assert.equal(refusal.status, 409, JSON.stringify(refusal.body));
    assert.equal(refusal.body.error.reason, dependency === "origin" ? "group_manager_origin_invalid" : "group_manager_access_incomplete");
    assert.deepEqual(await snapshot(s.groupId, destinations), original);
  }
});

test("T-7C · revogação encerra sessões e concessões da marca, preservando acesso comum", async () => {
  const s = await scenario();
  const initial = await post(s.path);
  assert.equal(initial.status, 201, JSON.stringify(initial.body));
  const otherIdentity = await link(s.second.tenantId, s.second.userId);
  await h.admin.economicGroupManager.create({ data: {
    tenant_id: platformId, group_id: s.groupId, identity_id: otherIdentity,
    origin_tenant_id: s.second.tenantId, origin_user_id: s.second.userId,
  } });
  const common = await novoUsuario(h, s.second.tenantId, "acesso-comum", "field_technician");
  const generated = await h.admin.userCreationLog.findFirstOrThrow({ where: {
    tenant_id: s.third.tenantId, group_manager_grant_id: initial.body.data.managerId,
  } });
  const previousSecondGrant = await h.admin.userCreationLog.findFirstOrThrow({ where: {
    tenant_id: s.second.tenantId, group_manager_grant_id: initial.body.data.managerId,
  } });
  await link(s.second.tenantId, previousSecondGrant.user_id!);
  await link(s.second.tenantId, common.userId, s.identity, "concessao");
  await h.admin.userCreationLog.create({ data: {
    tenant_id: s.second.tenantId, user_id: common.userId, state: "concessao",
    origin_tenant_id: s.origin.tenantId, email_key: randomUUID(),
  } });
  const session = await h.admin.authSession.create({ data: {
    tenant_id: s.third.tenantId, user_id: generated.user_id!,
    refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 60_000),
  } });
  const path = `${s.path}/${initial.body.data.managerId}`;
  await h.admin.user.updateMany({ where: { tenant_id: s.third.tenantId, id: s.third.userId }, data: { status: "inactive" } });
  const tenants = [s.origin.tenantId, s.second.tenantId, s.third.tenantId];
  const original = await snapshot(s.groupId, tenants);
  const refusal = await call(h, path, { method: "DELETE", headers: platformHeaders });
  assert.equal(refusal.status, 409, JSON.stringify(refusal.body));
  assert.equal(refusal.body.error.reason, "last_org_wide_admin");
  assert.deepEqual(await snapshot(s.groupId, tenants), original);
  await h.admin.user.updateMany({ where: { tenant_id: s.third.tenantId, id: s.third.userId }, data: { status: "active" } });
  const revoked = await call(h, path, { method: "DELETE", headers: platformHeaders });
  assert.equal(revoked.status, 204, JSON.stringify(revoked.body));
  const final = await snapshot(s.groupId, tenants);
  assert.equal(final.accounts.find((user) => user.id === generated.user_id)?.status, "inactive");
  assert.ok(final.sessions.find((value) => value.id === session.id)?.revoked_at);
  assert.equal(final.accounts.find((user) => user.id === common.userId)?.status, "active");
  assert.equal(final.accounts.find((user) => user.id === s.origin.userId)?.status, "active");
});

test("T-4B · sucessões com e sem marca anterior mantêm alcance e trilha de plataforma", async () => {
  const s = await scenario();
  await link(s.second.tenantId, s.second.userId);
  await link(s.third.tenantId, s.third.userId);
  const first = await post(s.path, select(s.origin.tenantId, s.origin.userId, "  Primeiro mandato  "));
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.deepEqual(first.body.access.map((entry: { status: string }) => entry.status), ["done", "done", "done"]);
  const responses = await Promise.all([
    post(s.path, select(s.second.tenantId, s.second.userId, "  Sucessão A  ")),
    post(s.path, select(s.third.tenantId, s.third.userId, "  Sucessão B  ")),
  ]);
  for (const result of responses) {
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.deepEqual(result.body.access.map((entry: { status: string }) => entry.status), ["done", "done", "done"]);
  }
  const state = await snapshot(s.groupId, [s.origin.tenantId, s.second.tenantId, s.third.tenantId]);
  assert.equal(state.marks.length, 3);
  assert.equal(state.marks.filter((mark) => mark.revoked_at === null).length, 1);
  for (const [response, origin, reason] of [
    [first, s.origin, "Primeiro mandato"],
    [responses[0], s.second, "Sucessão A"],
    [responses[1], s.third, "Sucessão B"],
  ] as const) {
    const id = response.body.data.managerId;
    const mark = state.marks.find((entry) => entry.id === id);
    assert.equal(mark?.origin_tenant_id, origin.tenantId);
    assert.equal(mark?.origin_user_id, origin.userId);
    const trail = state.platformTrails.find((entry) => entry.entity_id === id && entry.action === "economic_group.manager_granted");
    assert.equal(trail?.tenant_id, origin.tenantId);
    assert.ok(trail?.metadata && typeof trail.metadata === "object" && !Array.isArray(trail.metadata));
    assert.equal(trail.metadata.reason, reason);
    assert.equal(trail.metadata.group_id, s.groupId);
    assert.equal(trail.metadata.previous_manager_id === null, response === first);
  }
});

test("T-7B · a retomada repara conflito de e-mail e não concede acesso ao incluir membro", async () => {
  const s = await scenario();
  const conflict = await h.admin.user.create({ data: {
    tenant_id: s.third.tenantId, email: s.origin.email, name: "Conta independente", status: "active",
  } });
  await link(s.third.tenantId, conflict.id);
  const result = await post(s.path);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const thirdName = await orgName(s.third.tenantId);
  assert.equal(result.body.access.find((value: { organizationName: string }) => value.organizationName === thirdName)?.status, "email_conflict");
  await h.admin.user.updateMany({
    where: { tenant_id: s.third.tenantId, id: conflict.id },
    data: { email: `independente-${randomUUID()}@example.invalid` },
  });
  const newMember = await call(h, `${GROUPS}/${s.groupId}/members`, {
    method: "PUT", headers: platformHeaders,
    body: { tenantIds: [s.origin, s.second, s.third, s.outside].map(({ tenantId }) => tenantId) },
  });
  assert.equal(newMember.status, 200, JSON.stringify(newMember.body));
  assert.equal(newMember.body.data.managerAccessPending, true);
  assert.equal(await h.admin.userCreationLog.count({ where: {
    tenant_id: { in: [s.third.tenantId, s.outside.tenantId] },
    group_manager_grant_id: result.body.data.managerId,
  } }), 0);
  const resume = await post(s.path, { resumePendingAccess: true });
  assert.equal(resume.status, 200, JSON.stringify(resume.body));
  assert.deepEqual(resume.body.access.map((value: { status: string }) => value.status), ["done", "done", "done", "done"]);
  assert.equal(await h.admin.userCreationLog.count({ where: {
    tenant_id: { in: [s.third.tenantId, s.outside.tenantId] },
    group_manager_grant_id: result.body.data.managerId,
  } }), 2);
});

test("T-7B · a comparação distingue o sublinhado literal e ignora diferenças de caixa", async () => {
  const suffix = randomUUID();
  const email = `gestor_grupo-${suffix}@example.invalid`;
  const s = await scenario(email);
  const distinctEmail = `gestor-grupo-${suffix}@example.invalid`;
  const distinct = await h.admin.user.create({ data: {
    tenant_id: s.second.tenantId, email: distinctEmail, name: "Conta independente", status: "active",
  } });
  await h.admin.user.create({ data: {
    tenant_id: s.third.tenantId, email: email.toUpperCase(), name: "Conta com e-mail ocupado", status: "active",
  } });

  const result = await post(s.path);
  assert.equal(result.status, 201, JSON.stringify(result.body.error));
  const statuses = new Map(result.body.access.map(
    ({ organizationName, status }: { organizationName: string; status: string }) => [organizationName, status],
  ));
  assert.equal(statuses.get(await orgName(s.second.tenantId)), "done");
  assert.equal(statuses.get(await orgName(s.third.tenantId)), "email_conflict");
  const accounts = await h.admin.user.findMany({
    where: { tenant_id: s.second.tenantId, email: { in: [email, distinctEmail] } },
    select: { id: true, email: true, status: true },
  });
  assert.equal(accounts.length, 2);
  assert.ok(accounts.some((account) => account.email === email && account.status === "active"));
  assert.deepEqual(accounts.find(({ id }) => id === distinct.id), { id: distinct.id, email: distinctEmail, status: "active" });
});

test("T-7C · DTO comum mantém técnico e o fluxo interno exige marca viva", async () => {
  const s = await scenario();
  const { administradorDe } = await import("./helpers/users-seg-desativado-sessao.js");
  const { cpfDeTeste } = await import("./helpers/cpf-de-teste.js");
  const actor = await administradorDe(h, s.second.tenantId);
  const result = await call(h, "/api/v1/users/access-grants", {
    method: "POST", headers: actor.headers, body: {
      name: "Acesso comum", email: s.origin.email, cpf: cpfDeTeste(),
      scopes: [{ scopeType: "ORGANIZATION" }], asGroupManager: true, groupManagerGrantId: randomUUID(),
    },
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const savedGrant = await h.admin.userCreationLog.findFirstOrThrow({ where: {
    tenant_id: s.second.tenantId, state: "concessao",
  } });
  assert.equal(savedGrant.group_manager_grant_id, null);
  const roles = await h.admin.userRoleAssignment.findMany({ where: {
    tenant_id: s.second.tenantId, user_id: savedGrant.user_id!,
  }, select: { role: { select: { key: true } } } });
  assert.deepEqual(roles, [{ role: { key: "field_technician" } }]);

  const { withTenantRls } = await import("../src/database/rls.js");
  const { grantAccessInTransaction } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");
  const original = await snapshot(s.groupId, [s.origin.tenantId, s.third.tenantId]);
  await assert.rejects(withTenantRls(h.client, s.third.tenantId, (tx) => grantAccessInTransaction(tx, {
    tenantId: s.third.tenantId, name: "Gestor", email: s.origin.email,
    asGroupManager: true, groupManagerGrantId: randomUUID(), groupId: s.groupId, today: "2026-12-27",
  })), { reason: "group_manager_origin_invalid" });
  assert.deepEqual(await snapshot(s.groupId, [s.origin.tenantId, s.third.tenantId]), original);
});

test("T-7B/T-7C · concessão interna relê vigência em origem e destino de forma independente", async () => {
  const { withTenantRls } = await import("../src/database/rls.js");
  const { grantAccessInTransaction } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");
  for (const exited of ["origin", "third"] as const) {
    const s = await scenario();
    const mark = await h.admin.economicGroupManager.create({ data: {
      tenant_id: platformId, group_id: s.groupId, identity_id: s.identity,
      origin_tenant_id: s.origin.tenantId, origin_user_id: s.origin.userId,
    } });
    await h.admin.economicGroupMember.updateMany({
      where: { tenant_id: s[exited].tenantId, group_id: s.groupId },
      data: { valid_to: new Date("2025-01-01T00:00:00Z") },
    });
    const tenants = [s.origin.tenantId, s.third.tenantId];
    const original = await snapshot(s.groupId, tenants);
    await assert.rejects(withTenantRls(h.client, s.third.tenantId, (tx) => grantAccessInTransaction(tx, {
      tenantId: s.third.tenantId, name: "Gestor", email: s.origin.email,
      asGroupManager: true, groupManagerGrantId: mark.id, groupId: s.groupId, today: "2026-12-27",
    })), { reason: "group_manager_origin_invalid" });
    assert.deepEqual(await snapshot(s.groupId, tenants), original);
  }
});

test("T-7B · POST de grupo conclui a concessão após o commit da nomeação", async () => {
  const origin = await organization();
  const destination = await organization();
  await link(origin.tenantId, origin.userId);
  await h.admin.user.updateMany({
    where: { id: origin.userId, tenant_id: origin.tenantId }, data: { created_at: new Date("2024-01-01") },
  });
  const created = await post(GROUPS, {
    name: `Grupo ${randomUUID()}`, tenantIds: [origin.tenantId, destination.tenantId],
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  h.groupIds.push(created.body.data.id);
  assert.deepEqual(created.body.access.map((entry: { status: string }) => entry.status), ["done", "done"]);
  const mark = await h.admin.economicGroupManager.findFirstOrThrow({ where: {
    tenant_id: platformId, group_id: created.body.data.id,
  } });
  assert.equal(mark.origin_user_id, origin.userId);
  const [grant] = await h.admin.userCreationLog.findMany({ where: { tenant_id: destination.tenantId } });
  assert.equal(grant.group_manager_grant_id, mark.id);
  assert.equal(grant.origin_tenant_id, origin.tenantId);
});

test("T-7B · console conclui alcance quando provisiona o grupo ou nomeia a primeira conta", async () => {
  const tenants = "/api/v1/platform/tenants";
  const created = await post(tenants, {
    name: `Organização ${randomUUID()}`, group: { name: `Grupo ${randomUUID()}` },
    admin: { name: "Primeiro administrador", email: `admin-${randomUUID()}@example.invalid` },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { organization, provisioning } = created.body.data;
  h.tenantIds.push(organization.id);
  assert.equal(provisioning.group.status, "done", JSON.stringify(provisioning));
  h.groupIds.push(organization.group.id);
  assert.deepEqual(created.body.data.access, [{ organizationName: organization.name, status: "done" }]);

  const emptyTenant = await h.admin.tenant.create({
    data: { slug: `primeiro-admin-${randomUUID()}`, name: "Organização sem administrador" },
  });
  h.tenantIds.push(emptyTenant.id);
  const group = await h.admin.economicGroup.create({ data: { name: `Grupo legado ${randomUUID()}` } });
  h.groupIds.push(group.id);
  await h.admin.economicGroupMember.create({ data: {
    tenant_id: emptyTenant.id, group_id: group.id, valid_from: new Date("2024-01-01"),
  } });
  const admin = await post(`${tenants}/${emptyTenant.id}/admin-user`, {
    name: "Primeiro administrador", email: `admin-${randomUUID()}@example.invalid`, accessScope: "ORGANIZATION",
  });
  assert.equal(admin.status, 201, JSON.stringify(admin.body));
  assert.deepEqual(admin.body.data.access, [{ organizationName: emptyTenant.name, status: "done" }]);
});

test("T-7E · falha técnica após escrever a sessão reverte a sucessão inteira", async () => {
  const s = await scenario();
  const first = await post(s.path);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const next = await novoUsuario(h, s.second.tenantId, "sucessor", "tenant_admin");
  await link(s.second.tenantId, next.userId);
  const grant = await h.admin.userCreationLog.findFirstOrThrow({ where: {
    tenant_id: s.third.tenantId, group_manager_grant_id: first.body.data.managerId,
  } });
  await h.admin.authSession.create({ data: {
    tenant_id: grant.tenant_id, user_id: grant.user_id!, refresh_token_hash: randomUUID(),
    expires_at: new Date(Date.now() + 60_000),
  } });
  const { PrismaEconomicGroupManagersRepository, completeManagerSuccession } = await import(
    "../src/modules/subscription-billing/economic-groups/economic-group-managers.prisma.js"
  );
  const { setEconomicGroupManagersRepositoryForTests } = await import(
    "../src/modules/subscription-billing/economic-groups/economic-group-managers.factory.js"
  );
  let writtenSessions = 0;
  const failing = h.client.$extends({ query: {
    authSession: {
      async updateMany({ args, query }) {
        const result = await query(args);
        if (args.where?.tenant_id === grant.tenant_id && args.where?.user_id === grant.user_id) {
          writtenSessions = result.count;
          throw new Error("Falha controlada depois da escrita da sessão");
        }
        return result;
      },
    },
  } });
  const tenants = [s.origin.tenantId, s.second.tenantId, s.third.tenantId];
  const original = await snapshot(s.groupId, tenants);
  setEconomicGroupManagersRepositoryForTests(new PrismaEconomicGroupManagersRepository(
    failing as unknown as typeof h.client, completeManagerSuccession,
  ));
  try {
    const response = await post(s.path, select(s.second.tenantId, next.userId));
    assert.ok(response.status >= 400, JSON.stringify(response.body));
    assert.equal(writtenSessions, 1);
    assert.deepEqual(await snapshot(s.groupId, tenants), original);
  } finally {
    setEconomicGroupManagersRepositoryForTests(undefined);
  }
});

test("T-7E · sucessão protege o último administrador de um destino afetado fora da vigência", async () => {
  const s = await scenario();
  const first = await post(s.path);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const next = await novoUsuario(h, s.second.tenantId, "sucessor", "tenant_admin");
  await link(s.second.tenantId, next.userId);
  await h.admin.economicGroupMember.updateMany({
    where: { tenant_id: s.third.tenantId, group_id: s.groupId },
    data: { valid_to: new Date("2025-01-01") },
  });
  await h.admin.user.updateMany({
    where: { tenant_id: s.third.tenantId, id: s.third.userId }, data: { status: "inactive" },
  });
  const tenants = [s.origin.tenantId, s.second.tenantId, s.third.tenantId];
  const original = await snapshot(s.groupId, tenants);
  const refusal = await post(s.path, select(s.second.tenantId, next.userId));
  assert.equal(refusal.status, 409, JSON.stringify(refusal.body));
  assert.equal(refusal.body.error.reason, "last_org_wide_admin");
  assert.deepEqual(await snapshot(s.groupId, tenants), original);
});

test("T-7B · POST vazio preserva uma pendência que a retomada explícita conclui", async () => {
  const s = await scenario();
  const mark = await h.admin.economicGroupManager.create({ data: {
    tenant_id: platformId, group_id: s.groupId, identity_id: s.identity,
    origin_tenant_id: s.origin.tenantId, origin_user_id: s.origin.userId,
  } });
  const tenants = [s.origin.tenantId, s.second.tenantId, s.third.tenantId];
  const before = await snapshot(s.groupId, tenants);
  const repeated = await post(s.path);
  assert.equal(repeated.status, 409, JSON.stringify(repeated.body));
  assert.equal(repeated.body.error.reason, "already_group_manager");
  assert.deepEqual(await snapshot(s.groupId, tenants), before);
  const resumed = await post(s.path, { resumePendingAccess: true });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.deepEqual(resumed.body.access.map((item: { status: string }) => item.status), ["done", "done", "done"]);
  const after = await snapshot(s.groupId, tenants);
  assert.deepEqual(after.marks, before.marks);
  assert.equal(after.grants.length, 2);
  assert.ok(after.grants.every((row) => row.group_manager_grant_id === mark.id));
});

test("T-7B · retomada parcial mantém o destino confirmado se a origem perder a credencial", async () => {
  const s = await scenario();
  await link(s.origin.tenantId, s.origin.userId, s.identity, "concessao");
  const mark = await h.admin.economicGroupManager.create({ data: {
    tenant_id: platformId, group_id: s.groupId, identity_id: s.identity,
    origin_tenant_id: s.origin.tenantId, origin_user_id: s.origin.userId,
  } });
  const [first, remaining] = [s.second, s.third].sort((left, right) => left.tenantId.localeCompare(right.tenantId));
  const confirmedName = await orgName(first!.tenantId);
  const pendingName = await orgName(remaining!.tenantId);
  const { PrismaEconomicGroupManagersRepository, completeManagerSuccession } = await import(
    "../src/modules/subscription-billing/economic-groups/economic-group-managers.prisma.js"
  );
  const { setEconomicGroupManagersRepositoryForTests } = await import(
    "../src/modules/subscription-billing/economic-groups/economic-group-managers.factory.js"
  );
  let removedCredential = false;
  const wrapped = new Proxy(h.client, {
    get(target, property, receiver) {
      if (property !== "$transaction") return Reflect.get(target, property, receiver);
      return async <T>(
        work: (tx: Prisma.TransactionClient) => Promise<T>,
        options?: { maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel },
      ): Promise<T> => {
        const result = await target.$transaction(work, options);
        if (result && typeof result === "object" && "organizationName" in result &&
          result.organizationName === confirmedName && "status" in result && result.status === "done") {
          const deletion = await h.admin.localAuthCredential.deleteMany({
            where: { tenant_id: s.origin.tenantId, user_id: s.origin.userId },
          });
          removedCredential = deletion.count === 1;
        }
        return result;
      };
    },
  });
  setEconomicGroupManagersRepositoryForTests(new PrismaEconomicGroupManagersRepository(wrapped, completeManagerSuccession));
  try {
    const result = await post(s.path, { resumePendingAccess: true });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(removedCredential, true);
    const access = result.body.access as { organizationName: string; status: string }[];
    assert.equal(access.find((item) => item.organizationName === confirmedName)?.status, "done");
    assert.equal(access.find((item) => item.organizationName === pendingName)?.status, "failed");
    const grants = await h.admin.userCreationLog.findMany({ where: {
      tenant_id: { in: [first!.tenantId, remaining!.tenantId] }, group_manager_grant_id: mark.id,
    } });
    assert.deepEqual(grants.map((row) => row.tenant_id), [first!.tenantId]);
    const detail = await call(h, `${GROUPS}/${s.groupId}`, { headers: platformHeaders });
    assert.equal(detail.body.data.managerAccessPending, true);
  } finally {
    setEconomicGroupManagersRepositoryForTests(undefined);
  }
});

test("T-7B · falha ao listar destinos não transforma a nomeação confirmada em erro de acesso", async () => {
  const { completeInitialManagerAccess } = await import("../src/modules/subscription-billing/economic-groups/economic-group-manager-access.js");
  type Client = Parameters<typeof completeInitialManagerAccess>[0];
  const failure = new Error("Falha controlada na enumeração");
  const client = { $transaction: async () => { throw failure; } } as unknown as Client;
  assert.deepEqual(await completeInitialManagerAccess(client, "grupo", "marca", "2026-12-27"), { access: [] });
  await assert.rejects(completeInitialManagerAccess(client, "grupo", "marca", "2026-12-27", true), failure);
});

test("T-7E · sucessão preserva a concessão comum e a sessão da identidade anterior", async () => {
  const s = await scenario();
  const { administradorDe } = await import("./helpers/users-seg-desativado-sessao.js");
  const { cpfDeTeste } = await import("./helpers/cpf-de-teste.js");
  const actor = await administradorDe(h, s.second.tenantId);
  const common = await call(h, "/api/v1/users/access-grants", {
    method: "POST", headers: actor.headers, body: {
      name: "Técnico com acesso comum", email: s.origin.email, cpf: cpfDeTeste(),
      scopes: [{ scopeType: "ORGANIZATION" }],
    },
  });
  assert.equal(common.status, 201, JSON.stringify(common.body));
  const commonUserId = common.body.data.user.id;
  const commonSession = await h.admin.authSession.create({ data: {
    tenant_id: s.second.tenantId, user_id: commonUserId, refresh_token_hash: randomUUID(),
    expires_at: new Date(Date.now() + 60_000),
  } });
  const first = await post(s.path);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const previousGrant = await h.admin.userCreationLog.findFirstOrThrow({ where: {
    tenant_id: s.third.tenantId, group_manager_grant_id: first.body.data.managerId,
  } });
  await link(s.second.tenantId, s.second.userId);
  const replaced = await post(s.path, select(s.second.tenantId, s.second.userId));
  assert.equal(replaced.status, 201, JSON.stringify(replaced.body));
  assert.deepEqual(replaced.body.access.map((item: { status: string }) => item.status), ["done", "done", "done"]);
  const final = await snapshot(s.groupId, [s.origin.tenantId, s.second.tenantId, s.third.tenantId]);
  assert.equal(final.accounts.find((row) => row.id === commonUserId)?.status, "active");
  assert.equal(final.accounts.find((row) => row.id === previousGrant.user_id)?.status, "inactive");
  assert.equal(final.sessions.find((row) => row.id === commonSession.id)?.revoked_at, null);
  assert.equal(final.grants.find((row) => row.user_id === commonUserId)?.group_manager_grant_id, null);
});

test("T-7C · índice da marca e coluna anulável no catálogo", async () => {
  const indexes = await h.admin.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
    SELECT indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'user_creation_log'
      AND indexname = 'user_creation_log_tenant_id_group_manager_grant_id_idx'
  `;
  assert.deepEqual(indexes.map(({ indexname, indexdef }) => ({ indexname, indexdef: indexdef.replace(/\s+/g, " ").trim() })), [{
    indexname: "user_creation_log_tenant_id_group_manager_grant_id_idx",
    indexdef: "CREATE INDEX user_creation_log_tenant_id_group_manager_grant_id_idx ON public.user_creation_log USING btree (tenant_id, group_manager_grant_id)",
  }]);
  const fields = await h.admin.$queryRaw<Array<{ data_type: string; is_nullable: string }>>`
    SELECT data_type, is_nullable FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'user_creation_log' AND column_name = 'group_manager_grant_id'
  `;
  assert.deepEqual(fields, [{ data_type: "uuid", is_nullable: "YES" }]);
});
