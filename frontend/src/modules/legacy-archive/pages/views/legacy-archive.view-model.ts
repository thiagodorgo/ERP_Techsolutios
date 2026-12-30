import type { ReactNode } from "react";

import { isLegacyMarked, LEGACY_PROFILE_AREA_LABELS, legacyMonthShort } from "../../legacy-archive.labels";
import {
  LEGACY_ARCHIVE_SCREENS,
  LEGACY_FINANCIAL_SOURCES,
  LEGACY_SCREEN_SOURCES,
  type LegacyArchiveData,
  type LegacyArchiveFilters,
  type LegacyArchiveRecord,
  type LegacyArchiveScreen,
  type LegacyArchiveSummaryData,
  type LegacyDestinationFilterValue,
  type LegacyPeopleAccessMonth,
  type LegacyPeopleFilter,
  type LegacyPeopleProfileGroup,
  type LegacyPeopleSummaryCounts,
  type LegacyUserSituation,
} from "../../legacy-archive.types";

// B-LEG-M11-08b — o MODELO PURO do "Acervo do sistema velho" (referência aprovada
// `screen-refs/acervo-legado-3opcoes.reference.html`: A · Lista padrão com indicadores, B · Lista com painel analítico,
// C · Conferência da migração). O contêiner (`LegacyArchivePage`) chama os dados UMA vez, passa por aqui e entrega o
// resultado às três views, que são PURAS. Nenhum número é somado entre páginas (D-007): todo total vem do resumo
// (`GET /legacy-archive/summary`) ou do `meta.total` da lista. Fontes financeiras ficam FORA da tela até a F08b do
// programa B-SEG-RECORTE-PATIO estar na main (VOLTA-08b G2; P-08B-FINANCEIRO-APOS-F08).

export const SCREEN_PERMISSIONS: Readonly<Record<LegacyArchiveScreen, string>> = {
  yard: "legacy_archive:read_yard",
  people: "legacy_archive:read_people",
  access_log: "legacy_archive:read_access_log",
  media: "legacy_archive:read_media",
};

/** Os recortes que o ator vê: a rota fixa (acessos antigos, mídia) ou cada recorte com a chave dele. */
export function availableArchiveScreens(permissions: readonly string[], fixedScreen?: LegacyArchiveScreen): readonly LegacyArchiveScreen[] {
  return fixedScreen ? [fixedScreen] : LEGACY_ARCHIVE_SCREENS.filter((screen) => permissions.includes(SCREEN_PERMISSIONS[screen]));
}

/**
 * As fontes que a tela mostra num recorte. É a ÚNICA checagem de fonte financeira do front: nesta entrega, toda fonte de
 * `LEGACY_FINANCIAL_SOURCES` sai SEMPRE, mesmo para quem tem `legacy_archive:read_financial`, porque o recorte por pátio
 * dessas fontes no servidor (F08a/F08b) ainda não está na main. `permissions` fica na assinatura para o bloco que
 * reabrir a leitura financeira depois da prova; hoje não abre nada.
 */
export function availableArchiveSources(screen: LegacyArchiveScreen, permissions: readonly string[]): readonly string[] {
  void permissions;
  return LEGACY_SCREEN_SOURCES[screen].filter((source) => !LEGACY_FINANCIAL_SOURCES.includes(source));
}

/** Enter/Espaço alternam a linha; Escape fecha a linha aberta. */
export function rowKeyAction(key: string, isOpen: boolean): "toggle" | "close" | null {
  if (key === "Enter" || key === " ") return "toggle";
  if (key === "Escape" && isOpen) return "close";
  return null;
}

// =============================== Recorte de pessoas ===============================

export type PeopleTab = "usuarios" | "perfil";
export type PeopleKpiKey = "usuarios" | "ativos" | "inativos" | "teste" | "perfis";
export type DestinationGroupKey = "convite" | "revisao" | "autoridade" | "acervo";

export type PeopleProfileRef = { readonly company: string; readonly level: string; readonly name: string };

/** O filtro da lista de usuários: o que os indicadores, os gráficos, os blocos e o cartão "Filtrar" aplicam. */
export type PeopleListFilter = {
  readonly situation?: NonNullable<LegacyPeopleFilter["situation"]>;
  readonly test?: boolean;
  readonly profile?: PeopleProfileRef;
  readonly month?: string;
  readonly destination?: DestinationGroupKey;
};

