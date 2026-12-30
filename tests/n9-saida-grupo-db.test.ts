import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "./helpers/forcar-prisma.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, mock, test } from "node:test";



import { todayBusinessDate } from "../src/modules/subscription-billing/economic-groups/membership.rules.js";
import { groupProbeClock } from "../src/modules/core-saas/services/group-peer-probe.js";
import { call, desmontarArnes, type Arnes } from "./bapporg2s_familia-helper.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";
import { grantAuthLoginCandidatesExecuteToRole } from "./helpers/auth-login-candidates-grant.js";
import { snapshotRoleLockWaiters, waitForRoleSessionBlockedBy } from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { administradorDe, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, papelGlobal } from "./helpers/users-seg-desativado-sessao.js";

const GROUPS = "/api/v1/platform/billing/economic-groups";
let h: Arnes;
let platformId: string;
let platformUserId: string;
let platformHeaders: Record<string, string>;

before(async () => {
  assert.ok(process.env.DATABASE_URL);
  h = Object.assign(await montarSessaoReal(process.env.DATABASE_URL), { groupIds: [] });
  await papelGlobal(h, "tenant_admin", "tenant");
  await papelGlobal(h, "operator", "tenant");
  await withRoleCatalogLock(h.admin, (tx) => grantAuthLoginCandidatesExecuteToRole(tx, h.role.roleName));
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
  platformUserId = user.id;
  await h.admin.userRoleAssignment.create({ data: { tenant_id: platformId, user_id: user.id, role_id: roleId } });
  const session = await recordSession(platformId, user.id);
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const token = await signAccessToken({
    user_id: user.id, tenant_id: platformId, email, roles: ["super_admin"], session_id: session.id,
  });
  platformHeaders = authorization(token);
});

after(async () => {
  if (!h) return;
  await h.admin.economicGroupManager.deleteMany({
    where: { tenant_id: platformId, group_id: { in: h.groupIds } },
  });
  await desmontarArnes(h);
});

async function openingScenario() {
  const origin = await novaOrganizacao(h, "saida-origem", { roleKey: "tenant_admin" });
  const entrant = await novaOrganizacao(h, "saida-entrada", { roleKey: "tenant_admin" });
  const group = await h.admin.economicGroup.create({ data: { name: "Saída " + randomUUID() } });
  h.groupIds.push(group.id);
  const identity = await h.admin.authIdentity.create({ data: { id: randomUUID() } });
  await h.admin.authIdentityLink.create({ data: {
    tenant_id: origin.tenantId, user_id: origin.userId, identity_id: identity.id, attached_via: "backfill",
  } });
  await h.admin.economicGroupManager.create({ data: {
    tenant_id: platformId, group_id: group.id, identity_id: identity.id,
    origin_tenant_id: origin.tenantId, origin_user_id: origin.userId,
  } });
  await h.admin.economicGroupMember.create({ data: {
    group_id: group.id, tenant_id: origin.tenantId, valid_from: new Date("2024-01-01"),
  } });
  const day = businessDayAhead(7);
  const members = GROUPS + "/" + group.id + "/members";
  return { origin, entrant, group, day, members };
}

async function scheduleEmptyGroup({ group, members, day }: Awaited<ReturnType<typeof openingScenario>>) {
  const reply = await call(h, members, {
    method: "PUT", headers: platformHeaders, body: { tenantIds: [], validFrom: day },
  });
  assert.equal(reply.status, 200, JSON.stringify(reply.body.error));
  const links = await h.admin.economicGroupMember.findMany({ where: { group_id: group.id } });
  assert.equal(links.length, 1);
  assert.equal(links[0]?.valid_to?.toISOString().slice(0, 10), day);
}

async function snapshotOpening(groupId: string, tenantIds: string[]) {
  return {
    memberships: await h.admin.economicGroupMember.findMany({ where: { group_id: groupId }, orderBy: { id: "asc" } }),
    marks: await h.admin.economicGroupManager.findMany({ where: { group_id: groupId }, orderBy: { id: "asc" } }),
    trails: await h.admin.auditLog.findMany({ where: { tenant_id: { in: tenantIds } }, orderBy: { id: "asc" } }),
    platformTrails: await h.admin.platformAuditLog.findMany({ where: { actor_user_id: platformUserId }, orderBy: { id: "asc" } }),
  };
}

for (const door of ["PUT", "console"] as const) {
  test("T-8A · " + door + " recusa entrada com saída agendada da marca e preserva a gravação", async () => {
    const fixture = await openingScenario();
    await scheduleEmptyGroup(fixture);
    const { members, day, origin, entrant, group } = fixture;
    const tenantIds = [origin.tenantId, entrant.tenantId];
    const { name } = await h.admin.tenant.findUniqueOrThrow({ where: { id: origin.tenantId } });
    const before = await snapshotOpening(group.id, tenantIds);
    const organizationName = "Candidata " + randomUUID();
    const email = "candidata-" + randomUUID() + "@example.invalid";
    const reply = door === "PUT"
      ? await call(h, members, { method: "PUT", headers: platformHeaders, body: { tenantIds: [entrant.tenantId], validFrom: day } })
      : await call(h, "/api/v1/platform/tenants", {
        method: "POST", headers: platformHeaders,
        body: { name: organizationName, group: { id: group.id }, admin: { name: "Administrador", email } },
      });
    if (door === "console" && reply.status === 201) h.tenantIds.push(reply.body.data.organization.id);
    assert.equal(reply.status, 409, JSON.stringify(reply.body.error));
    assert.equal(reply.body.error.reason, "group_manager_leaving");
    assert.deepEqual(reply.body.error.organizations, [{ id: origin.tenantId, name }]);
    assert.deepEqual(await snapshotOpening(group.id, tenantIds), before);
    assert.equal(await h.admin.tenant.count({ where: { name: organizationName } }), 0);
    assert.equal(await h.admin.user.count({ where: { email } }), 0);
  });

  test("T-8A · " + door + " abre o vínculo quando a origem segue vigente", async () => {
    const { group, members, day, origin, entrant } = await openingScenario();
    const reply = door === "PUT"
      ? await call(h, members, { method: "PUT", headers: platformHeaders, body: {
        tenantIds: [origin.tenantId, entrant.tenantId], validFrom: day,
      } })
      : await call(h, "/api/v1/platform/tenants", {
        method: "POST", headers: platformHeaders, body: {
          name: "Candidata " + randomUUID(), group: { id: group.id },
          admin: { name: "Administrador", email: randomUUID() + "@example.invalid" },
        },
      });
    const createdId = reply.body.data?.organization?.id;
    if (createdId) h.tenantIds.push(createdId);
    assert.equal(reply.status, door === "PUT" ? 200 : 201, JSON.stringify(reply.body.error));
    assert.equal(await h.admin.economicGroupMember.count({
      where: { group_id: group.id, tenant_id: door === "PUT" ? entrant.tenantId : createdId },
    }), 1);
    if (door === "console") assert.equal(reply.body.data.provisioning.admin.status, "done");
  });
}

