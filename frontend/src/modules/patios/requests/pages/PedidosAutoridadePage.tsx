import { AlertTriangle, BellRing, Inbox, ListChecks, MapPinOff } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { DEFAULT_PAGE_SIZE, DenseTable, PAGE_SIZE_OPTIONS } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatusPill, TablePager } from "../../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { FocusChipBar } from "../../processes/components/aparencias/processos.shared";
import { formatDateTime } from "../../processes/processes.adapter";
import { RequestDetail } from "../components/RequestDetail";
import type { TriageEdits } from "../components/RequestDetail";
import { PENDING_LABELS, STATUS_LABELS } from "../requests.adapter";
import { INDICATOR_LABELS, matchesFilters, matchesFocus, NO_YARD, queryFor } from "../requests.logic";
import type { IndicatorKey } from "../requests.logic";
import type { RemovalItem, RemovalStatus } from "../requests.types";
import { useRemovalRequests } from "../useRemovalRequests";

// Pedidos das autoridades — a fila do que os órgãos enviam. Molde de lista: `WorkOrdersPage.tsx`; blocos que filtram e
// linha que abre o detalhe (D-PADRAO-BLOCOS-CLICAVEIS). A ordem é a do servidor; nada é reordenado aqui. O pedido do
// órgão nunca é recusado: completa-se, junta-se ou aceita-se.

const INDICATORS: ReadonlyArray<{ readonly key: IndicatorKey; readonly hint: string; readonly icon: LucideIcon; readonly color: string }> = [
  { key: "novos", hint: "em análise, sem aceite", icon: Inbox, color: "var(--color-status-info)" },
  { key: "informacao", hint: "o órgão mandou algo depois", icon: BellRing, color: "var(--color-status-pending)" },
  { key: "semPatio", hint: "em análise, sem pátio escolhido", icon: MapPinOff, color: "var(--color-status-warning)" },
  { key: "incompletos", hint: "falta dado do pedido", icon: ListChecks, color: "var(--color-status-danger)" },
];

const STATUS_COLOR: Readonly<Record<RemovalStatus, string>> = {
  OPEN: "var(--color-status-info)",
  RECEIVED: "var(--color-status-success)",
  DISPATCHED: "var(--color-status-pending)",
  CANCELLED: "var(--color-status-audit)",
};

const ellipsis = { display: "block", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" } as const;
const cell = (value: string | null, fallback = "—") => <span style={ellipsis} title={value ?? undefined}>{value || fallback}</span>;

const COLUMNS: readonly DenseColumn<RemovalItem>[] = [
  { key: "date", header: "Recebido", width: "14%", tabular: true, render: (item) => cell(formatDateTime(item.requestedAt)) },
  {
    key: "plate",
    header: "Placa",
    width: "13%",
    render: (item) => (
      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span>{item.plate || "Sem placa"}</span>
        {item.hasNewInfo ? (
          <span title="Informação nova" aria-label="Informação nova" role="img" style={{ display: "inline-flex", color: "var(--color-status-pending)" }}>
            <BellRing size={13} aria-hidden="true" />
          </span>
        ) : null}
      </span>
    ),
  },
  { key: "vehicle", header: "Veículo", width: "14%", render: (item) => cell([item.vehicleModel, item.vehicleColor].filter(Boolean).join(" · ") || null) },
  { key: "owner", header: "Proprietário", width: "15%", render: (item) => cell(item.ownerName) },
  { key: "authority", header: "Órgão", width: "16%", render: (item) => cell([item.authorityName, item.authorityUnitName].filter(Boolean).join(" · ") || null) },
  { key: "yard", header: "Pátio", width: "12%", render: (item) => cell(item.yardName, "Sem pátio") },
  {
    key: "missing",
    header: "Falta",
    width: "8%",
    render: (item) =>
      item.pendingFields.length === 0 ? (
        <span style={{ color: "var(--text-secondary)" }}>—</span>
      ) : (
        <span style={{ ...ellipsis, color: "var(--color-status-warning)" }} title={`Falta: ${item.pendingFields.map((field) => PENDING_LABELS[field]).join(", ")}`}>
          {item.pendingFields.length} {item.pendingFields.length === 1 ? "item" : "itens"}
        </span>
      ),
  },
  {
    key: "status",
    header: "Situação",
    width: "13%",
    render: (item) => (
      <StatusPill label={STATUS_LABELS[item.status]} fg={STATUS_COLOR[item.status]} bg={`color-mix(in srgb, ${STATUS_COLOR[item.status]} 12%, var(--surface-panel))`} sm />
    ),
  },
];

export function PedidosAutoridadePage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  // A lista, os detalhes e os rascunhos pertencem à sessão e ao recorte em que foram lidos.
  const scopeKey = JSON.stringify([session?.user.id, activeContext?.tenantId, activeContext?.branchId, activeContext?.role]);
  return <PedidosAutoridadeQueue key={scopeKey} />;
}