export const DESTINATION_GROUPS: readonly {
  readonly key: DestinationGroupKey;
  readonly label: string;
  readonly hint: string;
  readonly statuses: readonly LegacyDestinationFilterValue[];
}[] = [
  { key: "convite", label: "Aguardam convite no ERP", hint: "acesso recente no sistema velho", statuses: ["awaiting_invitation"] },
  { key: "revisao", label: "Precisam de revisão", hint: "e-mail, permissão ou lotação", statuses: ["identity_pending", "permission_pending", "scope_pending"] },
  { key: "autoridade", label: "Autoridade a revisar", hint: "confirmar com o órgão", statuses: ["authority_review"] },
  { key: "acervo", label: "Ficam só no acervo", hint: "inativos, apagados ou sem uso", statuses: ["blocked_historical"] },
];

const SITUATION_FILTER_LABELS: Readonly<Record<NonNullable<LegacyPeopleFilter["situation"]>, string>> = {
  ativo: "Ativos no sistema velho",
  inativo_ou_apagado: "Inativos ou apagados",
  inativo: "Inativos no sistema velho",
  apagado: "Apagados no sistema velho",
  oculto: "Ocultos no sistema velho",
};

export function isPeopleFilterEmpty(filter: PeopleListFilter): boolean {
  return !filter.situation && !filter.test && !filter.profile && !filter.month && !filter.destination;
}

/** O nome do filtro no chip ("Filtro: …"). */
export function peopleFilterLabel(filter: PeopleListFilter): string | null {
  const parts: string[] = [];
  if (filter.situation) parts.push(SITUATION_FILTER_LABELS[filter.situation]);
  if (filter.test) parts.push("Registros de teste");
  if (filter.profile) parts.push(`Perfil ${filter.profile.name}`);
  if (filter.month) parts.push(`Com acesso em ${legacyMonthShort(filter.month)}`);
  if (filter.destination) parts.push(DESTINATION_GROUPS.find((group) => group.key === filter.destination)?.label ?? "Destino");
  return parts.length ? parts.join(" · ") : null;
}

/** O que a lista pede ao servidor para a aba e o filtro escolhidos (o servidor filtra e conta; nada é filtrado aqui). */
export function peopleListFilters(tab: PeopleTab, filter: PeopleListFilter, q: string): LegacyArchiveFilters {
  const search = q.trim();
  if (tab === "perfil") return { screen: "people", sourceTable: "perfil", ...(search ? { people: { q: search } } : {}) };
  const people: LegacyPeopleFilter = {
    ...(filter.situation ? { situation: filter.situation } : {}),
    ...(filter.profile ? { profileCompany: filter.profile.company, profileLevel: filter.profile.level } : {}),
    ...(filter.month ? { accessMonth: filter.month } : {}),
    ...(filter.destination ? { destination: DESTINATION_GROUPS.find((group) => group.key === filter.destination)?.statuses ?? [] } : {}),
    ...(search ? { q: search } : {}),
  };
  return {
    screen: "people",
    sourceTable: "usuarios",
    ...(filter.test ? { recordClass: "test" as const } : {}),
    ...(Object.keys(people).length ? { people } : {}),
  };
}

/** Chave estável de um perfil antigo: (empresa, código) do sistema velho. */
export function profileKey(company: string | null, level: string | null): string {
  return JSON.stringify([company, level]);
}

export function profileDisplayName(group: { readonly name: string | null; readonly level: string | null }): string {
  return group.name ?? (group.level ? `Perfil de código ${group.level}` : "Perfil sem código");
}

/** Áreas do perfil antigo com alguma marca (Ver, Incluir, Alterar, Excluir), na ordem do dicionário. */
export type ProfileAreaMarks = { readonly key: string; readonly label: string; readonly marks: readonly [boolean, boolean, boolean, boolean] };

export const LEGACY_PROFILE_AREA_TOTAL = Object.keys(LEGACY_PROFILE_AREA_LABELS).length;

