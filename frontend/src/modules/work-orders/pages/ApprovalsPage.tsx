import { ClipboardCheck, Clock, TriangleAlert } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Card, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { useNarrowScreen } from "../../registry/price-tables/useNarrowScreen";
import { entityTypeLabel } from "../approval.types";
import type { ApprovalApiContext, OperationalApproval, OperationalApprovalStatus } from "../approval.types";
import { useApprovalsQueue, type ApprovalsQueueSource } from "../useApprovalsQueue";
import { ApprovalDecisionPanel, useApprovalDecision, type ApprovalDecision } from "./ApprovalDecisionPanel";

// "Fila de Aprovações" (sc_approvals) — Onda 1. Consome a fonte REAL (GET /api/v1/approvals/pending via
// useApprovalsQueue). D-007: SÓ os campos reais do DTO (id, tipo, status, pendência, solicitante-UUID,
// requested_at) — ZERO valor em R$, código "APR-00xx", nome do solicitante, urgência, "acima da alçada",
// centro de custo, itens do pedido ou abas de histórico (não há endpoint de histórico — só pendentes).
// B-PADRAO-ONDAS-WEB 3C — cartões e gráficos que filtram, linha que abre o detalhe com as ações, os cinco estados.

const SUBTITLE = "aprovações operacionais aguardando decisão";
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
const chartRowStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-start" };
const chartStyle: CSSProperties = { flex: "1 1 320px", minWidth: 0 };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };

