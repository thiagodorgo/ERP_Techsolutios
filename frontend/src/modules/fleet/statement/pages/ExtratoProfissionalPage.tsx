import { ArrowDownRight, ArrowUpRight, ListChecks, Plus, Trash2, Wallet } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";

import { CategoryDonut } from "../../../../components/charts/CategoryDonut";
import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, kpiRowClass, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Select, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { getOperatorProfileDisplayName } from "../../../registry/operator-profiles/operator-profiles.adapter";
import { useOperatorProfiles } from "../../../registry/operator-profiles/useOperatorProfiles";
import type { OperatorProfilesFilters } from "../../../registry/operator-profiles/operator-profiles.types";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";
import { StatementAdjustmentModal } from "../components/StatementAdjustmentModal";
import {
  describeBalance,
  formatBalance,
  formatBRL,
  formatCompetencia,
  formatInstallment,
  formatSignedAmount,
  formatStatementDate,
  getAmountTone,
  getBalanceTone,
  getDirectionLabel,
  getEntryTypeLabel,
  getEntryTypeTone,
  getStatusLabel,
  getStatusTone,
  interpretRemoveError,
} from "../statement.adapter";
import { removeStatementGroup } from "../statement.service";
import type { ProfessionalStatementEntry, StatementQuery } from "../statement.types";
import { useStatement } from "../useStatement";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";

// Janela carregada uma vez (limit); busca/ordenação/paginação são client-side sobre ela.
const STABLE_QUERY: StatementQuery = { limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_PROFILE_FILTERS: OperatorProfilesFilters = { search: "", isActive: "all", hasConsent: "all", limit: DENSE_LIST_FETCH_LIMIT };

const TONE_COLOR: Record<string, string> = {
  success: "var(--color-status-success)",
  danger: "var(--color-status-danger)",
  warning: "var(--color-status-warning)",
  default: "var(--text-primary)",
};

const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const filterFieldStyle: CSSProperties = { minWidth: 260 };
const amountCellStyle: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 4, fontVariantNumeric: "tabular-nums", fontWeight: 700 };
// Quatro cartões por linha enquanto o valor em dinheiro couber inteiro; no painel estreito, dois.
const chartRowStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-start" };
const chartStyle: CSSProperties = { flex: "1 1 300px", minWidth: 0 };
// Painel estreito: só a tabela rola para o lado, sem apagar a coluna de texto (mesmo padrão de Processos e Reboques).
const tableScrollStyle: CSSProperties = { overflowX: "auto", contain: "inline-size" };
const tableWidthStyle: CSSProperties = { minWidth: 900 };
const descriptionStyle: CSSProperties = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" };

// Filtro ligado por um cartão, por uma fatia ou por uma barra: um de cada vez, com o mesmo chip.
type ListFilter =
  | { readonly kind: "balance" | "credit" | "debit" }
  | { readonly kind: "status"; readonly key: string }
  | { readonly kind: "type"; readonly key: string };

// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