type Organization = Awaited<ReturnType<typeof novaOrganizacao>>;
type GroupFixture = Awaited<ReturnType<typeof openingScenario>>;

function businessDayAhead(days: number) {
  return todayBusinessDate(new Date(Date.now() + days * 86_400_000));
}

async function addMembership(groupId: string, tenantId: string, from = "2024-01-01", to?: string) {
  return h.admin.economicGroupMember.create({ data: {
    group_id: groupId, tenant_id: tenantId, valid_from: new Date(from),
    ...(to ? { valid_to: new Date(to) } : {}),
  } });
}

async function joinedScenario(keepMark = false) {
  const fixture = await openingScenario();
  await addMembership(fixture.group.id, fixture.entrant.tenantId);
  if (!keepMark) await h.admin.economicGroupManager.deleteMany({ where: { group_id: fixture.group.id, tenant_id: platformId } });
  return fixture;
}

async function registerGrant(origin: Organization, destinationId: string, userId: string, markId?: string) {
  const pair = { tenant_id: origin.tenantId, user_id: origin.userId };
  const existing = await h.admin.authIdentityLink.findUnique({ where: { tenant_id_user_id: pair } });
  const identityId = existing?.identity_id ?? await h.admin.$transaction(async (tx) => {
    const { id } = await tx.authIdentity.create({ data: { id: randomUUID() } });
    await tx.authIdentityLink.create({ data: { ...pair, identity_id: id, attached_via: "backfill" } });
    return id;
  });
  await h.admin.authIdentityLink.create({ data: {
    tenant_id: destinationId, user_id: userId, identity_id: identityId, attached_via: "concessao",
  } });
  await h.admin.userCreationLog.create({ data: {
    tenant_id: destinationId, user_id: userId, origin_tenant_id: origin.tenantId,
    group_manager_grant_id: markId, email_key: randomUUID(), state: "concessao",
    created_at: new Date("2024-02-03T15:00:00Z"),
  } });
}

async function makeGrant(origin: Organization, destination: Organization, roleKey: string, markId?: string) {
  const user = await novoUsuario(h, destination.tenantId, "concessao", roleKey);
  await registerGrant(origin, destination.tenantId, user.userId, markId);
  return { ...user, tenantId: destination.tenantId };
}

async function recordSession(tenantId: string, userId: string) {
  return h.admin.authSession.create({ data: {
    tenant_id: tenantId, user_id: userId,
    refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000),
  } });
}

async function assertGrantState(tenantId: string, userId: string, active: boolean) {
  const user = await h.admin.user.findFirstOrThrow({ where: { tenant_id: tenantId, id: userId } });
  const sessions = await h.admin.authSession.findMany({ where: { tenant_id: tenantId, user_id: userId } });
  const trails = await h.admin.auditLog.count({
    where: { tenant_id: tenantId, action: "user.access_ended_group_exit", entity_id: userId },
  });
  assert.equal(user.status, active ? "active" : "inactive");
  for (const session of sessions) assert.equal(session.revoked_at === null, active);
  assert.equal(trails, active ? 0 : 1);
}

async function putMembers({ members }: GroupFixture, tenantIds: string[], validFrom?: string) {
  return call(h, members, { method: "PUT", headers: platformHeaders, body: { tenantIds, validFrom } });
}

async function tenantSnapshot(tenantId: string) {
  return {
    users: await h.admin.user.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    assignments: await h.admin.userRoleAssignment.findMany({
      where: { tenant_id: tenantId }, orderBy: [{ user_id: "asc" }, { role_id: "asc" }],
    }),
    scopes: await h.admin.userAccessScope.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    sessions: await h.admin.authSession.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    trails: await h.admin.auditLog.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
  };
}

async function restrictToYard(tenantId: string, userId: string) {
  const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(h.admin, tenantId), name: "Pátio", address: "Rua Um" } });
  await h.admin.userAccessScope.create({ data: {
    tenant_id: tenantId, user_id: userId, scope_type: "YARD", yard_id: yard.id, created_by: userId, updated_by: userId,
  } });
}

for (const example of [
  { title: "origem sai e destino depende dela", exit: "origin", dependent: "entrant", scheduled: false, yard: false },
  { title: "destino sai e depende da origem", exit: "entrant", dependent: "entrant", scheduled: true, yard: false },
  { title: "ambas saem e uma é dependente", exit: "both", dependent: "origin", scheduled: false, yard: false },
  { title: "substituto restrito a pátio", exit: "origin", dependent: "entrant", scheduled: true, yard: true },
] as const) {
  test("T-8A · cobertura recusa saída quando " + example.title, async () => {
    const fixture = await joinedScenario();
    const dependent = fixture[example.dependent];
    const grantOrigin = example.dependent === "entrant" ? fixture.origin : fixture.entrant;
    if (example.yard) await restrictToYard(dependent.tenantId, dependent.userId);
    else await h.admin.user.updateMany({ where: { id: dependent.userId, tenant_id: dependent.tenantId }, data: { status: "inactive" } });
    const grant = await makeGrant(grantOrigin, dependent, "tenant_admin");
    await recordSession(dependent.tenantId, grant.userId);

    const tenants = [fixture.origin.tenantId, fixture.entrant.tenantId];
    const before = await snapshotOpening(fixture.group.id, tenants);
    const accounts = await tenantSnapshot(dependent.tenantId);
    const desired = example.exit === "both" ? [] : [fixture[example.exit === "origin" ? "entrant" : "origin"].tenantId];
    const refusal = await putMembers(fixture, desired, example.scheduled ? fixture.day : undefined);
    assert.equal(refusal.status, 409, JSON.stringify(refusal.body.error));
    assert.equal(refusal.body.error.reason, "member_without_own_admin");
    const { name } = await h.admin.tenant.findUniqueOrThrow({ where: { id: dependent.tenantId } });
    assert.deepEqual(refusal.body.error.organizations, [{ id: dependent.tenantId, name }]);
    assert.deepEqual(await snapshotOpening(fixture.group.id, tenants), before);
    assert.deepEqual(await tenantSnapshot(dependent.tenantId), accounts);
  });
}