export const APPROVAL_STATUS_PILL: Record<OperationalApprovalStatus, { label: string; bg: string; fg: string }> = {
  pending_approval: { label: "Aguardando decisão", bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)" },
  approved: { label: "Aprovada", bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" },
  rejected: { label: "Reprovada", bg: "var(--ps-perigo-fundo)", fg: "var(--ps-perigo)" },
};

// Escala de duração PT-BR (minutos → horas → dias). Local ao módulo para não acoplar a fila ao pacote de
// mapa; mesma intenção do "Último visto há X".
function formatAgeDuration(ms: number): string {
  const totalMinutes = Math.floor(ms / 60_000);
  if (totalMinutes < 1) return "menos de 1 min";
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 24) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} dia${days > 1 ? "s" : ""}`;
}

export type PendingAgeTone = "normal" | "warn" | "alert";

// "Pendente há X" — tempo decorrido REAL desde requested_at (honesto; NÃO é um prazo/SLA, como o SLA-proxy
// do mapa). A cor é heurística documentada de destaque, não um deadline: âmbar após 24 h, vermelho após
// 72 h aguardando decisão. D-007: nada de threshold/alçada fabricados.
export function formatPendingAge(requestedAt: string, now: Date = new Date()): { label: string; tone: PendingAgeTone } {
  const requestedTime = Date.parse(requestedAt);
  if (Number.isNaN(requestedTime)) return { label: "Pendente", tone: "normal" };
  const diffMs = Math.max(0, now.getTime() - requestedTime);
  const hours = diffMs / 3_600_000;
  const tone: PendingAgeTone = hours >= 72 ? "alert" : hours >= 24 ? "warn" : "normal";
  return { label: `Pendente há ${formatAgeDuration(diffMs)}`, tone };
}

export const AGE_COLOR: Record<PendingAgeTone, { bg: string; fg: string }> = {
  normal: { bg: "var(--surface-panel-muted)", fg: "var(--text-secondary)" },
  warn: { bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)" },
  alert: { bg: "var(--ps-perigo-fundo)", fg: "var(--ps-perigo)" },
};

// As faixas de espera são as mesmas da cor da idade: cada aprovação cai em uma só.
const AGE_BANDS: readonly { key: PendingAgeTone; label: string; color: string }[] = [
  { key: "normal", label: "Menos de 24 horas", color: "var(--color-status-info)" },
  { key: "warn", label: "De 24 a 72 horas", color: "var(--color-status-warning)" },
  { key: "alert", label: "72 horas ou mais", color: "var(--color-status-danger)" },
];

export function formatApprovalDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => n.toString().padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Um filtro por vez, vindo de um cartão ou de uma barra; só recorta o que já veio.
type QueueFilter = { readonly kind: "day" | "threeDays" } | { readonly kind: "type"; readonly key: string } | { readonly kind: "band"; readonly key: PendingAgeTone };

function matchesFilter(approval: OperationalApproval, filter: QueueFilter | null, now?: Date): boolean {
  if (!filter) return true;
  if (filter.kind === "type") return approval.entityType === filter.key;
  const { tone } = formatPendingAge(approval.requestedAt, now);
  if (filter.kind === "band") return tone === filter.key;
  return filter.kind === "day" ? tone !== "normal" : tone === "alert";
}

function filterText(filter: QueueFilter): string {
  if (filter.kind === "type") return entityTypeLabel(filter.key);
  if (filter.kind === "band") return AGE_BANDS.find((band) => band.key === filter.key)?.label ?? "";
  return filter.kind === "day" ? "Há 24 horas ou mais" : "Há 72 horas ou mais";
}

export function ApprovalQueueDetail({
  approval,
  canDecide,
  decision,
  now,
}: {
  approval: OperationalApproval;
  canDecide: boolean;
  decision: ApprovalDecision;
  now?: Date;
}) {
  const status = APPROVAL_STATUS_PILL[approval.status];
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Pendência">{approval.pendingReason}</DetailProp>
          <DetailProp label="Tipo">{entityTypeLabel(approval.entityType)}</DetailProp>
          {approval.recordNumber ? <DetailProp label="Número do registro">{approval.recordNumber}</DetailProp> : null}
          <DetailProp label="Situação">
            <StatusPill sm label={status.label} bg={status.bg} fg={status.fg} />
          </DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          {approval.requestedByName ? <DetailProp label="Solicitado por">{approval.requestedByName}</DetailProp> : null}
          {approval.decidedByName ? <DetailProp label="Decidido por">{approval.decidedByName}</DetailProp> : null}
          <DetailProp label="Solicitado em">{formatApprovalDate(approval.requestedAt)}</DetailProp>
          <DetailProp label="Espera">{formatPendingAge(approval.requestedAt, now).label}</DetailProp>
        </div>
      </div>
      <ApprovalDecisionPanel approval={approval} canDecide={canDecide} decision={decision}>
        <Link className="pat-btn" to={`/approvals/${approval.id}`}>
          Detalhar
        </Link>
        {approval.workOrderId ? (
          <Link className="pat-btn" to={`/work-orders/${approval.workOrderId}`}>
            Abrir ordem de serviço
          </Link>
        ) : null}
      </ApprovalDecisionPanel>
    </div>
  );
}

export function ApprovalsQueueContent({
  items: received,
  loading,
  forbidden,
  source,
  canDecide,
  context,
  onChanged,
  onRetry,
  lastUpdatedAt = null,
  now,
}: {
  items: readonly OperationalApproval[];
  loading: boolean;
  forbidden: boolean;
  source: ApprovalsQueueSource;
  canDecide: boolean;
  context: ApprovalApiContext;
  onChanged: () => void;
  onRetry?: () => void;
  lastUpdatedAt?: string | null;
  now?: Date;
}) {
  const [filter, setFilter] = useState<QueueFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // A aprovação decidida sai da fila na hora: se a recarga falhar, ela não volta a oferecer a decisão.
  const [decidedIds, setDecidedIds] = useState<ReadonlySet<string>>(new Set());
  const decision = useApprovalDecision(
    context,
    useCallback(
      (updated: OperationalApproval) => {
        setDecidedIds((current) => new Set(current).add(updated.id));
        setExpandedId(null);
        onChanged();
      },
      [onChanged],
    ),
  );

  const items = useMemo(() => received.filter((approval) => !decidedIds.has(approval.id)), [received, decidedIds]);
  const failed = source === "fallback";
  const loadError = failed && received.length === 0 && lastUpdatedAt === null;
  const noData = loadError || (loading && received.length === 0);

  const compact = useNarrowScreen("(max-width: 1024px)");
  const columns: DenseColumn<OperationalApproval>[] = [
    { key: "type", header: "Tipo", width: "17%", sortable: true, sortValue: (approval) => entityTypeLabel(approval.entityType), render: (approval) => entityTypeLabel(approval.entityType) },
    { key: "reason", header: "Pendência", width: "42%", sortable: true, sortValue: (approval) => approval.pendingReason, render: (approval) => <strong>{approval.pendingReason}</strong> },
    {
      key: "age",
      header: "Espera",
      width: "22%",
      sortable: true,
      // Ordem crescente de espera = da solicitação mais nova para a mais antiga.
      sortValue: (approval) => -(Date.parse(approval.requestedAt) || 0),
      render: (approval) => {
        const age = formatPendingAge(approval.requestedAt, now);
        return <StatusPill sm label={age.label} bg={AGE_COLOR[age.tone].bg} fg={AGE_COLOR[age.tone].fg} />;
      },
    },
    { key: "requestedAt", header: "Solicitado em", sortable: true, tabular: true, sortValue: (approval) => Date.parse(approval.requestedAt) || null, render: (approval) => formatApprovalDate(approval.requestedAt) },
  ];
  const visibleColumns = compact
    ? columns.filter(({ key }) => key === "reason" || key === "age").map((column) => ({
        ...column,
        width: column.key === "reason" ? "70%" : undefined,
      }))
    : columns;
  const dense = useDenseList<OperationalApproval>({
    items,
    columns,
    filter: useCallback((rows: readonly OperationalApproval[]) => rows.filter((approval) => matchesFilter(approval, filter, now)), [filter, now]),
  });

  function applyFilter(next: QueueFilter | null) {
    setFilter(next);
    setExpandedId(null);
    dense.setPage(1);
  }

  const header = (count: number | null) => (
    <PageHeader
      kicker="Operação"
      title="Fila de Aprovações"
      subtitle={count === null ? SUBTITLE : `${count} ${count === 1 ? "aprovação aguardando decisão" : "aprovações aguardando decisão"}`}
    />
  );

  // §7 — acesso não permitido: o servidor recusou (401/403). Não é erro de sistema e nada do que já veio fica na tela.
  if (forbidden) {
    return (
      <section className="page-stack work-orders-page">
        {header(null)}
        <StatePanel
          tone="forbidden"
          title="Acesso não permitido"
          detail="Seu perfil não tem permissão para consultar a fila de aprovações desta organização. Fale com um administrador se precisar deste acesso."
        />
      </section>
    );
  }

  const countOf = (candidate: QueueFilter | null) => items.filter((approval) => matchesFilter(approval, candidate, now)).length;
  const cards = [
    { filter: null, label: "Aguardando decisão", hint: "toda a fila", icon: ClipboardCheck, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)" },
    { filter: { kind: "day" }, label: "Há 24 horas ou mais", hint: "esperando decisão", icon: Clock, iconBg: "var(--ps-aviso-fundo)", iconColor: "var(--ps-aviso)" },
    { filter: { kind: "threeDays" }, label: "Há 72 horas ou mais", hint: "esperando decisão", icon: TriangleAlert, iconBg: "var(--ps-perigo-fundo)", iconColor: "var(--ps-perigo)" },
  ] as const;
  const types = [...new Set(items.map((approval) => approval.entityType))]
    .map((key) => ({ key, total: countOf({ kind: "type", key }) }))
    .sort((a, b) => b.total - a.total);

  return (
    <section className="page-stack work-orders-page">
      {header(noData ? null : items.length)}

      {failed && !loadError ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => onRetry?.()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--3" aria-busy={loading || undefined}>
        {cards.map((card) => {
          const pressed = card.filter === null ? filter === null : filter?.kind === card.filter.kind;
          const marked = pressed && card.filter !== null;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg={card.iconBg}
              iconColor={card.iconColor}
              value={noData ? "—" : countOf(card.filter).toLocaleString("pt-BR")}
              label={card.label}
              hint={noData ? "sem dado agora" : card.hint}
              pressed={pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={() => applyFilter(pressed ? null : card.filter)}
            />
          );
        })}
      </div>

      {items.length > 0 ? (
        <div style={chartRowStyle}>
          <div style={chartStyle}>
            <Card title="Aprovações por tipo">
              <ProportionBars
                ariaLabel="Aprovações por tipo"
                pressedKey={filter?.kind === "type" ? filter.key : null}
                onSelect={(key) => applyFilter(filter?.kind === "type" && filter.key === key ? null : { kind: "type", key })}
                items={types.map(({ key, total }) => ({ key, label: entityTypeLabel(key), value: total, displayValue: total.toLocaleString("pt-BR"), color: "var(--color-status-info)" }))}
              />
            </Card>
          </div>
          <div style={chartStyle}>
            <Card title="Aprovações por tempo de espera">
              <ProportionBars
                ariaLabel="Aprovações por tempo de espera"
                pressedKey={filter?.kind === "band" ? filter.key : null}
                onSelect={(key) => applyFilter(filter?.kind === "band" && filter.key === key ? null : { kind: "band", key: key as PendingAgeTone })}
                items={AGE_BANDS.map((band) => {
                  const total = countOf({ kind: "band", key: band.key });
                  return { key: band.key, label: band.label, value: total, displayValue: total.toLocaleString("pt-BR"), color: band.color };
                })}
              />
            </Card>
          </div>
        </div>
      ) : null}

      <FilterChip label={filter ? filterText(filter) : null} onClear={() => applyFilter(null)} />

      <Card title="Aprovações pendentes" action={<span style={countStyle}>{noData ? "" : `${dense.total} ${dense.total === 1 ? "registro" : "registros"}`}</span>}>
        {loading && received.length === 0 ? <Skeleton lines={6} /> : null}

        {!loading && loadError ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as aprovações"
            detail="Houve uma falha ao buscar a fila de aprovações. A tela volta a tentar sozinha em alguns instantes."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => onRetry?.()} />}
          />
        ) : null}

        {!noData && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={filter ? "Nenhuma aprovação neste filtro" : "Sem aprovações pendentes"}
            detail={
              filter
                ? "Tire o filtro para ver o restante da fila."
                : "Nenhuma aprovação operacional aguarda decisão nesta organização. Assim que uma pendência for aberta, ela aparecerá aqui."
            }
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(approval) => approval.id}
              columns={visibleColumns}
              cellTitle={(approval, key) => (key === "reason" ? approval.pendingReason : undefined)}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(approval) => setExpandedId((current) => (current === approval.id ? null : approval.id))}
              expandedKey={expandedId}
              renderDetail={(approval) => <ApprovalQueueDetail approval={approval} canDecide={canDecide} decision={decision} now={now} />}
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
    </section>
  );
}

export function ApprovalsPage() {
  const { activeContext } = useTenantContext();
  // Trocar de organização recomeça a tela: filtro, detalhe aberto e última leitura não passam de uma para a outra.
  return <ApprovalsPageForContext key={`${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`} />;
}

function ApprovalsPageForContext() {
  const { items, loading, forbidden, source, refresh, context } = useApprovalsQueue();
  const { permissions } = usePermissions();
  const canDecide = permissions.includes("work_orders:approve");

  // A falha devolve lista vazia: a tela segue com a última leitura boa. A recusa apaga também essa leitura.
  const initial = useRef(items);
  const lastGood = useRef<{ items: readonly OperationalApproval[]; at: string } | null>(null);
  if (forbidden) lastGood.current = null;
  else if (source !== "fallback" && items !== initial.current && lastGood.current?.items !== items) {
    lastGood.current = { items, at: new Date().toISOString() };
  }
  const kept = source === "fallback" ? lastGood.current : null;

  const onChanged = useCallback(() => {
    void refresh();
    // O badge de pendências no shell escuta este evento para recontar.
    window.dispatchEvent(new Event("approvals:changed"));
  }, [refresh]);

  return (
    <ApprovalsQueueContent
      items={kept ? kept.items : items}
      loading={loading}
      forbidden={forbidden}
      source={source}
      canDecide={canDecide}
      context={context}
      onChanged={onChanged}
      onRetry={() => void refresh()}
      lastUpdatedAt={kept?.at ?? null}
    />
  );
}

export default ApprovalsPage;