export function profileAreaMarks(payload: Readonly<Record<string, unknown>>): readonly ProfileAreaMarks[] {
  const areas: ProfileAreaMarks[] = [];
  for (const [key, label] of Object.entries(LEGACY_PROFILE_AREA_LABELS)) {
    const marks = [isLegacyMarked(payload[key]), isLegacyMarked(payload[`${key}_i`]), isLegacyMarked(payload[`${key}_a`]), isLegacyMarked(payload[`${key}_e`])] as const;
    if (marks.some(Boolean)) areas.push({ key, label, marks });
  }
  return areas;
}

export type PeopleScreenState = "loading" | "empty" | "error" | "forbidden" | "no-people" | "ready";

export type PeopleKpi = {
  readonly key: PeopleKpiKey;
  readonly label: string;
  readonly hint: string;
  readonly value: number | null;
  readonly pressed: boolean;
  /** Etiqueta da B ("importados 28/11", "65% do total", "não migram"); `null` quando não há dado para ela. */
  readonly tag: string | null;
};

export type PeopleTabView = { readonly key: PeopleTab; readonly label: string; readonly count: number | null };

export type ProfileBar = { readonly key: string; readonly label: string; readonly users: number; readonly profile: PeopleProfileRef | null };

export type DestinationBlock = {
  readonly key: DestinationGroupKey;
  readonly label: string;
  readonly hint: string;
  readonly value: number;
  readonly pressed: boolean;
};

export type PeopleView = {
  readonly state: PeopleScreenState;
  readonly stale: boolean;
  readonly tab: PeopleTab;
  readonly kpis: readonly PeopleKpi[];
  readonly tabs: readonly PeopleTabView[];
  readonly countLabel: string;
  readonly chipLabel: string | null;
  /** Total do recorte filtrado, de `meta.total` (nunca o número de linhas carregadas). */
  readonly filteredTotal: number | null;
  readonly rangeLabel: string;
  readonly records: readonly LegacyArchiveRecord[];
  readonly byProfile: readonly LegacyPeopleProfileGroup[];
  readonly profileBars: readonly ProfileBar[];
  readonly otherProfiles: { readonly profiles: number; readonly users: number } | null;
  readonly situationCounts: Readonly<Record<LegacyUserSituation, number>> | null;
  readonly totalUsers: number | null;
  readonly totalProfiles: number | null;
  readonly accessByMonth: readonly LegacyPeopleAccessMonth[] | null;
  readonly destinationBlocks: readonly DestinationBlock[] | null;
  readonly lastImportedAt: string | null;
};

export type PeopleViewInput = {
  readonly summary: LegacyArchiveSummaryData;
  readonly list: LegacyArchiveData;
  readonly loading: boolean;
  readonly tab: PeopleTab;
  readonly filter: PeopleListFilter;
  readonly q: string;
  /** Índice da página (0 = primeira) e o tamanho pedido, para o "1–25 de X". */
  readonly page: number;
  readonly pageSize: number;
};

function percent(part: number, total: number): string {
  if (total <= 0) return "0%";
  return `${Math.round((part / total) * 100)}%`;
}

function shortDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
}

type PeopleCounts = {
  readonly totalUsers: number | null;
  readonly active: number | null;
  readonly inactiveOrDeleted: number | null;
  readonly test: number | null;
  readonly totalProfiles: number | null;
  readonly bySituation: Readonly<Record<LegacyUserSituation, number>> | null;
  readonly byProfile: readonly LegacyPeopleProfileGroup[];
  readonly destination: LegacyPeopleSummaryCounts["destination"] | null;
  readonly accessByMonth: readonly LegacyPeopleAccessMonth[] | null;
  readonly lastImportedAt: string | null;
};

/** Os números do resumo (uma resposta do servidor). `records` só existe aqui para a M19 provar que o indicador NÃO o usa. */
function peopleCounts(summary: { readonly people: LegacyPeopleSummaryCounts }, records: readonly LegacyArchiveRecord[]): PeopleCounts {
  void records;
  const totalUsers = summary.people.users.total;
  const situation = summary.people.users.bySituation;
  return {
    totalUsers,
    active: situation.ativo,
    inactiveOrDeleted: situation.inativo + situation.apagado,
    test: summary.people.users.test,
    totalProfiles: summary.people.profiles.total,
    bySituation: situation,
    byProfile: [...summary.people.byProfile].sort((a, b) => b.users - a.users),
    destination: summary.people.destination ?? null,
    accessByMonth: summary.people.accessByMonth ?? null,
    lastImportedAt: summary.people.users.lastImportedAt,
  };
}

