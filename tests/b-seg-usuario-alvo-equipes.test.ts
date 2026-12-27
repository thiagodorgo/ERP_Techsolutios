import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express, { type Router } from "express";

import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { resolveUsersReach } from "../src/modules/core-saas/access-scope/user-target-reach.js";
import { InMemoryTeamRepository } from "../src/modules/teams/team.repository.js";
import { createTeamRouter } from "../src/modules/teams/team.routes.js";
import { TeamService } from "../src/modules/teams/team.service.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";

const tenantId = randomUUID();
const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
const a = randomUUID();
const b = randomUUID();
const shared = randomUUID();
const yardA = { type: "YARD", resourceId: randomUUID() } as const;
const yardB = { type: "YARD", resourceId: randomUUID() } as const;
const scopes = new Map([
  [actor.userId, resolveUserAccessScope([yardA])],
  [a, resolveUserAccessScope([yardA])],
  [b, resolveUserAccessScope([yardB])],
  [shared, resolveUserAccessScope([yardA, yardB])],
]);

const reach: typeof resolveUsersReach = async ({ tenantId: tenant, actorUserId, userIds }) => {
  assert.equal(tenant, tenantId);
  assert.equal(actorUserId, actor.userId);
  const ids = new Set(userIds);
  return {
    actorScope: scopes.get(actorUserId)!,
    scopeOf: (id) => ids.has(id) ? scopes.get(id) ?? resolveUserAccessScope([]) : resolveUserAccessScope([]),
  };
};

