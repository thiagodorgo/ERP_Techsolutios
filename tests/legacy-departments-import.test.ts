import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// B-LEG-M12-09 — teste vertical do transformador departamentos → Equipes administrativas.
// Prova que us_id_depto vira vínculo (TeamMember) e que o usuário equivalente mostra a equipe
// no DTO (paridade mínima do aceite). Sem banco: CORE_SAAS_PERSISTENCE=memory.
process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/erp_techsolutions?schema=public";

import { planLegacyDepartmentMembers, planLegacyDepartmentTeams } from "../src/modules/legacy-import/importers/departments.js";
import { applyLegacyDepartmentTeams } from "../src/modules/legacy-import/importers/departments.import.js";

test("planLegacyDepartmentMembers mapeia us_id_depto e segura vínculos sem equipe", () => {
  const plan = planLegacyDepartmentTeams([
    { dt_id: 1, dt_descricao: "Operações", dt_apagado: null },
    { dt_id: 2, dt_descricao: "", dt_apagado: null },
  ]);

  const result = planLegacyDepartmentMembers(plan, [
    { us_id: "u1", us_id_depto: 1 },
    { us_id: "u2", us_id_depto: 2 },
    { us_id: "u3", us_id_depto: 99 },
    { us_id: "u4", us_id_depto: "" },
  ]);

  assert.deepEqual(result.members, [{ teamSourceKey: "1", userSourceKey: "u1" }]);
  assert.deepEqual(result.held, [
    { userSourceKey: "u2", departmentKey: "2", reason: "department_held" },
    { userSourceKey: "u3", departmentKey: "99", reason: "department_not_found" },
  ]);
});

test("planLegacyDepartmentMembers recusa usuário sem chave de origem", () => {
  const plan = planLegacyDepartmentTeams([{ dt_id: 1, dt_descricao: "Operações" }]);

  assert.throws(
    () => planLegacyDepartmentMembers(plan, [{ us_id: "", us_id_depto: 1 }]),
    /legacy_user_source_key_missing/,
  );
});

test("applyLegacyDepartmentTeams cria equipes e vínculo e é idempotente; o usuário mostra a equipe", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { getMemoryTeamRepositoryForTests, resetTeamRuntimeForTests } = await import("../src/modules/teams/index.js");
  const { mapUserFromPrisma } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");
  resetTeamRuntimeForTests();

  const tenantId = randomUUID();
  const repository = getMemoryTeamRepositoryForTests();
  const target = {
    async ensureTeam(input: { readonly name: string; readonly type: "administrative"; readonly isActive: boolean }) {
      const existing = (await repository.list({ tenantId, limit: 100, offset: 0 })).items.find((team) => team.name === input.name);
      if (existing) return { id: existing.id };
      const created = await repository.create({ tenantId, name: input.name, type: input.type, isActive: input.isActive });
      return { id: created.id };
    },
    async ensureMember(input: { readonly teamId: string; readonly userId: string }) {
      const team = await repository.findById(tenantId, input.teamId);
      if (team?.members?.some((member) => member.userId === input.userId)) return "existing" as const;
      await repository.addMember({ tenantId, teamId: input.teamId, userId: input.userId });
      return "created" as const;
    },
  };

  const erpUserId = randomUUID();
  const input = {
    departmentRows: [
      { dt_id: 1, dt_descricao: "Operações", dt_apagado: null },
      { dt_id: 2, dt_descricao: "", dt_apagado: null },
      { dt_id: 3, dt_descricao: "Financeiro", dt_apagado: "S" },
    ],
    userRows: [
      { us_id: "u1", us_id_depto: 1 },
      { us_id: "u2", us_id_depto: 2 },
      { us_id: "u9", us_id_depto: 99 },
    ],
    resolveUserId: async (legacyUserId: string) => (legacyUserId === "u1" ? erpUserId : null),
    target,
  };

  try {
    const first = await applyLegacyDepartmentTeams(input);
    assert.equal(first.teams.length, 2);
    assert.equal(first.members.length, 1);
    assert.equal(first.members[0].teamSourceKey, "1");
    assert.equal(first.members[0].userSourceKey, "u1");
    assert.equal(first.members[0].userId, erpUserId);
    assert.equal(first.heldDepartments.length, 1);
    assert.equal(first.heldDepartments[0].sourceKey, "2");
    assert.deepEqual(
      first.heldMembers.map((item) => item.reason).sort(),
      ["department_held", "department_not_found"],
    );

    // Repetir o mesmo plano não duplica equipe nem vínculo.
    const second = await applyLegacyDepartmentTeams(input);
    assert.equal(second.teams.length, 2);
    assert.equal(second.members.length, 1);
    const listed = await repository.list({ tenantId, limit: 100, offset: 0 });
    assert.equal(listed.total, 2);

    // Paridade vertical: o usuário equivalente mostra a equipe no DTO.
    const teamOperacoes = listed.items.find((team) => team.name === "Operações");
    assert.ok(teamOperacoes);
    const mapped = mapUserFromPrisma({
      id: erpUserId,
      tenant_id: tenantId,
      name: "Técnico",
      email: "tecnico@example.com",
      status: "active",
      created_at: new Date("2026-11-01T12:00:00.000Z"),
      updated_at: new Date("2026-11-01T12:00:00.000Z"),
      branch_id: null,
      role_assignments: [],
      team_memberships: [{ team: { id: teamOperacoes.id, name: teamOperacoes.name, type: teamOperacoes.type } }],
    } as never);

    assert.deepEqual(mapped.teams, [{ id: teamOperacoes.id, name: "Operações", type: "administrative" }]);
  } finally {
    resetTeamRuntimeForTests();
  }
});