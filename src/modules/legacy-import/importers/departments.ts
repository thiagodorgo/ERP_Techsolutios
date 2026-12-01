// B-LEG-M12-09 — departamentos do velho viram Equipe administrativa (decisão 8 = recomendação A).
// Classifica cada linha legada da tabela `departamentos`: descrição presente vira Team
// (type administrativo); descrição vazia vai para a área de espera (hold) — nunca é descartada,
// e o original permanece no acervo (HistoricalRecord, M14). dt_apagado=S → Team inativa.
// A atribuição legada `us_id_depto` também vira plano de vínculo (TeamMember), para o usuário
// equivalente mostrar a equipe/departamento na lista e no detalhe (paridade mínima do aceite).

export type LegacyDepartmentRow = {
  readonly dt_id: string | number;
  readonly dt_descricao?: string | null;
  readonly dt_apagado?: string | null;
};

export type PlannedDepartmentTeam = {
  readonly sourceKey: string;
  readonly name: string;
  readonly type: "administrative";
  readonly isActive: boolean;
};

export type HeldDepartment = {
  readonly sourceKey: string;
  readonly reason: "empty_description";
};

export type LegacyDepartmentsPlan = {
  readonly teams: readonly PlannedDepartmentTeam[];
  readonly held: readonly HeldDepartment[];
};

export type LegacyDepartmentUserRow = {
  readonly us_id: string | number;
  readonly us_id_depto?: string | number | null;
};

export type PlannedDepartmentMember = {
  readonly teamSourceKey: string;
  readonly userSourceKey: string;
};

export type HeldDepartmentMember = {
  readonly userSourceKey: string;
  readonly departmentKey: string;
  readonly reason: "department_held" | "department_not_found" | "user_not_found";
};

export type LegacyDepartmentMembersPlan = {
  readonly members: readonly PlannedDepartmentMember[];
  readonly held: readonly HeldDepartmentMember[];
};

export function planLegacyDepartmentTeams(rows: readonly LegacyDepartmentRow[]): LegacyDepartmentsPlan {
  const teams: PlannedDepartmentTeam[] = [];
  const held: HeldDepartment[] = [];

  for (const row of rows) {
    const sourceKey = String(row.dt_id ?? "").trim();
    if (!sourceKey) {
      throw new Error("legacy_department_source_key_missing");
    }

    const name = (row.dt_descricao ?? "").trim();
    if (!name) {
      held.push({ sourceKey, reason: "empty_description" });
      continue;
    }

    teams.push({
      sourceKey,
      name,
      type: "administrative",
      isActive: (row.dt_apagado ?? "") !== "S",
    });
  }

  return { teams, held };
}

export function planLegacyDepartmentMembers(
  plan: LegacyDepartmentsPlan,
  userRows: readonly LegacyDepartmentUserRow[],
): LegacyDepartmentMembersPlan {
  const teamKeys = new Set(plan.teams.map((team) => team.sourceKey));
  const heldKeys = new Set(plan.held.map((item) => item.sourceKey));
  const members: PlannedDepartmentMember[] = [];
  const held: HeldDepartmentMember[] = [];

  for (const row of userRows) {
    const userSourceKey = String(row.us_id ?? "").trim();
    if (!userSourceKey) {
      throw new Error("legacy_user_source_key_missing");
    }

    const departmentKey = String(row.us_id_depto ?? "").trim();
    if (!departmentKey) continue;

    if (teamKeys.has(departmentKey)) {
      members.push({ teamSourceKey: departmentKey, userSourceKey });
      continue;
    }

    held.push({
      userSourceKey,
      departmentKey,
      reason: heldKeys.has(departmentKey) ? "department_held" : "department_not_found",
    });
  }

  return { members, held };
}