async function invitationDelivery() {
  const [{ AccountSecurityService }, { PrismaAccountSecurityRepository }, { getAccountSecurityRootSecret }] = await Promise.all([
    import("../src/modules/auth/services/account-security.service.js"),
    import("../src/modules/auth/repositories/account-security.repository.js"),
    import("../src/config/env.js"),
  ]);
  let invitation: string | undefined;
  const security = new AccountSecurityService(
    new PrismaAccountSecurityRepository(h.role.client),
    {
      isAvailable: () => true,
      deliverInvitation: async ({ token }) => { invitation = token; },
      deliverPasswordRecovery: async () => {},
    },
    getAccountSecurityRootSecret(),
  );
  return {
    async issue(tenantId: string, userId: string) {
      invitation = undefined;
      await security.issueInvitation(tenantId, userId, userId);
      assert.ok(invitation);
      return invitation;
    },
    accept: (token: string) => security.acceptInvitation(token, "SenhaDefinitiva!2027"),
  };
}

const futureLock = new Date("2100-01-01T00:00:00Z");
const expiredLock = new Date("2024-01-01T00:00:00Z");

async function lockSecondFactor(pair: { tenant_id: string; user_id: string }) {
  return h.admin.mfaEnrollment.create({
    data: {
      ...pair, status: "active", verified_at: new Date(),
      encrypted_secret: "fixture", secret_iv: "fixture", secret_auth_tag: "fixture",
      locked_until: futureLock,
    },
  });
}

test("P-GRUPO-COBERTURA-CONVITE-PENDENTE · saída exige senha própria desbloqueada", async () => {
  const fixture = await joinedScenario();
  const { origin, entrant, group } = fixture;
  const grant = await makeGrant(origin, entrant, "tenant_admin");
  const pair = { tenant_id: entrant.tenantId, user_id: entrant.userId };
  const credential = { tenant_id_user_id: pair };
  await h.admin.localAuthCredential.update({
    where: credential,
    data: { must_change_password: true },
  });
  const invitation = await invitationDelivery();
  await invitation.issue(entrant.tenantId, entrant.userId);
  const tenants = [origin.tenantId, entrant.tenantId];

  async function assertRefusalPreservesCoverage() {
    const membershipsBefore = await snapshotOpening(group.id, tenants);
    const accountsBefore = await tenantSnapshot(entrant.tenantId);
    const refusal = await putMembers(fixture, [entrant.tenantId]);
    assert.equal(refusal.status, 409, JSON.stringify(refusal.body.error));
    assert.equal(refusal.body.error.reason, "member_without_own_admin");
    assert.deepEqual(await snapshotOpening(group.id, tenants), membershipsBefore);
    assert.deepEqual(await tenantSnapshot(entrant.tenantId), accountsBefore);
    await assertGrantState(entrant.tenantId, grant.userId, true);
  }

  await assertRefusalPreservesCoverage();
  const revoked = await h.admin.userInvitation.updateMany({
    where: { ...pair, used_at: null, revoked_at: null },
    data: { revoked_at: new Date() },
  });
  assert.equal(revoked.count, 1);
  await assertRefusalPreservesCoverage();

  await invitation.accept(await invitation.issue(entrant.tenantId, entrant.userId));
  await h.admin.localAuthCredential.update({
    where: credential, data: { locked_until: futureLock },
  });
  await assertRefusalPreservesCoverage();
  await h.admin.localAuthCredential.update({
    where: credential, data: { locked_until: expiredLock },
  });
  const enrollment = await lockSecondFactor(pair);
  await assertRefusalPreservesCoverage();
  await h.admin.mfaEnrollment.update({
    where: { id: enrollment.id }, data: { locked_until: expiredLock },
  });
  const allowed = await putMembers(fixture, [entrant.tenantId]);
  assert.equal(allowed.status, 200, JSON.stringify(allowed.body.error));
  await assertGrantState(entrant.tenantId, grant.userId, false);
});

for (const operation of ["inativar", "trocar perfil", "reduzir alcance"] as const) {
  test("P-GRUPO-COBERTURA-CONVITE-PENDENTE · " + operation + " exige substituto utilizável", async () => {
    const target = await novaOrganizacao(h, "cobertura-edicao", { roleKey: "tenant_admin" });
    const tenantId = target.tenantId;
    await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
    const actor = await administradorDe(h, tenantId);
    await h.admin.userAccessScope.create({
      data: {
        tenant_id: tenantId, user_id: actor.userId, scope_type: "ORGANIZATION",
        created_by: actor.userId, updated_by: actor.userId,
      },
    });
    const substitute = await novoUsuario(h, tenantId, "substituto", "tenant_admin");
    const pair = { tenant_id: tenantId, user_id: substitute.userId };
    const credential = { tenant_id_user_id: pair };
    await h.admin.localAuthCredential.update({ where: credential, data: { must_change_password: true } });
    const invitation = await invitationDelivery();
    await invitation.issue(tenantId, substitute.userId);
    const revoked = await h.admin.userInvitation.updateMany({
      where: { ...pair, used_at: null, revoked_at: null }, data: { revoked_at: new Date() },
    });
    assert.equal(revoked.count, 1);

    const targetPath = "/api/v1/users/" + target.userId;
    const yard = operation === "reduzir alcance" ? await yardForCoverage(tenantId) : null;
    const change = () => yard
      ? call(h, targetPath + "/access-scope", {
        method: "PUT", body: { scopes: [{ scope_type: "YARD", resource_id: yard.id }], expected_scopes: [] }, headers: actor.headers,
      })
      : call(h, targetPath, {
        method: "PATCH",
        body: operation === "inativar" ? { status: "inactive" } : { roles: ["operator"], expected_roles: ["tenant_admin"] },
        headers: actor.headers,
      });

    async function assertRefusalPreservesAccount() {
      const before = await tenantSnapshot(tenantId);
      const refusal = await change();
      assert.equal(refusal.status, 409, JSON.stringify(refusal.body.error));
      assert.equal(refusal.body.error.reason, "last_org_wide_admin");
      assert.deepEqual(await tenantSnapshot(tenantId), before);
    }

    await assertRefusalPreservesAccount();
    await invitation.accept(await invitation.issue(tenantId, substitute.userId));
    await h.admin.localAuthCredential.update({ where: credential, data: { locked_until: futureLock } });
    await assertRefusalPreservesAccount();
    await h.admin.localAuthCredential.update({ where: credential, data: { locked_until: expiredLock } });
    const enrollment = await lockSecondFactor(pair);
    await assertRefusalPreservesAccount();
    await h.admin.mfaEnrollment.update({ where: { id: enrollment.id }, data: { locked_until: expiredLock } });

    const allowed = await change();
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body.error));
    const after = await tenantSnapshot(tenantId);
    if (operation === "inativar") {
      assert.equal(after.users.find(({ id }) => id === target.userId)?.status, "inactive");
    } else if (yard) {
      assert.equal(after.scopes.find(({ user_id }) => user_id === target.userId)?.yard_id, yard.id);
    } else {
      const assigned = after.assignments.filter(({ user_id }) => user_id === target.userId);
      assert.equal(assigned.length, 1);
      const role = await h.admin.role.findUniqueOrThrow({ where: { id: assigned[0]!.role_id } });
      assert.equal(role.key, "operator");
    }
  });
}

