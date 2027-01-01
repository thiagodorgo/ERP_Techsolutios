import { Filter, Lock } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { usePaletteSource } from "../../../../components/command-palette";
import {
  ColumnSelector,
  DEFAULT_PAGE_SIZE,
  DenseListPagination,
  PAGE_SIZE_OPTIONS,
  toggleColumn,
} from "../../../../components/dense-list";
import type { DenseColumn, DenseListSort } from "../../../../components/dense-list";
import { StatusPill } from "../../../../components/patterns";
import { Button, Input, Select } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { EXIT_QUEUE_ACCESS, canAccessExitQueue } from "../../../../layouts/appSidebarNav";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useDefaultYardFilter } from "../../../account/default-yard";
import { useAccountColumns } from "../../../account/useAccountColumns";
import { listYardsFromApi } from "../../yards/yards.service";
import { readAllPages } from "../../../../services/api/read-all-pages";
import type { YardItem } from "../../yards/yards.types";
import { OtherQueueLink } from "../components/aparencias/exitQueue.shared";
import type { ExitQueueViewProps } from "../components/aparencias/exitQueue.shared";
import { ExitQueueViewB } from "../components/aparencias/ExitQueueViewB";
import type { ListFocus } from "../components/aparencias/processos.shared";
import { formatDate, formatDateTime } from "../processes.adapter";
import { listProcessesFromApi } from "../processes.service";
import { EXIT_ALTERNATE_COLUMNS, EXIT_COLUMNS_SCREEN_KEY, EXIT_DEFAULT_COLUMNS, exitColumnOptions, fitExitColumns } from "../exit-queue.columns";
import { formatMoney } from "../../charges/charges.adapter";
import { applyExitFocus, daysUntilExit, exitIndicatorFilters } from "../exit-queue.list";
import type { ExitQueue, ProcessExitDestinationType, ProcessListItem, ProcessesFilters } from "../processes.types";
import { useProcesses } from "../useProcesses";

// B-LEG-M01-01 (fatia 01c) — o CONTÊINER das duas filas de saída (Outros destinos e Ordens judiciais): estado, filtros,
// consultas, colunas e o detalhe da linha; a vista só desenha. Molde: `ProcessosPage.tsx`. A busca, o pátio, o
// destino, o período, a página e a ordenação vão para o SERVIDOR na própria fila (`queue=other_destinations|judicial`); o
// total é o do servidor. A linha tem uma altura, sem botão, e abre o detalhe embaixo (D-PADRAO-BLOCOS-CLICAVEIS). A saída
// não se registra aqui: ela nasce na ficha do processo ("Registrar saída").

export const DESTINATION_OPTIONS: readonly { readonly value: ProcessExitDestinationType; readonly label: string }[] = [
  { value: "AUTHORITY", label: "Órgão público" },
  { value: "SAME_TENANT_YARD", label: "Outro pátio da organização" },
  { value: "REPAIR", label: "Reparo" },
  { value: "THEFT_REPORT", label: "Comunicação de furto" },
  { value: "OTHER", label: "Outro destino" },
];

const DESTINATION_PILL: Readonly<Record<string, { readonly label: string; readonly fg: string }>> = {
  AUTHORITY: { label: "Órgão público", fg: "var(--color-status-info)" },
  SAME_TENANT_YARD: { label: "Outro pátio", fg: "var(--color-status-audit)" },
  REPAIR: { label: "Reparo", fg: "var(--color-status-warning)" },
  OTHER: { label: "Outro destino", fg: "var(--text-secondary)" },
  JUDICIAL: { label: "Ordem judicial", fg: "var(--color-status-pending)" },
};

function pillFor(process: ProcessListItem): ReactNode {
  const exit = process.exit;
  if (!exit) return null;
  const key = exit.kind === "JUDICIAL" ? "JUDICIAL" : exit.destinationType ?? "";
  const spec = DESTINATION_PILL[key];
  if (!spec) return null;
  return <StatusPill label={spec.label} fg={spec.fg} bg={`color-mix(in srgb, ${spec.fg} 12%, var(--surface-panel))`} sm />;
}

function vehicleText(process: ProcessListItem): string {
  return [process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" ") || "Não informado";
}

