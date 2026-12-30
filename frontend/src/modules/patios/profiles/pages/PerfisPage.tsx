import { BadgeCheck, Building2, FileText, Pencil, Plus, ScrollText } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, sortItems, useDenseList } from "../../../../components/dense-list";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useUserYardOptions } from "../../../users/useUserYardOptions";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { readsWholeCompany } from "../../../fleet/guincheiros/guincheiros.service";
import { DailyServiceNotices } from "../components/DailyServiceNotices";
import { PerfilFormModal } from "../components/PerfilFormModal";
import { DAILY_FILTER_LABELS, describeCoverageGaps, matchesDailyFilter, type DailyFilter } from "../daily-service";
import {
  filterProfiles,
  getDailyCapLabel,
  getDailyModelLabel,
  getProfileActiveLabel,
  getProfileActiveTone,
  getScopeLabel,
  getScopeTone,
  getYardApplicationLabel,
} from "../profiles.adapter";
import { getProfile } from "../profiles.service";
import type { ProfileDetail, ProfileItem, ProfileScope, ProfilesFilters } from "../profiles.types";
import { useDailyRegistryLinks } from "../useDailyRegistryLinks";
import { useProfiles } from "../useProfiles";

// Perfis Normativos (Ω5P PR-04) — dense-list ligada ao endpoint real /api/v1/jurisdiction-profiles.
const STABLE_FILTERS: ProfilesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const ACTIVE_TABS: readonly { value: ProfilesFilters["isActive"]; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

// O filtro dos cartões de escopo e das barras: um de cada vez. A situação (abas e cartão "Ativos") soma com ele.
type ListFilter = { readonly kind: "scope"; readonly key: ProfileScope } | { readonly kind: "model" | "cap"; readonly key: string };

// Na janela estreita entram menos colunas (o resto está no detalhe), sem rolagem lateral.
const tableScrollStyle: CSSProperties = { containerType: "inline-size" };
const NARROW_COLUMNS = new Set(["name", "scope", "active"]);
const detailStyle: CSSProperties = { position: "sticky", left: 20, width: "calc(100cqw - 40px)", boxSizing: "border-box" };

// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
const chartRowStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-start" };
const chartStyle: CSSProperties = { flex: "1 1 320px", minWidth: 0 };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };

function capLabel(profile: ProfileItem): string {
  return profile.dailyCapLabel || getDailyCapLabel(profile.dailyCap);
}

function dailyServiceCell(profile: ProfileItem) {
  if (profile.dailyServiceMissing) return <Chip tone="warning">Falta escolher</Chip>;
  return (
    <span title={profile.dailyCoverageGaps.length ? `Sem preço em ${describeCoverageGaps(profile.dailyCoverageGaps)}` : undefined}>
      {profile.dailyServiceName ?? "—"} {profile.dailyCoverageGaps.length ? <Chip tone="warning">Falta preço</Chip> : null}
    </span>
  );
}

function matches(profile: ProfileItem, filter: ListFilter | null): boolean {
  if (!filter) return true;
  if (filter.kind === "scope") return profile.scope === filter.key;
  return filter.kind === "model" ? profile.dailyModel === filter.key : profile.dailyCap === filter.key;
}

/** Quantos perfis há em cada grupo do que já está carregado, do maior para o menor. */
function countBy(profiles: readonly ProfileItem[], keyOf: (profile: ProfileItem) => string, labelOf: (profile: ProfileItem) => string) {
  const groups = new Map<string, { key: string; label: string; count: number }>();
  for (const profile of profiles) {
    const key = keyOf(profile);
    const group = groups.get(key);
    groups.set(key, { key, label: group?.label ?? labelOf(profile), count: (group?.count ?? 0) + 1 });
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "pt-BR"));
}

