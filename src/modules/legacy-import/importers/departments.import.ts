import {
  planLegacyDepartmentMembers,
  planLegacyDepartmentTeams,
  type HeldDepartment,
  type HeldDepartmentMember,
  type LegacyDepartmentRow,
  type LegacyDepartmentUserRow,
} from "./departments.js";

// B-LEG-M12-09 — executor do transformador departamentos → Equipes administrativas.
// Consome o planner (planLegacyDepartmentTeams) e o plano de vínculo legado (us_id_depto)
// e grava via `DepartmentTeamTarget` (idempotente por contrato). Quem cria o alvo concreto
// (Prisma + RLS) é o quadro do B-LEG-M14-05 na virada; aqui fica o passo de domínio, sem efeito
// externo: não abre banco, rede ou provedor, e não fabrica usuário nem equipe fora do plano.

export type DepartmentTeamTarget = {
  /** Cria ou devolve a equipe já existente do plano (idempotente por origem/nome). */
  readonly ensureTeam: (input: {
    readonly sourceKey: string;
    readonly name: string;
    readonly type: "administrative";
    readonly isActive: boolean;
  }) => Promise<{ readonly id: string }>;
  /** Vincula o usuário à equipe sem duplicar (idempotente). */
  readonly ensureMember: (input: { readonly teamId: string; readonly userId: string; readonly userSourceKey: string }) => Promise<void>;
};

export type AppliedDepartmentTeam = {
  readonly sourceKey: string;
  readonly id: string;
};

export type AppliedDepartmentMember = {
  readonly teamSourceKey: string;
  readonly userSourceKey: string;
  readonly userId: string;
};

export type ApplyLegacyDepartmentTeamsResult = {
  readonly teams: readonly AppliedDepartmentTeam[];
  readonly members: readonly AppliedDepartmentMember[];
  readonly heldDepartments: readonly HeldDepartment[];
  readonly heldMembers: readonly HeldDepartmentMember[];
};

export async function applyLegacyDepartmentTeams(input: {
  readonly departmentRows: readonly LegacyDepartmentRow[];
  readonly userRows: readonly LegacyDepartmentUserRow[];
  readonly resolveUserId: (legacyUserId: string) => Promise<string | null>;
  readonly target: DepartmentTeamTarget;
}): Promise<ApplyLegacyDepartmentTeamsResult> {
  const plan = planLegacyDepartmentTeams(input.departmentRows);
  const membersPlan = planLegacyDepartmentMembers(plan, input.userRows);

  const teamIdBySourceKey = new Map<string, string>();
  const teams: AppliedDepartmentTeam[] = [];
  for (const team of plan.teams) {
    const created = await input.target.ensureTeam({
      sourceKey: team.sourceKey,
      name: team.name,
      type: team.type,
      isActive: team.isActive,
    });
    teamIdBySourceKey.set(team.sourceKey, created.id);
    teams.push({ sourceKey: team.sourceKey, id: created.id });
  }

  const members: AppliedDepartmentMember[] = [];
  const heldMembers: HeldDepartmentMember[] = [...membersPlan.held];
  for (const member of membersPlan.members) {
    const teamId = teamIdBySourceKey.get(member.teamSourceKey);
    if (!teamId) continue;
    const userId = await input.resolveUserId(member.userSourceKey);
    if (!userId) {
      heldMembers.push({
        userSourceKey: member.userSourceKey,
        departmentKey: member.teamSourceKey,
        reason: "user_not_found",
      });
      continue;
    }
    await input.target.ensureMember({ teamId, userId, userSourceKey: member.userSourceKey });
    members.push({ teamSourceKey: member.teamSourceKey, userSourceKey: member.userSourceKey, userId });
  }

  return {
    teams,
    members,
    heldDepartments: plan.held,
    heldMembers,
  };
}