const NO_COUNTS: PeopleCounts = {
  totalUsers: null,
  active: null,
  inactiveOrDeleted: null,
  test: null,
  totalProfiles: null,
  bySituation: null,
  byProfile: [],
  destination: null,
  accessByMonth: null,
  lastImportedAt: null,
};

function normalizedFilter(filter: PeopleListFilter): string {
  return JSON.stringify(Object.entries(filter).filter(([, value]) => value !== undefined && value !== false).sort(([a], [b]) => a.localeCompare(b)));
}

function kpiPressed(key: PeopleKpiKey, tab: PeopleTab, filter: PeopleListFilter): boolean {
  if (key === "perfis") return tab === "perfil";
  return tab === "usuarios" && normalizedFilter(filter) === normalizedFilter(kpiFilter(key));
}

/** O filtro que cada indicador aplica (clicar de novo no indicador já ativo volta ao recorte inteiro). */
export function kpiFilter(key: Exclude<PeopleKpiKey, "perfis">): PeopleListFilter {
  if (key === "ativos") return { situation: "ativo" };
  if (key === "inativos") return { situation: "inativo_ou_apagado" };
  if (key === "teste") return { test: true };
  return {};
}

export function peopleViewModel(input: PeopleViewInput): PeopleView {
  const { summary: summaryData, list, tab, filter } = input;
  const records = list.records;
  const summary = summaryData.summary;
  const counts = summary?.people ? peopleCounts({ people: summary.people }, records) : NO_COUNTS;
  const filteredTotal = list.total;

  const lastMonth = counts.accessByMonth && counts.accessByMonth.length ? counts.accessByMonth[counts.accessByMonth.length - 1] : null;
  const imported = shortDate(counts.lastImportedAt);
  const kpis: PeopleKpi[] = [
    { key: "usuarios", label: "Usuários antigos", hint: "contas do sistema antigo", value: counts.totalUsers, pressed: kpiPressed("usuarios", tab, filter), tag: imported ? `importados ${imported}` : null },
    {
      key: "ativos",
      label: "Ativos no sistema velho",
      hint: "ainda com acesso liberado lá",
      value: counts.active,
      pressed: kpiPressed("ativos", tab, filter),
      tag: lastMonth ? `${lastMonth.users} entraram em ${legacyMonthShort(lastMonth.month).split("/")[0]}` : null,
    },
    {
      key: "inativos",
      label: "Inativos ou apagados",
      hint: "desativados ou excluídos lá",
      value: counts.inactiveOrDeleted,
      pressed: kpiPressed("inativos", tab, filter),
      tag: counts.inactiveOrDeleted !== null && counts.totalUsers ? `${percent(counts.inactiveOrDeleted, counts.totalUsers)} do total` : null,
    },
    { key: "teste", label: "Registros de teste", hint: "contas de teste do sistema antigo", value: counts.test, pressed: kpiPressed("teste", tab, filter), tag: counts.test !== null ? "não migram" : null },
    { key: "perfis", label: "Perfis antigos", hint: "abre a lista de perfis antigos", value: counts.totalProfiles, pressed: kpiPressed("perfis", tab, filter), tag: null },
  ];

  const chipLabel = tab === "usuarios" ? peopleFilterLabel(filter) : null;
  const unit = tab === "perfil" ? "perfis" : "usuários";
  const universe = tab === "perfil" ? counts.totalProfiles : counts.totalUsers;
  const narrowed = tab === "perfil" ? input.q.trim().length >= 2 : chipLabel !== null || input.q.trim().length >= 2;
  const countLabel = narrowed
    ? `${filteredTotal ?? "—"} de ${universe ?? "—"} ${unit}`
    : `${filteredTotal ?? universe ?? "—"} ${unit}`;

  const start = input.page * input.pageSize + 1;
  const end = input.page * input.pageSize + records.length;
  const rangeLabel = records.length === 0 ? `0 de ${filteredTotal ?? 0}` : `${start}–${end}${filteredTotal !== null ? ` de ${filteredTotal}` : ""}`;

  const top = counts.byProfile.slice(0, 8);
  const rest = counts.byProfile.slice(8);
  const profileBars: ProfileBar[] = top.map((group) => ({
    key: profileKey(group.company, group.level),
    label: profileDisplayName(group),
    users: group.users,
    profile: group.company !== null && group.level !== null ? { company: group.company, level: group.level, name: profileDisplayName(group) } : null,
  }));
  // "Outros N perfis": o resto da MESMA resposta (byProfile), não uma soma entre páginas.
  const otherProfiles = rest.length ? { profiles: rest.length, users: rest.reduce((sum, group) => sum + group.users, 0) } : null;

  const destinationBlocks: DestinationBlock[] | null = counts.destination
    ? DESTINATION_GROUPS.map((group) => ({
        key: group.key,
        label: group.label,
        hint: group.hint,
        value: group.statuses.reduce((sum, status) => sum + (counts.destination?.[status] ?? 0), 0),
        pressed: tab === "usuarios" && filter.destination === group.key,
      }))
    : null;

  let state: PeopleScreenState;
  const forbidden = list.source === "forbidden" || summaryData.source === "forbidden";
  if (forbidden) state = "forbidden";
  else if (input.loading && records.length === 0) state = "loading";
  else if (list.source === "fallback" && records.length === 0) state = "error";
  else if (records.length === 0 && isPeopleFilterEmpty(filter) && input.q.trim().length < 2 && tab === "usuarios") state = "empty";
  else state = "ready";

  return {
    state,
    stale: list.stale || summaryData.stale,
    tab,
    kpis,
    tabs: [
      { key: "usuarios", label: "Usuários antigos", count: counts.totalUsers },
      { key: "perfil", label: "Perfis antigos", count: counts.totalProfiles },
    ],
    countLabel,
    chipLabel,
    filteredTotal,
    rangeLabel,
    records,
    byProfile: counts.byProfile,
    profileBars,
    otherProfiles,
    situationCounts: counts.bySituation,
    totalUsers: counts.totalUsers,
    totalProfiles: counts.totalProfiles,
    accessByMonth: counts.accessByMonth,
    destinationBlocks,
    lastImportedAt: counts.lastImportedAt,
  };
}