async function yardForCoverage(tenantId: string) {
  const branchId = await insertFilialSql(h.admin, tenantId);
  return h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio", address: "Rua Um" } });
}

test("T-8A · saída da origem da marca recusa e grupo vazio com cobertura própria passa", async () => {
  const fixture = await joinedScenario(true);
  const ids = [fixture.origin.tenantId, fixture.entrant.tenantId];
  const before = await snapshotOpening(fixture.group.id, ids);
  const refusal = await putMembers(fixture, [fixture.entrant.tenantId]);
  assert.equal(refusal.status, 409);
  assert.equal(refusal.body.error.reason, "group_manager_leaving");
  const { name } = await h.admin.tenant.findUniqueOrThrow({ where: { id: fixture.origin.tenantId } });
  assert.deepEqual(refusal.body.error.organizations, [{ id: fixture.origin.tenantId, name }]);
  assert.deepEqual(await snapshotOpening(fixture.group.id, ids), before);
  const allowed = await putMembers(fixture, []);
  assert.equal(allowed.status, 200, JSON.stringify(allowed.body.error));
  assert.equal(allowed.body.data.memberCount, 0);
});

test("T-8A · destino só pode sair depois de substituir o gestor concedido como administrador", async () => {
  const fixture = await joinedScenario(true);
  const { origin, entrant, group } = fixture;
  const { id: markId } = await h.admin.economicGroupManager.findFirstOrThrow({
    where: { tenant_id: platformId, group_id: group.id },
  });
  const grant = await makeGrant(origin, entrant, "tenant_admin", markId);
  await recordSession(entrant.tenantId, grant.userId);
  await h.admin.user.updateMany({
    where: { tenant_id: entrant.tenantId, id: entrant.userId },
    data: { status: "inactive" },
  });
  const tenants = [origin.tenantId, entrant.tenantId];
  const groupBefore = await snapshotOpening(group.id, tenants);
  const tenantBefore = await tenantSnapshot(entrant.tenantId);

  const refusal = await putMembers(fixture, [origin.tenantId]);
  const { name } = await h.admin.tenant.findUniqueOrThrow({ where: { id: entrant.tenantId } });
  assert.equal(refusal.status, 409, JSON.stringify(refusal.body.error));
  assert.equal(refusal.body.error.reason, "member_without_own_admin");
  assert.deepEqual(refusal.body.error.organizations, [{ id: entrant.tenantId, name }]);
  assert.deepEqual(await snapshotOpening(group.id, tenants), groupBefore);
  assert.deepEqual(await tenantSnapshot(entrant.tenantId), tenantBefore);

  const replacement = await novoUsuario(h, entrant.tenantId, "administrador-substituto", "tenant_admin");
  const allowed = await putMembers(fixture, [origin.tenantId]);
  assert.equal(allowed.status, 200, JSON.stringify(allowed.body.error));
  assert.equal(allowed.body.data.memberCount, 1);
  await assertGrantState(entrant.tenantId, grant.userId, false);
  await assertGrantState(entrant.tenantId, replacement.userId, true);
});

for (const keepOrigin of [true, false]) {
  test("T-7D · queda imediata por saída " + (keepOrigin ? "do destino" : "da origem com o grupo vazio"), async () => {
    const fixture = await joinedScenario(true);
    const third = await novaOrganizacao(h, "saida-terceira", { roleKey: "tenant_admin" });
    if (keepOrigin) await addMembership(fixture.group.id, third.tenantId);
    const mark = await h.admin.economicGroupManager.findFirstOrThrow({ where: { group_id: fixture.group.id, tenant_id: platformId } });
    const provision = await call(h, GROUPS + "/" + fixture.group.id + "/managers", {
      method: "POST", headers: platformHeaders, body: { resumePendingAccess: true },
    });
    assert.equal(provision.status, 200, JSON.stringify(provision.body.error));
    const tenantId = fixture.entrant.tenantId;
    const grant = await h.admin.userCreationLog.findFirstOrThrow({
      where: { tenant_id: tenantId, group_manager_grant_id: mark.id, state: "concessao" },
    });
    assert.ok(grant.user_id);
    assert.equal(grant.origin_tenant_id, fixture.origin.tenantId);
    const preserved = keepOrigin ? await h.admin.userCreationLog.findFirstOrThrow({
      where: { tenant_id: third.tenantId, group_manager_grant_id: mark.id, state: "concessao" },
    }) : null;
    await recordSession(tenantId, grant.user_id);
    await recordSession(tenantId, grant.user_id);
    if (preserved?.user_id) await recordSession(third.tenantId, preserved.user_id);

    const result = await putMembers(fixture, keepOrigin ? [fixture.origin.tenantId, third.tenantId] : []);
    assert.equal(result.status, 200, JSON.stringify(result.body.error));
    await assertGrantState(tenantId, grant.user_id, false);
    await assertGrantState(tenantId, fixture.entrant.userId, true);
    if (preserved?.user_id) await assertGrantState(third.tenantId, preserved.user_id, true);
  });
}

test("T-8A · falha da trilha de queda desfaz vínculo, conta, sessões e trilhas", async () => {
  const fixture = await joinedScenario();
  const grant = await makeGrant(fixture.origin, fixture.entrant, "tenant_admin");
  await recordSession(grant.tenantId, grant.userId);
  const ids = [fixture.origin.tenantId, fixture.entrant.tenantId];
  const before = await snapshotOpening(fixture.group.id, ids);
  const accounts = await tenantSnapshot(grant.tenantId);
  const { AuditLogRepository } = await import("../src/modules/core-saas/repositories/audit-log.repository.js");
  const original = AuditLogRepository.prototype.create;
  const failure = mock.method(AuditLogRepository.prototype, "create", function (this: InstanceType<typeof AuditLogRepository>, data: Parameters<typeof original>[0]) {
    if (data.action === "user.access_ended_group_exit" && data.entity_id === grant.userId) {
      throw Object.assign(new Error("Conexão da trilha caiu"), { code: "ECONNRESET" });
    }
    return original.call(this, data);
  });
  try {
    const result = await putMembers(fixture, [fixture.entrant.tenantId]);
    assert.equal(result.status, 500, JSON.stringify(result.body.error));
    assert.equal(result.body.error.reason, "unknown_error");
  } finally {
    failure.mock.restore();
  }
  assert.deepEqual(await snapshotOpening(fixture.group.id, ids), before);
  assert.deepEqual(await tenantSnapshot(grant.tenantId), accounts);
});