const STATUS_PILL: Record<string, { bg: string; fg: string }> = {
  settled: { bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" },
  cancelled: { bg: "var(--ps-superficie-2)", fg: "var(--ps-texto-mudo)" },
  pending: { bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)" },
};

const STATUS_FILTER_LABEL: Record<string, string> = { pending: "Pendentes", settled: "Liquidados", cancelled: "Cancelados" };

// Lançamento cancelado não entra no saldo nem nos totais do servidor: os cartões de dinheiro filtram o mesmo conjunto.
function matchesFilter(entry: ProfessionalStatementEntry, filter: ListFilter | null): boolean {
  if (!filter) return true;
  if (filter.kind === "status") return entry.status === filter.key;
  if (filter.kind === "type") return entry.entryType === filter.key;
  if (entry.status === "cancelled") return false;
  return filter.kind === "balance" || entry.direction === filter.kind;
}

function filterText(filter: ListFilter): string {
  if (filter.kind === "status") return STATUS_FILTER_LABEL[filter.key] ?? getStatusLabel(filter.key);
  if (filter.kind === "type") return `Tipo ${getEntryTypeLabel(filter.key)}`;
  if (filter.kind === "balance") return "Contam no saldo";
  return filter.kind === "credit" ? "Créditos" : "Débitos";
}

// Ω4C PR-03 — Extrato do Profissional (razão financeiro por profissional). Lista densa ligada ao endpoint
// real /api/v1/professional-statements. Comportamento AutEM (linha = parcela, saldo corrente, badge
// liquidado/pendente) no design system do ERP. §2.8/LGPD: NUNCA CNH/dado sensível — só nome/id do profissional.
export function ExtratoProfissionalPage() {
  const compactKpis = useNarrowScreen();
  const { operatorProfileId: paramId } = useParams();
  const navigate = useNavigate();
  // Trocar o profissional recomeça a tela; quem veio do seletor (setas do teclado) continua com o foco nele.
  const veioDoSeletor = (useLocation().state as { readonly seletor?: boolean } | null)?.seletor === true;
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();

  const selectedId = paramId ?? "";

  const { items: profiles } = useOperatorProfiles(STABLE_PROFILE_FILTERS);
  const { ledger, items, summary, pagination, forbidden, unavailable, staleSince, loading, error, refresh, discardPrevious } = useStatement(
    selectedId || null,
    STABLE_QUERY,
  );
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) && Boolean(selectedId) });

  const [modalOpen, setModalOpen] = useState(false);
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [listFilter, setListFilter] = useState<ListFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const refused = forbidden || !can("professional_statements:read");
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const noData = unavailable || (loading && items.length === 0);
  const truncated = pagination.total > items.length;

  // O servidor recusou a leitura: nada do que estava na tela fica, nem reabre sozinho se o acesso voltar.
  useEffect(() => {
    if (!refused) return;
    setModalOpen(false);
    setExpandedId(null);
    setActionError(null);
    setActionNotice(null);
  }, [refused]);

  // Fora do alcance de quem consulta, o servidor recusa lançar e retirar: a tela avisa antes e não oferece.
  const manageable = ledger.manageable;
  const canCreate = can("professional_statements:create") && manageable;
  const canUpdate = can("professional_statements:update") && manageable;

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

  // Rótulo do profissional selecionado: o nome retornado no razão (label allowlistado do backend), caindo
  // para a lista de Profissionais quando o deep-link ainda não carregou o razão. §2.8: só o nome, nunca CNH.
  const selectedProfileName = useMemo(() => {
    if (!selectedId) return null;
    if (ledger.professionalName) return ledger.professionalName;
    const fromList = profiles.find((profile) => profile.id === selectedId);
    return fromList ? getOperatorProfileDisplayName(fromList) : null;
  }, [selectedId, profiles, ledger.professionalName]);

  const professionalOptions = useMemo(() => {
    const options = profiles.map((profile) => ({ id: profile.id, label: getOperatorProfileDisplayName(profile) }));
    // Deep-link para um profissional fora da janela carregada: mantém a opção selecionada visível.
    if (selectedId && !options.some((option) => option.id === selectedId)) {
      options.unshift({ id: selectedId, label: selectedProfileName ?? "Profissional selecionado" });
    }
    return options;
  }, [profiles, selectedId, selectedProfileName]);

  const changeProfessional = useCallback(
    (id: string) => {
      setActionError(null);
      setActionNotice(null);
      navigate(id ? `/fleet/statement/${id}` : "/fleet/statement", { state: { seletor: true } });
    },
    [navigate],
  );

  const openCreate = useCallback(() => {
    setActionError(null);
    setActionNotice(null);
    setModalOpen(true);
  }, []);

  const removeGroup = useCallback(
    async (entry: ProfessionalStatementEntry) => {
      setBusyGroupId(entry.groupId);
      setActionError(null);
      setActionNotice(null);
      try {
        await removeStatementGroup(context, entry.groupId);
        setActionNotice("Lançamento retirado do extrato.");
        setExpandedId(null);
        discardPrevious();
        await refresh();
      } catch (removeError) {
        // RN-EXT-01 — 409 statement_entry_locked → mensagem do AutEM (trava de integridade).
        setActionError(interpretRemoveError(removeError));
        // Falhou, mas pode ter saído (ou outra pessoa já o retirou): o extrato relido mostra o que vale.
        await refresh();
      } finally {
        setBusyGroupId(null);
      }
    },
    [context, refresh, discardPrevious],
  );

  const columns: DenseColumn<ProfessionalStatementEntry>[] = [
    {
      key: "dueDate",
      width: 100,
      header: "Data",
      sortable: true,
      tabular: true,
      sortValue: (entry) => entry.dueDate,
      render: (entry) => formatStatementDate(entry.dueDate),
    },
    {
      key: "entryType",
      width: 122,
      header: "Tipo",
      sortable: true,
      sortValue: (entry) => getEntryTypeLabel(entry.entryType),
      render: (entry) => <Chip tone={getEntryTypeTone(entry.entryType)}>{getEntryTypeLabel(entry.entryType)}</Chip>,
    },
    {
      key: "description",
      header: "Descrição",
      sortable: true,
      sortValue: (entry) => entry.description ?? "",
      render: (entry) => entry.description ?? "—",
    },
    {
      key: "installment",
      width: 82,
      header: "Parcela",
      align: "right",
      tabular: true,
      sortable: true,
      sortValue: (entry) => entry.installmentNumber,
      render: (entry) => formatInstallment(entry.installmentNumber, entry.installmentTotal),
    },
    {
      key: "amount",
      width: 130,
      header: "Valor",
      align: "right",
      tabular: true,
      sortable: true,
      // Ordena pelo valor COM SINAL (crédito soma, débito subtrai) — coerente com a coluna.
      sortValue: (entry) => (entry.direction === "credit" ? entry.amount : -entry.amount),
      render: (entry) => <EntryAmount entry={entry} />,
    },
    {
      key: "runningBalance",
      width: 130,
      header: "Saldo",
      align: "right",
      tabular: true,
      sortable: true,
      sortValue: (entry) => entry.runningBalance,
      render: (entry) => <EntryBalance entry={entry} />,
    },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      width: 112,
      sortValue: (entry) => getStatusLabel(entry.status),
      render: (entry) => {
        const pill = STATUS_PILL[entry.status] ?? STATUS_PILL.pending;
        return <StatusPill sm label={getStatusLabel(entry.status)} {...pill} dot={pill.fg} />;
      },
    },
  ];

  const baseItems = useMemo(() => items.filter((entry) => matchesFilter(entry, listFilter)), [items, listFilter]);

  const denseFilter = useCallback((rows: readonly ProfessionalStatementEntry[], base: { search: string }) => {
    const search = base.search.trim().toLowerCase();
    if (!search) return [...rows];
    return rows.filter((entry) =>
      [getEntryTypeLabel(entry.entryType), entry.description, getStatusLabel(entry.status), formatInstallment(entry.installmentNumber, entry.installmentTotal)]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(search)),
    );
  }, []);

  // Saldo corrente é lido em ordem asc por vencimento (a progressão do runningBalance server-side).
  const narrow = useNarrowScreen();
  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 800px)");
  const dense = useDenseList<ProfessionalStatementEntry>({ items: baseItems, columns, filter: denseFilter, defaultSort: { key: "dueDate", dir: "asc" } });

  function applyFilter(next: ListFilter | null) {
    setListFilter(next);
    setExpandedId(null);
    dense.setPage(1);
  }

  function toggleKind(kind: "balance" | "credit" | "debit") {
    applyFilter(listFilter?.kind === kind ? null : { kind });
  }

  function toggleKey(kind: "status" | "type", key: string) {
    applyFilter(listFilter?.kind === kind && listFilter.key === key ? null : { kind, key });
  }

  const byType = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of items) counts.set(entry.entryType, (counts.get(entry.entryType) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [items]);
  const countByStatus = (status: string) => items.filter((entry) => entry.status === status).length;

  // Saldo, totais e quantidade são os do servidor, sobre o extrato inteiro; o clique filtra os lançamentos carregados.
  const kpiCards = [
    {
      label: "Saldo corrente",
      hint: describeBalance(summary.currentBalance),
      value: formatBalance(summary.currentBalance),
      color: TONE_COLOR[getBalanceTone(summary.currentBalance)],
      icon: Wallet,
      iconBg: "var(--surface-panel-muted)",
      iconColor: "var(--color-status-info)",
      pressed: listFilter?.kind === "balance",
      onClick: () => toggleKind("balance"),
    },
    {
      label: "Total de créditos",
      hint: "Proventos ao profissional",
      value: formatBRL(summary.totalCredits),
      color: TONE_COLOR.success,
      icon: ArrowUpRight,
      iconBg: "var(--ps-ok-fundo)",
      iconColor: "var(--ps-ok)",
      pressed: listFilter?.kind === "credit",
      onClick: () => toggleKind("credit"),
    },
    {
      label: "Total de débitos",
      hint: "Descontos do profissional",
      value: formatBRL(summary.totalDebits),
      color: TONE_COLOR.danger,
      icon: ArrowDownRight,
      iconBg: "var(--ps-perigo-fundo)",
      iconColor: "var(--ps-perigo)",
      pressed: listFilter?.kind === "debit",
      onClick: () => toggleKind("debit"),
    },
    {
      label: "Lançamentos",
      hint: "Parcelas no extrato",
      value: summary.count.toLocaleString("pt-BR"),
      color: undefined,
      icon: ListChecks,
      iconBg: "var(--surface-panel-muted)",
      iconColor: "var(--text-secondary)",
      pressed: !listFilter,
      onClick: () => applyFilter(null),
    },
  ];

  const narrowed = Boolean(listFilter) || dense.hasActiveFilters;
  const windowNote = truncated ? `nos primeiros ${items.length} de ${pagination.total}` : null;

  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="Frota"
        title="Extrato do Profissional"
        subtitle="Razão financeiro por profissional — lançamentos datados, parcelas e saldo corrente da folha."
        actions={
          <>
            <div style={filterFieldStyle}>
              <Select
                label="Profissional"
                value={selectedId}
                autoFocus={veioDoSeletor}
                aria-label="Selecionar profissional"
                onChange={(event) => changeProfessional(event.target.value)}
              >
                <option value="">Selecione um profissional…</option>
                {professionalOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </div>
            {canCreate && !refused ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate} disabled={!selectedId}>
                <Plus size={15} aria-hidden /> Novo ajuste
              </button>
            ) : null}
          </>
        }
      />

      {selectedId && !refused && staleSince ? <StaleDataBanner lastUpdatedAt={staleSince} onRetry={() => void refresh()} /> : null}

      {selectedId && !refused && !manageable ? (
        <Alert title="Somente consulta" tone="warning">
          Você pode ver este extrato, mas não pode lançar nem retirar: essa pessoa está fora do seu alcance.
        </Alert>
      ) : null}

      {actionNotice ? (
        <Alert title="Ação concluída" tone="info">
          {actionNotice}
        </Alert>
      ) : null}

      {actionError ? (
        <Alert title="Ação não concluída" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      {refused ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu usuário não tem permissão para ver o extrato deste profissional." />
      ) : !selectedId ? (
        <StatePanel
          tone="empty"
          title="Selecione um profissional"
          detail="Escolha um profissional acima para ver o extrato financeiro, com lançamentos, parcelas e saldo corrente."
        />
      ) : (
        <>
          <div className={kpiRowClass(compactKpis ? 2 : 4)} aria-busy={loading || undefined}>
            {kpiCards.map((card, index) => {
              // "Lançamentos" ligado é a tela sem filtro: publica o estado, sem o selo.
              const marked = card.pressed && index < kpiCards.length - 1;
              return (
                <KpiStatCard
                  key={card.label}
                  icon={card.icon}
                  iconBg={card.iconBg}
                  iconColor={card.iconColor}
                  value={noData ? "—" : card.color ? <span style={{ color: card.color }}>{card.value}</span> : card.value}
                  label={card.label}
                  hint={noData ? "sem dado agora" : card.hint}
                  pressed={card.pressed}
                  border={marked ? PRESSED_BORDER : undefined}
                  tag={marked ? PRESSED_TAG : undefined}
                  onClick={card.onClick}
                />
              );
            })}
          </div>

          {items.length > 0 ? (
            <div style={chartRowStyle}>
              <div style={chartStyle}>
                <Card title="Lançamentos por situação" action={windowNote ? <span style={countStyle}>{windowNote}</span> : undefined}>
                  <CategoryDonut
                    ariaLabel="Lançamentos por situação"
                    centerValue={items.length}
                    centerLabel="parcelas"
                    pressedKey={listFilter?.kind === "status" ? listFilter.key : null}
                    onSelect={(key) => toggleKey("status", key)}
                    segments={[
                      { key: "pending", label: STATUS_FILTER_LABEL.pending, count: countByStatus("pending"), color: "var(--color-status-warning)" },
                      { key: "settled", label: STATUS_FILTER_LABEL.settled, count: countByStatus("settled"), color: "var(--color-status-success)" },
                      { key: "cancelled", label: STATUS_FILTER_LABEL.cancelled, count: countByStatus("cancelled"), color: "var(--text-muted)" },
                    ]}
                  />
                </Card>
              </div>
              <div style={chartStyle}>
                <Card title="Lançamentos por tipo" action={windowNote ? <span style={countStyle}>{windowNote}</span> : undefined}>
                  <ProportionBars
                    ariaLabel="Lançamentos por tipo"
                    pressedKey={listFilter?.kind === "type" ? listFilter.key : null}
                    onSelect={(key) => toggleKey("type", key)}
                    items={byType.map(([key, count]) => ({
                      key,
                      label: getEntryTypeLabel(key),
                      value: count,
                      displayValue: count.toLocaleString("pt-BR"),
                      color: "var(--color-status-info)",
                    }))}
                  />
                </Card>
              </div>
            </div>
          ) : null}

          <FilterChip label={listFilter ? filterText(listFilter) : null} onClear={() => applyFilter(null)} />

          <Card
            title="Lançamentos do extrato"
            action={
              <span style={countStyle}>
                {dense.total} lançamento(s)
                {windowNote ? ` · ${windowNote}` : ""}
              </span>
            }
          >
            {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

            {!loading && unavailable ? (
              <StatePanel
                tone="error"
                embedded
                title="Não foi possível carregar o extrato"
                detail={error ?? "Verifique a conexão e tente de novo."}
                actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
              />
            ) : null}

            {!loading && !unavailable && dense.total === 0 ? (
              <StatePanel
                tone="empty"
                embedded
                title={narrowed ? "Nenhum lançamento neste filtro" : "Sem lançamentos"}
                detail={narrowed ? "Tire o filtro ou ajuste a busca para ver outros lançamentos." : "Este profissional ainda não possui lançamentos no extrato."}
              />
            ) : null}

            {dense.total > 0 ? (
              <>
                <div style={tableScrollStyle}>
                  <div style={narrow ? undefined : tableWidthStyle}>
                    <DenseTable
                      rows={dense.visibleItems}
                      keyForRow={(entry) => entry.id}
                      columns={columns.filter((column) => !(narrow && (column.key === "entryType" || column.key === "installment")) && !(tight && (column.key === "status" || column.key === "runningBalance")))}
                      sort={dense.sort}
                      onSort={dense.toggleSort}
                      cellTitle={(entry, key) => (key === "description" ? (entry.description ?? undefined) : undefined)}
                      onRowClick={(entry) => setExpandedId((current) => (current === entry.id ? null : entry.id))}
                      expandedKey={expandedId}
                      renderDetail={(entry) => (
                        <EntryDetail entry={entry} canUpdate={canUpdate} busy={busyGroupId === entry.groupId} onRemove={() => void removeGroup(entry)} />
                      )}
                    />
                  </div>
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
        </>
      )}

      {modalOpen && selectedId && !refused ? (
        <StatementAdjustmentModal
          key={selectedId}
          operatorProfileId={selectedId}
          professionalName={selectedProfileName}
          context={context}
          onClose={() => setModalOpen(false)}
          onSaved={() => {
            setModalOpen(false);
            setActionNotice("Ajuste registrado no extrato.");
            discardPrevious();
            void refresh();
          }}
          onReload={() => void refresh(true)}
        />
      ) : null}
    </section>
  );
}

function EntryAmount({ entry }: { readonly entry: ProfessionalStatementEntry }) {
  return (
    <span style={{ ...amountCellStyle, color: TONE_COLOR[getAmountTone(entry.direction)] }}>
      {entry.direction === "credit" ? <ArrowUpRight size={14} aria-hidden /> : <ArrowDownRight size={14} aria-hidden />}
      {formatSignedAmount(entry.amount, entry.direction)}
    </span>
  );
}

function EntryBalance({ entry }: { readonly entry: ProfessionalStatementEntry }) {
  return (
    <strong style={{ color: TONE_COLOR[getBalanceTone(entry.runningBalance)], fontVariantNumeric: "tabular-nums" }}>{formatBalance(entry.runningBalance)}</strong>
  );
}

function EntryDetail({
  entry,
  canUpdate,
  busy,
  onRemove,
}: {
  readonly entry: ProfessionalStatementEntry;
  readonly canUpdate: boolean;
  readonly busy: boolean;
  readonly onRemove: () => void;
}) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Tipo"><Chip tone={getEntryTypeTone(entry.entryType)}>{getEntryTypeLabel(entry.entryType)}</Chip></DetailProp>
          <DetailProp label="Direção">{getDirectionLabel(entry.direction)}</DetailProp>
          <DetailProp label="Valor"><EntryAmount entry={entry} /></DetailProp>
          <DetailProp label="Saldo após o lançamento"><EntryBalance entry={entry} /></DetailProp>
          <DetailProp label="Parcela">{formatInstallment(entry.installmentNumber, entry.installmentTotal)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Situação"><Chip tone={getStatusTone(entry.status)}>{getStatusLabel(entry.status)}</Chip></DetailProp>
          <DetailProp label="Data">{formatStatementDate(entry.dueDate)}</DetailProp>
          <DetailProp label="Competência">{formatCompetencia(entry.competencia)}</DetailProp>
          <DetailProp label="Liquidado em">{formatStatementDate(entry.settledAt)}</DetailProp>
          <DetailProp label="Lançado em">{formatStatementDate(entry.createdAt)}</DetailProp>
        </div>
      </div>
      <DetailProp label="Descrição">
        <span style={descriptionStyle}>{entry.description ?? "—"}</span>
      </DetailProp>
      {/* Retirar corre sob :update. A trava da parcela liquidada (RN-EXT-01) é do servidor. */}
      {canUpdate ? (
        <div className="pat-ab-detail-actions">
          <Button
            type="button"
            size="sm"
            variant="danger"
            disabled={busy}
            aria-label={`Retirar do extrato o lançamento ${getEntryTypeLabel(entry.entryType)} · ${formatStatementDate(entry.dueDate)}`}
            onClick={onRemove}
          >
            <Trash2 size={14} aria-hidden /> Retirar
          </Button>
          {entry.installmentTotal > 1 ? <span style={mutedStyle}>Retira o lançamento inteiro, com as {entry.installmentTotal} parcelas.</span> : null}
        </div>
      ) : null}
    </div>
  );
}

export default ExtratoProfissionalPage;
