import { AlertTriangle, Filter, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import {
  ColumnSelector,
  DenseTable,
  columnPrefsStorageKey,
  readColumnPrefs,
  resolveVisibleColumns,
  toggleColumn,
  writeScreenColumns,
  type DenseColumn,
} from "../../../components/dense-list";
import { StatePanel, StatePanelAction, TablePager } from "../../../components/patterns";
import { EmptyState, SearchBar, Select, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { useScreenAppearance } from "../../appearance";
import { LegacyArchiveDetail } from "../components/LegacyArchiveDetail";
import { LegacyOriginCountersButton } from "../components/LegacyOriginCounters";
import { formatLegacyBusinessDate, legacyMonthShort, legacyPeriodStateLabel, legacyRecordClassLabel, legacySourceLabel } from "../legacy-archive.labels";
import type { LegacyArchiveApiContext, LegacyArchiveData, LegacyArchiveRecord, LegacyArchiveScreen } from "../legacy-archive.types";
import { LEGACY_ARCHIVE_PAGE_SIZES, useLegacyArchive } from "../useLegacyArchive";
import { useLegacyArchiveSummary } from "../useLegacyArchiveSummary";
import { LEGACY_ARCHIVE_TITLE, USER_COLUMN_OPTIONS, USER_DEFAULT_COLUMNS } from "./views/legacy-archive.shared";
import {
  availableArchiveScreens,
  availableArchiveSources,
  DESTINATION_GROUPS,
  kpiFilter,
  peopleListFilters,
  peopleViewModel,
  profileDisplayName,
  profileKey,
  type DestinationGroupKey,
  type LegacyArchiveViewModel,
  type PeopleListFilter,
  type PeopleProfileRef,
  type PeopleTab,
} from "./views/legacy-archive.view-model";
import { LegacyArchiveViewA } from "./views/LegacyArchiveViewA";
import { LegacyArchiveViewB } from "./views/LegacyArchiveViewB";
import { LegacyArchiveViewC } from "./views/LegacyArchiveViewC";

// B-LEG-M14-08 / B-LEG-M11-08b — CONTÊINER do "Acervo do sistema velho" (referência aprovada
// `screen-refs/acervo-legado-3opcoes.reference.html`; tela-modelo `modules/work-orders/pages/WorkOrdersPage.tsx`). Lê a
// aparência pessoal (`useScreenAppearance("acervo-legado")`), chama o resumo e a lista UMA vez, monta o modelo puro e o
// entrega à aparência escolhida (A, B ou C). `fixedScreen` deixa a tela num único recorte (acessos antigos, mídia). O
// backend continua sendo a autoridade: o 403 vira "Acesso não permitido", nunca lista vazia; nenhum número é somado aqui.

const COLUMNS_SCREEN_KEY = "acervo-legado";
const SEARCH_WAIT_MS = 300;

const SITUATION_OPTIONS: readonly { readonly value: NonNullable<PeopleListFilter["situation"]>; readonly label: string }[] = [
  { value: "ativo", label: "Ativos no sistema velho" },
  { value: "inativo_ou_apagado", label: "Inativos ou apagados" },
  { value: "inativo", label: "Inativos" },
  { value: "apagado", label: "Apagados" },
  { value: "oculto", label: "Ocultos" },
];

function recordTitle(record: LegacyArchiveRecord): string {
  return `${legacySourceLabel(record.sourceTable)} · ${legacyRecordClassLabel(record.recordClass)} · ${formatLegacyBusinessDate(record.businessDate)}`;
}

type OtherScreenProps = {
  readonly screen: LegacyArchiveScreen;
  readonly sources: readonly string[];
  readonly sourceTable: string;
  readonly onSource: (source: string) => void;
  readonly data: LegacyArchiveData;
  readonly loading: boolean;
  readonly page: number;
  readonly pageSize: number;
  readonly canPrev: boolean;
  readonly canNext: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onPageSize: (size: number) => void;
  readonly onRetry: () => void;
  readonly context: LegacyArchiveApiContext;
};

/** Os recortes que não são de pessoas: a lista do acervo de hoje, sem nome cru de tabela e sem fonte financeira. */
function OtherScreenList(props: OtherScreenProps) {
  const { screen, sources, sourceTable, data, loading, page, pageSize } = props;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  useEffect(() => {
    setExpandedId(null);
    setSearch("");
  }, [screen, sourceTable]);

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return data.records;
    return data.records.filter((record) => JSON.stringify(record.payload).toLowerCase().includes(query));
  }, [data.records, search]);

  const columns: DenseColumn<LegacyArchiveRecord>[] = [
    { key: "source", header: "Registro", render: (record) => <strong>{legacySourceLabel(record.sourceTable)}</strong> },
    {
      key: "businessDate",
      header: "Data do fato",
      align: "left",
      tabular: true,
      sortable: true,
      sortValue: (record) => record.businessDate ?? "",
      render: (record) => formatLegacyBusinessDate(record.businessDate),
    },
    { key: "recordClass", header: "Situação do registro", render: (record) => legacyRecordClassLabel(record.recordClass) },
    { key: "periodState", header: "Período", render: (record) => legacyPeriodStateLabel(record.periodState) },
  ];

  const start = page * pageSize + 1;
  const rangeLabel = data.records.length ? `${start}–${start + data.records.length - 1}${data.total !== null ? ` de ${data.total}` : ""}` : "0";
  const failed = data.source === "forbidden" || data.source === "fallback";

  return (
    <div className="page-stack">
      <div className="work-orders-actions">
        <Select aria-label="Tipo de registro" value={sourceTable} onChange={(event) => props.onSource(event.target.value)}>
          {sources.map((source) => (
            <option key={source} value={source}>
              {legacySourceLabel(source)}
            </option>
          ))}
        </Select>
        <SearchBar value={search} onChange={setSearch} placeholder="Buscar no recorte carregado" />
      </div>

      {loading ? <Skeleton lines={8} /> : null}

      {!loading && data.source === "forbidden" ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem a permissão de tela para consultar este recorte do arquivo do sistema antigo." />
      ) : null}

      {!loading && data.source === "fallback" ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar o arquivo"
          detail="A consulta ao arquivo do sistema velho falhou. Nada foi alterado."
          actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />}
        />
      ) : null}

      {!loading && !failed && visible.length === 0 ? (
        <EmptyState title="Nenhum registro neste recorte" detail="A consulta voltou vazia para o tipo de registro e os filtros escolhidos — nenhum dado é inventado." />
      ) : null}

      {!loading && !failed && visible.length > 0 ? (
        <>
          <DenseTable
            columns={columns}
            rows={visible}
            keyForRow={(record) => record.id}
            sort={null}
            onSort={() => {}}
            onRowClick={(record) => setExpandedId((current) => (current === record.id ? null : record.id))}
            expandedKey={expandedId}
            renderDetail={(record) => <LegacyArchiveDetail record={record} context={props.context} />}
            cellTitle={(record, columnKey) => (columnKey === "source" || columnKey === "businessDate" ? recordTitle(record) : undefined)}
          />
          <TablePager
            pageSize={pageSize}
            onPageSize={props.onPageSize}
            pageSizeOptions={LEGACY_ARCHIVE_PAGE_SIZES}
            rangeLabel={rangeLabel}
            onPrev={props.onPrev}
            onNext={props.onNext}
            canPrev={props.canPrev}
            canNext={props.canNext}
          />
        </>
      ) : null}
    </div>
  );
}