export function PerfisPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items: fetched, pagination, source, refused, loading, error, refresh } = useProfiles(STABLE_FILTERS);
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [editing, setEditing] = useState<ProfileDetail | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [listFilter, setListFilter] = useState<ListFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  // Se uma atualização falha, a tela mantém a última leitura boa DESTA organização (a falha devolve lista vazia).
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const { rows: items, total, kept, unavailable } = useKeptList<ProfileItem>({ items: fetched, total: pagination.total, failed: source === "fallback", scope });
  const noData = unavailable || (loading && items.length === 0);
  const truncated = total > items.length;

  // A leitura do perfil a editar que chega depois da recusa ou da troca de organização não abre janela nenhuma.
  const canRead = can("jurisdiction:read") && !refused;
  const openTicket = useRef(0);
  useEffect(() => {
    openTicket.current += 1;
    setOpening(false);
    setModalOpen(false);
    setEditing(null);
    setExpandedId(null);
    setOpenError(null);
  }, [canRead, scope]);

  const canCreate = can("jurisdiction:create");
  const canUpdate = can("jurisdiction:update");

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const links = useDailyRegistryLinks();
  const [dailyFilter, setDailyFilter] = useState<DailyFilter | null>(null);
  // Completar é de quem altera E alcança a organização inteira; sem resposta clara do servidor, a tela não oferece.
  const [wholeCompany, setWholeCompany] = useState(false);
  const askReach = canUpdate && items.some((profile) => profile.dailyServiceMissing);
  useEffect(() => {
    setWholeCompany(false);
    if (!askReach) return undefined;
    let alive = true;
    void readsWholeCompany(context).then((value) => { if (alive) setWholeCompany(value); });
    return () => { alive = false; };
  }, [askReach, context]);
  const canComplete = canUpdate && wholeCompany;

  const { yards } = useUserYardOptions(context, Boolean(activeContext));
  const yardNames = useMemo(() => new Map(yards.map((yard) => [yard.id, yard.name])), [yards]);

  const listItems = useMemo(
    () => items.filter((profile) => matches(profile, listFilter) && (!dailyFilter || matchesDailyFilter(profile, dailyFilter))),
    [dailyFilter, items, listFilter],
  );

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  async function openEdit(profile: ProfileItem) {
    if (opening) return;
    openTicket.current += 1;
    const ticket = openTicket.current;
    setOpening(true);
    setOpenError(null);
    try {
      const detail = await getProfile(context, profile.id);
      if (ticket !== openTicket.current) return;
      if (!detail) {
        setOpenError("Não foi possível carregar o perfil selecionado.");
        return;
      }
      setEditing(detail);
      setModalOpen(true);
    } catch {
      if (ticket === openTicket.current) setOpenError("Não foi possível carregar o perfil selecionado.");
    } finally {
      if (ticket === openTicket.current) setOpening(false);
    }
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  const columns: DenseColumn<ProfileItem>[] = [
    { key: "name", header: "Nome", width: "18%", sortable: true, sortValue: (profile) => profile.name, render: (profile) => <strong>{profile.name}</strong> },
    {
      key: "scope",
      width: "15%",
      header: "Escopo",
      sortable: true,
      sortValue: (profile) => getScopeLabel(profile.scope),
      render: (profile) => <Chip tone={getScopeTone(profile.scope)}>{getScopeLabel(profile.scope)}</Chip>,
    },
    {
      key: "yards",
      header: "Aplica-se a",
      render: (profile) => getYardApplicationLabel(profile, yardNames),
    },
    {
      key: "dailyModel",
      header: "Modelo de diária",
      sortable: true,
      sortValue: (profile) => getDailyModelLabel(profile.dailyModel),
      render: (profile) => getDailyModelLabel(profile.dailyModel),
    },
    {
      key: "dailyService",
      header: "Serviço de diária",
      sortable: true,
      sortValue: (profile) => profile.dailyServiceName ?? "",
      render: dailyServiceCell,
    },
    {
      key: "dailyCap",
      header: "Teto de estada",
      sortable: true,
      sortValue: (profile) => getDailyCapLabel(profile.dailyCap),
      render: (profile) => capLabel(profile),
    },
    {
      key: "active",
      width: "10%",
      header: "Situação",
      sortable: true,
      sortValue: (profile) => getProfileActiveLabel(profile.active),
      render: (profile) => <Chip tone={getProfileActiveTone(profile.active)}>{getProfileActiveLabel(profile.active)}</Chip>,
    },
  ];

  const narrow = useNarrowScreen("(max-width: 1100px)");
  const visibleColumns = narrow ? columns.filter((column) => NARROW_COLUMNS.has(column.key)).map((column) => ({ ...column, width: "33%" })) : columns;
  const dense = useDenseList<ProfileItem>({ items: listItems, columns, filter: filterProfiles, defaultSort: { key: "name", dir: "asc" } });

  const paletteSource = (search: string) =>
    sortItems(filterProfiles(listItems, { search, isActive: dense.status }), columns, dense.sort)
      .slice(0, dense.pageSize)
      .map((item) => ({
        id: item.id,
        label: item.name,
        open: () => {
          dense.setSearch(search);
          setExpandedId(item.id);
        },
      }));
  usePaletteSource(canRead ? paletteSource : null);

  // Cartões e gráficos contam o que a busca deixou: não mudam com o filtro deles.
  const base = useMemo(() => filterProfiles(items, { search: dense.search, isActive: "all" }), [items, dense.search]);
  const byModel = countBy(base, (profile) => profile.dailyModel, (profile) => getDailyModelLabel(profile.dailyModel));
  const byCap = countBy(base, (profile) => profile.dailyCap, capLabel);

  function applyFilter(next: ListFilter | null) {
    setListFilter(next);
    setExpandedId(null);
    dense.setPage(1);
  }

  function applyStatus(next: ProfilesFilters["isActive"]) {
    setExpandedId(null);
    dense.setStatus(next);
  }

  function clearFilters() {
    setDailyFilter(null);
    setListFilter(null);
    applyStatus("all");
  }

  // O aviso conta todos os perfis: ao filtrar por ele, a lista mostra os mesmos.
  function toggleDailyFilter(next: DailyFilter) {
    setDailyFilter((current) => (current === next ? null : next));
    applyFilter(null);
    if (dense.status !== "all") dense.setStatus("all");
  }

  function toggle(next: ListFilter) {
    applyFilter(listFilter?.kind === next.kind && listFilter.key === next.key ? null : next);
  }

  function filterText(filter: ListFilter): string {
    if (filter.kind === "scope") return getScopeLabel(filter.key);
    return (filter.kind === "model" ? byModel : byCap).find((group) => group.key === filter.key)?.label ?? (filter.kind === "model" ? getDailyModelLabel(filter.key) : getDailyCapLabel(filter.key));
  }

  const statusText = dense.status === "active" ? "Ativos" : dense.status === "inactive" ? "Inativos" : null;
  const chipText = [statusText, listFilter ? filterText(listFilter) : null, dailyFilter ? DAILY_FILTER_LABELS[dailyFilter] : null].filter(Boolean).join(" · ") || null;
  const scopeCard = (key: ProfileScope) => ({
    value: base.filter((profile) => profile.scope === key).length,
    pressed: listFilter?.kind === "scope" && listFilter.key === key,
    onClick: () => toggle({ kind: "scope", key }),
  });
  const kpiCards = [
    { label: "Perfis na lista", icon: ScrollText, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)", hint: "todos os escopos", all: true, value: base.length, pressed: chipText === null, onClick: clearFilters },
    { label: "Ativos", icon: BadgeCheck, iconBg: "var(--ps-ok-fundo)", iconColor: "var(--ps-ok)", hint: "em uso nos processos novos", all: false, value: base.filter((profile) => profile.active).length, pressed: dense.status === "active", onClick: () => applyStatus(dense.status === "active" ? "all" : "active") },
    { label: "Convênio público", icon: Building2, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)", hint: "por escopo", all: false, ...scopeCard("PUBLIC_AGREEMENT") },
    { label: "Contrato privado", icon: FileText, iconBg: "var(--ps-aviso-fundo)", iconColor: "var(--ps-aviso)", hint: "por escopo", all: false, ...scopeCard("PRIVATE_CONTRACT") },
  ];

  const header = (
    <PageHeader
      kicker="Pátios"
      title="Perfis Normativos"
      subtitle="Parâmetros federais por convênio público ou contrato privado — prazos, modelo e teto de diária e exigências de liberação."
      actions={
        canRead && canCreate ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
            <Plus size={15} aria-hidden /> Novo perfil
          </button>
        ) : undefined
      }
    />
  );

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso aos perfis normativos. Peça ao administrador da organização." />
      </section>
    );
  }

  const narrowed = Boolean(chipText || dense.search.trim());

  return (
    <section className="page-stack work-orders-page">
      {header}

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      {openError ? (
        <Alert title="Não foi possível abrir o perfil" tone="danger">
          {openError}
        </Alert>
      ) : null}

      <DailyServiceNotices profiles={items} pressed={dailyFilter} onToggle={toggleDailyFilter} canComplete={canComplete} links={links} />

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {kpiCards.map((card) => (
          <KpiStatCard
            key={card.label}
            icon={card.icon}
            iconBg={card.iconBg}
            iconColor={card.iconColor}
            value={noData ? "—" : card.value.toLocaleString("pt-BR")}
            label={card.label}
            hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${items.length}` : card.hint}
            pressed={card.pressed}
            border={card.pressed && !card.all ? PRESSED_BORDER : undefined}
            tag={card.pressed && !card.all ? PRESSED_TAG : undefined}
            onClick={card.onClick}
          />
        ))}
      </div>

      {base.length > 0 ? (
        <div style={chartRowStyle}>
          {([["model", "Perfis por modelo de diária", byModel], ["cap", "Perfis por teto de estada", byCap]] as const).map(([kind, title, groups]) => (
            <div key={kind} style={chartStyle}>
              <Card title={title}>
                <ProportionBars
                  ariaLabel={title}
                  pressedKey={listFilter?.kind === kind ? listFilter.key : null}
                  onSelect={(key) => toggle({ kind, key })}
                  items={groups.map((group) => ({ key: group.key, label: group.label, value: group.count, displayValue: String(group.count), color: "var(--color-status-info)" }))}
                />
              </Card>
            </div>
          ))}
        </div>
      ) : null}

      <FilterChip label={dense.search ? `Busca: ${dense.search}` : null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />
      <FilterChip label={chipText} onClear={clearFilters} />

      <Card
        title="Perfis cadastrados"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {truncated ? ` · nos primeiros ${items.length} de ${total}` : ""}
          </span>
        }
      >
        <div className="pat-os-tabs" role="tablist" aria-label="Filtrar perfis por situação">
          {ACTIVE_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={dense.status === tab.value}
              className={dense.status === tab.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
              onClick={() => applyStatus(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && unavailable ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar os perfis normativos"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={narrowed ? "Nenhum perfil neste filtro" : "Nenhum perfil normativo cadastrado"}
            detail={narrowed ? "Ajuste a busca ou os filtros para encontrar perfis." : "Cadastre o primeiro perfil normativo para parametrizar prazos, diária e exigências de liberação."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <div style={tableScrollStyle}>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(profile) => profile.id}
              columns={visibleColumns}
              cellTitle={(profile, key) => (key === "name" ? profile.name : key === "yards" ? getYardApplicationLabel(profile, yardNames) : key === "dailyModel" ? getDailyModelLabel(profile.dailyModel) : key === "dailyCap" ? capLabel(profile) : key === "dailyService" ? (profile.dailyCoverageGaps.length ? `Sem preço em ${describeCoverageGaps(profile.dailyCoverageGaps)}` : (profile.dailyServiceName ?? undefined)) : undefined)}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(profile) => setExpandedId((current) => (current === profile.id ? null : profile.id))}
              expandedKey={expandedId}
              renderDetail={(profile) => (
                <div className="pat-ab-detail-content" style={detailStyle}>
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Nome">{profile.name}</DetailProp>
                      <DetailProp label="Escopo">{profile.scopeLabel || getScopeLabel(profile.scope)}</DetailProp>
                      <DetailProp label="Aplica-se a">{getYardApplicationLabel(profile, yardNames)}</DetailProp>
                      <DetailProp label="Situação"><Chip tone={getProfileActiveTone(profile.active)}>{getProfileActiveLabel(profile.active)}</Chip></DetailProp>
                    </div>
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Modelo de diária">{getDailyModelLabel(profile.dailyModel)}</DetailProp>
                      <DetailProp label="Serviço de diária">{dailyServiceCell(profile)}</DetailProp>
                      {profile.dailyCoverageGaps.length ? <DetailProp label="Sem preço em">{describeCoverageGaps(profile.dailyCoverageGaps)}</DetailProp> : null}
                      <DetailProp label="Teto de estada">{capLabel(profile)}</DetailProp>
                      <DetailProp label="Cadastrado em">{new Date(profile.createdAt).toLocaleDateString("pt-BR")}</DetailProp>
                    </div>
                  </div>
                  {canUpdate ? (
                    <div className="pat-ab-detail-actions">
                      <Button type="button" size="sm" variant="secondary" disabled={opening} aria-label={`Editar o perfil ${profile.name}`} onClick={() => void openEdit(profile)}>
                        <Pencil size={14} aria-hidden /> {opening ? "Abrindo…" : "Editar"}
                      </Button>
                      {profile.dailyServiceMissing && canComplete ? (
                        <Button type="button" size="sm" disabled={opening} aria-label={`Completar o perfil ${profile.name}`} onClick={() => void openEdit(profile)}>
                          Completar
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
            />
            </div>
            <DenseListPagination
              page={dense.page}
              pageSize={dense.pageSize}
              pageSizeOptions={dense.pageSizeOptions}
              total={dense.total}
              totalPages={dense.totalPages}
              pageStart={dense.pageStart}
              pageEnd={dense.pageEnd}
              onPageChange={dense.setPage}
              onPageSizeChange={dense.setPageSize}
            />
          </>
        ) : null}
      </Card>

      {modalOpen ? (
        <PerfilFormModal
          key={editing?.id ?? "new"}
          profile={editing}
          context={context}
          links={links}
          onClose={closeModal}
          onSaved={() => {
            closeModal();
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

export default PerfisPage;
