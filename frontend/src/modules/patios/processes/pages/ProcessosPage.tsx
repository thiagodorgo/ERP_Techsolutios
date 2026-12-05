import { ArrowRight, FileStack, Landmark, Plus, RefreshCw, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import {
  ColumnSelector,
  DEFAULT_PAGE_SIZE,
  DenseListPagination,
  DenseTable,
  PAGE_SIZE_OPTIONS,
  columnPrefsStorageKey,
  readColumnPrefs,
  resolveVisibleColumns,
  toggleColumn,
  writeScreenColumns,
} from "../../../../components/dense-list";
import type { DenseColumn, DenseListSort } from "../../../../components/dense-list";
import { Alert, Button, Card, EmptyState, Input, SearchBar, Select, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { KpiStatCard } from "../../../../components/patterns";
import { useFinancialInstitutions } from "../../../registry/financial-institutions/useFinancialInstitutions";
import { listYardsFromApi } from "../../yards/yards.service";
import type { YardItem } from "../../yards/yards.types";
import { listVehicleTypesFromApi } from "../../../registry/vehicle-types/vehicle-types.service";
import type { VehicleTypeItem } from "../../../registry/vehicle-types/vehicle-types.types";
import { NovoProcessoModal } from "../components/NovoProcessoModal";
import { ProcessStatusChip } from "../components/ProcessStatusChip";
import { formatDate, getVehicleLabel, STATUS_OPTIONS } from "../processes.adapter";
import {
  PROCESS_ALTERNATE_COLUMNS,
  PROCESS_COLUMN_OPTIONS,
  PROCESS_DEFAULT_COLUMNS,
  PROCESS_LIST_SCREEN_KEY,
  PROCESS_SORT_FIELD_BY_COLUMN,
  buildProcessListFilters,
  createdProcessPhotoTarget,
  queueFromSearchParam,
  showReleasedWindowNotice,
} from "../processes.list";
import { listProcessBranchOptions } from "../processes.service";
import type { ImpoundQueueFilter, ProcessBranchOption, ProcessCreateWarning, ProcessListItem, ProcessesFilters, ProcessStatusFilter } from "../processes.types";
import { useProcesses } from "../useProcesses";

// Ω5P PR-08a — Processos de custódia ligada a GET /api/v1/impound-processes. B-LEG-M01-02: a busca multi-campo,
// a fila, a situação, o pátio, a paginação (offset/limit) E a ordenação por coluna vão para o SERVIDOR — o total é o
// do servidor, a página 101+ é alcançável e clicar numa coluna ordena o estoque inteiro, não só a página. As colunas
// opcionais ficam lembradas por usuário (seletor da biblioteca). Backend é a autoridade de RBAC (403 real); a criação
// manual mínima é gated por impound:create.
const filterRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };

export function ProcessosPage() {
  const navigate = useNavigate();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const [searchParams] = useSearchParams();
  const [serverSearch, setServerSearch] = useState("");
  const [queueFilter, setQueueFilter] = useState<ImpoundQueueFilter>(() => queueFromSearchParam(searchParams.get("fila")));
  const [statusFilter, setStatusFilter] = useState<ProcessStatusFilter>("all");
  const [yardFilter, setYardFilter] = useState("");
  const [sectorFilter, setSectorFilter] = useState("");
  const [vehicleTypeFilter, setVehicleTypeFilter] = useState("");
  const [financialInstitutionFilter, setFinancialInstitutionFilter] = useState(() => searchParams.get("financeira") ?? "");
  const [financedOnly, setFinancedOnly] = useState(() => searchParams.get("financiado") === "sim" || Boolean(searchParams.get("financeira")));
  const [authorityFilter, setAuthorityFilter] = useState("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [missingRequiredEntryPhotos, setMissingRequiredEntryPhotos] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [createWarnings, setCreateWarnings] = useState<readonly ProcessCreateWarning[]>([]);
  const [sort, setSort] = useState<DenseListSort | null>({ key: "enteredAt", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  // Filtro ou ordenação trocados → volta para a primeira página (o servidor é a fonte da página).
  useEffect(() => {
    setPage(1);
  }, [serverSearch, queueFilter, statusFilter, yardFilter, sectorFilter, vehicleTypeFilter, financialInstitutionFilter, financedOnly, authorityFilter, periodStart, periodEnd, missingRequiredEntryPhotos, sort]);

  // B-LEG-M01-02 — filtros, PAGINAÇÃO e ORDENAÇÃO vão para o servidor (processes.list.ts monta offset e sort_by).
  const filters = useMemo<ProcessesFilters>(
    () =>
      buildProcessListFilters({
        queue: queueFilter,
        status: statusFilter,
        yardId: yardFilter,
        branchId: sectorFilter,
        vehicleTypeId: vehicleTypeFilter,
        financialInstitutionId: financialInstitutionFilter || undefined,
        financed: financedOnly ? true : undefined,
        search: serverSearch,
        authority: authorityFilter,
        periodStart,
        periodEnd,
        missingRequiredEntryPhotos,
        sort,
        page,
        pageSize,
      }),
    [statusFilter, yardFilter, sectorFilter, vehicleTypeFilter, financialInstitutionFilter, financedOnly, queueFilter, serverSearch, authorityFilter, periodStart, periodEnd, missingRequiredEntryPhotos, sort, page, pageSize],
  );
  const { items, pagination, loading, error, refresh } = useProcesses(filters);
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [yards, setYards] = useState<YardItem[]>([]);
  const [vehicleTypes, setVehicleTypes] = useState<VehicleTypeItem[]>([]);
  const [sectors, setSectors] = useState<readonly ProcessBranchOption[]>([]);
  const canReadFinancialInstitutions = can("financial_institutions:read");
  const { items: financialInstitutions } = useFinancialInstitutions({ enabled: canReadFinancialInstitutions });

  const canCreate = can("impound:create");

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
    if (!activeContext) return;
    let active = true;
    void listYardsFromApi(context, { limit: 100 }).then((data) => {
      if (active) setYards(data.items);
    });
    void listVehicleTypesFromApi(context, { limit: 100, isActive: "active" }).then((data) => {
      if (active) setVehicleTypes(data.items);
    });
    // B-LEG-M12-12b — setores do recorte para o filtro. Sem resposta, o filtro fica só com "Todos os setores".
    void listProcessBranchOptions(context)
      .then((data) => {
        if (active) setSectors(data.sectors);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeContext, context]);

  const yardNameById = useMemo(() => new Map(yards.map((yard) => [yard.id, yard.name])), [yards]);
  const vehicleTypeNameById = useMemo(() => new Map(vehicleTypes.map((item) => [item.id, item.name])), [vehicleTypes]);

  // Colunas visíveis lembradas por USUÁRIO (chave por organização + usuário, no molde da aparência pessoal).
  const columnPrefsKey = columnPrefsStorageKey(activeContext?.tenantId, session?.user?.id);
  const [visibleColumns, setVisibleColumns] = useState<readonly string[]>(() =>
    resolveVisibleColumns(readColumnPrefs(columnPrefsKey), PROCESS_LIST_SCREEN_KEY, PROCESS_COLUMN_OPTIONS, PROCESS_DEFAULT_COLUMNS),
  );
  useEffect(() => {
    setVisibleColumns(resolveVisibleColumns(readColumnPrefs(columnPrefsKey), PROCESS_LIST_SCREEN_KEY, PROCESS_COLUMN_OPTIONS, PROCESS_DEFAULT_COLUMNS));
  }, [columnPrefsKey]);
  const chooseColumns = useCallback(
    (next: readonly string[]) => {
      const resolved = resolveVisibleColumns({ [PROCESS_LIST_SCREEN_KEY]: next }, PROCESS_LIST_SCREEN_KEY, PROCESS_COLUMN_OPTIONS, PROCESS_DEFAULT_COLUMNS);
      setVisibleColumns(resolved);
      writeScreenColumns(columnPrefsKey, PROCESS_LIST_SCREEN_KEY, resolved);
    },
    [columnPrefsKey],
  );

  // Filtros, paginação e ordenação já foram aplicados no SERVIDOR: a tabela mostra a página como ela veio. Só as
  // colunas com campo ordenável no servidor (PROCESS_SORT_FIELD_BY_COLUMN) têm cabeçalho clicável.
  const allColumns = useMemo<DenseColumn<ProcessListItem>[]>(() => [
    {
      key: "vehicle",
      header: "Identificação",
      sortable: true,
      render: (process) => (
        <Link to={`/patios/processos/${process.id}`} aria-label={`Abrir o dossiê do processo ${getVehicleLabel(process)}`}>
          <strong>{getVehicleLabel(process)}</strong>
        </Link>
      ),
    },
    {
      key: "chassis",
      header: "N. Chassi",
      render: (process) => process.vehicleChassis || <span style={mutedStyle}>—</span>,
    },
    {
      key: "brand",
      header: "Fabricante",
      sortable: true,
      render: (process) => process.vehicleBrand || <span style={mutedStyle}>—</span>,
    },
    {
      key: "model",
      header: "Modelo",
      sortable: true,
      render: (process) => process.vehicleModel || <span style={mutedStyle}>—</span>,
    },
    {
      key: "color",
      header: "Cor",
      sortable: true,
      render: (process) => process.vehicleColor || <span style={mutedStyle}>—</span>,
    },
    {
      key: "vehicleType",
      header: "Tipo",
      render: (process) => process.vehicleTypeId ? vehicleTypeNameById.get(process.vehicleTypeId) ?? "Tipo de veículo" : <span style={mutedStyle}>—</span>,
    },
    {
      key: "removalDocument",
      header: "Documento de remoção",
      render: (process) => process.removalDocumentNumber || <span style={mutedStyle}>—</span>,
    },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      render: (process) => <ProcessStatusChip status={process.status} label={process.statusLabel} />,
    },
    {
      key: "yard",
      header: "Pátio",
      render: (process) => (process.yardId ? yardNameById.get(process.yardId) ?? "Pátio" : <span style={mutedStyle}>Sem pátio</span>),
    },
    {
      key: "sectorUop",
      header: "Setor · UOP",
      render: (process) => {
        const label = sectorUopLabel(process);
        return label ? <span title={label}>{label}</span> : <span style={mutedStyle}>—</span>;
      },
    },
    {
      key: "enteredAt",
      header: "Entrada",
      sortable: true,
      tabular: true,
      render: (process) => (process.enteredAt ? formatDate(process.enteredAt) : <span style={mutedStyle}>—</span>),
    },
    {
      key: "releasedAt",
      header: "Saída",
      tabular: true,
      render: (process) => (process.releasedAt ? formatDate(process.releasedAt) : <span style={mutedStyle}>—</span>),
    },
    {
      key: "entryCount",
      header: "Ent.",
      align: "right",
      tabular: true,
      render: (process) =>
        typeof process.entryCount === "number" ? (
          <span title={`${process.entryCount} passagem(ns) deste veículo pela organização`}>{process.entryCount}</span>
        ) : (
          <span style={mutedStyle}>—</span>
        ),
    },
    {
      key: "authority",
      header: "Autoridade solicitante",
      sortable: true,
      render: (process) => process.originAuthority || <span style={mutedStyle}>—</span>,
    },
    {
      key: "actions",
      header: "Ações",
      render: (process) => (
        <div className="work-orders-row-actions" onClick={(event) => event.stopPropagation()}>
          <Link to={`/patios/processos/${process.id}`} className="ui-button ui-button--secondary ui-button--sm" aria-label={`Abrir o dossiê do processo ${getVehicleLabel(process)}`}>
            <ArrowRight size={14} aria-hidden /> Abrir dossiê
          </Link>
        </div>
      ),
    },
  ], [yardNameById, vehicleTypeNameById]);

  const columns = useMemo(() => {
    const visible = new Set(visibleColumns);
    return allColumns.filter((column) => visible.has(column.key));
  }, [allColumns, visibleColumns]);

  const toggleSort = useCallback((key: string) => {
    if (!PROCESS_SORT_FIELD_BY_COLUMN[key]) return;
    setSort((current) => (current && current.key === key && current.dir === "asc" ? { key, dir: "desc" } : { key, dir: "asc" }));
  }, []);

  const totalPages = Math.max(1, Math.ceil(pagination.total / pageSize));
  const pageStart = pagination.total === 0 ? 0 : (page - 1) * pageSize + 1;
  const pageEnd = Math.min(page * pageSize, pagination.total);

  const hasAnyFilter = serverSearch.trim().length > 0 || queueFilter !== "all" || statusFilter !== "all" || yardFilter.length > 0 || sectorFilter.length > 0 || vehicleTypeFilter.length > 0 || financialInstitutionFilter.length > 0 || financedOnly || authorityFilter.trim().length > 0 || periodStart.length > 0 || periodEnd.length > 0 || missingRequiredEntryPhotos;

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading page-heading--row">
        <div>
          <span>Pátios</span>
          <h1>
            <FileStack size={20} aria-hidden style={{ verticalAlign: "-3px", marginRight: 6 }} /> Processos de custódia
          </h1>
          <p>Veículos sob custódia da organização — situação, pátio, data de entrada e autoridade solicitante de cada processo.</p>
        </div>
        <div className="work-orders-actions">
          <SearchBar value={serverSearch} onChange={setServerSearch} placeholder="Buscar por placa, chassi, RENAVAM, documento, fabricante, modelo ou cor…" />
          {canCreate ? (
            <Button type="button" onClick={() => setModalOpen(true)}>
              <Plus size={16} aria-hidden /> Novo processo
            </Button>
          ) : null}
        </div>
      </header>

      {error ? (
        <Alert title="Não foi possível carregar os processos" tone="warning">
          {error}{" "}
          <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>
            <RefreshCw size={14} aria-hidden /> Tentar novamente
          </Button>
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--5">
        <KpiStatCard icon={Landmark} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={financedOnly ? pagination.total : canReadFinancialInstitutions ? financialInstitutions.reduce((sum, item) => sum + item.processCount, 0) : "—"} label="Financiados" hint={financedOnly ? "processos financiados na lista · clique para tirar o filtro" : "em pátio · clique para filtrar a lista"} pressed={financedOnly} onClick={() => { setFinancedOnly((current) => !current); if (financedOnly) setFinancialInstitutionFilter(""); }} />
      </div>
      {financedOnly ? (
        <div className="pat-filtro-chip-bar">
          <span className="pat-filtro-chip">
            {financialInstitutionFilter ? `Financiados · ${financialInstitutions.find((item) => item.id === financialInstitutionFilter)?.name ?? "financeira escolhida"}` : "Financiados"}
            <button type="button" aria-label="Limpar o filtro de financiados" onClick={() => { setFinancedOnly(false); setFinancialInstitutionFilter(""); }}><X size={11} aria-hidden /></button>
          </span>
        </div>
      ) : null}

      <div style={filterRowStyle}>
        <Select label="Fila" value={queueFilter} onChange={(event) => setQueueFilter(event.target.value as ImpoundQueueFilter)}>
          <option value="all">Todas as filas</option>
          <option value="in_yard">Em pátio</option>
          <option value="released">Liberados</option>
        </Select>
        <Select label="Situação" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as ProcessStatusFilter)}>
          <option value="all">Todas as situações</option>
          {STATUS_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
        <Select label="Pátio" value={yardFilter} onChange={(event) => setYardFilter(event.target.value)}>
          <option value="">Todos os pátios</option>
          {yards.map((yard) => (
            <option key={yard.id} value={yard.id}>
              {yard.name}
            </option>
          ))}
        </Select>
        <Select label="Setor" value={sectorFilter} onChange={(event) => setSectorFilter(event.target.value)}>
          <option value="">Todos os setores</option>
          {sectors.map((sector) => (
            <option key={sector.id} value={sector.id}>{sector.name}</option>
          ))}
        </Select>
        <Select label="Tipo de veículo" value={vehicleTypeFilter} onChange={(event) => setVehicleTypeFilter(event.target.value)}>
          <option value="">Todos os tipos</option>
          {vehicleTypes.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </Select>
        {canReadFinancialInstitutions ? <Select label="Financeira" value={financialInstitutionFilter} onChange={(event) => { setFinancialInstitutionFilter(event.target.value); setFinancedOnly(Boolean(event.target.value)); }}>
          <option value="">Todas as financeiras</option>
          {financialInstitutions.filter((item) => item.isActive || item.id === financialInstitutionFilter).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select> : null}
        <Input label="Autoridade" value={authorityFilter} onChange={(event) => setAuthorityFilter(event.target.value)} placeholder="Autoridade solicitante" />
        <Input type="date" label="Período (de)" value={periodStart} onChange={(event) => setPeriodStart(event.target.value)} />
        <Input type="date" label="Período (até)" value={periodEnd} onChange={(event) => setPeriodEnd(event.target.value)} />
        <label className="ui-field ui-field--checkbox">
          <span>Fotos obrigatórias</span>
          <span><input type="checkbox" checked={missingRequiredEntryPhotos} onChange={(event) => setMissingRequiredEntryPhotos(event.target.checked)} /> Sem foto obrigatória</span>
        </label>
        <ColumnSelector
          options={PROCESS_COLUMN_OPTIONS}
          visible={visibleColumns}
          onToggle={(columnKey) => chooseColumns(toggleColumn(visibleColumns, PROCESS_COLUMN_OPTIONS, columnKey))}
          presets={[
            { label: "Visão principal", columns: PROCESS_DEFAULT_COLUMNS },
            { label: "Visão alternativa", columns: PROCESS_ALTERNATE_COLUMNS },
          ]}
          onPreset={chooseColumns}
        />
      </div>

      {createWarnings.length > 0 ? (
        <Alert title="Processo criado, sem tarifa vigente" tone="warning">
          {createWarnings.map((warning) => warning.message).join(" ")} A diária não será calculada até alguém cadastrar a tarifa.{" "}
          <Button type="button" size="sm" variant="ghost" onClick={() => setCreateWarnings([])}>
            Fechar aviso
          </Button>
        </Alert>
      ) : null}

      {showReleasedWindowNotice(queueFilter, periodStart, periodEnd) ? (
        <p style={mutedStyle}>A fila Liberados mostra as saídas dos últimos 3 meses por padrão. Informe um período para consultar saídas fora dessa janela.</p>
      ) : null}

      <Card
        title="Processos"
        action={
          <span style={countStyle}>
            {pagination.total} registro(s)
          </span>
        }
      >
        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && !error && pagination.total === 0 ? (
          <EmptyState
            title="Nenhum processo de custódia"
            detail={hasAnyFilter ? "Ajuste a busca, a situação ou o pátio para encontrar processos." : "Os processos nascem da solicitação de remoção da autoridade. Você também pode registrar um processo manualmente."}
          />
        ) : null}

        {!error && pagination.total > 0 ? (
          <>
            <DenseTable rows={items} keyForRow={(process) => process.id} columns={columns} sort={sort} onSort={toggleSort} />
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
          </>
        ) : null}
      </Card>

      {modalOpen ? (
        <NovoProcessoModal
          context={context}
          onClose={() => setModalOpen(false)}
          onCreated={(created, warnings) => {
            setModalOpen(false);
            setCreateWarnings(warnings);
            if (created) navigate(createdProcessPhotoTarget(created.id));
            else void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

// B-LEG-M12-12b — "Setor · UOP" da lista: os nomes que o servidor resolve; sem UOP, só o setor.
export function sectorUopLabel(process: Pick<ProcessListItem, "branchName" | "uopName">): string | null {
  const parts = [process.branchName, process.uopName].filter((part): part is string => Boolean(part && part.trim()));
  return parts.length > 0 ? parts.join(" · ") : null;
}

export default ProcessosPage;
