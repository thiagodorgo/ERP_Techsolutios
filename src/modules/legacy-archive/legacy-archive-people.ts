// B-LEG-M11-08b-0 — regras puras do acervo de pessoas (usuários e perfis do sistema velho).
// Sem cliente de banco: a situação no sistema velho, o "marcado" e os fragmentos de SQL que o repositório usa.
// A situação calculada aqui (TS) e a do SQL (LEGACY_USER_SITUATION_SQL) são espelhos: o T-S3-db prova que dão igual.
import { Prisma } from "@prisma/client";

import type { LegacyUserReconciliationStatus } from "../legacy-import/legacy-user-reconciliation.js";
import { LEGACY_USER_RECONCILIATION_STATUSES } from "../legacy-import/legacy-user-reconciliation.js";

export type LegacyUserSituation = "ativo" | "inativo" | "apagado" | "oculto";

// Espelho de `isMarked` da reconciliação (src/modules/legacy-import/legacy-user-reconciliation.ts): o mesmo conjunto,
// sem caixa e sem espaço nas pontas. O arquivo da reconciliação não se edita daqui; o T-S2 prova a paridade.
const LEGACY_MARKED = new Set(["s", "sim", "1", "true"]);

export function isLegacyMarked(value: unknown): boolean {
  return value === true || value === 1 || (typeof value === "string" && LEGACY_MARKED.has(value.trim().toLowerCase()));
}

// Ordem: apagado > inativo > oculto > ativo (a mesma de `reconcileLegacyUser`: apagado antes de inativo).
export function legacyUserSituation(payload: Readonly<Record<string, unknown>>): LegacyUserSituation {
  if (isLegacyMarked(payload.us_apagado)) return "apagado";
  if (!isLegacyMarked(payload.us_status)) return "inativo";
  if (isLegacyMarked(payload.us_oculto)) return "oculto";
  return "ativo";
}

// JSON `true` e `1` viram 'true' e '1' no `->>`; texto passa por btrim/lower como no TS.
export const LEGACY_USER_SITUATION_SQL = Prisma.sql`CASE WHEN lower(btrim(coalesce(hr.payload->>'us_apagado', ''))) IN ('s', 'sim', '1', 'true') THEN 'apagado' WHEN lower(btrim(coalesce(hr.payload->>'us_status', ''))) NOT IN ('s', 'sim', '1', 'true') THEN 'inativo' WHEN lower(btrim(coalesce(hr.payload->>'us_oculto', ''))) IN ('s', 'sim', '1', 'true') THEN 'oculto' ELSE 'ativo' END`;

export const LEGACY_PEOPLE_FILTER_SITUATIONS = ["ativo", "inativo", "apagado", "oculto", "inativo_ou_apagado"] as const;
export type LegacyPeopleFilterSituation = (typeof LEGACY_PEOPLE_FILTER_SITUATIONS)[number];

// Q-08B-1 = A — o destino de cada usuário antigo na migração. `without_decision` = sem linha de reconciliação.
export const LEGACY_DESTINATION_WITHOUT_DECISION = "without_decision" as const;
export const LEGACY_DESTINATION_FILTER_VALUES = [...LEGACY_USER_RECONCILIATION_STATUSES, LEGACY_DESTINATION_WITHOUT_DECISION] as const;
export type LegacyDestinationFilterValue = LegacyUserReconciliationStatus | typeof LEGACY_DESTINATION_WITHOUT_DECISION;

// O campo do usuário, a tabela antiga do elo e o ÚNICO modelo-alvo aceito; outro alvo = nome `null`.
export const LEGACY_LOTATION_SOURCES = [
  ["us_patio", "patios", "Yard"],
  ["us_setor", "setores", "Branch"],
  ["us_uop", "uop", "Branch"],
  ["us_delegacia", "delegacias", "Branch"],
] as const;

// Q-08B-2 = A — só as linhas de entrada no sistema contam como acesso.
export const LEGACY_LOGIN_HISTORY = "efetuado login no sistema" as const;
export const LEGACY_ACCESS_WINDOW_MONTHS = 12;

export type LegacyPeopleFilter = {
  readonly situation?: LegacyPeopleFilterSituation;
  readonly profileCompany?: string;
  readonly profileLevel?: string;
  readonly q?: string;
  readonly destination?: readonly LegacyDestinationFilterValue[];
  readonly accessMonth?: string;
};

export type LegacyPeopleMigration = {
  readonly status: string;
  readonly reason: string;
  readonly nextAction: string;
};

export type LegacyPeopleContext = {
  readonly situation: LegacyUserSituation;
  readonly profileName: string | null;
  readonly lotation: {
    readonly yard: string | null;
    readonly sector: string | null;
    readonly uop: string | null;
    readonly delegacia: string | null;
  };
  // Só para quem vê o destino (Q-08B-1 = A); `null` = ainda sem decisão. Sem a permissão, a chave nem aparece.
  readonly migration?: LegacyPeopleMigration | null;
  // Só para quem tem `legacy_archive:read_access_log` (Q-08B-2 = A); data civil do legado (AAAA-MM-DD).
  readonly lastAccessOn?: string | null;
};

export type LegacyPeopleContextOptions = {
  readonly includeMigration: boolean;
  readonly includeLastAccess: boolean;
};

export type LegacyPeopleSituationCounts = {
  readonly ativo: number;
  readonly inativo: number;
  readonly apagado: number;
  readonly oculto: number;
};

export type LegacyPeopleProfileGroup = {
  readonly company: string | null;
  readonly level: string | null;
  readonly name: string | null;
  readonly users: number;
};

export type LegacyPeopleAccessMonth = {
  readonly month: string;
  readonly users: number;
  readonly unidentifiedAccesses: number;
};

export type LegacyPeopleSummaryCounts = {
  readonly users: {
    readonly total: number;
    readonly test: number;
    readonly bySituation: LegacyPeopleSituationCounts;
    readonly lastImportedAt: string | null;
  };
  readonly profiles: { readonly total: number };
  readonly byProfile: readonly LegacyPeopleProfileGroup[];
  readonly destination?: Readonly<Record<LegacyDestinationFilterValue, number>>;
  readonly accessByMonth?: readonly LegacyPeopleAccessMonth[];
};

export type LegacyArchiveSourceCount = { readonly key: string; readonly total: number };

export type LegacyArchiveSummary = {
  readonly screen: string;
  readonly sources: readonly LegacyArchiveSourceCount[];
  readonly people?: LegacyPeopleSummaryCounts;
};

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

// Ordem da contagem por fonte: total desc, nome asc.
export function sortSourceCounts(counts: readonly LegacyArchiveSourceCount[]): readonly LegacyArchiveSourceCount[] {
  return [...counts].sort((a, b) => b.total - a.total || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
