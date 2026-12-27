import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador } from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";

test("T-USR-00, 30, 30a e 33: equipes e liberação diária sob sessão real", async (t) => {
  const h = await montarSessaoReal(process.env.DATABASE_URL!);
  t.after(() => desmontarSessaoReal(h));
  const { admin } = h;
  assert.deepEqual(
    await h.client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    [{ rolsuper: false, rolbypassrls: false }],
  );
  const { tenantId: tenant_id } = await novaOrganizacao(h, "equipes-alvo");
  await admin.tenant.update({ where: { id: tenant_id }, data: { modules: [...TODOS_OS_MODULOS] } });
  const manager = await novoUsuario(h, tenant_id, "gestor", "manager");
  const role = await admin.role.findFirstOrThrow({ where: { tenant_id, key: "manager" } });
  for (const key of ["teams:read", "teams:create", "teams:update", "late_entry:grant"]) {
    const permission = await ensurePermission(admin, key);
    await admin.rolePermission.createMany({ data: [{ role_id: role.id, permission_id: permission.id }], skipDuplicates: true });
  }
  const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
  const branch_id = await insertFilialSql(admin, tenant_id);
  const yard = (name: string) => admin.yard.create({ data: { tenant_id, branch_id, name, address: "Rua Sintética" } });
  const yardA = await yard("A");
  const yardB = await yard("B");
  const a = (await novoUsuario(h, tenant_id, "a")).userId;
  const b = (await novoUsuario(h, tenant_id, "b")).userId;
  const shared = (await novoUsuario(h, tenant_id, "ambos")).userId;
  const audit = { tenant_id, created_by: b, updated_by: b };
  const team = await admin.team.create({ data: { ...audit, name: "Visível", branch_id, leader_user_id: b } });
  await admin.team.create({ data: { ...audit, name: "Fora", branch_id, leader_user_id: b } });
  await admin.teamMember.createMany({
    data: [a, b].map((user_id) => ({ tenant_id, team_id: team.id, user_id, created_by: b, role_in_team: "Operador" })),
  });
  for (const [user_id, yard_id] of [
    [manager.userId, yardA.id], [a, yardA.id], [b, yardB.id], [shared, yardA.id], [shared, yardB.id],
  ]) {
    await admin.userAccessScope.create({ data: { ...audit, user_id, scope_type: "YARD", yard_id } });
  }
  await admin.userAccessScope.create({ data: { ...audit, user_id: manager.userId, scope_type: "TEAM", team_id: team.id } });
  const session = await entrar(h, { tenantId: tenant_id, email: manager.email, password: manager.password });
  const headers = portador(session.accessToken);
  const request = (method: string, path: string, body?: Record<string, unknown>) =>
    requestJson(h.baseUrl, "/api/v1" + path, { headers, method, body });
  const path = "/teams/" + team.id;

  await t.test("T-USR-30 e 30a: só equipes do recorte e pessoas visíveis nas respostas", async () => {
    const list = await request("GET", "/teams?limit=1");
    assert.equal(list.status, 200);
    assert.equal((list.body.pagination as { total: number }).total, 1);
    const item = (list.body.items as Record<string, unknown>[])[0];
    assert.equal(item.id, team.id);
    const detail = await request("GET", path);
    assert.equal(detail.status, 200);
    const patch = await request("PATCH", path, { name: "Atualizada" });
    assert.equal(patch.status, 200);
    for (const body of [list.body, detail.body, patch.body]) {
      assert.ok(!JSON.stringify(body).includes(b));
      assert.ok(!JSON.stringify(body).includes("Usuário b"));
    }
    for (const dto of [item, detail.body.data, patch.body.data] as Record<string, unknown>[]) {
      assert.equal(dto.leaderUserId, null);
      assert.equal(dto.leaderOutsideScope, true);
      assert.equal(dto.memberCount, 1);
    }
    const data = detail.body.data as { createdBy: unknown; updatedBy: unknown; members: { userId: string }[] };
    assert.equal(data.createdBy, null);
    assert.equal(data.updatedBy, null);
    assert.deepEqual(data.members.map(({ userId }) => userId), [a]);
    assert.equal((patch.body.data as { updatedBy: string }).updatedBy, manager.userId);
    const next = await request("GET", "/teams?limit=1&offset=1");
    assert.deepEqual(next.body.items, []);
  });

  await t.test("B3b: PATCH com alteração do líder fora do alcance não grava nada", async () => {
    const before = await admin.team.findUniqueOrThrow({ where: { id: team.id } });
    for (const change of [{ leaderUserId: a }, { leader_user_id: "" }]) {
      const response = await request("PATCH", path, { ...change, name: "Não gravar" });
      assert.equal(response.status, 409, JSON.stringify(response.body));
      assert.equal(response.body.error?.reason, "team_leader_outside_scope");
      assert.deepEqual(await admin.team.findUniqueOrThrow({ where: { id: team.id } }), before);
    }
  });

  await t.test("T-USR-30 e 33: B equivale ao inexistente e o alcance parcial recebe 403", async () => {
    const grant = (requesterUserId: string) => request("POST", "/impound-late-entry-grants", {
      requesterUserId, reason: "Conferência documental",
    });
    const visibleLeaderTeam = await admin.team.create({ data: { ...audit, name: "Líder visível", branch_id, leader_user_id: a } });
    await admin.userAccessScope.create({
      data: { ...audit, user_id: manager.userId, scope_type: "TEAM", team_id: visibleLeaderTeam.id },
    });
    for (const write of [
      (leaderUserId: string) => request("PATCH", "/teams/" + visibleLeaderTeam.id, { leaderUserId }),
      (userId: string) => request("POST", path + "/members", { userId, roleInTeam: "Operador" }),
      (id: string) => request("DELETE", path + "/members/" + id),
      grant,
    ]) {
      const missing = await write(randomUUID());
      assert.equal(missing.status, 404, JSON.stringify(missing.body));
      assert.deepEqual(await write(b), missing);
      const forbidden = await write(shared);
      assert.equal(forbidden.status, 403);
      assert.equal(forbidden.body.error?.reason, "target_not_manageable");
    }
    const self = await grant(manager.userId);
    assert.equal(self.status, 403);
    assert.equal(self.body.error?.reason, "late_entry_self_approval");
    assert.equal(await admin.impoundLateEntryGrant.count({ where: { tenant_id } }), 0);
    assert.equal((await grant(a)).status, 201);
    assert.equal((await admin.team.findUniqueOrThrow({ where: { id: team.id } })).leader_user_id, b);
    assert.equal((await admin.team.findUniqueOrThrow({ where: { id: visibleLeaderTeam.id } })).leader_user_id, a);
    assert.equal(await admin.teamMember.count({ where: { tenant_id, team_id: team.id } }), 2);
  });
});
