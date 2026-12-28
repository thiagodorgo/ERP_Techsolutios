import { CalendarCheck, CalendarDays, Clock, Download, UserRound } from "lucide-react";
import { useCallback, useState } from "react";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Card, Skeleton } from "../../../components/ui";
import { downloadCsv } from "../../../lib/csv";
import { useTenantContext } from "../../../providers/TenantProvider";
import { formatWhen, toEpoch } from "../sessions.adapter";
import type { AccessView } from "../sessions.types";
import { useAccessHistory } from "../useAccessHistory";
import { useLastGood } from "../useLastGood";

const DAY_MS = 86_400_000;
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

const DAY_KEY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });

type ListFilter = { readonly kind: "today" | "week" | "old" } | { readonly kind: "day"; readonly key: string };

function dayKey(value: string): string {
  const epoch = toEpoch(value);
  return Number.isFinite(epoch) ? DAY_KEY.format(epoch) : "";
}

function dayLabel(key: string): string {
  const [year, month, day] = key.split("-");
  return `${day}/${month}/${year}`;
}

function matches(access: AccessView, filter: ListFilter): boolean {
  if (filter.kind === "day") return dayKey(access.lastAccessAt) === filter.key;
  if (filter.kind === "today") return dayKey(access.lastAccessAt) === DAY_KEY.format(Date.now());
  const age = Date.now() - toEpoch(access.lastAccessAt);
  return filter.kind === "week" ? age < 7 * DAY_MS : age > 30 * DAY_MS;
}

// Exporta SÓ os acessos reais carregados (nunca dado fabricado — D-007). Reusa o util de CSV compartilhado.
function exportAccessesCsv(accesses: readonly AccessView[]): void {
  const header = ["Usuário", "Último acesso"];
  const rows = accesses.map((access) => [access.userLabel, formatWhen(access.lastAccessAt)]);
  downloadCsv("acessos.csv", header, rows);
}