async function serve(router: Router) {
  const app = express();
  app.use(express.json(), router);
  const server = app.listen(0, "127.0.0.1");
  const url = await getBaseUrl(server);
  return {
    close: () => closeServer(server),
    async request(method: string, path: string, body?: object) {
      const response = await fetch(url + path, {
        method,
        headers: {
          "content-type": "application/json",
          "x-tenant-id": tenantId,
          "x-user-id": actor.userId,
          "x-role": "manager",
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    },
  };
}

const teamInput = { tenantId, name: "Equipe", type: "operational", status: "active", branchId: randomUUID() } as const;

test("T-USR-30 líder e membro fora do pátio recebem o mesmo 404 do UUID aleatório", async (t) => {
  const repo = new InMemoryTeamRepository();
  const team = await repo.create({ ...teamInput, leaderUserId: a });
  await repo.addMember({ tenantId, teamId: team.id, userId: b, roleInTeam: "Operador" });
  const service = new TeamService(repo, undefined, reach);
  const api = await serve(createTeamRouter(async () => service));
  t.after(api.close);
  const path = "/teams/" + team.id;
  const writes = [
    (id: string) => api.request("POST", "/teams", { ...teamInput, name: "Nova", leaderUserId: id }),
    (id: string) => api.request("PATCH", path, { leaderUserId: id }),
    (id: string) => api.request("POST", path + "/members", { userId: id, roleInTeam: "Operador" }),
    (id: string) => api.request("DELETE", path + "/members/" + id),
  ];
  for (const write of writes) {
    const missing = await write(randomUUID());
    assert.equal(missing.status, 404, JSON.stringify(missing));
    assert.deepEqual(await write(b), missing);
    const forbidden = await write(shared);
    assert.equal(forbidden.status, 403, JSON.stringify(forbidden));
    assert.equal(forbidden.body.error.reason, "target_not_manageable");
  }
  assert.equal((await repo.list({ tenantId, limit: 10, offset: 0 })).total, 1);
  const stored = await repo.findById(tenantId, team.id);
  assert.equal(stored?.leaderUserId, a);
  assert.deepEqual(stored?.members?.map((member) => member.userId), [b]);
  assert.equal((await writes[0](a)).status, 201);
  assert.equal((await writes[1](a)).status, 200);
  assert.equal((await writes[2](a)).status, 201);
  assert.equal((await writes[3](a)).status, 200);
});

test("T-USR-30a lista, detalhe e PATCH ocultam pessoas e contam só membros visíveis", async () => {
  const repo = new InMemoryTeamRepository();
  const team = await repo.create({ ...teamInput, leaderUserId: b, createdBy: b, updatedBy: b });
  const other = await repo.create({ ...teamInput, name: "Outra", leaderUserId: a });
  await repo.create({ ...teamInput, name: "Fora", leaderUserId: a });
  const member = await repo.addMember({ tenantId, teamId: team.id, userId: a, createdBy: b, roleInTeam: "Operador" });
  const hidden = await repo.addMember({ tenantId, teamId: team.id, userId: b, createdBy: a, roleInTeam: "Operador" });
  Object.assign(hidden, { userName: "Nome oculto" });
  Object.assign(member, { userName: "Nome visível" });
  const accessScopes = {
    listByUserForTenant: async () => [team, other].map(({ id }) => ({ scope_type: "TEAM", team_id: id })),
  };
  let reads = 0;
  const service = new TeamService(repo, accessScopes, async (input) => {
    reads++;
    return reach(input);
  });
  const list = await service.list(actor, {});
  assert.equal(reads, 1);
  assert.equal(list.total, 2);
  const item = list.items.find(({ id }) => id === team.id)!;
  const detail = await service.get(actor, team.id);
  assert.equal(reads, 2);
  const updated = await service.update(actor, team.id, { name: "Alterada" });
  assert.equal(reads, 3);
  for (const result of [item, detail, updated]) {
    assert.equal(result.leaderUserId, undefined);
    assert.equal(result.leaderOutsideScope, true);
    assert.equal(result.createdBy, undefined);
    assert.equal(result.memberCount, 1);
    assert.ok(!JSON.stringify(result).includes(b));
    assert.ok(!JSON.stringify(result).includes("Nome oculto"));
  }
  assert.equal(item.updatedBy, undefined);
  assert.equal(detail.updatedBy, undefined);
  assert.equal(updated.updatedBy, actor.userId);
  assert.deepEqual(detail.members?.map(({ userId, userName, createdBy }) => ({ userId, userName, createdBy })), [
    { userId: a, userName: "Nome visível", createdBy: undefined },
  ]);
  assert.equal((await service.list(actor, { limit: 1, offset: 1 })).items.length, 1);
  assert.equal((await service.list(actor, { offset: 2 })).items.length, 0);
  assert.equal((await repo.findById(tenantId, team.id))?.members?.length, 2);
});

test("B3b recusa trocar ou tirar líder fora do alcance sem gravar nenhum campo", async (t) => {
  const repo = new InMemoryTeamRepository();
  const team = await repo.create({ ...teamInput, leaderUserId: b });
  const api = await serve(createTeamRouter(async () => new TeamService(repo, undefined, reach)));
  t.after(api.close);
  const path = "/teams/" + team.id;
  const before = await repo.findById(tenantId, team.id);
  for (const change of [{ leaderUserId: a }, { leaderUserId: "" }, { leader_user_id: null }]) {
    const result = await api.request("PATCH", path, { name: "Não gravar", ...change });
    assert.equal(result.status, 409, JSON.stringify(result));
    assert.equal(result.body.error.reason, "team_leader_outside_scope");
    assert.ok(!JSON.stringify(result).includes(b));
    assert.deepEqual(await repo.findById(tenantId, team.id), before);
  }
});

test("B3b organização inteira continua podendo trocar o líder", async () => {
  const repo = new InMemoryTeamRepository();
  const team = await repo.create({ ...teamInput, leaderUserId: b });
  const service = new TeamService(repo, undefined, async (input) => ({
    ...await reach(input),
    actorScope: resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]),
  }));
  const replaced = await service.update(actor, team.id, { leaderUserId: a });
  assert.equal(replaced.leaderUserId, a);
  assert.equal(replaced.leaderOutsideScope, false);
  assert.equal((await repo.findById(tenantId, team.id))?.leaderUserId, a);
});

test("T-USR-30 uma falha de alcance interrompe o PATCH antes de gravar", async () => {
  const repo = new InMemoryTeamRepository();
  const team = await repo.create({ ...teamInput, leaderUserId: b });
  const error = new Error("Falha na leitura do alcance");
  const service = new TeamService(repo, undefined, async () => { throw error; });
  await assert.rejects(service.update(actor, team.id, { name: "Alterada" }), error);
  assert.equal((await repo.findById(tenantId, team.id))?.name, team.name);
});

test("T-USR-33 liberação diária restringe o solicitante e conserva a recusa de autoaprovação", async (t) => {
  const { createImpoundRouter } = await import("../src/modules/impound/impound.routes.js");
  const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
  const { InMemoryImpoundRepository } = await import("../src/modules/impound/impound.repository.js");
  const repo = new InMemoryImpoundRepository();
  const service = new ImpoundService(
    repo, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, reach,
  );
  const api = await serve(createImpoundRouter(async () => service));
  t.after(api.close);
  const grant = (requesterUserId: string) => api.request("POST", "/impound-late-entry-grants", {
    requesterUserId, reason: "Conferência documental",
  });
  for (const selfId of [actor.userId, actor.userId.toUpperCase()]) {
    const self = await grant(selfId);
    assert.equal(self.status, 403);
    assert.equal(self.body.error.reason, "late_entry_self_approval");
  }
  const missing = await grant(randomUUID());
  assert.equal(missing.status, 404, JSON.stringify(missing));
  assert.deepEqual(await grant(b), missing);
  const forbidden = await grant(shared);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error.reason, "target_not_manageable");
  const allowed = await grant(a);
  assert.equal(allowed.status, 201);
  assert.equal(allowed.body.data.requesterUserId, a);
  assert.equal(await repo.findLateEntryGrant(tenantId, b, "impound_entry", allowed.body.data.validOn), undefined);
});