// =============================== O modelo que as três views recebem ===============================

export type LegacyArchiveAccess = {
  /** `users.read` — "Procurar em Usuários do ERP" no detalhe. */
  readonly usersRead: boolean;
  /** `legacy_import:read_holds` — "Pendências da migração" no cabeçalho. */
  readonly holds: boolean;
};

export type LegacyArchiveViewModel = {
  readonly screen: LegacyArchiveScreen;
  readonly screens: readonly LegacyArchiveScreen[];
  /** Rota de um recorte só (acessos antigos, mídia): sem as abas de recorte. */
  readonly fixed: boolean;
  /** O ator tem o recorte de pessoas (a nota do cadeado diz o que ele não vê). */
  readonly hasPeople: boolean;
  readonly people: PeopleView;
  readonly access: LegacyArchiveAccess;
  readonly filter: PeopleListFilter;
  readonly q: string;
  readonly expandedId: string | null;
  readonly lastUpdatedAt: string | null;
  readonly pageSize: number;
  readonly canPrev: boolean;
  readonly canNext: boolean;
  readonly visibleColumns: readonly string[];
  /** Busca, Filtrar e Pendências, montados no contêiner. */
  readonly headerActions: ReactNode;
  readonly filterCard: ReactNode;
  readonly situationFilter: ReactNode;
  readonly onClearSearch: () => void;
  readonly columnSelector: ReactNode;
  /** Recortes que não são de pessoas: a lista do acervo de hoje, montada no contêiner. */
  readonly otherScreen: ReactNode;
  readonly onScreen: (screen: LegacyArchiveScreen) => void;
  readonly onTab: (tab: PeopleTab) => void;
  readonly onKpi: (key: PeopleKpiKey) => void;
  readonly onFilter: (filter: PeopleListFilter) => void;
  readonly onClearFilter: () => void;
  readonly onToggleRow: (id: string) => void;
  readonly onOpenProfile: (profile: PeopleProfileRef) => void;
  readonly onUsersOfProfile: (profile: PeopleProfileRef) => void;
  readonly onSearchUsers: (email: string) => void;
  readonly onPageSize: (size: number) => void;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onRetry: () => void;
};
