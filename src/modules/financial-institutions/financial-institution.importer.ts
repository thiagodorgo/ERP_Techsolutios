// B-LEG-M12-07 — planejador do importador de financeiras (a carga de verdade com LegacyRecordMap e
// HistoricalRecord roda no M14; aqui vive a regra de deduplicação). Nome normalizado por trim+minúsculas:
// linhas de mesmo nome NÃO são fundidas em silêncio — todas vão para a área de espera (hold), à espera
// de uma lista confirmada pelo cliente. Linhas de nome único viram uma FinancialInstitution cada.

export type LegacyFinancialInstitutionRow = {
  readonly sourceKey: string;
  readonly name: string;
};

export type PlannedFinancialInstitution = {
  readonly name: string;
  readonly sourceKeys: readonly string[];
};

export type FinancialInstitutionImportPlan = {
  readonly create: readonly PlannedFinancialInstitution[];
  readonly hold: readonly PlannedFinancialInstitution[];
};

export function planFinancialInstitutionImport(rows: readonly LegacyFinancialInstitutionRow[]): FinancialInstitutionImportPlan {
  const groups = new Map<string, { readonly name: string; readonly sourceKeys: string[] }>();

  for (const row of rows) {
    const normalized = normalizeName(row.name);
    if (!normalized) continue;
    const existing = groups.get(normalized);
    if (existing) {
      existing.sourceKeys.push(row.sourceKey);
    } else {
      groups.set(normalized, { name: row.name.trim(), sourceKeys: [row.sourceKey] });
    }
  }

  const create: PlannedFinancialInstitution[] = [];
  const hold: PlannedFinancialInstitution[] = [];

  for (const group of groups.values()) {
    const planned = { name: group.name, sourceKeys: [...group.sourceKeys] };
    if (group.sourceKeys.length > 1) {
      hold.push(planned);
    } else {
      create.push(planned);
    }
  }

  return { create, hold };
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}