test("T-8B · saída agendada impede desativação, rebaixamento e redução de alcance do administrador que fica", async () => {
  const fixture = await joinedScenario();
  const tenantId = fixture.entrant.tenantId;
  const grantedAdmin = await administradorDe(h, tenantId, { senhaPropria: true });
  await registerGrant(fixture.origin, tenantId, grantedAdmin.userId);
  const own = await administradorDe(h, tenantId, { senhaPropria: true });
  const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(h.admin, tenantId), name: "Pátio", address: "Rua Um" } });
  await recordSession(tenantId, own.userId);
  const scheduled = await putMembers(fixture, [tenantId], fixture.day);
  assert.equal(scheduled.status, 200, JSON.stringify(scheduled.body.error));
  await assertGrantState(tenantId, grantedAdmin.userId, true);

  const path = "/api/v1/users/" + own.userId;
  const patches = [
    { path, method: "PATCH", body: { status: "inactive" } },
    { path, method: "PATCH", body: { roles: ["operator"], expected_roles: ["tenant_admin"] } },
    { path: path + "/access-scope", method: "PUT", body: { expected_scopes: [], scopes: [{ scope_type: "YARD", resource_id: yard.id }] } },
  ];
  // A conta desse primeiro membro é só operadora; os dois administradores da fixture determinam a cobertura.
  await h.admin.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId, user_id: fixture.entrant.userId } });
  const initial = await tenantSnapshot(tenantId);
  const { name } = await h.admin.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  for (const attempt of patches) {
    const response = await call(h, attempt.path, { ...attempt, headers: grantedAdmin.headers });
    assert.equal(response.status, 409, JSON.stringify(response.body.error));
    assert.equal(response.body.error.reason, "last_admin_for_scheduled_group_exit");
    assert.ok(response.body.error.message.includes(name));
    assert.deepEqual(await tenantSnapshot(tenantId), initial);
  }

  await novoUsuario(h, tenantId, "administrador-reserva", "tenant_admin");
  for (const attempt of [...patches].reverse()) {
    const response = await call(h, attempt.path, { ...attempt, headers: grantedAdmin.headers });
    assert.equal(response.status, 200, JSON.stringify(response.body.error));
  }
});


test("T-8B · a remoção olha a segunda data, depois de uma primeira saída coberta", async () => {
  const fixture = await joinedScenario();
  const otherOrigin = await novaOrganizacao(h, "segunda-saida", { roleKey: "tenant_admin" });
  await addMembership(fixture.group.id, otherOrigin.tenantId);
  const tenantId = fixture.entrant.tenantId;
  const actor = await administradorDe(h, tenantId, { senhaPropria: true });
  await registerGrant(fixture.origin, tenantId, actor.userId);
  await makeGrant(otherOrigin, fixture.entrant, "tenant_admin");
  const firstExit = await putMembers(fixture, [tenantId, otherOrigin.tenantId], fixture.day);
  assert.equal(firstExit.status, 200, JSON.stringify(firstExit.body.error));
  const secondExit = await putMembers(fixture, [tenantId], businessDayAhead(9));
  assert.equal(secondExit.status, 200, JSON.stringify(secondExit.body.error));

  const before = await tenantSnapshot(tenantId);
  const result = await call(h, "/api/v1/users/" + fixture.entrant.userId, {
    method: "PATCH", headers: actor.headers, body: { status: "inactive" },
  });
  assert.equal(result.status, 409, JSON.stringify(result.body.error));
  assert.equal(result.body.error.reason, "last_admin_for_scheduled_group_exit");
  assert.deepEqual(await tenantSnapshot(tenantId), before);
});

test("T-8B · revogação recusa retirar em lote a cobertura que sobreviveria à saída marcada", async () => {
  const fixture = await joinedScenario(true);
  const otherOrigin = await novaOrganizacao(h, "origem-comum", { roleKey: "tenant_admin" });
  const { origin, entrant, group } = fixture;
  const tenantId = entrant.tenantId;
  await addMembership(group.id, otherOrigin.tenantId);
  const mark = await h.admin.economicGroupManager.findFirstOrThrow({ where: { group_id: group.id, tenant_id: platformId } });
  const remainingIdentity = await h.admin.authIdentity.create({ data: { id: randomUUID() } });
  await h.admin.authIdentityLink.create({ data: {
    tenant_id: entrant.tenantId, user_id: entrant.userId, identity_id: remainingIdentity.id, attached_via: "backfill",
  } });
  await h.admin.economicGroupManager.create({ data: {
    tenant_id: platformId, group_id: group.id, identity_id: remainingIdentity.id,
    origin_tenant_id: tenantId, origin_user_id: entrant.userId,
  } });
  await h.admin.user.updateMany({ where: { tenant_id: tenantId, id: entrant.userId }, data: { status: "inactive" } });

  const marked = await makeGrant(origin, entrant, "tenant_admin", mark.id);
  await recordSession(tenantId, marked.userId);
  await makeGrant(otherOrigin, entrant, "tenant_admin");
  const scheduled = await putMembers(fixture, [origin.tenantId, tenantId], fixture.day);
  assert.equal(scheduled.status, 200, JSON.stringify(scheduled.body.error));

  const before = await snapshotOpening(group.id, [origin.tenantId, tenantId, otherOrigin.tenantId]);
  const accounts = await tenantSnapshot(tenantId);
  const path = GROUPS + "/" + group.id + "/managers/" + mark.id;
  const refusal = await call(h, path, { method: "DELETE", headers: platformHeaders });
  assert.equal(refusal.status, 409, JSON.stringify(refusal.body.error));
  assert.equal(refusal.body.error.reason, "last_admin_for_scheduled_group_exit");
  const { name } = await h.admin.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  assert.ok(refusal.body.error.message.includes(name));
  assert.deepEqual(await snapshotOpening(group.id, [origin.tenantId, tenantId, otherOrigin.tenantId]), before);
  assert.deepEqual(await tenantSnapshot(tenantId), accounts);

  await novoUsuario(h, tenantId, "administrador-substituto", "tenant_admin");
  const allowed = await call(h, path, { method: "DELETE", headers: platformHeaders });
  assert.equal(allowed.status, 204, JSON.stringify(allowed.body.error));
});

test("T-8A · falta preexistente de administrador fica fora da perda causada pela saída", async () => {
  const fixture = await joinedScenario();
  await h.admin.userRoleAssignment.deleteMany({ where: { tenant_id: fixture.entrant.tenantId, user_id: fixture.entrant.userId } });
  const retained = await novoUsuario(h, fixture.entrant.tenantId, "operador-sem-admin");
  const grant = await makeGrant(fixture.origin, fixture.entrant, "viewer");
  await recordSession(grant.tenantId, grant.userId);
  const allowed = await putMembers(fixture, [fixture.entrant.tenantId]);
  assert.equal(allowed.status, 200, JSON.stringify(allowed.body.error));
  await assertGrantState(grant.tenantId, grant.userId, false);
  await assertGrantState(grant.tenantId, retained.userId, true);
});

