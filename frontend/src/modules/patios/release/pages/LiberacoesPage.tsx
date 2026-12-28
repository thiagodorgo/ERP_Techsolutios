import { RefreshCw, Unlock } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import type { DenseColumn, DenseListStatusFilter } from "../../../../components/dense-list";
import { DenseListPagination, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { Alert, Button, Card, Checkbox, EmptyState, SearchBar, Skeleton, Tabs } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { ConferenciaPeriodoAba, useCanCheckLegacyBilling } from "../../legacy-billing/ConferenciaPeriodoAba";
import { PagamentosRetidosAba } from "../../payments/PagamentosRetidosAba";
import { useHeldPaymentsAccess } from "../../payments/useHeldPayments";
import type { ProcessesFilters, ProcessListItem } from "../../processes/processes.types";
import { useProcesses } from "../../processes/useProcesses";
import { listYardsFromApi } from "../../yards/yards.service";
import type { YardItem } from "../../yards/yards.types";
import { CaixaPatioBloco } from "../cash/CaixaPatioBloco";
import { filterReleasableProcesses } from "../release.adapter";
import { buildReleaseQueueColumns, ReleaseQueueRows } from "../release-queue.columns";

// Ω5P PR-11 — fila de Liberações (/patios/liberacoes). Reuso `useProcesses` + dense-list com filtro multi-status
// CLIENT-SIDE (RELEASE_IN_PROGRESS + RELEASED_FOR_REPAIR, e ACTIVE_CUSTODY quando "incluir elegíveis"). SEM
// endpoint novo (GET /impound-processes já traz o status). Governado por impound:read (esconde-fino no registry);
// cada linha linka ao dossiê, onde vive o painel de liberação. White-label; D-007: mock → vazio honesto.
const STABLE_FILTERS: ProcessesFilters = { status: "all", yardId: "", plate: "", limit: DENSE_LIST_FETCH_LIMIT };
const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };

export function filterReleaseQueueRows(rows: readonly ProcessListItem[], rawSearch: string): ProcessListItem[] {
  const search = rawSearch.trim().toLowerCase();
  if (!search) return [...rows];
  return rows.filter((process) => [
    process.vehiclePlate ?? "",
    process.vehicleBrand ?? "",
    process.vehicleModel ?? "",
    process.vehicleColor ?? "",
    process.ownerDisplayName ?? "",
    process.removalDocumentNumber ?? "",
    process.originAuthority,
  ].join(" ").toLowerCase().includes(search));
}

export function LiberacoesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  // B-LEG-M03-CONFERENCIA-PERIODO (F3) — `?aba=conferencia`; sem as duas chaves, a página segue só com as liberações.
  const canCheckLegacy = useCanCheckLegacyBilling();
  const [searchParams, setSearchParams] = useSearchParams();
  const showLegacy = canCheckLegacy && searchParams.get("aba") === "conferencia";
  // B-LEG-M03-06b — `?aba=pagamentos`: o que foi pago pela internet e ficou retido, só com as chaves da rota.
  const { canRead: canSeeHeld } = useHeldPaymentsAccess();
  const showHeld = canSeeHeld && searchParams.get("aba") === "pagamentos";
  const otherTab = showLegacy || showHeld;
  const { items, pagination, loading, error, refresh } = useProcesses(STABLE_FILTERS);
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [includeEligible, setIncludeEligible] = useState(false);
  const [yards, setYards] = useState<YardItem[]>([]);

  const context = useMemo(() => ({
    token: session?.accessToken,
    tenantId: activeContext?.tenantId,
    branchId: activeContext?.branchId,
    role: activeContext?.role,
    permissions: activeContext?.permissions,
  }), [activeContext, session?.accessToken]);

  useEffect(() => {
    if (!activeContext) return;
    let active = true;
    void listYardsFromApi(context, { limit: 100 })
      .then((data) => { if (active) setYards(data.items); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [activeContext, context]);

  const yardNameById = useMemo(() => new Map(yards.map((yard) => [yard.id, yard.name])), [yards]);

  const releasable = useMemo(() => filterReleasableProcesses(items, includeEligible), [items, includeEligible]);

  const filterAdapter = useCallback(
    (rows: readonly ProcessListItem[], filters: { search: string; isActive: DenseListStatusFilter }) => {
      void filters.isActive;
      return filterReleaseQueueRows(rows, filters.search);
    },
    [],
  );

  const columns: DenseColumn<ProcessListItem>[] = useMemo(() => buildReleaseQueueColumns(yardNameById), [yardNameById]);

  const dense = useDenseList<ProcessListItem>({ items: releasable, columns, filter: filterAdapter, defaultSort: { key: "enteredAt", dir: "desc" } });

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading page-heading--row">
        <div>
          <span>Pátios</span>
          <h1>
            <Unlock size={20} aria-hidden style={{ verticalAlign: "-3px", marginRight: 6 }} /> Liberações
          </h1>
          <p>Restituições e saídas para reparo em andamento — abra o dossiê para conduzir a liberação (quem retira, quitação, autorização e comprovante).</p>
        </div>
        <div className="work-orders-actions">
          {otherTab ? null : <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar por placa ou autoridade…" />}
        </div>
      </header>

      {showHeld ? null : <CaixaPatioBloco />}

      {canCheckLegacy || canSeeHeld ? (
        <Tabs
          tabs={[
            { id: "liberacoes", label: "Liberações em andamento" },
            ...(canSeeHeld ? [{ id: "pagamentos", label: "Pagamentos pela internet" }] : []),
            ...(canCheckLegacy ? [{ id: "conferencia", label: "Conferência do sistema antigo" }] : []),
          ]}
          active={showLegacy ? "conferencia" : showHeld ? "pagamentos" : "liberacoes"}
          onChange={(id) =>
            setSearchParams((current) => {
              const params = new URLSearchParams(current);
              if (id !== "liberacoes") params.set("aba", id);
              else params.delete("aba");
              return params;
            })
          }
        />
      ) : null}

      {showLegacy ? <ConferenciaPeriodoAba /> : showHeld ? <PagamentosRetidosAba key={activeContext?.tenantId} /> : (
        <>
      {error ? (
        <Alert title="Não foi possível carregar as liberações" tone="warning">
          {error}{" "}
          <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>
            <RefreshCw size={14} aria-hidden /> Tentar novamente
          </Button>
        </Alert>
      ) : null}

      <div style={filterRowStyle}>
        <Checkbox label="Incluir processos elegíveis (custódia ativa)" checked={includeEligible} onChange={(event) => setIncludeEligible(event.target.checked)} />
      </div>

      <Card
        title="Liberações"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {pagination.total > items.length ? ` · janela: primeiros ${items.length} de ${pagination.total}` : ""}
          </span>
        }
      >
        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && !error && dense.total === 0 ? (
          <EmptyState
            title="Nenhuma liberação em andamento"
            detail={
              includeEligible
                ? "Não há liberações em andamento nem processos elegíveis. Uma liberação começa no dossiê do processo, em custódia ativa."
                : "Não há restituições nem saídas para reparo em andamento. Marque 'incluir elegíveis' para ver processos em custódia ativa."
            }
          />
        ) : null}

        {!error && dense.total > 0 ? (
          <>
            <ReleaseQueueRows rows={dense.visibleItems} columns={columns} yardNameById={yardNameById} sort={dense.sort} onSort={dense.toggleSort} />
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
    </section>
  );
}

export default LiberacoesPage;
