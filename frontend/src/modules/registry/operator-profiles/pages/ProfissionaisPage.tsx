import { AlertTriangle, CheckCircle2, IdCard, MapPinOff, Pencil, Plus } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";

import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { OperatorProfileFormModal } from "../components/OperatorProfileFormModal";
import { getOperatorProfile } from "../operator-profiles.service";
import {
  filterOperatorProfiles,
  formatCnhStatus,
  formatConsentStatus,
  formatProfileDate,
  formatUserIdShort,
  getOperatorProfileDisplayName,
  getOperatorProfileStatusLabel,
  getOperatorProfileStatusTone,
} from "../operator-profiles.adapter";
import type { OperatorProfileActiveFilter, OperatorProfileConsentFilter, OperatorProfileItem, OperatorProfilesFilters } from "../operator-profiles.types";
import { useOperatorProfiles } from "../useOperatorProfiles";

// Lista de Profissionais (Ω2-c) — perfis profissionais (OperatorProfile) 1-1 com um Usuário.
// Endpoint /api/v1/operator-profiles. A janela (limit) é carregada por consentimento selecionado;
// busca/situação/ordenação/paginação são client-side na dense-list.
const ACTIVE_TABS: readonly { value: OperatorProfileActiveFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

const CONSENT_TABS: readonly { value: OperatorProfileConsentFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "with", label: "Consentiram" },
  { value: "without", label: "Sem consentimento" },
];

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const filterLabelStyle: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em" };
const filterGroupStyle: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "var(--space-8)" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const monoStyle: CSSProperties = { fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)", fontSize: "var(--text-xs)" };
const cellStyle: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "var(--space-6)", whiteSpace: "nowrap" };

// Filtro ligado por um indicador ou por uma barra do gráfico: um de cada vez, com o mesmo chip.
type KpiKind = "active" | "no-cnh" | "expired" | "no-consent";
type ListFilter = { readonly kind: KpiKind } | { readonly kind: "category"; readonly key: string };