function authorization(accessToken: string) {
  return { authorization: "Bearer " + accessToken };
}

async function withScheduledAccess<T>(
  check: (fixture: GroupFixture, grant: Awaited<ReturnType<typeof makeGrant>>, atCut: () => void) => Promise<T>,
  roleKey = "viewer",
) {
  const fixture = await joinedScenario();
  const grant = await makeGrant(fixture.origin, fixture.entrant, roleKey);
  const scheduled = await putMembers(fixture, [fixture.entrant.tenantId], fixture.day);
  assert.equal(scheduled.status, 200, JSON.stringify(scheduled.body.error));
  const now = groupProbeClock.now;
  groupProbeClock.now = () => new Date(fixture.day + "T02:59:59Z");
  try {
    return await check(fixture, grant, () => {
      groupProbeClock.now = () => new Date(fixture.day + "T03:00:00Z");
    });
  } finally {
    groupProbeClock.now = now;
  }
}

function loginBody(grant: Awaited<ReturnType<typeof makeGrant>>) {
  return { tenantId: grant.tenantId, email: grant.email, password: grant.password };
}

for (const via of ["consulta", "refresh", "replay", "troca", "dirigido"] as const) {
  test("T-8C · a virada de São Paulo encerra por " + via, async () => {
    await withScheduledAccess(async (fixture, grant, atCut) => {
      const credentials = loginBody(grant);
      const { accessToken, refreshToken } = await entrar(h, credentials);
      await assertGrantState(grant.tenantId, grant.userId, true);
      const active = await call(h, "/api/v1/me", { headers: authorization(accessToken) });
      assert.equal(active.status, 200);
      if (via === "replay") {
        const renewed = await call(h, "/api/v1/auth/refresh", { method: "POST", body: { refreshToken } });
        assert.equal(renewed.status, 200, JSON.stringify(renewed.body.error));
      }

      const originSession = via === "troca" ? await entrar(h, {
        tenantId: fixture.origin.tenantId, email: fixture.origin.email, password: fixture.origin.password,
      }) : undefined;
      atCut();
      const result = via === "consulta"
        ? await call(h, "/api/v1/me", { headers: authorization(accessToken) })
        : via === "troca"
          ? await call(h, "/api/v1/auth/active-tenant", {
            method: "POST", headers: authorization(originSession!.accessToken), body: { tenantId: grant.tenantId },
          })
          : via === "dirigido"
            ? await call(h, "/api/v1/auth/login", { method: "POST", body: credentials })
            : await call(h, "/api/v1/auth/refresh", { method: "POST", body: { refreshToken } });
      assert.equal(result.status, via === "troca" || via === "dirigido" ? 403 : 401, JSON.stringify(result.body.error));
      if (via === "dirigido") {
        assert.equal(result.body.error.reason, "user_inactive");
        assert.equal(result.body.error.challenge_token, undefined);
        assert.equal(result.body.data, undefined);
      }
      await assertGrantState(grant.tenantId, grant.userId, false);
      await assertGrantState(fixture.origin.tenantId, fixture.origin.userId, true);
    });
  });
}

test("T-8C · consulta anônima retira o destino da lista na vigência da saída", async () => {
  await withScheduledAccess(async (fixture, grant, atCut) => {
    // A entrada sem organização encontra os pares pelo e-mail da credencial local.
    await h.admin.localAuthCredential.updateMany({
      where: { tenant_id: grant.tenantId, user_id: grant.userId },
      data: { email: fixture.origin.email },
    });
    const { hashPassword } = await import("../src/modules/auth/services/password.service.js");
    const hash = await hashPassword(fixture.origin.password);
    await h.admin.localAuthCredential.updateMany({
      where: { tenant_id: grant.tenantId, user_id: grant.userId },
      data: { password_hash: hash.password_hash, password_algorithm: hash.password_algorithm },
    });
    await h.admin.user.updateMany({ where: { tenant_id: grant.tenantId, id: grant.userId }, data: { email: fixture.origin.email } });
    const independent = await novaOrganizacao(h, "login-independente", {
      email: fixture.origin.email, password: fixture.origin.password, roleKey: "viewer",
    });
    const body = { email: fixture.origin.email, password: fixture.origin.password };
    const before = await call(h, "/api/v1/auth/login", { method: "POST", body });
    assert.equal(before.status, 409, JSON.stringify(before.body.error));
    assert.equal(before.body.error.code, "TENANT_SELECTION_REQUIRED");
    assert.deepEqual(new Set(before.body.error.tenants.map(({ id }: { id: string }) => id)),
      new Set([fixture.origin.tenantId, grant.tenantId, independent.tenantId]));
    atCut();
    const after = await call(h, "/api/v1/auth/login", { method: "POST", body });
    assert.equal(after.status, 409, JSON.stringify(after.body.error));
    assert.equal(after.body.error.code, "TENANT_SELECTION_REQUIRED");
    assert.deepEqual(new Set(after.body.error.tenants.map(({ id }: { id: string }) => id)),
      new Set([fixture.origin.tenantId, independent.tenantId]));
    assert.equal(await h.admin.mfaLoginChallenge.count({ where: { tenant_id: grant.tenantId, user_id: grant.userId } }), 0);
    await assertGrantState(grant.tenantId, grant.userId, true);
  });
});

test("T-8C · o segundo fator iniciado antes da saída não abre nova sessão", async () => {
  await withScheduledAccess(async (_fixture, grant, atCut) => {
    const login = await call(h, "/api/v1/auth/login", { method: "POST", body: loginBody(grant) });
    assert.equal(login.status, 401, JSON.stringify(login.body.error));
    assert.equal(login.body.error.code, "MFA_ENROLLMENT_REQUIRED");
    const challengeToken = login.body.error.challenge_token;
    assert.equal(typeof challengeToken, "string");
    const started = await call(h, "/api/v1/auth/mfa/challenge/enroll", { method: "POST", body: { challengeToken } });
    assert.equal(started.status, 201, JSON.stringify(started.body.error));
    const { generateTotp } = await import("../src/modules/auth/services/account-security.crypto.js");
    atCut();
    const done = await call(h, "/api/v1/auth/mfa/challenge/confirm", {
      method: "POST", body: { challengeToken, code: generateTotp(started.body.data.secret).code },
    });
    assert.equal(done.status, 401, JSON.stringify(done.body.error));
    assert.equal(done.body.error.reason, "invalid_or_expired_challenge");
    assert.equal(await h.admin.authSession.count({ where: { tenant_id: grant.tenantId, user_id: grant.userId } }), 0);
    await assertGrantState(grant.tenantId, grant.userId, false);
  }, "tenant_admin");
});