function PedidosAutoridadeQueue() {
  const { can } = usePermissions();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [focus, setFocus] = useState<IndicatorKey | null>(null);
  const [status, setStatus] = useState<RemovalStatus | "">("");
  const [yardId, setYardId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [edits, setEdits] = useState<Readonly<Record<string, TriageEdits>>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const query = useMemo(() => queryFor(focus, status), [focus, status]);
  const { items, total, counts, loading, error, denied, stale, lastUpdatedAt, context, refresh } = useRemovalRequests(query);
  useAutoRefresh(refresh, { enabled: context.ready });

  useEffect(() => {
    setPage(1);
  }, [focus, status, yardId, from, to, pageSize]);

  const filtered = useMemo(
    () => items.filter((item) => matchesFocus(item, focus) && matchesFilters(item, { yardId, from, to })),
    [items, focus, yardId, from, to],
  );
  const yards = useMemo(() => {
    const byId = new Map<string, string>();
    for (const item of items) if (item.yardId && item.yardName) byId.set(item.yardId, item.yardName);
    return [...byId].sort((a, b) => a[1].localeCompare(b[1], "pt-BR"));
  }, [items]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const start = (currentPage - 1) * pageSize;
  const rows = filtered.slice(start, start + pageSize);
  const hasAdvancedFilter = Boolean(yardId || from || to);
  const hasFilter = Boolean(focus || status || hasAdvancedFilter);
  const yardLabel = yardId === NO_YARD ? "Sem pátio" : yards.find(([id]) => id === yardId)?.[1] ?? "Pátio selecionado";
  const advancedLabel = [yardId ? yardLabel : "", from || to ? "Período de recebimento" : ""].filter(Boolean).join(" · ");
  const clearAdvanced = () => {
    setYardId("");
    setFrom("");
    setTo("");
  };
  const clearAll = () => {
    setFocus(null);
    setStatus("");
    clearAdvanced();
  };

  const header = (
    <PageHeader
      kicker="PÁTIOS"
      title="Pedidos das autoridades"
      subtitle="Confira os dados enviados pelos órgãos e complete o que falta para abrir a ordem de serviço."
      actions={denied ? undefined : (
        <Button type="button" variant="secondary" aria-expanded={filtersOpen} aria-controls="filtros-pedidos" onClick={() => setFiltersOpen((open) => !open)}>Filtrar</Button>
      )}
    />
  );

  if (denied) {
    return (
      <div data-screen="pedidos-autoridades">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu perfil não tem permissão para ver os pedidos das autoridades. Peça acesso ao administrador da organização." />
      </div>
    );
  }

  return (
    <div data-screen="pedidos-autoridades">
      {header}
      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /> : null}
      {notice ? (
        <div role="status">
          <Alert title="Feito">{notice}</Alert>
        </div>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-live="polite">
        {INDICATORS.map((indicator) => {
          const value = error ? null : counts?.[indicator.key];
          return (
            <KpiStatCard
              key={indicator.key}
              icon={indicator.icon}
              iconColor={indicator.color}
              iconBg={`color-mix(in srgb, ${indicator.color} 12%, var(--surface-panel))`}
              value={value ?? "—"}
              label={INDICATOR_LABELS[indicator.key]}
              hint={value === null ? "sem número agora" : indicator.hint}
              pressed={focus === indicator.key}
              onClick={
                value === null || value === undefined
                  ? undefined
                  : () => {
                      setStatus("");
                      setFocus(focus === indicator.key ? null : indicator.key);
                    }
              }
            />
          );
        })}
      </div>

      {filtersOpen ? (
        <div className="pat-filter-card" id="filtros-pedidos">
          <div className="pat-filter-grid">
            <div className="pat-filter-field">
              <label htmlFor="pedidos-patio">Pátio</label>
              <select id="pedidos-patio" value={yardId} onChange={(event) => setYardId(event.target.value)}>
                <option value="">Todos</option>
                <option value={NO_YARD}>Sem pátio</option>
                {yards.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </div>
            <div className="pat-filter-field">
              <label htmlFor="pedidos-de">Recebido de</label>
              <input id="pedidos-de" type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
            </div>
            <div className="pat-filter-field">
              <label htmlFor="pedidos-ate">Até</label>
              <input id="pedidos-ate" type="date" value={to} onChange={(event) => setTo(event.target.value)} />
            </div>
            <Button type="button" variant="secondary" size="sm" disabled={!hasAdvancedFilter} onClick={clearAdvanced}>Limpar pátio e período</Button>
          </div>
        </div>
      ) : null}
      {hasAdvancedFilter ? (
        <FocusChipBar focus={{ key: "advanced", label: advancedLabel, filters: {} }} onClear={clearAdvanced} />
      ) : null}
      {focus ? (
        <FocusChipBar focus={{ key: focus, label: INDICATOR_LABELS[focus], filters: {} }} onClear={() => setFocus(null)} />
      ) : null}

      <Card title="Fila de pedidos" action={<span style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 }}>{loading || error ? "—" : `${filtered.length} ${filtered.length === 1 ? "pedido" : "pedidos"}`}</span>}>
        <div className="pat-filter-grid">
          <div className="pat-filter-field">
            <label htmlFor="pedidos-situacao">Situação</label>
            <select
              id="pedidos-situacao"
              value={status}
              onChange={(event) => {
                setFocus(null);
                setStatus(event.target.value as RemovalStatus | "");
              }}
            >
              <option value="">Todas</option>
              {(Object.keys(STATUS_LABELS) as RemovalStatus[]).map((key) => <option key={key} value={key}>{STATUS_LABELS[key]}</option>)}
            </select>
          </div>
        </div>
        {loading ? <Skeleton lines={5} /> : null}
        {!loading && error ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar os pedidos"
            detail="Verifique a conexão e tente novamente. Se o problema continuar, avise o suporte da organização."
            actions={<Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>Tentar novamente</Button>}
          />
        ) : null}
        {!loading && !error && filtered.length === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={hasFilter ? "Nenhum pedido com este filtro" : "Nenhum pedido na fila"}
            detail={hasFilter ? "Limpe os filtros para ver a fila inteira." : "Quando um órgão pedir uma remoção, o pedido aparece aqui."}
            actions={hasFilter ? <Button type="button" size="sm" variant="secondary" onClick={clearAll}>Limpar filtros</Button> : undefined}
          />
        ) : null}
        {!loading && !error && filtered.length > 0 ? (
          <>
            {total > items.length ? (
              <p role="note" style={{ display: "flex", gap: 6, alignItems: "center", margin: "0 0 8px", fontSize: "var(--text-sm)", color: "var(--color-status-warning)" }}>
                <AlertTriangle size={14} aria-hidden="true" />
                Mostrando os {items.length} primeiros de {total}. Pátio e período valem só para estes.
              </p>
            ) : null}
            <div className="pedidos-table">
              <DenseTable
                rows={rows}
                keyForRow={(item) => item.id}
                columns={COLUMNS}
                sort={null}
                onSort={() => undefined}
                onRowClick={(item) => {
                  setNotice(null);
                  setExpanded((current) => (current === item.id ? null : item.id));
                }}
                expandedKey={expanded}
                renderDetail={(item) => (
                  <RequestDetail
                    key={item.id}
                    item={item}
                    context={context}
                    canReceive={can("authority_removals:receive")}
                    canOpenWorkOrder={can("work_orders:read")}
                    edits={edits[item.id] ?? {}}
                    onEdits={(update) => setEdits((current) => ({ ...current, [item.id]: update(current[item.id] ?? {}) }))}
                    onChanged={(message) => {
                      if (message) setNotice(message);
                      void refresh(true);
                    }}
                  />
                )}
              />
            </div>
            <TablePager
              pageSize={pageSize}
              pageSizeOptions={PAGE_SIZE_OPTIONS}
              rangeLabel={`${start + 1}–${start + rows.length} de ${filtered.length}`}
              canPrev={currentPage > 1}
              canNext={currentPage < totalPages}
              onPrev={() => setPage(currentPage - 1)}
              onNext={() => setPage(currentPage + 1)}
              onPageSize={setPageSize}
            />
          </>
        ) : null}
      </Card>
    </div>
  );
}
