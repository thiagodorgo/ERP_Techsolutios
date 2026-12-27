import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryTeamRepository } from "../src/modules/teams/team.repository.js";
import { TeamService } from "../src/modules/teams/team.service.js";
import { TeamError, type TeamActorContext } from "../src/modules/teams/team.types.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (F12, T-29) — equipe só nasce com líder e filial de atuação; membro só entra com
// função. Equipe antiga incompleta segue editável. Regra do SERVIÇO: determinística sem banco.
// -----------------------------------------------------------------------------------------------

function actor(): TeamActorContext {
  return { tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"], permissions: ["teams:create", "teams:update"] };
}

function montagem() {
  const repo = new InMemoryTeamRepository();
  const organization = resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);
  const unscoped = resolveUserAccessScope([]);
  const svc = new TeamService(repo, undefined, async () => ({
    actorScope: organization,
    scopeOf: () => unscoped,
  }));
  return { repo, svc };
}

const recusa = (reason: string) => (e: unknown) => e instanceof TeamError && e.statusCode === 422 && e.reason === reason;

test("T-29a: equipe sem líder → 422 team_leader_required, nada gravado", async () => {
  const { svc } = montagem();
  const ctx = actor();
  await assert.rejects(() => svc.create(ctx, { name: "A", branch_id: randomUUID() }), recusa("team_leader_required"));
  await assert.rejects(() => svc.create(ctx, { name: "A", branch_id: randomUUID(), leader_user_id: "  " }), recusa("team_leader_required"));
  assert.equal((await svc.list(ctx, {})).total, 0);
});

test("T-29b: equipe sem filial de atuação → 422 team_branch_required", async () => {
  const { svc } = montagem();
  const ctx = actor();
  await assert.rejects(() => svc.create(ctx, { name: "B", leader_user_id: randomUUID() }), recusa("team_branch_required"));
  assert.equal((await svc.list(ctx, {})).total, 0);
});

test("T-29c: completa nasce com líder e filial; membro sem função é recusado", async () => {
  const { svc } = montagem();
  const ctx = actor();
  const branchId = randomUUID();
  const leader = randomUUID();
  const team = await svc.create(ctx, { name: "C", leader_user_id: leader, branch_id: branchId });
  assert.equal(team.branchId, branchId);
  assert.equal(team.leaderUserId, leader);
  await assert.rejects(() => svc.addMember(ctx, team.id, { user_id: randomUUID() }), recusa("team_member_role_required"));
  const member = await svc.addMember(ctx, team.id, { user_id: randomUUID(), role_in_team: "Motorista" });
  assert.equal(member.roleInTeam, "Motorista");
});

test("T-29d: equipe antiga sem líder nem filial segue editável e não perde o que tem", async () => {
  const { svc, repo } = montagem();
  const ctx = actor();
  const antiga = await repo.create({ tenantId: ctx.tenantId, name: "Antiga", status: "active" });
  assert.equal((await svc.update(ctx, antiga.id, { name: "Antiga 2" })).name, "Antiga 2");
  const branchId = randomUUID();
  await svc.update(ctx, antiga.id, { branch_id: branchId });
  assert.equal((await svc.update(ctx, antiga.id, { branch_id: "" })).branchId, branchId);
});
