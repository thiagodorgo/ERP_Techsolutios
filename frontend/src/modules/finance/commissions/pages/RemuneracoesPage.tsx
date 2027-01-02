import { ClipboardCheck, Coins, Plus, Receipt, Users } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { readAllPages } from "../../../../services/api/read-all-pages";
import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, sortItems, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Input, Select, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { listOperatorProfilesFromApi } from "../../../registry/operator-profiles/operator-profiles.service";
import type { OperatorProfileItem } from "../../../registry/operator-profiles/operator-profiles.types";
import { listTenantUsers } from "../../../registry/teams/teams.service";
import type { TenantUser } from "../../../registry/teams/teams.types";
import {
  formatBRL,
  formatCommissionCount,
  formatPeriodLabel,
} from "../commissions.adapter";
import type { CommissionSummaryItem, CommissionSummaryScope, ConferenceProfessional } from "../commissions.types";
import { CommissionDetailDrawer } from "../components/CommissionDetailDrawer";
import { PolicyFormModal } from "../components/PolicyFormModal";
import { ConferenciaRemuneracoesView } from "../components/ConferenciaRemuneracoesView";
import { RemuneracoesFilterModal, type ProfilesReading } from "../components/RemuneracoesFilterModal";
import { useCommissionsSummary } from "../useCommissionsSummary";

// F8 Remunerações — extrato de comissões por operador/período, com detalhamento por OS.
// Tela adaptativa por permissão (o backend é a autoridade final; a UI só molda):
//   commissions:read      → extrato de todos os operadores (tabela densa + filtro por operador)
//   commissions:read_own  → apenas o próprio extrato (card focado), sem a tabela de operadores.


// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
const CHART_LIMIT = 10;

// Filtro ligado por um cartão ou por uma barra: um de cada vez, com o mesmo chip. Só recorta o que já veio.
type ListFilter = { readonly kind: "value" | "count" } | { readonly kind: "payee"; readonly key: string };

function matches(item: CommissionSummaryItem, filter: ListFilter | null): boolean {
  if (!filter) return true;
  if (filter.kind === "payee") return item.payeeId === filter.key;
  return filter.kind === "value" ? item.total > 0 : item.count > 0;
}

type SelectedPayee = { readonly id?: string; readonly name: string };

// Filtro client-side da janela carregada: busca por nome resolvido do operador (ou id).
function makeSummaryFilter(resolveName: (id: string) => string | undefined) {
  return (rows: readonly CommissionSummaryItem[], base: { search: string }): CommissionSummaryItem[] => {
    const search = base.search.trim().toLowerCase();
    if (!search) return [...rows];
    return rows.filter((row) => {
      const name = resolveName(row.payeeId) ?? "";
      return `${name} ${row.payeeId}`.toLowerCase().includes(search);
    });
  };
}

export function RemuneracoesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const owner = [session?.user.id, activeContext?.tenantId, activeContext?.branchId].join(":");
  return <RemuneracoesPageContent key={owner} />;
}