/** O que a linha mostra no destino: furto protegido com cadeado; os demais com o rótulo do servidor. */
function DestinationCell({ process }: { readonly process: ProcessListItem }) {
  const exit = process.exit;
  if (!exit) return <span className="pat-processes-style-4ea6d59d">—</span>;
  if (exit.kind !== "JUDICIAL" && exit.destinationType === null) {
    return (
      <span className="pat-processes-style-2c22f4b1" title="O destino desta saída é protegido. Quem tem permissão vê na ficha do processo.">
        <Lock size={12} aria-hidden="true" /> {exit.destinationLabel}
      </span>
    );
  }
  return (
    <span className="pat-processes-style-095bb552" title={exit.destinationLabel}>
      {pillFor(process)}
      {exit.kind === "JUDICIAL" && process.termIssued !== true ? (
        <StatusPill label="Termo a imprimir" fg="var(--color-status-warning)" bg="color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))" sm />
      ) : null}
      <span className="pat-processes-style-24cd289a">{exit.destinationLabel}</span>
    </span>
  );
}

export function ExitQueueScreen({ queue }: { readonly queue: ExitQueue }) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { permissions } = usePermissions();
  const [search, setSearch] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [yardFilter, setYardFilter] = useState("");
  const [destinationFilter, setDestinationFilter] = useState<ProcessExitDestinationType | "">("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  // A fila vem na ordem do servidor (a saída mais recente primeiro); a tabela não reordena.
  const sort: DenseListSort | null = null;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [focus, setFocus] = useState<ListFocus | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const today = useMemo(() => new Date(), []);
  const isOther = queue === "other_destinations";

  useEffect(() => {
    setPage(1);
  }, [search, yardFilter, destinationFilter, periodStart, periodEnd, focus]);

  const filters = useMemo<ProcessesFilters>(() => {
    const base: ProcessesFilters = {
      status: "all",
      yardId: yardFilter,
      plate: "",
      queue,
      search,
      ...(periodStart || periodEnd ? { periodField: "exit" as const, periodStart, periodEnd } : {}),
      ...(isOther && destinationFilter ? { destinationType: destinationFilter } : {}),
      limit: pageSize,
      offset: (Math.max(1, page) - 1) * pageSize,
    };
    return applyExitFocus(base, focus?.filters ?? null);
  }, [queue, isOther, yardFilter, search, periodStart, periodEnd, destinationFilter, page, pageSize, focus]);
  const { items, pagination, loading, error, denied, stale, lastUpdatedAt, refresh } = useProcesses(filters);
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [yards, setYards] = useState<YardItem[]>([]);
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
  useEffect(() => {
    if (!activeContext) return undefined;
    let active = true;
    void readAllPages((page) => listYardsFromApi(context, page)).then((data) => {
      if (active) setYards(data.items);
    });
    return () => {
      active = false;
    };
  }, [activeContext, context]);
  const paletteSource = useCallback(async (query: string) => {
    const result = await listProcessesFromApi(context, { ...filters, search: query, offset: 0 });
    if (result.source === "fallback") return [];
    return result.items.map((item) => ({
      id: item.id,
      label: `${item.vehiclePlate || "Sem placa"} · ${vehicleText(item)}`,
      open: () => {
        setSearch(query);
        setPage(1);
        setExpandedKey(item.id);
      },
    }));
  }, [context, filters]);
  const requiredAccess = EXIT_QUEUE_ACCESS[queue === "judicial" ? "judicialRemovals" : "otherDestinations"];
  usePaletteSource(activeContext && !denied && !error &&
    canAccessExitQueue(permissions, session?.user?.backendRoles, requiredAccess.permissions, requiredAccess.screenPermission)
    ? paletteSource : null);
  const yardIds = useMemo(() => yards.map((yard) => yard.id), [yards]);
  const { markChosen } = useDefaultYardFilter({ yardIds, apply: setYardFilter });
  const yardNameById = useMemo(() => new Map(yards.map((yard) => [yard.id, yard.name])), [yards]);

  // Atalho para a outra fila: o MESMO predicado do menu e da rota (E-01C-04). Sem ele, o texto fica sem link.
  const otherKey = isOther ? "judicialRemovals" : "otherDestinations";
  const other = EXIT_QUEUE_ACCESS[otherKey];
  const canOpenOther = canAccessExitQueue(permissions, session?.user?.backendRoles, other.permissions, other.screenPermission);
  const otherQueueLink = canOpenOther ? <OtherQueueLink to={other.path} label={isOther ? "Ordens judiciais" : "Outros destinos"} /> : null;

  const columnOptions = exitColumnOptions(queue);
  const defaultColumns = EXIT_DEFAULT_COLUMNS[queue];
  const { visibleColumns, chooseColumns, saveError: columnSaveError } = useAccountColumns({
    context, userId: session?.user?.id, screen: EXIT_COLUMNS_SCREEN_KEY[queue], options: columnOptions, defaults: defaultColumns,
  });

  const columns = useMemo<DenseColumn<ProcessListItem>[]>(() => {
    const plate: DenseColumn<ProcessListItem> = {
      key: "plate",
      header: "Placa",
      width: 96,
      render: (process) => <span>{process.vehiclePlate || "Sem placa"}</span>,
    };
    const vehicle: DenseColumn<ProcessListItem> = {
      key: "vehicle",
      header: "Veículo",
      width: 160,
      render: (process) => <span className="pat-processes-style-24cd289a" title={vehicleText(process)}>{vehicleText(process)}</span>,
    };
    const exitDate: DenseColumn<ProcessListItem> = {
      key: "exitAt",
      header: "Saída",
      tabular: true,
      width: 100,
      render: (process) =>
        process.exit ? <span title={formatDateTime(process.exit.exitAt)}>{formatDate(process.exit.exitAt)}</span> : <span className="pat-processes-style-4ea6d59d">—</span>,
    };
    const days: DenseColumn<ProcessListItem> = {
      key: "days",
      header: "Dias",
      align: "right",
      tabular: true,
      width: 64,
      render: (process) => {
        const value = daysUntilExit(process.enteredAt, process.exit?.exitAt);
        return value === null ? <span className="pat-processes-style-4ea6d59d">—</span> : <span title="Dias no pátio, da entrada à saída">{value}</span>;
      },
    };
    const chassis: DenseColumn<ProcessListItem> = {
      key: "chassis",
      header: "N. Chassi",
      width: 170,
      render: (process) =>
        process.vehicleChassis ? (
          <span className="pat-processes-style-24cd289a" title={process.vehicleChassis}>{process.vehicleChassis}</span>
        ) : (
          <span className="pat-processes-style-4ea6d59d">—</span>
        ),
    };
    const removalDocument: DenseColumn<ProcessListItem> = {
      key: "removalDocument",
      header: "Documento de remoção",
      width: 160,
      render: (process) =>
        process.removalDocumentNumber ? (
          <span className="pat-processes-style-24cd289a" title={process.removalDocumentNumber}>{process.removalDocumentNumber}</span>
        ) : (
          <span className="pat-processes-style-4ea6d59d">—</span>
        ),
    };
    // A ordem da grade é a do array; o seletor só decide quais aparecem (as travadas sempre).
    const shown = (all: readonly DenseColumn<ProcessListItem>[]) =>
      fitExitColumns(queue, all.filter((column) => visibleColumns.includes(column.key))).map((column) => ({
        ...column,
        width: typeof column.width === "number" ? `calc(${column.width}px * var(--saida-col-factor, 1))` : column.width,
      }));
    if (isOther) {
      return shown([
        plate,
        vehicle,
        chassis,
        removalDocument,
        { key: "destination", header: "Destino", width: 260, render: (process) => <DestinationCell process={process} /> },
        {
          key: "reason",
          header: "Motivo",
          render: (process) =>
            process.exit?.reason ? <span className="pat-processes-style-24cd289a" title={process.exit.reason}>{process.exit.reason}</span> : <span className="pat-processes-style-4ea6d59d">—</span>,
        },
        exitDate,
        days,
        {
          key: "yard",
          header: "Saiu de",
          width: 140,
          render: (process) => {
            const name = process.yardId ? yardNameById.get(process.yardId) ?? "Pátio" : null;
            return name ? <span className="pat-processes-style-24cd289a" title={name}>{name}</span> : <span className="pat-processes-style-4ea6d59d">—</span>;
          },
        },
      ]);
    }
    return shown([
      plate,
      vehicle,
      chassis,
      removalDocument,
      {
        key: "courtCase",
        header: "Nº do processo",
        width: 210,
        render: (process) =>
          process.exit?.courtCaseNumber ? (
            <span className="pat-processes-style-24cd289a" title={process.exit.courtCaseNumber}>{process.exit.courtCaseNumber}</span>
          ) : (
            <span className="pat-processes-style-4ea6d59d">—</span>
          ),
      },
      exitDate,
      days,
      {
        key: "term",
        header: "Termo",
        width: 110,
        render: (process) =>
          process.termIssued ? (
            <StatusPill label="Emitido" fg="var(--color-status-success)" bg="color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))" sm />
          ) : (
            <StatusPill label="A emitir" fg="var(--color-status-warning)" bg="color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))" sm />
          ),
      },
    ]);
  }, [queue, isOther, yardNameById, visibleColumns]);

  const toggleSort = useCallback(() => undefined, []);

  const totalPages = Math.max(1, Math.ceil(pagination.total / pageSize));
  const pageStart = pagination.total === 0 ? 0 : (page - 1) * pageSize + 1;
  const pageEnd = Math.min(page * pageSize, pagination.total);
  const hasAnyFilter = Boolean(focus) || search.trim().length > 0 || yardFilter.length > 0 || destinationFilter !== "" || periodStart.length > 0 || periodEnd.length > 0;

  const renderDetail = (process: ProcessListItem) => (
    <ExitRowDetail process={process} queue={queue} yardName={process.yardId ? yardNameById.get(process.yardId) ?? "Pátio" : null} />
  );

  const filterId = `saida-filtros-${queue}`;
  const dateCount = Number(Boolean(periodStart)) + Number(Boolean(periodEnd));
  const headerActions = (
    <button
      type="button"
      className={dateCount ? "pat-btn pat-btn--engaged" : "pat-btn"}
      aria-expanded={filtersOpen}
      aria-controls={filtersOpen ? filterId : undefined}
      onClick={() => setFiltersOpen((open) => !open)}
    >
      <Filter size={15} aria-hidden="true" /> Filtrar
      {dateCount ? <span className="pat-btn__count">{dateCount}</span> : null}
    </button>
  );

  // Atalho de período (veio da antiga fila do que falta): 7 dias em Outros destinos, 90 dias nas Ordens judiciais.
  const shortcut = exitIndicatorFilters(queue, isOther ? "week" : "last90", today) ?? {};
  const shortcutOn = periodStart === shortcut.periodStart && periodEnd === shortcut.periodEnd;

  const filterRow = (
    <div className="pat-table__topbar exit-queue-toolbar">
      <Select label="Pátio" value={yardFilter} onChange={(event) => { markChosen(); setYardFilter(event.target.value); }}>
        <option value="">Todos os pátios</option>
        {yards.map((yard) => (
          <option key={yard.id} value={yard.id}>
            {yard.name}
          </option>
        ))}
      </Select>
      {isOther ? (
        <Select label="Destino" value={destinationFilter} onChange={(event) => {
          setDestinationFilter(event.target.value as ProcessExitDestinationType | "");
          setFocus(null);
        }}>
          <option value="">Todos os destinos</option>
          {DESTINATION_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      ) : null}
      {search ? <button className="pat-btn" type="button" onClick={() => setSearch("")}>Limpar busca: {search}</button> : null}
      <ColumnSelector
        menu
        options={columnOptions}
        visible={visibleColumns}
        saveError={columnSaveError}
        onToggle={(columnKey) => chooseColumns(toggleColumn(visibleColumns, columnOptions, columnKey))}
        presets={[
          { label: "Visão principal", columns: defaultColumns },
          { label: "Visão alternativa", columns: EXIT_ALTERNATE_COLUMNS[queue] },
        ]}
        onPreset={chooseColumns}
      />
    </div>
  );

  const advancedFilters = filtersOpen ? (
    <div id={filterId} className="pat-an-card pat-processes-style-eb52ea6c" role="group" aria-label="Período da saída" >
      <Input type="date" label="Saída (de)" value={periodStart} onChange={(event) => { setFocus(null); setPeriodStart(event.target.value); }} />
      <Input type="date" label="Saída (até)" value={periodEnd} onChange={(event) => { setFocus(null); setPeriodEnd(event.target.value); }} />
      <Button
        type="button"
        size="sm"
        variant="secondary"
        aria-pressed={shortcutOn}
        onClick={() => {
          setFocus(null);
          setPeriodStart(shortcutOn ? "" : shortcut.periodStart ?? "");
          setPeriodEnd(shortcutOn ? "" : shortcut.periodEnd ?? "");
        }}
      >
        {isOther ? "Últimos 7 dias" : "Últimos 90 dias"}
      </Button>
    </div>
  ) : null;

  const pager = (
    <DenseListPagination
      page={page}
      pageSize={pageSize}
      pageSizeOptions={PAGE_SIZE_OPTIONS}
      total={pagination.total}
      totalPages={totalPages}
      pageStart={pageStart}
      pageEnd={pageEnd}
      onPageChange={setPage}
      onPageSizeChange={(size) => {
        setPageSize(size);
        setPage(1);
      }}
    />
  );

  const viewProps: ExitQueueViewProps = {
    queue,
    headerActions,
    filters: filterRow,
    advancedFilters,
    items,
    total: pagination.total,
    loading,
    error,
    denied,
    stale,
    lastUpdatedAt,
    onRetry: () => void refresh(),
    hasAnyFilter,
    columns,
    sort,
    onSort: toggleSort,
    expandedKey,
    onToggleRow: (process) => setExpandedKey((current) => (current === process.id ? null : process.id)),
    renderDetail,
    pager,
    focus,
    onFocus: (next) => setFocus((current) => (current?.key === next.key ? null : next)),
    onClearFocus: () => setFocus(null),
    yardId: yardFilter,
    otherQueueLink,
    today,
  };

  return (
    <section className="page-stack work-orders-page">
      <ExitQueueViewB {...viewProps} />
    </section>
  );
}

/** Detalhe da linha (abre embaixo): veículo, a saída e de onde saiu; ações conforme o perfil. */
function ExitRowDetail({ process, queue, yardName }: { readonly process: ProcessListItem; readonly queue: ExitQueue; readonly yardName: string | null }) {
  const exit = process.exit;
  const field = (label: string, value: ReactNode) => (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{value}</span>
    </div>
  );
  const days = daysUntilExit(process.enteredAt, exit?.exitAt);
  const isProtected = exit !== null && exit !== undefined && exit.kind !== "JUDICIAL" && exit.destinationType === null;
  const judicial = exit?.kind === "JUDICIAL";
  return (
    <div className="pat-ab-detail-content" data-detalhe-de={process.id}>
      <div className="pat-ab-detail-grid saida-detalhe-grid">
        <div className="pat-ab-detail-col">
          <strong>Veículo</strong>
          {field("Chassi", process.vehicleChassis || "Não informado")}
          {field("Marca / modelo", vehicleText(process))}
          {field("Cor", process.vehicleColor || "Não informada")}
          {field("Documento de remoção", process.removalDocumentNumber || "Não informado")}
        </div>
        {judicial ? (
          <div className="pat-ab-detail-col">
            <strong>Ordem judicial</strong>
            {field("Nº do processo", exit?.courtCaseNumber ? <span className="pat-mono">{exit.courtCaseNumber}</span> : "Não informado")}
            {field("Vara · oficial · documento", [exit?.courtName, exit?.officerName, exit?.orderReference].filter(Boolean).join(" · ") || "Não informado")}
            {field("Data da saída", exit ? formatDateTime(exit.exitAt) : "—")}
            {queue === "judicial" ? field("Débito na saída", exit?.debtOpenAmount === undefined ? "Seu perfil não vê valores" : exit.debtOpenAmount === null ? "Não informado" : formatMoney(exit.debtOpenAmount, "BRL")) : null}
            {field("Termo de liberação", process.termIssued ? "Emitido" : "A emitir")}
          </div>
        ) : (
          <div className="pat-ab-detail-col">
            <strong>Saída</strong>
            {isProtected ? (
              <>
                {field("Data da saída", exit ? formatDateTime(exit.exitAt) : "—")}
                <p className="pat-ab-detail-note pat-processes-style-02419cff" >
                  <Lock size={12} aria-hidden="true" /> O destino e o motivo desta saída são protegidos. Quem tem permissão vê na ficha do processo.
                </p>
              </>
            ) : (
              <>
                {field("Destino", exit?.destinationLabel ?? "—")}
                {field("Data da saída", exit ? formatDateTime(exit.exitAt) : "—")}
                {field("Motivo", exit?.reason ?? "Não informado")}
              </>
            )}
          </div>
        )}
        <div className="pat-ab-detail-col">
          <strong>De onde saiu</strong>
          {field("Pátio", yardName ?? "Sem pátio")}
          {field("Entrada", process.enteredAt ? formatDate(process.enteredAt) : "Não informada")}
          {field("Dias no pátio", days === null ? "—" : `${days} dia(s)`)}
          {field("Diárias", exit ? `pararam de contar em ${formatDate(exit.exitAt)}` : "—")}
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        <Link to={`/patios/processos/${process.id}`} className="pat-btn pat-btn--primary">
          Abrir ficha do processo
        </Link>
        <span className="pat-ab-detail-note">
          {queue === "judicial"
            ? "O número do processo e a vara só aparecem para quem vê as ordens judiciais."
            : "A saída não se desfaz pela tela: ela fica registrada na história do processo."}
        </span>
      </div>
    </div>
  );
}
