// B-LEG-M12-09 — departamentos do velho viram Equipe administrativa (decisão 8 = recomendação A).
// Classifica cada linha legada da tabela `departamentos`: descrição presente vira Team
// (type administrativo); descrição vazia vai para a área de espera (hold) — nunca é descartada,
// e o original permanece no acervo (HistoricalRecord, M14). dt_apagado=S → Team inativa.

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