function RemuneracoesPageContent() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();

  const canReadAll = can("commissions:read");
  const canReadOwn = can("commissions:read_own");
  const canSettle = can("commissions:settle");
  const canManagePolicy = can("commissions:manage_policy");
  const canReadProfiles = can("operator_profiles:read") || canSettle;
  const canReadUsers = can("users:read") || can("field_dispatch:create");
  const scope: CommissionSummaryScope | null = canReadAll ? "all" : canReadOwn ? "own" : null;

  const [searchParams, setSearchParams] = useSearchParams();
  const from = searchParams.get("from") ?? "";
  const to = searchParams.get("to") ?? "";
  const payeeId = searchParams.get("payee_id") ?? "";

  const [users, setUsers] = useState<TenantUser[]>([]);
  const [selected, setSelected] = useState<SelectedPayee | null>(null);
  // Ω4C PR-10 — conferência/liquidação: Profissionais para o filtro-modal-ao-entrar + estado da conferência.
  const [operatorProfiles, setOperatorProfiles] = useState<OperatorProfileItem[]>([]);
  // Lista não lida nunca vira "nenhum cadastrado": a janela diz que não carregou e deixa tentar de novo.
  const [profilesReading, setProfilesReading] = useState<ProfilesReading>("loading");
  const [profilesAttempt, setProfilesAttempt] = useState(0);
  const [conferenceProfile, setConferenceProfile] = useState<ConferenceProfessional | null>(null);
  // D-Ω4C-REM-MODAL — SÓ em Remunerações: o filtro abre AO ENTRAR (aberto no 1º render do escopo total).
  const [filterOpen, setFilterOpen] = useState(true);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [createdPolicy, setCreatedPolicy] = useState<string | null>(null);

  const { summary, loading, error, refused, stale, updatedAt, refresh } = useCommissionsSummary(scope, from, to, canReadAll ? payeeId : "");
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) && Boolean(scope) });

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

  // 401/403 numa recarga fecha tudo o que estava aberto: quem perdeu o acesso não volta para a janela de antes.
  useEffect(() => {
    if (!refused) return;
    setSelected(null);
    setConferenceProfile(null);
    setFilterOpen(false);
    setPolicyOpen(false);
    setCreatedPolicy(null);
  }, [refused]);

  // Carrega os usuários da organização uma vez para resolver nomes e popular o seletor.
  // D-007: em mock/erro retorna vazio (degrada para "Operador" sem fabricar identidades).
  useEffect(() => {
    if (!activeContext || scope !== "all" || !canReadUsers) return;
    let active = true;
    void listTenantUsers(context).then((loaded) => {
      if (active) setUsers(loaded);
    });
    return () => {
      active = false;
    };
  }, [activeContext, canReadUsers, context, scope]);

  // Ω4C PR-10 — Profissionais: só os ATIVOS entram no select do filtro-modal (§2.8: só nome, nunca CNH); os nomes
  // de todos identificam quem aparece no extrato, inclusive quem já foi desativado. O select
  // usa o `userId` do Profissional como payee_id da conferência (alinha filtro↔alvo do settle).
  useEffect(() => {
    if (!activeContext || scope !== "all") return;
    if (!canReadProfiles) {
      setProfilesReading("refused");
      return;
    }
    let active = true;
    setProfilesReading("loading");
    void readAllPages((page) => listOperatorProfilesFromApi(context, page)).then((loaded) => {
      if (!active) return;
      const failed = loaded.source === "fallback";
      if (!failed) setOperatorProfiles(loaded.items);
      setProfilesReading(failed ? "failed" : "ready");
    });
    return () => {
      active = false;
    };
  }, [activeContext, canReadProfiles, context, profilesAttempt, scope]);

  const activeProfiles = useMemo(() => operatorProfiles.filter((profile) => profile.isActive), [operatorProfiles]);
  const payees = useMemo(() => {
    const named = operatorProfiles.flatMap((profile) => {
      const name = profile.fullName?.trim();
      return profile.userId && name ? [[profile.userId, name] as const] : [];
    });
    const names = new Map<string, string>([...named, ...users.map((user) => [user.id, user.name] as const)]);
    return [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }, [operatorProfiles, users]);
  const nameById = useMemo(() => new Map(payees.map((payee) => [payee.id, payee.name])), [payees]);
  const resolveName = useCallback((id: string) => nameById.get(id), [nameById]);

  const setParam = useCallback(
    (key: "from" | "to" | "payee_id", value: string) => {
      const next = new URLSearchParams(searchParams);
      if (value) next.set(key, value);
      else next.delete(key);
      next.delete("page"); // troca de filtro volta para a primeira página
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // ── Sem permissão: estado obrigatório "acesso não permitido" ──────────────────────────
  if (!scope || refused) {
    return (
      <section className="page-stack">
        <PageHeader kicker="Financeiro" title="Remunerações" />
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não possui permissão para visualizar remunerações." />
      </section>
    );
  }

  const periodControls = (
    <div className="remuneracoes__periodo">
      <div style={{ minWidth: 150 }}>
        <Input label="De" type="date" value={from} onChange={(event) => setParam("from", event.target.value)} aria-label="Início do período" />
      </div>
      <div style={{ minWidth: 150 }}>
        <Input label="Até" type="date" value={to} onChange={(event) => setParam("to", event.target.value)} aria-label="Fim do período" />
      </div>
    </div>
  );

  // Sem nenhuma leitura boa deste filtro: erro com "tentar de novo", e nenhum número na tela.
  const unavailable = Boolean(error) && !stale && !loading;
  const staleBlock = stale ? <StaleDataBanner lastUpdatedAt={updatedAt} onRetry={() => void refresh()} /> : null;
  const errorPanel = unavailable ? (
    <StatePanel
      tone="error"
      embedded
      title="Não foi possível carregar as remunerações"
      detail={error}
      actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
    />
  ) : null;

  // ── Escopo próprio (operador): apenas o próprio extrato ───────────────────────────────
  if (scope === "own") {
    const ownItem = summary.items[0];
    const ownCount = summary.items.reduce((sum, item) => sum + item.count, 0);
    const ownName = session?.user.name ?? "Você";

    return (
      <section className="page-stack">
        <PageHeader kicker="Financeiro" title="Remunerações" subtitle="Seu extrato de comissões por período, com detalhamento por OS." actions={periodControls} />

        {staleBlock}

        <Card title="Seu extrato de comissões">
          {loading ? (
            <Skeleton lines={3} />
          ) : unavailable ? (
            errorPanel
          ) : (
            <div className="remuneracoes__resumo-proprio">
              <span className="remuneracoes__texto-secundario">{formatPeriodLabel(summary.from || from, summary.to || to)}</span>
              <div className="remuneracoes__totais-proprios">
                <div className="remuneracoes__total-proprio">
                  <span className="remuneracoes__contagem">Total no período</span>
                  <strong className="remuneracoes__valor">{formatBRL(summary.total)}</strong>
                </div>
                <div className="remuneracoes__total-proprio">
                  <span className="remuneracoes__contagem">Comissões</span>
                  <strong className="remuneracoes__valor">{formatCommissionCount(ownCount)}</strong>
                </div>
              </div>
              <div>
                <Button type="button" onClick={() => setSelected({ id: ownItem?.payeeId, name: ownName })}>
                  <Receipt size={16} aria-hidden /> Ver detalhamento por OS
                </Button>
              </div>
              {ownCount === 0 ? (
                <StatePanel
                  tone="empty"
                  embedded
                  title="Sem comissões no período"
                  detail="Nenhuma comissão foi calculada para você no período selecionado. Ajuste as datas para consultar outro intervalo."
                />
              ) : null}
            </div>
          )}
        </Card>

        {selected ? (
          <CommissionDetailDrawer
            key={[selected.id ?? "proprio", from, to].join(":")}
            scope="own"
            payeeId={selected.id}
            payeeName={selected.name}
            from={from}
            to={to}
            context={context}
            onClose={() => setSelected(null)}
          />
        ) : null}
      </section>
    );
  }

  // ── Escopo total (finance/tenant_admin) ───────────────────────────────────────────────
  // Filtro-modal-ao-entrar (D-Ω4C-REM-MODAL): ao confirmar Período + Profissional, entra na CONFERÊNCIA
  // (grid + liquidação em lote). Sem confirmação, fica o resumo por operador (coexistência D-013/read_own).
  const openConference = (selection: { from: string; to: string; professional: ConferenceProfessional }) => {
    // Uma gravação só: `setSearchParams` parte sempre do endereço lido no render, então a 2ª gravação seguida apagava a 1ª.
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of [["from", selection.from], ["to", selection.to]] as const) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    next.delete("page");
    setSearchParams(next, { replace: true });
    setConferenceProfile(selection.professional);
    setFilterOpen(false);
  };

  return (
    <>
      <RemuneracoesFilterModal
        open={filterOpen}
        operatorProfiles={activeProfiles}
        profilesReading={profilesReading}
        onRetryProfiles={() => setProfilesAttempt((current) => current + 1)}
        initialFrom={from}
        initialTo={to}
        initialProfileId={conferenceProfile?.profileId ?? ""}
        onClose={() => setFilterOpen(false)}
        onConfirm={openConference}
      />

      {conferenceProfile ? (
        <section className="page-stack">
          <PageHeader kicker="Financeiro" title="Remunerações" subtitle="Conferência e liquidação em lote das remunerações do profissional." actions={periodControls} />

          {/* Mudou o profissional ou o período, a conferência recomeça: lista, seleção e janela "Liquidar" são de um filtro só. */}
          <ConferenciaRemuneracoesView
            key={[conferenceProfile.userId, from, to].join(":")}
            professional={conferenceProfile}
            from={from}
            to={to}
            context={context}
            canSettle={canSettle}
            onReopenFilter={() => setFilterOpen(true)}
            onBackToSummary={() => setConferenceProfile(null)}
          />
        </section>
      ) : (
        <RemuneracoesAllView
          summary={summary}
          loading={loading}
          unavailable={unavailable}
          staleBlock={staleBlock}
          errorPanel={errorPanel}
          resolveName={resolveName}
          payees={payees}
          payeeId={payeeId}
          onSelectPayee={(value) => setParam("payee_id", value)}
          onOpenDetail={setSelected}
          periodControls={periodControls}
          onOpenConference={() => setFilterOpen(true)}
          onNewPolicy={canManagePolicy ? () => { setCreatedPolicy(null); setPolicyOpen(true); } : undefined}
        >
          {createdPolicy ? (
            <Alert title="Política criada" tone="info">
              A política "{createdPolicy}" foi salva como rascunho.
            </Alert>
          ) : null}
          {policyOpen ? (
            <PolicyFormModal
              context={context}
              onClose={() => setPolicyOpen(false)}
              onCreated={(name) => {
                setPolicyOpen(false);
                setCreatedPolicy(name);
              }}
            />
          ) : null}
          {selected ? (
            <CommissionDetailDrawer
              key={[selected.id ?? "proprio", from, to].join(":")}
              scope="all"
              payeeId={selected.id}
              payeeName={selected.name}
              from={from}
              to={to}
              context={context}
              onClose={() => setSelected(null)}
            />
          ) : null}
        </RemuneracoesAllView>
      )}
    </>
  );
}

function RemuneracoesAllView({
  summary,
  loading,
  unavailable,
  staleBlock,
  errorPanel,
  resolveName,
  payees,
  payeeId,
  onSelectPayee,
  onOpenDetail,
  periodControls,
  onOpenConference,
  onNewPolicy,
  children,
}: {
  readonly summary: { items: CommissionSummaryItem[]; total: number; from: string; to: string };
  readonly loading: boolean;
  readonly unavailable: boolean;
  readonly staleBlock: ReactNode;
  readonly errorPanel: ReactNode;
  readonly resolveName: (id: string) => string | undefined;
  readonly payees: readonly { readonly id: string; readonly name: string }[];
  readonly payeeId: string;
  readonly onSelectPayee: (value: string) => void;
  readonly onOpenDetail: (payee: SelectedPayee) => void;
  readonly periodControls: ReactNode;
  readonly onOpenConference: () => void;
  readonly onNewPolicy?: () => void;
  readonly children: ReactNode;
}) {
  const displayName = useCallback((id: string) => resolveName(id) ?? "Operador", [resolveName]);

  const columns: DenseColumn<CommissionSummaryItem>[] = useMemo(
    () => [
      {
        key: "operador",
        header: "Operador",
        sortable: true,
        sortValue: (item) => displayName(item.payeeId),
        render: (item) => displayName(item.payeeId),
      },
      {
        key: "comissoes",
        header: "Comissões",
        sortable: true,
        align: "right",
        tabular: true,
        sortValue: (item) => item.count,
        render: (item) => formatCommissionCount(item.count),
      },
      {
        key: "total",
        header: "Total",
        sortable: true,
        align: "right",
        tabular: true,
        sortValue: (item) => item.total,
        render: (item) => <strong>{formatBRL(item.total)}</strong>,
      },
    ],
    [displayName],
  );

  const [listFilter, setListFilter] = useState<ListFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const listItems = useMemo(() => summary.items.filter((item) => matches(item, listFilter)), [summary.items, listFilter]);

  const summaryFilter = useMemo(() => makeSummaryFilter(resolveName), [resolveName]);
  const dense = useDenseList<CommissionSummaryItem>({
    items: listItems,
    columns,
    filter: summaryFilter,
    defaultSort: { key: "total", dir: "desc" },
  });

  const paletteSource = (search: string) =>
    sortItems(summaryFilter(listItems, { search }), columns, dense.sort)
      .slice(0, dense.pageSize)
      .map((item) => ({
        id: item.payeeId,
        label: displayName(item.payeeId),
        open: () => {
          dense.setSearch(search);
          setExpandedId(item.payeeId);
        },
      }));
  usePaletteSource(unavailable ? null : paletteSource);

  // Totais renderizam mesmo vazio (a partir do extrato completo, não da página atual).
  const operatorCount = summary.items.length;
  const commissionCount = useMemo(() => summary.items.reduce((sum, item) => sum + item.count, 0), [summary.items]);

  const noData = unavailable || (loading && summary.items.length === 0);
  const ranked = [...summary.items].sort((a, b) => b.total - a.total);

  function applyFilter(next: ListFilter | null) {
    setListFilter(next);
    setExpandedId(null);
    dense.setPage(1);
  }

  const filterText = listFilter === null ? null : listFilter.kind === "payee" ? displayName(listFilter.key) : listFilter.kind === "value" ? "Com valor no total" : "Com comissões";
  const kpiCards = [
    { kind: "value", label: "Total geral", value: formatBRL(summary.total), hint: "soma do período", icon: Coins, iconBg: "var(--ps-ok-fundo)", iconColor: "var(--ps-ok)" },
    { kind: null, label: "Operadores", value: operatorCount.toLocaleString("pt-BR"), hint: "no período", icon: Users, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)" },
    { kind: "count", label: "Comissões", value: formatCommissionCount(commissionCount), hint: "calculadas no período", icon: Receipt, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)" },
  ] as const;

  return (
    <section className="page-stack">
      <PageHeader
        kicker="Financeiro"
        title="Remunerações"
        subtitle={`Comissões por operador e período, com detalhamento por OS. Período: ${formatPeriodLabel(summary.from, summary.to)}.`}
        actions={
          <>
            <button type="button" className="pat-btn" onClick={onOpenConference}>
              <ClipboardCheck size={15} aria-hidden /> Conferir remunerações
            </button>
            {onNewPolicy ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={onNewPolicy}>
                <Plus size={15} aria-hidden /> Nova política de comissão
              </button>
            ) : null}
          </>
        }
      />

      {periodControls}

      {staleBlock}

      <div className="pat-kpi-row pat-kpi-row--3" aria-busy={loading || undefined}>
        {kpiCards.map((card) => {
          const pressed = card.kind === null ? listFilter === null : listFilter?.kind === card.kind;
          const marked = pressed && card.kind !== null;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg={card.iconBg}
              iconColor={card.iconColor}
              value={noData ? "—" : card.value}
              label={card.label}
              hint={noData ? "sem dado agora" : card.hint}
              pressed={pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={() => applyFilter(card.kind === null || listFilter?.kind === card.kind ? null : { kind: card.kind })}
            />
          );
        })}
      </div>

      {ranked.length > 0 ? (
        <Card title={ranked.length > CHART_LIMIT ? `Total por operador · ${CHART_LIMIT} maiores` : "Total por operador"}>
          <ProportionBars
            ariaLabel="Total por operador"
            pressedKey={listFilter?.kind === "payee" ? listFilter.key : null}
            onSelect={(key) => applyFilter(listFilter?.kind === "payee" && listFilter.key === key ? null : { kind: "payee", key })}
            items={ranked.slice(0, CHART_LIMIT).map((item) => ({ key: item.payeeId, label: displayName(item.payeeId), value: item.total, displayValue: formatBRL(item.total), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={dense.search ? `Busca: ${dense.search}` : null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />
      <FilterChip label={filterText} onClear={() => applyFilter(null)} />

      <div className="remuneracoes__filtros">
        <div className="remuneracoes__filtro">
          <Select label="Operador" value={payeeId} onChange={(event) => onSelectPayee(event.target.value)}>
            <option value="">Todos os operadores</option>
            {payees.map((payee) => (
              <option key={payee.id} value={payee.id}>
                {payee.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <Card
        title="Extrato por operador"
        action={
          <span className="remuneracoes__contagem">
            {dense.total} operador(es)
          </span>
        }
      >
        {loading && summary.items.length === 0 ? <Skeleton lines={5} /> : null}

        {errorPanel}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title="Nenhuma comissão no período"
            detail={
              dense.hasActiveFilters || payeeId || listFilter
                ? "Ajuste a busca, o operador ou o período para encontrar comissões."
                : "Nenhuma comissão foi calculada no período selecionado. Ajuste as datas para consultar outro intervalo."
            }
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(item) => item.payeeId}
              columns={columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(item) => setExpandedId((current) => (current === item.payeeId ? null : item.payeeId))}
              expandedKey={expandedId}
              cellTitle={(item, key) => (key === "operador" ? displayName(item.payeeId) : undefined)}
              renderDetail={(item) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Operador">
                        <Link to="/users" aria-label={`Ver perfil de ${displayName(item.payeeId)} em Usuários`}>
                          {displayName(item.payeeId)}
                        </Link>
                      </DetailProp>
                      <DetailProp label="Período">{formatPeriodLabel(summary.from, summary.to)}</DetailProp>
                    </div>
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Comissões">{formatCommissionCount(item.count)}</DetailProp>
                      <DetailProp label="Total">{formatBRL(item.total)}</DetailProp>
                    </div>
                  </div>
                  <div className="pat-ab-detail-actions">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      aria-label={`Ver detalhamento por OS de ${displayName(item.payeeId)}`}
                      onClick={() => onOpenDetail({ id: item.payeeId, name: displayName(item.payeeId) })}
                    >
                      <Receipt size={14} aria-hidden /> Detalhar
                    </Button>
                  </div>
                </div>
              )}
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

      {children}
    </section>
  );
}

export default RemuneracoesPage;