test("T-8C · SSE entrega na véspera e encerra sem evento de negócio na virada", async () => {
  await withScheduledAccess(async (_fixture, grant, atCut) => {
    const { tenantId, userId } = grant;
    await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
    const { role_id } = await h.admin.userRoleAssignment.findFirstOrThrow({ where: { tenant_id: tenantId, user_id: userId } });
    const { id: permission_id } = await h.admin.permission.upsert({
      where: { key: "field_location:read" }, update: {}, create: { key: "field_location:read", description: "Tempo real" },
    });
    await h.admin.rolePermission.upsert({
      where: { role_id_permission_id: { role_id, permission_id } }, update: {}, create: { role_id, permission_id },
    });
    const { accessToken } = await entrar(h, loginBody(grant));
    const { publishDomainEvent } = await import("../src/infra/events/domain-event.publisher.js");
    const publish = async () => (await publishDomainEvent("field_location.updated", {
      entity_type: "field_location", entity_id: randomUUID(), operator_user_id: userId, source: "mobile",
    }, { tenantId, actorId: userId }, { queue: { enqueue: async () => ({ id: "fila" }) } as never })).event.id;
    const abort = new AbortController();
    const limit = setTimeout(() => abort.abort(), 8_000);
    try {
      const response = await fetch(h.baseUrl + "/api/v1/operations/field-events/stream", {
        headers: authorization(accessToken), signal: abort.signal,
      });
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let received = "";
      const first = await publish();
      while (!received.includes(first)) {
        const chunk = await reader.read();
        assert.ok(!chunk.done);
        received += decoder.decode(chunk.value, { stream: true });
      }
      assert.match(received, /event: field_ops_event/);
      atCut();
      const second = await publish();
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        received += decoder.decode(chunk.value, { stream: true });
        assert.ok(!received.includes(second), "o evento de negócio posterior à saída chegou ao stream");
      }
      assert.match(received, /event: session_inactive/);
      await assertGrantState(tenantId, userId, false);
    } finally {
      clearTimeout(limit);
      abort.abort();
    }
  }, "manager");
});

for (const gap of [true, false]) {
  test("T-8D · reassociação " + (gap ? "com lacuna não reativa concessão" : "contígua preserva concessão"), async () => {
    await withScheduledAccess(async ({ origin, group, day }, grant) => {
      const { accessToken } = await entrar(h, loginBody(grant));
      const returned = gap ? businessDayAhead(8) : day;
      await addMembership(group.id, origin.tenantId, returned);
      groupProbeClock.now = () => new Date(returned + "T03:00:00Z");
      const response = await call(h, "/api/v1/me", { headers: authorization(accessToken) });
      assert.equal(response.status, gap ? 401 : 200, JSON.stringify(response.body.error));
      await assertGrantState(grant.tenantId, grant.userId, !gap);
    });
  });
}

test("T-8D · organização que entra em outro grupo mantém encerrada a concessão do antigo gestor", async () => {
  const oldGroup = await joinedScenario(true);
  const newGroup = await openingScenario();
  const { origin, entrant, group, day } = oldGroup;
  const { id: markId } = await h.admin.economicGroupManager.findFirstOrThrow({
    where: { tenant_id: platformId, group_id: group.id },
  });
  const grant = await makeGrant(origin, entrant, "tenant_admin", markId);
  const { accessToken } = await entrar(h, loginBody(grant));

  const exit = await putMembers(oldGroup, [origin.tenantId], day);
  assert.equal(exit.status, 200, JSON.stringify(exit.body.error));
  const joinDay = businessDayAhead(8);
  const join = await putMembers(newGroup, [newGroup.origin.tenantId, entrant.tenantId], joinDay);
  assert.equal(join.status, 200, JSON.stringify(join.body.error));
  const membership = await h.admin.economicGroupMember.findFirstOrThrow({
    where: { tenant_id: entrant.tenantId, group_id: newGroup.group.id },
  });
  assert.equal(membership.valid_from.toISOString().slice(0, 10), joinDay);
  const newMark = await h.admin.economicGroupManager.findFirstOrThrow({
    where: { tenant_id: platformId, group_id: newGroup.group.id },
  });
  assert.notEqual(newMark.id, markId);
  assert.equal(newMark.origin_user_id, newGroup.origin.userId);
  await assertGrantState(entrant.tenantId, grant.userId, true);

  const now = groupProbeClock.now;
  groupProbeClock.now = () => new Date(joinDay + "T03:00:00Z");
  try {
    const response = await call(h, "/api/v1/me", { headers: authorization(accessToken) });
    assert.equal(response.status, 401, JSON.stringify(response.body.error));
    await assertGrantState(entrant.tenantId, grant.userId, false);
    await assertGrantState(entrant.tenantId, entrant.userId, true);
  } finally {
    groupProbeClock.now = now;
  }
});

test("T-8A · a troca de gestor respeita a saída já agendada da nova origem", async () => {
  const fixture = await joinedScenario(true);
  const { origin, entrant, group } = fixture;
  const identity = await h.admin.authIdentity.create({ data: { id: randomUUID() } });
  await h.admin.authIdentityLink.create({ data: {
    tenant_id: entrant.tenantId, user_id: entrant.userId, identity_id: identity.id, attached_via: "backfill",
  } });
  await h.admin.economicGroupManager.updateMany({
    where: { tenant_id: platformId, group_id: group.id },
    data: { identity_id: identity.id, origin_tenant_id: entrant.tenantId, origin_user_id: entrant.userId },
  });
  const scheduled = await putMembers(fixture, [entrant.tenantId], fixture.day);
  assert.equal(scheduled.status, 200, JSON.stringify(scheduled.body.error));
  const ids = [origin.tenantId, entrant.tenantId];
  const before = await snapshotOpening(group.id, ids);
  const result = await call(h, GROUPS + "/" + group.id + "/managers", {
    method: "POST", headers: platformHeaders,
    body: { organizationId: origin.tenantId, userId: origin.userId, reason: "Mudança de gestor" },
  });
  assert.equal(result.status, 409, JSON.stringify(result.body.error));
  assert.equal(result.body.error.reason, "group_manager_leaving");
  const { name } = await h.admin.tenant.findUniqueOrThrow({ where: { id: origin.tenantId } });
  assert.deepEqual(result.body.error.organizations, [{ id: origin.tenantId, name }]);
  assert.deepEqual(await snapshotOpening(group.id, ids), before);
});