export function LegacyArchivePage({ fixedScreen }: { readonly fixedScreen?: LegacyArchiveScreen }) {
  const { permissions, can } = usePermissions();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { appearance } = useScreenAppearance("acervo-legado");
  const navigate = useNavigate();

  const screens = useMemo(() => availableArchiveScreens(permissions, fixedScreen), [fixedScreen, permissions]);
  const [screen, setScreen] = useState<LegacyArchiveScreen>(() => fixedScreen ?? (screens.includes("people") ? "people" : (screens[0] ?? "yard")));
  const isPeople = screen === "people";
  const sources = useMemo(() => availableArchiveSources(screen, permissions), [screen, permissions]);
  const [sourceTable, setSourceTable] = useState<string>(() => availableArchiveSources(screen, permissions)[0] ?? "");

  const [tab, setTab] = useState<PeopleTab>("usuarios");
  const [filter, setFilter] = useState<PeopleListFilter>({});
  const [searchInput, setSearchInput] = useState("");
  const [q, setQ] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [pendingProfile, setPendingProfile] = useState<PeopleProfileRef | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setQ(searchInput.trim()), SEARCH_WAIT_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const listFilters = useMemo(
    () => (isPeople ? peopleListFilters(tab, filter, q.length >= 2 ? q : "") : { screen, sourceTable }),
    [filter, isPeople, q, screen, sourceTable, tab],
  );
  const list = useLegacyArchive(listFilters, { enabled: isPeople || Boolean(sourceTable) });
  const summary = useLegacyArchiveSummary("people", { enabled: isPeople });

  const refresh = useCallback(async () => {
    await Promise.all([list.refresh(), isPeople ? summary.refresh() : Promise.resolve()]);
  }, [isPeople, list, summary]);
  useAutoRefresh(refresh, { enabled: Boolean(list.context.tenantId) });

  // Antes da primeira resposta a lista ainda não existe: é carregamento, nunca "vazio".
  const listLoading = list.loading || (list.lastUpdatedAt === null && list.data.source === "mock");

  const people = useMemo(
    () => peopleViewModel({ summary: summary.data, list: list.data, loading: listLoading, tab, filter, q, page: list.page, pageSize: list.pageSize }),
    [filter, list.data, list.page, list.pageSize, listLoading, q, summary.data, tab],
  );

  // "Ver o perfil antigo": abre a linha do perfil assim que a lista de perfis chega.
  useEffect(() => {
    if (!pendingProfile || tab !== "perfil") return;
    const wanted = profileKey(pendingProfile.company, pendingProfile.level);
    const match = list.data.records.find((record) => profileKey(String(record.payload.pe_empresa ?? ""), String(record.payload.pe_id ?? "")) === wanted);
    if (match) {
      setExpandedId(match.id);
      setPendingProfile(null);
    }
  }, [list.data.records, pendingProfile, tab]);

  const columnPrefsKey = columnPrefsStorageKey(activeContext?.tenantId, session?.user?.id);
  const [visibleColumns, setVisibleColumns] = useState<readonly string[]>(() =>
    resolveVisibleColumns(readColumnPrefs(columnPrefsKey), COLUMNS_SCREEN_KEY, USER_COLUMN_OPTIONS, USER_DEFAULT_COLUMNS),
  );
  useEffect(() => {
    setVisibleColumns(resolveVisibleColumns(readColumnPrefs(columnPrefsKey), COLUMNS_SCREEN_KEY, USER_COLUMN_OPTIONS, USER_DEFAULT_COLUMNS));
  }, [columnPrefsKey]);
  const toggleUserColumn = (columnKey: string) => {
    const next = resolveVisibleColumns(
      { [COLUMNS_SCREEN_KEY]: toggleColumn(visibleColumns, USER_COLUMN_OPTIONS, columnKey) },
      COLUMNS_SCREEN_KEY,
      USER_COLUMN_OPTIONS,
      USER_DEFAULT_COLUMNS,
    );
    setVisibleColumns(next);
    writeScreenColumns(columnPrefsKey, COLUMNS_SCREEN_KEY, next);
  };

  const applyFilter = (next: PeopleListFilter) => {
    setTab("usuarios");
    setFilter(next);
    setExpandedId(null);
  };
  const onScreen = (next: LegacyArchiveScreen) => {
    setScreen(next);
    setSourceTable(availableArchiveSources(next, permissions)[0] ?? "");
    setExpandedId(null);
  };
  const onTab = (next: PeopleTab) => {
    setTab(next);
    setFilter({});
    setExpandedId(null);
  };
  const access = { usersRead: can("users.read"), holds: can("legacy_import:read_holds") };

  const headerActions = (
    <>
      <LegacyOriginCountersButton context={list.context} />
      {isPeople ? (
        <label className="pat-header-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.currentTarget.value)}
            placeholder="Nome, e-mail ou código antigo"
            aria-label="Buscar no acervo"
          />
        </label>
      ) : null}
      {isPeople ? (
        <button type="button" className="pat-btn" aria-expanded={filterOpen} onClick={() => setFilterOpen((open) => !open)}>
          <Filter size={14} aria-hidden="true" />
          Filtrar
        </button>
      ) : null}
      {access.holds ? (
        <button type="button" className="pat-btn" onClick={() => navigate("/legacy-import/holds")}>
          <AlertTriangle size={14} aria-hidden="true" />
          Pendências da migração
        </button>
      ) : null}
    </>
  );

  const filterCard =
    isPeople && filterOpen ? (
      <div className="pat-an-card acervo-filtros" role="group" aria-label="Filtrar usuários antigos">
        <Select
          label="Situação no sistema velho"
          value={filter.situation ?? ""}
          onChange={(event) => applyFilter({ ...filter, situation: (event.target.value || undefined) as PeopleListFilter["situation"] })}
        >
          <option value="">Todas</option>
          {SITUATION_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
        <Select
          label="Perfil antigo"
          value={filter.profile ? profileKey(filter.profile.company, filter.profile.level) : ""}
          onChange={(event) => {
            const group = people.byProfile.find((item) => profileKey(item.company, item.level) === event.target.value);
            const profile = group && group.company !== null && group.level !== null ? { company: group.company, level: group.level, name: profileDisplayName(group) } : undefined;
            applyFilter({ ...filter, profile });
          }}
        >
          <option value="">Todos</option>
          {people.byProfile.map((group) => (
            <option key={profileKey(group.company, group.level)} value={profileKey(group.company, group.level)}>
              {profileDisplayName(group)}
            </option>
          ))}
        </Select>
        {people.accessByMonth ? (
          <Select label="Acesso ao sistema velho no mês" value={filter.month ?? ""} onChange={(event) => applyFilter({ ...filter, month: event.target.value || undefined })}>
            <option value="">Qualquer mês</option>
            {people.accessByMonth.map((item) => (
              <option key={item.month} value={item.month}>
                {legacyMonthShort(item.month)}
              </option>
            ))}
          </Select>
        ) : null}
        {people.destinationBlocks ? (
          <Select
            label="Destino no ERP"
            value={filter.destination ?? ""}
            onChange={(event) => applyFilter({ ...filter, destination: (event.target.value || undefined) as DestinationGroupKey | undefined })}
          >
            <option value="">Todos</option>
            {DESTINATION_GROUPS.map((group) => (
              <option key={group.key} value={group.key}>
                {group.label}
              </option>
            ))}
          </Select>
        ) : null}
        <label className="acervo-filtros__check">
          <input type="checkbox" checked={Boolean(filter.test)} onChange={(event) => applyFilter({ ...filter, test: event.currentTarget.checked || undefined })} />
          Só registros de teste
        </label>
      </div>
    ) : null;

  const model: LegacyArchiveViewModel = {
    screen,
    screens,
    fixed: Boolean(fixedScreen),
    hasPeople: screens.includes("people"),
    people,
    access,
    filter,
    q,
    expandedId,
    lastUpdatedAt: list.lastUpdatedAt,
    pageSize: list.pageSize,
    canPrev: list.canPrev,
    canNext: list.canNext,
    visibleColumns,
    headerActions,
    filterCard,
    columnSelector: <ColumnSelector options={USER_COLUMN_OPTIONS} visible={visibleColumns} onToggle={toggleUserColumn} />,
    otherScreen: isPeople ? null : (
      <OtherScreenList
        screen={screen}
        sources={sources}
        sourceTable={sourceTable}
        onSource={setSourceTable}
        data={list.data}
        loading={listLoading}
        page={list.page}
        pageSize={list.pageSize}
        canPrev={list.canPrev}
        canNext={list.canNext}
        onPrev={list.prev}
        onNext={list.next}
        onPageSize={list.setPageSize}
        onRetry={() => void refresh()}
        context={list.context}
      />
    ),
    onScreen,
    onTab,
    onKpi: (key) => {
      if (key === "perfis") return onTab("perfil");
      const next = kpiFilter(key);
      const same = tab === "usuarios" && JSON.stringify(filter) === JSON.stringify(next);
      applyFilter(same ? {} : next);
    },
    onFilter: applyFilter,
    onClearFilter: () => applyFilter({}),
    onToggleRow: (id) => setExpandedId((current) => (current === id ? null : id)),
    onOpenProfile: (profile) => {
      onTab("perfil");
      setPendingProfile(profile);
    },
    onUsersOfProfile: (profile) => applyFilter({ profile }),
    onSearchUsers: (email) => navigate(`/users?q=${encodeURIComponent(email)}`),
    onPageSize: list.setPageSize,
    onPrev: list.prev,
    onNext: list.next,
    onRetry: () => void refresh(),
  };

  return (
    <section className="page-stack" aria-label={LEGACY_ARCHIVE_TITLE}>
      {appearance === "B" ? <LegacyArchiveViewB {...model} /> : appearance === "C" ? <LegacyArchiveViewC {...model} /> : <LegacyArchiveViewA {...model} />}
    </section>
  );
}