const NO_CATEGORY = "Sem categoria";
// Selo da linha (uma altura): o mesmo tom do detalhe, em StatusPill.
const PILL_TONES = {
  success: { bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" },
  warning: { bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)" },
  default: { bg: "var(--ps-superficie-2)", fg: "var(--ps-texto-mudo)" },
} as const;
// O indicador ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

// "Hoje" é o dia de São Paulo, não o do relógio em UTC.
function todayInSaoPaulo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

// Vence hoje ainda vale; só é vencida a validade anterior a hoje.
function isCnhExpired(profile: OperatorProfileItem, today: string): boolean {
  if (!profile.hasCnh || !profile.cnhExpiresAt) return false;
  const expires = new Date(profile.cnhExpiresAt);
  return !Number.isNaN(expires.getTime()) && expires.toISOString().slice(0, 10) < today;
}

function categoryKey(profile: OperatorProfileItem): string | null {
  return profile.hasCnh ? (profile.cnhCategory ?? NO_CATEGORY) : null;
}

export function ProfissionaisPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();

  const [hasConsent, setHasConsent] = useState<OperatorProfileConsentFilter>("all");

  // Filtro server-side por consentimento muda a janela buscada; memorizado para não re-buscar em loop.
  const filters = useMemo<OperatorProfilesFilters>(
    () => ({ search: "", isActive: "all", hasConsent, limit: DENSE_LIST_FETCH_LIMIT }),
    [hasConsent],
  );

  const { items: fetched, pagination: fetchedPagination, source, loading, error, refresh } = useOperatorProfiles(filters);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [editing, setEditing] = useState<OperatorProfileItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [listFilter, setListFilter] = useState<ListFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Se uma atualização falha, a tela mantém a última leitura boa DESTA organização e DESTA consulta
  // (a falha devolve lista vazia).
  const failed = source === "fallback";
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${hasConsent}`;
  const seen = useRef<readonly OperatorProfileItem[] | null>(null);
  const lastGood = useRef<{ scope: string; items: readonly OperatorProfileItem[]; total: number; at: string } | null>(null);
  if (!failed && !loading && seen.current !== fetched) {
    seen.current = fetched;
    lastGood.current = { scope, items: fetched, total: fetchedPagination.total, at: new Date().toISOString() };
  }
  const kept = failed && lastGood.current?.scope === scope && lastGood.current.items.length > 0 ? lastGood.current : null;
  const items = kept ? kept.items : fetched;
  const total = kept ? kept.total : fetchedPagination.total;
  // Sem dado (erro ou primeira carga) o indicador mostra "—", nunca um zero fingido.
  const noData = (failed || loading) && items.length === 0;
  const truncated = total > items.length;
  const today = todayInSaoPaulo();
  const todayAsDate = new Date(`${today}T00:00:00Z`);

  const canRead = can("operator_profiles:read");
  const canCreate = can("operator_profiles:create");
  const canUpdate = can("operator_profiles:update");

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

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  async function openEdit(profile: OperatorProfileItem) {
    // LGPD: a lista não traz o número da CNH. Busca o DETALHE (GET /:id) antes de abrir o modal, para o
    // formulário de edição pré-preencher a CNH sem que o número trafegue em massa na listagem.
    const detail = await getOperatorProfile(context, profile.id).catch(() => null);
    setEditing(detail ?? profile);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  const columns: DenseColumn<OperatorProfileItem>[] = [
    {
      key: "fullName",
      header: "Profissional",
      width: "30%",
      sortable: true,
      sortValue: (profile) => profile.fullName ?? "",
      render: (profile) =>
        profile.fullName ? <strong>{getOperatorProfileDisplayName(profile)}</strong> : <span style={mutedStyle}>—</span>,
    },
    {
      key: "cnh",
      header: "Habilitação",
      width: "34%",
      sortable: true,
      sortValue: (profile) => profile.cnhExpiresAt ?? "",
      render: (profile) => {
        // LGPD: a lista mostra só a CATEGORIA + o selo derivado. O NÚMERO da habilitação não aparece aqui
        // nem no detalhe; só ao editar (detalhe sob demanda).
        const status = formatCnhStatus(profile.hasCnh, profile.cnhExpiresAt, todayAsDate);
        return (
          <span style={cellStyle}>
            {profile.hasCnh && profile.cnhCategory ? <span>Cat. {profile.cnhCategory}</span> : null}
            <StatusPill sm label={status.label} {...PILL_TONES[status.tone]} />
          </span>
        );
      },
    },
    {
      key: "consent",
      header: "Rastreamento",
      width: "21%",
      sortable: true,
      sortValue: (profile) => (profile.trackingConsent ? 1 : 0),
      render: (profile) => {
        const status = formatConsentStatus(profile.trackingConsent, profile.trackingConsentAt);
        // A data do consentimento fica no detalhe; na linha só o estado, sem cortar o texto.
        return (
          <span title={status.label}>
            <StatusPill sm label={profile.trackingConsent ? "Consentido" : status.label} {...PILL_TONES[status.tone]} />
          </span>
        );
      },
    },
    {
      key: "isActive",
      header: "Situação",
      width: "15%",
      sortable: true,
      sortValue: (profile) => getOperatorProfileStatusLabel(profile.isActive),
      render: (profile) => <StatusPill sm label={getOperatorProfileStatusLabel(profile.isActive)} {...PILL_TONES[getOperatorProfileStatusTone(profile.isActive)]} />,
    },
  ];

  const baseItems = useMemo(
    () =>
      items.filter((profile) => {
        if (!listFilter) return true;
        if (listFilter.kind === "active") return profile.isActive;
        if (listFilter.kind === "no-cnh") return !profile.hasCnh;
        if (listFilter.kind === "expired") return isCnhExpired(profile, today);
        if (listFilter.kind === "no-consent") return !profile.trackingConsent;
        return listFilter.kind === "category" && categoryKey(profile) === listFilter.key;
      }),
    [items, listFilter, today],
  );

  const dense = useDenseList<OperatorProfileItem>({ items: baseItems, columns, filter: filterOperatorProfiles, defaultSort: { key: "fullName", dir: "asc" } });

  // A busca da sidebar usa a mesma janela, ordenação e filtros da lista; a escolha abre o detalhe.
  const { firstSearchPage, setSearch } = dense;
  const findInSidebar = useCallback((search: string) => firstSearchPage(search).map((item) => ({
    id: item.id,
    label: item.fullName ?? "Profissional sem nome",
    open: () => {
      setSearch(search);
      setExpandedId(item.id);
    },
  })), [firstSearchPage, setSearch]);
  usePaletteSource(canRead && source === "api" && !loading ? findInSidebar : null);

  function applyFilter(next: ListFilter | null) {
    setListFilter(next);
    setExpandedId(null);
    dense.setPage(1);
  }

  const kpiCards = [
    { kind: "active", label: "Ativos", hint: "em uso no cadastro", icon: CheckCircle2, iconBg: "var(--ps-ok-fundo)", iconColor: "var(--ps-ok)", value: items.filter((profile) => profile.isActive).length },
    { kind: "no-cnh", label: "Sem habilitação", hint: "nenhuma informada", icon: IdCard, iconBg: "var(--ps-superficie-2)", iconColor: "var(--text-secondary)", value: items.filter((profile) => !profile.hasCnh).length },
    { kind: "expired", label: "Habilitação vencida", hint: "validade anterior a hoje", icon: AlertTriangle, iconBg: "var(--ps-aviso-fundo)", iconColor: "var(--ps-aviso)", value: items.filter((profile) => isCnhExpired(profile, today)).length },
    { kind: "no-consent", label: "Sem consentimento de rastreamento", hint: "o profissional liga pelo app", icon: MapPinOff, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)", value: items.filter((profile) => !profile.trackingConsent).length },
  ] as const;

  const categoryCounts = new Map<string, number>();
  for (const profile of items) {
    const key = categoryKey(profile);
    if (key) categoryCounts.set(key, (categoryCounts.get(key) ?? 0) + 1);
  }
  const categoryLabel = (key: string) => (key === NO_CATEGORY ? NO_CATEGORY : `Categoria ${key}`);
  const filterLabel = !listFilter ? null : listFilter.kind === "category" ? categoryLabel(listFilter.key) : (kpiCards.find((card) => card.kind === listFilter.kind)?.label ?? null);

  const hasAnyFilter = Boolean(listFilter) || dense.hasActiveFilters || hasConsent !== "all";

  const header = (
    <PageHeader
      kicker="Cadastros"
      title="Profissionais"
      subtitle="Perfis profissionais da organização — nome, CNH e consentimento de rastreamento (registro do próprio operador)."
      actions={
        canRead ? (
          <>
            {canCreate ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> Novo profissional
              </button>
            ) : null}
          </>
        ) : undefined
      }
    />
  );

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso ao cadastro de profissionais. Peça ao administrador da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--4 pat-kpi-row--patios" aria-busy={loading || undefined}>
        {kpiCards.map((card) => {
          const pressed = listFilter?.kind === card.kind;
          return (
            <KpiStatCard
              key={card.kind}
              icon={card.icon}
              iconBg={card.iconBg}
              iconColor={card.iconColor}
              value={noData ? "—" : card.value}
              label={card.label}
              hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${items.length}` : card.hint}
              pressed={pressed}
              border={pressed ? PRESSED_BORDER : undefined}
              tag={pressed ? PRESSED_TAG : undefined}
              onClick={() => applyFilter(pressed ? null : { kind: card.kind })}
            />
          );
        })}
      </div>

      {categoryCounts.size > 0 ? (
        <Card title="Profissionais por categoria da habilitação">
          <ProportionBars
            ariaLabel="Profissionais por categoria da habilitação"
            pressedKey={listFilter?.kind === "category" ? listFilter.key : null}
            onSelect={(key) => applyFilter(listFilter?.kind === "category" && listFilter.key === key ? null : { kind: "category", key })}
            items={[...categoryCounts]
              .sort((a, b) => a[0].localeCompare(b[0], "pt-BR"))
              .map(([key, count]) => ({ key, label: categoryLabel(key), value: count, displayValue: String(count), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={filterLabel} onClear={() => applyFilter(null)} />
      <FilterChip label={dense.search.trim() ? `Busca: ${dense.search.trim()}` : null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />

      <Card
        title="Profissionais cadastrados"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {truncated ? ` · nos primeiros ${items.length} de ${total}` : ""}
          </span>
        }
      >
        <div style={filterRowStyle}>
          <span style={filterGroupStyle}>
          <span style={filterLabelStyle}>Situação</span>
          <div className="pat-os-tabs" role="tablist" aria-label="Filtrar profissionais por situação">
            {ACTIVE_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={dense.status === tab.value}
                className={dense.status === tab.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                onClick={() => {
                  setExpandedId(null);
                  dense.setStatus(tab.value);
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
          </span>
          <span style={filterGroupStyle}>
          <span style={filterLabelStyle}>Rastreamento</span>
          <div className="pat-os-tabs" role="tablist" aria-label="Filtrar profissionais por consentimento de rastreamento">
            {CONSENT_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={hasConsent === tab.value}
                className={hasConsent === tab.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                onClick={() => {
                  setExpandedId(null);
                  setHasConsent(tab.value);
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
          </span>
        </div>

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && failed && items.length === 0 ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar os profissionais"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !failed && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={hasAnyFilter ? "Nenhum profissional neste filtro" : "Nenhum profissional cadastrado"}
            detail={hasAnyFilter ? "Tire o filtro ou ajuste a busca para ver outros profissionais." : "Cadastre o primeiro profissional para vincular um perfil a um usuário."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(profile) => profile.id}
              columns={columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(profile) => setExpandedId((current) => (current === profile.id ? null : profile.id))}
              expandedKey={expandedId}
              renderDetail={(profile) => <ProfileDetail profile={profile} today={todayAsDate} canUpdate={canUpdate} canOpenStatement={can("professional_statements:read") && can("screen:fleet.statementDetail")} onEdit={() => void openEdit(profile)} />}
            />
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
        <OperatorProfileFormModal
          key={editing?.id ?? "new"}
          profile={editing}
          context={context}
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

function ProfileDetail({
  profile,
  today,
  canUpdate,
  canOpenStatement,
  onEdit,
}: {
  readonly profile: OperatorProfileItem;
  readonly today: Date;
  readonly canUpdate: boolean;
  readonly canOpenStatement: boolean;
  readonly onEdit: () => void;
}) {
  const cnh = formatCnhStatus(profile.hasCnh, profile.cnhExpiresAt, today);
  const consent = formatConsentStatus(profile.trackingConsent, profile.trackingConsentAt);
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Profissional"><strong>{getOperatorProfileDisplayName(profile)}</strong></DetailProp>
          {profile.fullName ? null : (
            <DetailProp label="Usuário">
              <code style={monoStyle} title={profile.userId}>{formatUserIdShort(profile.userId)}</code>
            </DetailProp>
          )}
          <DetailProp label="Telefone">{profile.phone ?? "—"}</DetailProp>
          <DetailProp label="Situação"><Chip tone={getOperatorProfileStatusTone(profile.isActive)}>{getOperatorProfileStatusLabel(profile.isActive)}</Chip></DetailProp>
          <DetailProp label="Cadastrado em">{formatProfileDate(profile.createdAt)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Habilitação"><Chip tone={cnh.tone}>{cnh.label}</Chip></DetailProp>
          <DetailProp label="Categoria">{profile.hasCnh ? (profile.cnhCategory ?? "—") : "—"}</DetailProp>
          <DetailProp label="Validade">{profile.hasCnh ? formatProfileDate(profile.cnhExpiresAt) : "—"}</DetailProp>
          <DetailProp label="Rastreamento"><Chip tone={consent.tone}>{consent.label}</Chip></DetailProp>
          <DetailProp label="Observações"><span style={profile.notes ? undefined : mutedStyle}>{profile.notes ?? "—"}</span></DetailProp>
        </div>
      </div>
      {canUpdate || canOpenStatement ? (
        <div className="pat-ab-detail-actions">
          {canUpdate ? (
            <Button type="button" size="sm" variant="secondary" aria-label={`Editar profissional ${profile.fullName ?? profile.userId}`} onClick={onEdit}>
              <Pencil size={14} aria-hidden /> Editar
            </Button>
          ) : null}
          {canOpenStatement ? (
            <Link className="pat-btn" to={`/fleet/statement/${encodeURIComponent(profile.id)}`}>
              Ver extrato financeiro
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default ProfissionaisPage;