test("T-8B · troca conta o administrador que a sucessão cria no destino antes de encerrar a concessão antiga", async () => {
  const fixture = await joinedScenario(true);
  const { origin, entrant, group } = fixture;
  const successor = await novaOrganizacao(h, "administrador-sucessor", { roleKey: "tenant_admin" });
  const leaving = await novaOrganizacao(h, "administrador-origem-saindo", { roleKey: "tenant_admin" });
  await addMembership(group.id, successor.tenantId);
  await addMembership(group.id, leaving.tenantId);
  const newIdentity = await h.admin.authIdentity.create({ data: { id: randomUUID() } });
  await h.admin.authIdentityLink.create({ data: {
    tenant_id: successor.tenantId, user_id: successor.userId, identity_id: newIdentity.id, attached_via: "backfill",
  } });
  const mark = await h.admin.economicGroupManager.findFirstOrThrow({
    where: { tenant_id: platformId, group_id: group.id },
  });
  const oldGrant = await makeGrant(origin, entrant, "tenant_admin", mark.id);
  const session = await recordSession(oldGrant.tenantId, oldGrant.userId);
  await makeGrant(leaving, entrant, "tenant_admin");
  await h.admin.user.updateMany({ where: { id: entrant.userId, tenant_id: entrant.tenantId }, data: { status: "inactive" } });

  const scheduled = await putMembers(fixture, [origin.tenantId, entrant.tenantId, successor.tenantId], fixture.day);
  assert.equal(scheduled.status, 200, JSON.stringify(scheduled.body.error));
  const switched = await call(h, GROUPS + "/" + group.id + "/managers", {
    method: "POST", headers: platformHeaders,
    body: { organizationId: successor.tenantId, userId: successor.userId, reason: "Sucessão com saída agendada" },
  });
  assert.equal(switched.status, 201, JSON.stringify(switched.body.error));
  const nextGrant = await h.admin.userCreationLog.findFirstOrThrow({ where: {
    tenant_id: entrant.tenantId, group_manager_grant_id: switched.body.data.managerId, state: "concessao",
  } });
  assert.equal(nextGrant.origin_tenant_id, successor.tenantId);
  assert.ok(nextGrant.user_id);
  await assertGrantState(entrant.tenantId, nextGrant.user_id, true);
  const old = await h.admin.user.findFirstOrThrow({ where: { tenant_id: oldGrant.tenantId, id: oldGrant.userId } });
  assert.equal(old.status, "inactive");
  const endedSession = await h.admin.authSession.findFirstOrThrow({ where: { tenant_id: oldGrant.tenantId, id: session.id } });
  assert.ok(endedSession.revoked_at);
});


test("T-8B · agendamento e desativação simultâneos preservam a cobertura administrativa", async () => {
  const fixture = await joinedScenario();
  const tenantId = fixture.entrant.tenantId;
  const actor = await administradorDe(h, tenantId, { senhaPropria: true });
  await registerGrant(fixture.origin, tenantId, actor.userId);
  const target = fixture.entrant.userId;
  let requests: Promise<Awaited<ReturnType<typeof call>>[]> | undefined;
  await h.admin.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
    const [holder] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    const scheduling = putMembers(fixture, [tenantId], fixture.day);
    const deactivating = call(h, "/api/v1/users/" + target, {
      method: "PATCH", headers: actor.headers, body: { status: "inactive" },
    });
    requests = Promise.all([scheduling, deactivating]);
    const early: string[] = [];
    for (const request of [scheduling, deactivating]) {
      void request.then(
        (reply) => { early.push(`${reply.status} ${JSON.stringify(reply.body.error ?? null)}`); },
        (error: unknown) => { early.push(String(error)); },
      );
    }
    void requests.catch(() => undefined);
    await waitForRoleSessionBlockedBy(h.admin, {
      roleName: h.role.roleName,
      blockedByPid: holder!.pid,
      locktypes: ["tuple", "transactionid"],
      label: "T-8B · lock da organização",
    });
    const deadline = Date.now() + 15_000;
    for (;;) {
      const waits = await snapshotRoleLockWaiters(h.admin, h.role.roleName);
      assert.deepEqual(early, [], "um pedido terminou antes da fila da organização");
      if (waits.filter(({ query }) => query.includes("FOR NO KEY UPDATE") && query.includes("tenants")).length === 2) break;
      assert.ok(Date.now() < deadline, `as duas operações não chegaram à trava: ${JSON.stringify(waits)}`);
    }
  }, { timeout: 40_000 });
  assert.ok(requests);
  const [scheduled, deactivated] = await requests;
  assert.deepEqual([scheduled.status, deactivated.status].sort(), [200, 409]);
  const exit = await h.admin.economicGroupMember.findFirstOrThrow({
    where: { group_id: fixture.group.id, tenant_id: fixture.origin.tenantId },
  });
  const user = await h.admin.user.findFirstOrThrow({ where: { tenant_id: tenantId, id: target } });
  if (scheduled.status === 200) {
    assert.equal(exit.valid_to?.toISOString().slice(0, 10), fixture.day);
    assert.equal(user.status, "active");
    assert.equal(deactivated.body.error.reason, "last_admin_for_scheduled_group_exit");
  } else {
    assert.equal(exit.valid_to, null);
    assert.equal(user.status, "inactive");
    assert.equal(scheduled.body.error.reason, "member_without_own_admin");
  }
});


test("T-8B · alcance integral também é protegido na virada enquanto a concessão aguarda o primeiro uso", async () => {
  await withScheduledAccess(async ({ entrant }, grant, atCut) => {
    const { id: permissionId } = await h.admin.permission.findUniqueOrThrow({ where: { key: "users.manage" } });
    await h.admin.rolePermission.upsert({
      where: { role_id_permission_id: { role_id: entrant.roleId, permission_id: permissionId } },
      update: {}, create: { role_id: entrant.roleId, permission_id: permissionId },
    });
    const yard = await h.admin.yard.create({ data: { tenant_id: entrant.tenantId, branch_id: await insertFilialSql(h.admin, entrant.tenantId), name: "Pátio", address: "Rua Um" } });
    const { accessToken } = await entrar(h, entrant);
    atCut();
    const before = await tenantSnapshot(entrant.tenantId);
    // A troca exige o alcance lido na abertura (428 sem ele); a tela manda o mesmo conjunto.
    const held = await h.admin.userAccessScope.findMany({ where: { tenant_id: entrant.tenantId, user_id: entrant.userId } });
    const expected = held.map((row) => ({
      scope_type: row.scope_type,
      resource_id: row.branch_id ?? row.yard_id ?? row.team_id ?? row.jurisdiction_profile_id ?? row.yard_group_id ?? null,
    }));
    const response = await call(h, "/api/v1/users/" + entrant.userId + "/access-scope", {
      method: "PUT", headers: authorization(accessToken),
      body: { expected_scopes: expected, scopes: [{ scope_type: "YARD", resource_id: yard.id }] },
    });
    assert.equal(response.status, 409, JSON.stringify(response.body.error));
    assert.equal(response.body.error.reason, "last_admin_for_scheduled_group_exit");
    assert.deepEqual(await tenantSnapshot(entrant.tenantId), before);
    await assertGrantState(grant.tenantId, grant.userId, true);
  }, "tenant_admin");
});