// Ω4C PR-11 — Acessos: último login por usuário, derivado de auth_sessions.created_at (D-Ω4C-ACESSO-SOURCE;
// sem tabela nova). §2.8: só usuário e quando — nunca IP/token/tenant_id. Gate audit.read.
export function AcessosPage() {
  const { data, loading, isRefreshing, refresh } = useAccessHistory();
  const { activeContext } = useTenantContext();
  const [listFilter, setListFilter] = useState<ListFilter | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const forbidden = data.source === "forbidden";
  const failed = data.source === "fallback";
  const fresh = !loading && !forbidden && !failed;
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const good = useLastGood(data, fresh, forbidden, data.accesses, scope);
  const accesses = fresh ? data.accesses : forbidden ? [] : good?.value ?? [];
  const noData = !fresh && !good;

  const columns: DenseColumn<AccessView>[] = [
    {
      key: "user",
      header: "Usuário",
      width: "64%",
      sortable: true,
      sortValue: (item) => item.userLabel,
      render: (item) => <strong>{item.userLabel}</strong>,
    },
    {
      key: "lastAccessAt",
      header: "Último acesso",
      width: "32%",
      align: "right",
      tabular: true,
      sortable: true,
      sortValue: (item) => item.lastAccessAt,
      render: (item) => formatWhen(item.lastAccessAt),
    },
  ];

  const denseFilter = useCallback((rows: readonly AccessView[], base: { search: string }) => {
    const term = base.search.trim().toLowerCase();
    return term ? rows.filter((item) => item.userLabel.toLowerCase().includes(term)) : [...rows];
  }, []);

  const listItems = listFilter ? accesses.filter((access) => matches(access, listFilter)) : accesses;
  const dense = useDenseList<AccessView>({
    items: listItems,
    columns,
    filter: denseFilter,
    defaultSort: { key: "lastAccessAt", dir: "desc" },
  });

  function applyFilter(next: ListFilter | null) {
    setListFilter(next);
    setExpanded(null);
    dense.setPage(1);
  }

  const byDay = new Map<string, number>();
  for (const access of accesses) {
    const key = dayKey(access.lastAccessAt);
    if (key) byDay.set(key, (byDay.get(key) ?? 0) + 1);
  }
  const days = [...byDay].sort(([a], [b]) => b.localeCompare(a)).slice(0, 7);

  const cards = [
    { kind: null, label: "Usuários", hint: "com acesso registrado", icon: UserRound },
    { kind: "today", label: "Hoje", hint: "último acesso hoje", icon: CalendarCheck },
    { kind: "week", label: "Últimos 7 dias", hint: "último acesso na semana", icon: CalendarDays },
    { kind: "old", label: "Há mais de 30 dias", hint: "sem entrar há um mês", icon: Clock },
  ] as const;

  const header = (
    <PageHeader
      kicker="Controle · Usuários"
      title="Acessos"
      subtitle="Último acesso de cada usuário da organização, derivado dos registros de entrada no sistema."
      actions={
        forbidden ? undefined : (
          <button
            type="button"
            className="pat-btn"
            disabled={accesses.length === 0}
            title={accesses.length > 0 ? "Exportar os acessos carregados" : "Nenhum acesso carregado para exportar."}
            onClick={() => exportAccessesCsv(accesses)}
          >
            <Download size={16} aria-hidden /> Exportar CSV
          </button>
        )
      }
    />
  );

  if (forbidden) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel
          tone="forbidden"
          title="Acesso não permitido"
          detail="Seu perfil não tem permissão para consultar o histórico de acessos desta organização. Fale com um administrador se precisar deste acesso."
        />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}

      {failed && good ? <StaleDataBanner lastUpdatedAt={good.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {cards.map((card) => {
          const pressed = card.kind === null ? listFilter === null : listFilter?.kind === card.kind;
          const marked = pressed && card.kind !== null;
          const count = card.kind === null ? accesses.length : accesses.filter((access) => matches(access, { kind: card.kind })).length;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg="var(--surface-panel-muted)"
              iconColor="var(--color-status-info)"
              value={noData ? "—" : count.toLocaleString("pt-BR")}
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

      {days.length > 0 ? (
        <Card title="Último acesso por dia">
          <ProportionBars
            ariaLabel="Último acesso por dia"
            pressedKey={listFilter?.kind === "day" ? listFilter.key : null}
            onSelect={(key) => applyFilter(listFilter?.kind === "day" && listFilter.key === key ? null : { kind: "day", key })}
            items={days.map(([key, count]) => ({
              key,
              label: dayLabel(key),
              value: count,
              displayValue: count.toLocaleString("pt-BR"),
              color: "var(--color-status-info)",
            }))}
          />
        </Card>
      ) : null}

      <FilterChip
        label={listFilter ? (listFilter.kind === "day" ? dayLabel(listFilter.key) : cards.find((card) => card.kind === listFilter.kind)!.label) : null}
        onClear={() => applyFilter(null)}
      />

      <Card title="Últimos acessos" action={noData ? undefined : <span>{dense.total} usuário(s){isRefreshing ? " · atualizando…" : ""}</span>}>
        {loading && noData ? <Skeleton lines={6} /> : null}

        {!loading && failed && !good ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar os acessos"
            detail="Houve uma falha ao buscar o histórico de acessos. Nenhum acesso é exibido para não apresentar informação que ainda não existe."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!noData && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title="Sem acessos registrados"
            detail={
              listFilter || dense.hasActiveFilters
                ? "Ajuste a busca para encontrar acessos."
                : "Ainda não há registros de acesso para esta organização. Assim que usuários entrarem, o último acesso aparecerá aqui."
            }
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(item) => item.userLabel}
              columns={columns}
              cellTitle={(item, key) => (key === "user" ? item.userLabel : undefined)}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(item) => setExpanded((current) => (current === item.userLabel ? null : item.userLabel))}
              expandedKey={expanded}
              renderDetail={(item) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <DetailProp label="Usuário">{item.userLabel}</DetailProp>
                    <DetailProp label="Último acesso">{formatWhen(item.lastAccessAt)}</DetailProp>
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
    </section>
  );
}
