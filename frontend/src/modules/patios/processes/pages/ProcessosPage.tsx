import { useCompactOperationalTable } from "../../../../hooks/useCompactOperationalTable";
import { AlertTriangle, FileSpreadsheet, Filter, Landmark, PackageCheck, Plus, Printer, Truck, UserRoundX, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import {
  ColumnSelector,
  DenseListPagination,
  PAGE_SIZE_OPTIONS,
  toggleColumn,
} from "../../../../components/dense-list";
import type { DenseColumn, DenseListSort } from "../../../../components/dense-list";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import { KpiStatCard, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Input, Select } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { canAccessExitQueue, canAccessProcessReport } from "../../../../layouts/appSidebarNav";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { QrLabelPrintAction } from "../qr-label/QrLabelPrintAction";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useAccountColumns } from "../../../account/useAccountColumns";
import { useNavigationMenu } from "../../../navigation/useNavigationMenu";
import { NfseRowNotes } from "../../../finance/fiscal-documents/components/NfsePrintAction";
import { FISCAL_INDICATOR_LABEL, fiscalIndicatorOf, useFiscalProcessSummaries } from "../../../finance/fiscal-documents/useFiscalProcessSummaries";
import { useFinancialInstitutions } from "../../../registry/financial-institutions/useFinancialInstitutions";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";
import { useDefaultYardFilter } from "../../../account/default-yard";
import { listYardsFromApi } from "../../yards/yards.service";
import { readAllPages } from "../../../../services/api/read-all-pages";
import { listVehicleTypesFromApi } from "../../../registry/vehicle-types/vehicle-types.service";
import { formatMoney } from "../../charges/charges.adapter";
import { NovoProcessoModal } from "../components/NovoProcessoModal";
import { getEntryOptions, type EntryOption } from "../entry-options.service";
import { PreEntradaModal } from "../components/PreEntradaModal";
import { ProcessStatusChip } from "../components/ProcessStatusChip";
import { ManualNotesDetail, NfseLinesDetail, NfseSummaryCards } from "../components/NfseListPanel";
import { NFSE_FILTER_LABELS, nfseCellText } from "../nfse-list";
import { IndicatorCard } from "../components/aparencias/processosLista.shared";
import type { ListFocus, ProcessosViewProps } from "../components/aparencias/processosLista.shared";
import { ProcessosViewB } from "../components/aparencias/ProcessosViewB";
import { YardTransfersPanel } from "../components/YardTransfersPanel";
import { createWarningText, declaredEntryText, formatCount, formatDate, formatDateTime, getVehicleLabel, STATUS_OPTIONS } from "../processes.adapter";
import {
  AWAITING_RECEIPT_FILTERS,
  AWAITING_RECEIPT_LABEL,
  AWAITING_RECEIPT_REPLACED_COLUMNS,
  DELIVERED_BY_UNKNOWN,
  NO_RESTRICTION_DETAIL,
  NO_RESTRICTION_TEXT,
  NO_RESTRICTION_TITLE,
  PROCESS_ALTERNATE_COLUMNS,
  PROCESS_COLUMN_OPTIONS,
  PROCESS_DEFAULT_COLUMNS,
  PROCESS_LIST_SCREEN_KEY,
  PROCESS_SORT_FIELD_BY_COLUMN,
  RESTRICTION_FILTER_OPTIONS,
  applyListFocus,
  buildProcessListFilters,
  createdProcessPhotoTarget,
  daysSince,
  receiptSection,
  restrictionFilterFromValue,
  showReleasedWindowNotice,
} from "../processes.list";
import { getProcessFiltersPreference, listProcessBranchOptions, listProcessesFromApi, saveProcessFiltersPreference } from "../processes.service";
import type { ImpoundQueueFilter, PersonGap, ProcessBranchOption, ProcessBranchOptions, ProcessCreateWarning, ProcessListItem, ProcessesFilters, ProcessRestrictionFilter, ProcessStatusFilter } from "../processes.types";
import { useProcessCounts, useProcesses } from "../useProcesses";
import { towDriversOf, useRemovalPartyOptions, withSupplier } from "../removal-parties";
import type { PartyOption } from "../removal-parties";
import { focusFromCardKey, readProcessListUrl, writeProcessListUrl } from "../processes.url";
import type { ProcessListUrlState } from "../processes.url";
import { downloadProcessSheet } from "../process-sheet.service";
import { saveReportFile } from "../../../process-reports/process-reports.service";

// Ω5P PR-08a — Processos de custódia ligada a GET /api/v1/impound-processes. B-LEG-M01-02: a busca multi-campo,
// a fila, a situação, o pátio, a paginação (offset/limit) E a ordenação por coluna vão para o SERVIDOR — o total é o
// do servidor, a página 101+ é alcançável e clicar numa coluna ordena o estoque inteiro, não só a página. As colunas
// opcionais ficam lembradas por usuário (seletor da biblioteca). Backend é a autoridade de RBAC (403 real); a criação
// manual mínima é gated por impound:create.
//
// B-CONFIGURACOES-USUARIO (F7) — a tela tem um só desenho. Este arquivo é o CONTÊINER: estado, filtros, consultas,
// colunas e o detalhe da linha; a vista só desenha. A linha tem uma altura, sem botão, e abre o detalhe embaixo com as
// propriedades e as ações (D-PADRAO-BLOCOS-CLICAVEIS). A restrição vai em texto, com o neutro "Nada registrado" quando o
// servidor não tem nenhuma (nunca "sem restrição", T-03).
const COMPACT_PROCESS_COLUMNS = ["model", "status", "yard", "enteredAt"] as const;

/** Filtro com o cadastro inteiro (inativo também: há processo antigo dele). O escolhido nunca some da caixa. */
function PartyFilterSelect({ label, all, value, status, items, onChange }: { readonly label: string; readonly all: string; readonly value: string; readonly status: "loading" | "ready" | "error"; readonly items: readonly PartyOption[]; readonly onChange: (id: string) => void }) {
  return (
    <Select label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{status === "loading" ? "Carregando…" : status === "error" ? "Lista indisponível" : all}</option>
      {value && !items.some((item) => item.id === value) ? <option value={value}>{label} escolhido</option> : null}
      {items.map((item) => <option key={item.id} value={item.id}>{item.active ? item.name : `${item.name} (inativo)`}</option>)}
    </Select>
  );
}

/** Valor de `patio` no endereço quando a pessoa tem pátio padrão e escolheu ver todos. */
const ALL_YARDS = "todos";

export function ProcessosPage() {
  const navigate = useNavigate();
  const { session } = useAuth();
  const menu = useNavigationMenu();
  const { activeContext } = useTenantContext();
  const { can, permissions } = usePermissions();
  const [searchParams, setSearchParams] = useSearchParams();
  // "Hoje" fixo da montagem: as janelas de período das contagens não mudam a cada render.
  const today = useMemo(() => new Date(), []);
  // O que estava filtrado volta do endereço (volta da ficha, link direto, voltar do navegador).
  const [initial] = useState(() => readProcessListUrl(searchParams));
  const [showFilters, setShowFilters] = useState(false);
  const [serverSearch, setServerSearch] = useState(initial.search);
  const [queueFilter, setQueueFilter] = useState<ImpoundQueueFilter>(initial.queue);
  const [statusFilter, setStatusFilter] = useState<ProcessStatusFilter>(initial.status);
  const [restrictionFilter, setRestrictionFilter] = useState<ProcessRestrictionFilter>(initial.restriction);
  const [yardFilter, setYardFilter] = useState(initial.yardId);
  const [sectorFilter, setSectorFilter] = useState(initial.sectorId);
  const [uopFilter, setUopFilter] = useState(initial.uopId);
  const [partyFilter, setPartyFilter] = useState({ supplierId: initial.supplierId, towDriverId: initial.towDriverId });
  const [vehicleTypeFilter, setVehicleTypeFilter] = useState(initial.vehicleTypeId);
  const [financialInstitutionFilter, setFinancialInstitutionFilter] = useState(initial.financialInstitutionId);
  const [financedOnly, setFinancedOnly] = useState(initial.financed);
  const [authorityFilter, setAuthorityFilter] = useState(initial.authority);
  const [periodStart, setPeriodStart] = useState(initial.periodStart);
  const [periodEnd, setPeriodEnd] = useState(initial.periodEnd);
  const [missingRequiredEntryPhotos, setMissingRequiredEntryPhotos] = useState(initial.missingPhotos);
  const [personGap, setPersonGap] = useState<PersonGap | null>(initial.personGap);
  const [personPreferenceError, setPersonPreferenceError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [preentryOpen, setPreentryOpen] = useState(false);
  const [createWarnings, setCreateWarnings] = useState<readonly ProcessCreateWarning[]>([]);
  const [sort, setSort] = useState<DenseListSort | null>(initial.sort);
  const [page, setPage] = useState(initial.page);
  const [pageSize, setPageSize] = useState(initial.pageSize);
  // Indicador, bloco, barra ou pátio clicado: a lista mostra o universo da MESMA consulta que deu o número.
  const [focus, setFocus] = useState<ListFocus | null>(() => panelFocusFromSearchParams(searchParams) ?? focusFromCardKey(searchParams.get("cartao"), today, "B"));
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const [yards, setYards] = useState<readonly EntryOption[]>([]);
  // Pátio padrão da pessoa: só quando o endereço chegou sem filtro nenhum. "Todos os pátios" escolhido à mão fica no
  // endereço, para a volta da ficha não religar o padrão.
  const [allYardsChosen, setAllYardsChosen] = useState(() => searchParams.get("patio") === ALL_YARDS);
  const yardIds = useMemo(() => yards.map((yard) => yard.id), [yards]);
  const { defaultYardId, markChosen } = useDefaultYardFilter({
    yardIds,
    explicit: searchParams.size > 0,
    apply: (yardId) => {
      setYardFilter(yardId);
      setUopFilter("");
      setAllYardsChosen(false);
    },
  });

  // Filtro, foco ou ordenação trocados → volta para a primeira página (o servidor é a fonte da página). Na montagem
  // nada foi trocado: a página que veio do endereço fica.
  const querySignature = JSON.stringify([serverSearch, queueFilter, statusFilter, restrictionFilter, yardFilter, sectorFilter, uopFilter, partyFilter, vehicleTypeFilter, financialInstitutionFilter, financedOnly, authorityFilter, periodStart, periodEnd, missingRequiredEntryPhotos, personGap, sort, focus]);
  const lastSignature = useRef(querySignature);
  useEffect(() => {
    if (lastSignature.current === querySignature) return;
    lastSignature.current = querySignature;
    setPage(1);
  }, [querySignature]);

  const urlState: ProcessListUrlState = {
    search: serverSearch, queue: queueFilter, status: statusFilter, restriction: restrictionFilter, yardId: yardFilter, sectorId: sectorFilter, uopId: uopFilter, ...partyFilter,
    vehicleTypeId: vehicleTypeFilter, financialInstitutionId: financialInstitutionFilter, financed: financedOnly, authority: authorityFilter,
    periodStart, periodEnd, missingPhotos: missingRequiredEntryPhotos, personGap, sort, page, pageSize,
  };
  const listParams = writeProcessListUrl(urlState, focus);
  if (allYardsChosen && !yardFilter && defaultYardId) listParams.set("patio", ALL_YARDS);
  const listQuery = listParams.toString();
  useEffect(() => {
    if (listQuery !== searchParams.toString()) setSearchParams(listQuery, { replace: true });
  }, [listQuery, searchParams, setSearchParams]);
  // A ficha recebe o endereço da lista para o "Voltar aos processos" devolver o que estava filtrado.
  const backState = useMemo(() => ({ lista: listQuery ? `?${listQuery}` : "" }), [listQuery]);
  const openProcess = useCallback((processId: string) => {
    navigate(`/patios/processos/${encodeURIComponent(processId)}`, { state: backState });
  }, [backState, navigate]);

  // B-LEG-M01-02 — filtros, PAGINAÇÃO e ORDENAÇÃO vão para o servidor (processes.list.ts monta offset e sort_by).
  const filters = useMemo<ProcessesFilters>(
    () =>
      applyListFocus(
        buildProcessListFilters({
          queue: queueFilter,
          status: statusFilter,
          restrictionType: restrictionFilter,
          yardId: yardFilter,
          branchId: sectorFilter,
          uopId: uopFilter,
          ...partyFilter,
          vehicleTypeId: vehicleTypeFilter,
          financialInstitutionId: financialInstitutionFilter || undefined,
          financed: financedOnly ? true : undefined,
          search: serverSearch,
          authority: authorityFilter,
          periodStart,
          periodEnd,
          missingRequiredEntryPhotos,
          personGap: personGap ?? undefined,
          sort,
          page,
          pageSize,
        }),
        focus?.filters ?? null,
      ),
    [statusFilter, restrictionFilter, yardFilter, sectorFilter, uopFilter, partyFilter, vehicleTypeFilter, financialInstitutionFilter, financedOnly, queueFilter, serverSearch, authorityFilter, periodStart, periodEnd, missingRequiredEntryPhotos, personGap, sort, page, pageSize, focus],
  );
  const { items, pagination, loading, error, denied, stale, lastUpdatedAt, refresh } = useProcesses(filters);
  // Os números dos cartões são relidos junto com a lista (chegada registrada, transferência, atualização sozinha).
  const [countsRevision, setCountsRevision] = useState(0);
  const reload = useCallback(
    (background?: boolean) => {
      setCountsRevision((current) => current + 1);
      return refresh(background);
    },
    [refresh],
  );
  useAutoRefresh(reload, { enabled: Boolean(activeContext) });

  const [vehicleTypes, setVehicleTypes] = useState<readonly EntryOption[]>([]);
  const [sectors, setSectors] = useState<readonly ProcessBranchOption[]>([]);
  const canReadFinancialInstitutions = can("financial_institutions:read");
  const { items: financialInstitutions } = useFinancialInstitutions({ enabled: canReadFinancialInstitutions });

  // B-NFSE-TELA (F3) — a coluna "Nota fiscal" só existe para quem lê documentos fiscais.
  const canReadFiscal = can("fiscal_documents:read");
  const columnOptions = useMemo(() => (canReadFiscal ? PROCESS_COLUMN_OPTIONS : PROCESS_COLUMN_OPTIONS.filter((option) => option.key !== "fiscal" && option.key !== "fiscalAmount")), [canReadFiscal]);

  const canCreate = can("impound:create");
  const readsYards = can("yard:read");
  const readsVehicleTypes = can("vehicle_types:read");
  const backendRoles = session?.user.backendRoles;
  const canPreentry = !menu.loading && !menu.isFallback && menu.items.some((item) => item.path === "/patios/processos") && canAccessExitQueue(permissions, backendRoles, ["impound:create"], "screen:patios.processes");
  const canReadProcess = canAccessExitQueue(permissions, backendRoles, ["impound:read"], [
    "screen:patios.processes",
    "screen:patios.processDetail",
  ]);
  useEffect(() => { if (!canPreentry) setPreentryOpen(false); }, [canPreentry]);
  const canUpdate = can("impound:update");
  const canReceive = can("impound:receive");
  const canRegisterArrival = can("impound:transition");
  const canAllocate = can("impound:allocate");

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
  const parties = useRemovalPartyOptions(context, permissions);

  const canExportSheet = can("impound:read")
    && can("screen:reports.processMovements")
    && ((can("reports:read") && can("reports:export")) || can("reports:yard_in_out"));
  const [sheetBusy, setSheetBusy] = useState(false);
  const [sheetError, setSheetError] = useState(false);
  const sheetRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    setSheetBusy(false); setSheetError(false);
    return () => { sheetRequest.current?.abort(); sheetRequest.current = null; };
  }, [context, filters, canExportSheet]);
  const exportSheet = async () => {
    if (!canExportSheet || loading || denied || error || stale || sheetRequest.current) return;
    const controller = new AbortController();
    sheetRequest.current = controller;
    setSheetBusy(true); setSheetError(false);
    try {
      const file = await downloadProcessSheet(filters, context, controller.signal);
      if (!controller.signal.aborted && sheetRequest.current === controller) saveReportFile(file);
    } catch {
      if (!controller.signal.aborted && sheetRequest.current === controller) setSheetError(true);
    } finally {
      if (sheetRequest.current === controller) { sheetRequest.current = null; setSheetBusy(false); }
    }
  };

  const paletteSource = useCallback(async (search: string) => {
    const result = await listProcessesFromApi(context, { ...filters, search, offset: 0, limit: 8 });
    if (result.source === "fallback") throw new Error(result.fallbackReason);
    return result.items.map((process) => ({
      id: process.id,
      label: [getVehicleLabel(process), process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" · "),
      open: () => navigate(`/patios/processos/${encodeURIComponent(process.id)}`, { state: { lista: listQuery ? `?${listQuery}` : "" } }),
    }));
  }, [context, filters, listQuery, navigate]);
  usePaletteSource(activeContext && canReadProcess && !denied ? paletteSource : null);

  useEffect(() => {
    // Endereço com filtro vence o filtro salvo (como em NotificacoesPage).
    if (!activeContext || searchParams.size > 0) return undefined;
    let active = true;
    void getProcessFiltersPreference(context).then((preference) => {
      if (active) setPersonGap(preference.personGap || null);
    }).catch(() => {
      if (active) setPersonPreferenceError("Não foi possível recuperar seu filtro salvo.");
    });
    return () => { active = false; };
  }, [activeContext, context]);

  useEffect(() => {
    if (!activeContext) return;
    let active = true;
    setYards([]);
    setVehicleTypes([]);
    if (readsYards) {
      void readAllPages((page) => listYardsFromApi(context, page)).then((data) => {
        if (active) setYards(data.items);
      });
    }
    if (readsVehicleTypes) {
      void readAllPages((page) => listVehicleTypesFromApi(context, { isActive: "active", ...page })).then((data) => {
        if (active) setVehicleTypes(data.items);
      });
    }
    // Sem a leitura do cadastro, quem abre processo usa as opções da abertura. Sem as duas, ficam os nomes que a lista traz.
    if (canPreentry && (!readsYards || !readsVehicleTypes)) {
      void getEntryOptions(context).then((options) => {
        if (!active) return;
        if (!readsYards) setYards(options.yards);
        if (!readsVehicleTypes) setVehicleTypes(options.vehicleTypes);
      }, () => undefined);
    }
    // B-LEG-M12-12b — setores do recorte para o filtro. Sem resposta, o filtro fica só com "Todos os setores".
    void listProcessBranchOptions(context)
      .then((data) => {
        if (active) setSectors(data.sectors);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeContext, context, canPreentry, readsYards, readsVehicleTypes]);

  // As UOPs são as do pátio escolhido; a resposta de um pátio que já mudou é descartada.
  const [uops, setUops] = useState<{ readonly yardId: string; readonly items: readonly ProcessBranchOption[]; readonly failed: boolean }>({ yardId: "", items: [], failed: false });
  useEffect(() => {
    if (!activeContext || !yardFilter) return undefined;
    let active = true;
    void listProcessBranchOptions(context, yardFilter).then(
      (data) => { if (active) setUops({ yardId: yardFilter, items: uopFilterOptions(data), failed: false }); },
      () => { if (active) setUops({ yardId: yardFilter, items: [], failed: true }); },
    );
    return () => { active = false; };
  }, [activeContext, context, yardFilter]);
  const yardUops = uops.yardId === yardFilter ? uops : null;

  const yardChoices = useListedOptions(yards, items, context.tenantId, listedYard);
  const vehicleTypeChoices = useListedOptions(vehicleTypes, items, context.tenantId, listedVehicleType);
  const yardNameById = useMemo(() => new Map(yardChoices.map((yard) => [yard.id, yard.name])), [yardChoices]);
  const vehicleTypeNameById = useMemo(() => new Map(vehicleTypeChoices.map((item) => [item.id, item.name])), [vehicleTypeChoices]);

  const narrow = useNarrowScreen("(max-width: 980px)");
  const { visibleColumns, chooseColumns, saveError: columnSaveError } = useAccountColumns({
    context, userId: session?.user?.id, screen: PROCESS_LIST_SCREEN_KEY, options: PROCESS_COLUMN_OPTIONS,
    defaults: narrow ? COMPACT_PROCESS_COLUMNS : PROCESS_DEFAULT_COLUMNS,
  });

  const fiscalColumnOn = canReadFiscal && visibleColumns.includes("fiscal");
  const pageProcessIds = useMemo(() => items.map((process) => process.id), [items]);
  const fiscalSummaries = useFiscalProcessSummaries(context, pageProcessIds, fiscalColumnOn);

  // Filtros, paginação e ordenação já foram aplicados no SERVIDOR: a tabela mostra a página como ela veio. Só as
  // colunas com campo ordenável no servidor (PROCESS_SORT_FIELD_BY_COLUMN) têm cabeçalho clicável. A linha não tem
  // botão nem link (D-PADRAO-BLOCOS-CLICAVEIS): abrir a ficha fica no detalhe.
  const allColumns = useMemo<DenseColumn<ProcessListItem>[]>(() => [
    {
      key: "vehicle",
      header: "Identificação",
      sortable: true,
      render: (process) => (
        <span className="pat-processes-ellipsis">
          <span title={getVehicleLabel(process)}>{getVehicleLabel(process)}</span>
          {(process.restrictionAlerts ?? []).length > 0 ? <AlertTriangle size={13} color="var(--color-status-escalated)" aria-label="Restrição ativa registrada" /> : null}
        </span>
      ),
    },
    {
      key: "seal",
      header: "Lacre",
      render: (process) => (process.sealNumber ? <span>{process.sealNumber}</span> : <span className="pat-vehicle-types-muted">Sem lacre</span>),
    },
    {
      key: "chassis",
      header: "N. Chassi",
      render: (process) => process.vehicleChassis || <span className="pat-vehicle-types-muted">—</span>,
    },
    {
      key: "brand",
      header: "Fabricante",
      sortable: true,
      render: (process) => process.vehicleBrand || <span className="pat-vehicle-types-muted">—</span>,
    },
    {
      key: "model",
      header: "Modelo",
      sortable: true,
      render: (process) => process.vehicleModel || <span className="pat-vehicle-types-muted">—</span>,
    },
    {
      key: "color",
      header: "Cor",
      sortable: true,
      render: (process) => process.vehicleColor || <span className="pat-vehicle-types-muted">—</span>,
    },
    {
      key: "vehicleType",
      header: "Tipo",
      render: (process) => process.vehicleTypeId ? process.vehicleTypeName ?? vehicleTypeNameById.get(process.vehicleTypeId) ?? "Tipo de veículo" : <span className="pat-vehicle-types-muted">—</span>,
    },
    {
      key: "removalDocument",
      header: "Documento de remoção",
      render: (process) => process.removalDocumentNumber || <span className="pat-vehicle-types-muted">—</span>,
    },
    {
      key: "status",
      header: "Situação",
      width: narrow ? "27%" : "146px",
      sortable: true,
      render: (process) => <ProcessStatusChip status={process.status} label={process.statusLabel} />,
    },
    {
      key: "restrictions",
      header: "Restrições",
      render: (process) => <RestrictionCell process={process} />,
    },
    {
      key: "yard",
      header: "Pátio",
      render: (process) => (process.yardId ? process.yardName ?? yardNameById.get(process.yardId) ?? "Pátio" : <span className="pat-vehicle-types-muted">Sem pátio</span>),
    },
    {
      key: "sectorUop",
      header: "Setor · UOP",
      render: (process) => {
        const label = sectorUopLabel(process);
        return label ? <span title={label}>{label}</span> : <span className="pat-vehicle-types-muted">—</span>;
      },
    },
    {
      key: "enteredAt",
      header: "Entrada",
      sortable: true,
      tabular: true,
      render: (process) => {
        if (process.enteredAt) return formatDate(process.enteredAt);
        const declared = declaredEntryText(process);
        return declared ? <span className="pat-processes-ellipsis pat-vehicle-types-muted" title={declared}>{declared}</span> : <span className="pat-vehicle-types-muted">—</span>;
      },
    },
    {
      key: "days",
      header: "Dias",
      align: "right",
      tabular: true,
      render: (process) => {
        const days = daysSince(process.enteredAt, today);
        return days === null ? <span className="pat-vehicle-types-muted">—</span> : <span title={`${days} dia(s) desde a entrada`}>{days}</span>;
      },
    },
    {
      key: "releasedAt",
      header: "Saída",
      tabular: true,
      render: (process) => (process.releasedAt ? formatDate(process.releasedAt) : <span className="pat-vehicle-types-muted">—</span>),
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
          <span className="pat-vehicle-types-muted">—</span>
        ),
    },
    {
      key: "authority",
      header: "Autoridade solicitante",
      sortable: true,
      render: (process) => process.originAuthority || <span className="pat-vehicle-types-muted">—</span>,
    },
    {
      key: "fiscal",
      header: "Nota fiscal",
      render: (process) => {
        // Liberado: o pior estado e as contagens vêm na própria linha. Fora disso, o indicador de nota do processo.
        if (process.nfse) {
          const cell = nfseCellText(process.nfse);
          return <span className="pat-processes-ellipsis" title={cell.title} data-nota-da-linha="">{cell.label}{cell.count ? <span className="pat-vehicle-types-muted">{cell.count}</span> : null}</span>;
        }
        const indicator = fiscalIndicatorOf(fiscalSummaries.get(process.id));
        if (indicator === "none") return <span className="pat-vehicle-types-muted">—</span>;
        return indicator === "available"
          ? <StatusPill sm label={FISCAL_INDICATOR_LABEL.available} bg="color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))" fg="var(--color-status-success)" />
          : <StatusPill sm label={FISCAL_INDICATOR_LABEL.in_progress} bg="color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))" fg="var(--color-status-info)" />;
      },
    },
    {
      key: "fiscalAmount",
      header: "Valor com nota",
      render: (process) => process.nfse?.withNoteAmount
        ? <span className="pat-processes-ellipsis" title={formatMoney(process.nfse.withNoteAmount, "BRL")}>{formatMoney(process.nfse.withNoteAmount, "BRL")}</span>
        : <span className="pat-vehicle-types-muted">—</span>,
    },
  ], [yardNameById, vehicleTypeNameById, today, fiscalSummaries, narrow]);

  // FP-5b — a fila dos entregues que o pátio ainda não recebeu.
  const compactTable = useCompactOperationalTable();
  const awaitingReceipt = filters.queue === "awaiting_receipt";

  // "Ações" segue no seletor como coluna travada, mas a linha não desenha botão: as ações moram no detalhe.
  const columns = useMemo(() => {
    const visible = new Set(visibleColumns);
    const chosen = allColumns.filter((column) => visible.has(column.key) && ((column.key !== "fiscal" && column.key !== "fiscalAmount") || canReadFiscal));
    if (!awaitingReceipt) return compactTable
      ? chosen.filter((column) => ["vehicle", "model", "status", "yard", "days"].includes(column.key))
      : chosen;
    // A entrega vem logo depois da identificação e fica visível qualquer que seja a escolha de colunas do usuário.
    const [vehicle, ...others] = chosen.filter((column) => !AWAITING_RECEIPT_REPLACED_COLUMNS.has(column.key));
    return [{ ...vehicle!, width: "108px" }, ...DELIVERY_COLUMNS, ...others];
  }, [allColumns, visibleColumns, canReadFiscal, awaitingReceipt, compactTable]);

  const toggleSort = useCallback((key: string) => {
    if (!PROCESS_SORT_FIELD_BY_COLUMN[key]) return;
    setSort((current) => (current && current.key === key && current.dir === "asc" ? { key, dir: "desc" } : { key, dir: "asc" }));
  }, []);

  const totalPages = Math.max(1, Math.ceil(pagination.total / pageSize));
  const pageStart = pagination.total === 0 ? 0 : (page - 1) * pageSize + 1;
  const pageEnd = Math.min(page * pageSize, pagination.total);

  const hasAnyFilter = Boolean(focus) || Boolean(personGap) || serverSearch.trim().length > 0 || queueFilter !== "all" || statusFilter !== "all" || restrictionFilter !== "" || yardFilter.length > 0 || sectorFilter.length > 0 || uopFilter.length > 0 || partyFilter.supplierId.length > 0 || partyFilter.towDriverId.length > 0 || vehicleTypeFilter.length > 0 || financialInstitutionFilter.length > 0 || financedOnly || authorityFilter.trim().length > 0 || periodStart.length > 0 || periodEnd.length > 0 || missingRequiredEntryPhotos;

  const renderDetail = (process: ProcessListItem, extra?: ReactNode) => (
    <ProcessRowDetail
      process={process}
      yardName={process.yardId ? process.yardName ?? yardNameById.get(process.yardId) ?? "Pátio" : null}
      vehicleTypeName={process.vehicleTypeId ? process.vehicleTypeName ?? vehicleTypeNameById.get(process.vehicleTypeId) ?? null : null}
      canUpdate={canUpdate}
      canAllocate={canAllocate}
      canReceive={canReceive}
      canRegisterArrival={canRegisterArrival}
      backState={backState}
      extra={
        <>
          {extra}
          {/* B-LEG-M07-06 — a coluna "Nota fiscal" abre a nota por aqui: a linha não tem botão. */}
          {fiscalColumnOn && fiscalSummaries.get(process.id)?.hasNfse ? <NfseRowNotes processId={process.id} /> : null}
          {canReadFiscal && process.nfse ? <NfseLinesDetail lines={process.nfse.lines} /> : null}
          {canReadFiscal ? <ManualNotesDetail context={context} processId={process.id} /> : null}
        </>
      }
    />
  );

  const headerActions = (
    <>
      <Button type="button" variant="secondary" aria-expanded={showFilters} aria-controls="processos-filtros" onClick={() => setShowFilters((open) => !open)}>
        <Filter size={16} aria-hidden /> Filtrar
      </Button>
      {serverSearch ? (
        <Button type="button" variant="ghost" onClick={() => setServerSearch("")}>
          <X size={16} aria-hidden /> Limpar busca por {serverSearch}
        </Button>
      ) : null}
      <ColumnSelector
        options={columnOptions}
        visible={visibleColumns}
        saveError={columnSaveError}
        onToggle={(columnKey) => chooseColumns(toggleColumn(visibleColumns, PROCESS_COLUMN_OPTIONS, columnKey))}
        presets={[
          { label: "Visão principal", columns: PROCESS_DEFAULT_COLUMNS },
          { label: "Visão alternativa", columns: PROCESS_ALTERNATE_COLUMNS },
          { label: "Visão compacta", columns: COMPACT_PROCESS_COLUMNS },
        ]}
        onPreset={(preset) => chooseColumns(canReadFiscal ? preset : [
          ...preset, ...visibleColumns.filter((key) => key === "fiscal" || key === "fiscalAmount"),
        ])}
      />
      {canAccessProcessReport(permissions, "movements") ? (
        <Link className="pat-btn" to={`/relatorios/entradas-saidas${listQuery ? `?${listQuery}` : ""}`} title="Abre Entradas e saídas com o pátio, o setor, a UOP, o tipo, o prestador, o guincheiro, a situação e o período desta lista. Sem período, mostra os últimos 30 dias.">
          <Printer size={16} aria-hidden /> Imprimir ou exportar
        </Link>
      ) : null}
      {canExportSheet ? (
        <Button type="button" variant="secondary" disabled={loading || denied || Boolean(error) || stale || sheetBusy} onClick={() => void exportSheet()}>
          <FileSpreadsheet size={16} aria-hidden /> {sheetBusy ? "Preparando Excel…" : "Gerar Excel"}
        </Button>
      ) : null}
      {canPreentry ? (
        <Button type="button" variant="secondary" onClick={() => setPreentryOpen(true)}>
          <Truck size={16} aria-hidden /> Pré-entrada
        </Button>
      ) : null}
      {canCreate ? (
        <Button type="button" onClick={() => setModalOpen(true)}>
          <Plus size={16} aria-hidden /> Novo processo
        </Button>
      ) : null}
    </>
  );

  const resetFilters = () => {
    setFocus(null);
    setServerSearch("");
    setQueueFilter("all");
    setStatusFilter("all");
    setRestrictionFilter("");
    markChosen();
    setAllYardsChosen(true);
    setYardFilter("");
    setSectorFilter("");
    setUopFilter("");
    setPartyFilter({ supplierId: "", towDriverId: "" });
    setVehicleTypeFilter("");
    setFinancialInstitutionFilter("");
    setFinancedOnly(false);
    setAuthorityFilter("");
    setPeriodStart("");
    setPeriodEnd("");
    setMissingRequiredEntryPhotos(false);
    setPersonGap(null);
    setPersonPreferenceError(null);
    void saveProcessFiltersPreference(context, null).catch(() => setPersonPreferenceError("Não foi possível limpar sua preferência."));
  };

  const listToolbar = (
    <div className="pat-processes-filter-row">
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
      {can("impound:read") && hasAnyFilter ? (
        <Button type="button" size="sm" variant="ghost" style={{ marginInlineStart: "auto" }} onClick={resetFilters}>
          Começar do zero
        </Button>
      ) : null}
    </div>
  );

  const filterRow = (
    <div id="processos-filtros" hidden={!showFilters}>
      <Card title="Filtros avançados">
        <div className="pat-processes-filter-row">
          <Select label="Restrição" value={restrictionFilter} onChange={(event) => setRestrictionFilter(restrictionFilterFromValue(event.target.value))}>
            {RESTRICTION_FILTER_OPTIONS.map((option) => (
              <option key={option.value || "todas"} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <Select label="Pátio" value={yardFilter} onChange={(event) => { markChosen(); setAllYardsChosen(!event.target.value); setYardFilter(event.target.value); setUopFilter(""); }}>
            <option value="">Todos os pátios</option>
            {yardChoices.map((yard) => (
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
          <Select label="UOP" value={uopFilter} disabled={!yardFilter || !yardUops} title={yardFilter ? undefined : "Escolha o pátio para ver as UOPs dele."} onChange={(event) => setUopFilter(event.target.value)}>
            <option value="">{!yardFilter ? "Escolha o pátio" : !yardUops ? "Carregando…" : yardUops.failed ? "Lista indisponível" : "Todas as UOPs"}</option>
            {uopFilter && !yardUops?.items.some((uop) => uop.id === uopFilter) ? <option value={uopFilter}>UOP escolhida</option> : null}
            {(yardUops?.items ?? []).map((uop) => <option key={uop.id} value={uop.id}>{uop.name}</option>)}
          </Select>
          {parties.canSuppliers ? <PartyFilterSelect label="Prestador" all="Todos os prestadores" value={partyFilter.supplierId} status={parties.status} items={parties.suppliers} onChange={(id) => setPartyFilter((current) => withSupplier(current, id, parties.towDrivers))} /> : null}
          {parties.canTowDrivers ? <PartyFilterSelect label="Guincheiro" all="Todos os guincheiros" value={partyFilter.towDriverId} status={parties.status} items={towDriversOf(parties.towDrivers, partyFilter.supplierId)} onChange={(id) => setPartyFilter((current) => ({ ...current, towDriverId: id }))} /> : null}
          <Select label="Tipo de veículo" value={vehicleTypeFilter} onChange={(event) => setVehicleTypeFilter(event.target.value)}>
            <option value="">Todos os tipos</option>
            {vehicleTypeChoices.map((item) => (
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
        </div>
      </Card>
    </div>
  );

  const notices = (
    <>
      {sheetError ? <Alert title="Não foi possível gerar a planilha" tone="danger">Atualize a lista e tente novamente.</Alert> : null}
      {createWarnings.length > 0 ? (
        <Alert title={createWarningText(createWarnings).title} tone="warning">
          {createWarnings.map((warning) => warning.message).join(" ")}{createWarningText(createWarnings).next}{" "}
          <Button type="button" size="sm" variant="ghost" onClick={() => setCreateWarnings([])}>
            Fechar aviso
          </Button>
        </Alert>
      ) : null}
      {showReleasedWindowNotice(queueFilter, periodStart, periodEnd) && !focus ? (
        <p className="pat-vehicle-types-muted">A fila Liberados mostra as saídas dos últimos 3 meses por padrão. Informe um período para consultar saídas fora dessa janela.</p>
      ) : null}
    </>
  );

  // O filtro de financiados (link do cadastro de financeiras) segue como chip removível, ao lado do foco.
  const extraChips = <>
    {serverSearch.trim() ? <span className="pat-filtro-chip">
      {serverSearch}
      <button type="button" aria-label="Limpar filtro de busca" onClick={() => setServerSearch("")}><X size={11} aria-hidden /></button>
    </span> : null}
    {financedOnly ? <span className="pat-filtro-chip">
      {financialInstitutionFilter ? `Financiados · ${financialInstitutions.find((item) => item.id === financialInstitutionFilter)?.name ?? "financeira escolhida"}` : "Financiados"}
      <button type="button" aria-label="Limpar o filtro de financiados" onClick={() => { setFinancedOnly(false); setFinancialInstitutionFilter(""); }}><X size={11} aria-hidden /></button>
    </span> : null}
    {personGap ? <span className="pat-filtro-chip">{personGap === "missing_owner" ? "Sem proprietário" : "Proprietário sem endereço"}<button type="button" aria-label="Limpar filtro de pessoa" onClick={() => setPersonGap(null)}><X size={11} aria-hidden /></button></span> : null}
    {personGap ? <Button type="button" size="sm" variant="secondary" onClick={() => void saveProcessFiltersPreference(context, personGap).catch(() => setPersonPreferenceError("Não foi possível salvar sua preferência."))}>Do seu jeito</Button> : null}
    {personPreferenceError ? <span role="alert">{personPreferenceError}</span> : null}
  </>;

  // FP-5b — a contagem da fila de recebimento e o foco da lista usam a mesma consulta do servidor.
  const receiptSpecs = useMemo(() => ({ awaitingReceipt: AWAITING_RECEIPT_FILTERS }), []);
  const { counts: receiptCounts } = useProcessCounts(receiptSpecs, true, countsRevision, yardFilter);
  const onFocus = (next: ListFocus) => setFocus((current) => (current?.key === next.key ? null : next));

  // Indicador "Financiados" do B-LEG-M12-07b: o número e o foco da lista usam a mesma consulta do servidor.
  const financedSpecs = useMemo(() => ({ financed: { queue: "in_yard" as const, financed: true } }), []);
  const { counts: financedCounts } = useProcessCounts(financedSpecs, true, countsRevision, yardFilter);
  const financedFocused = focus?.key === "financed";
  const personGapSpecs = useMemo(() => ({ missingOwner: { personGap: "missing_owner" as const }, ownerWithoutAddress: { personGap: "owner_missing_address" as const } }), []);
  const { counts: personGapCounts } = useProcessCounts(personGapSpecs, true, countsRevision, yardFilter);
  const extraIndicator =
    <KpiStatCard
      icon={Landmark}
      iconBg="var(--surface-panel-muted)"
      iconColor="var(--color-status-info)"
      value={formatCount(financedCounts.financed)}
      label="Financiados"
      hint={financedFocused ? "clique para tirar o filtro" : "em pátio · clique para filtrar a lista"}
      pressed={financedFocused}
      onClick={() => {
        setFinancedOnly(false);
        setFinancialInstitutionFilter("");
        setFocus((current) => current?.key === "financed" ? null : { key: "financed", label: "Financiados", filters: financedSpecs.financed });
      }}
    />;
  const personGapPanel = <Card title="Pessoas na lista"><div className="pat-kpi-row" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
    <KpiStatCard icon={UserRoundX} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-warning)" value={formatCount(personGapCounts.missingOwner)} label="Sem proprietário" hint="clique para filtrar" pressed={personGap === "missing_owner"} onClick={() => setPersonGap((current) => current === "missing_owner" ? null : "missing_owner")} />
    <KpiStatCard icon={UserRoundX} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-warning)" value={formatCount(personGapCounts.ownerWithoutAddress)} label="Proprietário sem endereço" hint="clique para filtrar" pressed={personGap === "owner_missing_address"} onClick={() => setPersonGap((current) => current === "owner_missing_address" ? null : "owner_missing_address")} />
  </div></Card>;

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

  const viewProps: ProcessosViewProps = {
    headerActions,
    filters: filterRow,
    listToolbar,
    notices,
    supplemental: <>
      <YardTransfersPanel context={context} onChanged={() => void reload()} />
      {personGapPanel}
      {canReadFiscal && activeContext ? (
        <NfseSummaryCards
          context={context}
          yardId={yardFilter}
          revision={countsRevision}
          active={focus?.key.startsWith("nfse:") ? focus.key.slice(5) : null}
          onToggle={(filter) => onFocus({ key: `nfse:${filter}`, label: NFSE_FILTER_LABELS[filter], filters: { nfseSituation: filter } })}
        />
      ) : null}
    </>,
    extraChips,
    // Trocar para a fila de recebimento não deixa as linhas da consulta anterior sob o filtro novo.
    items: awaitingReceipt && loading ? [] : items,
    total: pagination.total,
    loading,
    error,
    denied,
    stale,
    lastUpdatedAt,
    onRetry: () => void reload(),
    countsRevision,
    yardId: yardFilter,
    emptyTitle: awaitingReceipt ? "Nenhum veículo aguardando recebimento" : undefined,
    emptyDetail: awaitingReceipt ? "O veículo aparece aqui quando o guincho conclui a entrega no pátio." : hasAnyFilter ? "Ajuste a busca, a situação ou o pátio para encontrar processos." : "Os processos nascem da solicitação de remoção da autoridade. Você também pode registrar um processo manualmente.",
    columns,
    sort,
    onSort: toggleSort,
    expandedKey,
    onToggleRow: (process) => setExpandedKey((current) => (current === process.id ? null : process.id)),
    renderDetail,
    pager,
    focus: focus?.key.startsWith("yard:") ? { ...focus, label: `Pátio ${yardNameById.get(focus.key.slice(5)) ?? ""}`.trim() } : focus,
    onFocus,
    onClearFocus: () => {
      if (focus?.key === "panel-deeplink") {
        setPeriodStart("");
        setPeriodEnd("");
      }
      setFocus(null);
    },
    today,
    leadIndicator: (
      <IndicatorCard
        focusKey="awaitingReceipt"
        label={AWAITING_RECEIPT_LABEL}
        hint="entregue pelo guincho"
        icon={PackageCheck}
        tone="blue"
        value={receiptCounts.awaitingReceipt}
        filters={AWAITING_RECEIPT_FILTERS}
        focus={focus}
        onFocus={onFocus}
      />
    ),
    extraIndicator,
  };

  const view = <ProcessosViewB {...viewProps} />;

  return (
    <section className="page-stack work-orders-page">
      {view}

      {modalOpen ? (
        <NovoProcessoModal
          context={context}
          userId={session?.user?.id}
          onOpenProcess={openProcess}
          onClose={() => setModalOpen(false)}
          onCreated={(created, warnings) => {
            setModalOpen(false);
            if (created) {
              navigate(createdProcessPhotoTarget(created.id), {
                state: { ...backState, creationNotice: { processId: created.id, warnings } },
              });
            } else {
              setCreateWarnings(warnings);
              void reload();
            }
          }}
        />
      ) : null}

      {preentryOpen && canPreentry ? (
        <PreEntradaModal
          canOpenProcess={canReadProcess}
          key={context.tenantId}
          context={context}
          userId={session?.user?.id}
          onClose={() => setPreentryOpen(false)}
          onOpenProcess={(processId) => {
            if (canReadProcess) navigate(`/patios/processos/${encodeURIComponent(processId)}`);
          }}
          onCreated={(processId) => {
            setPreentryOpen(false);
            if (processId && canReadProcess) navigate(`/patios/processos/${encodeURIComponent(processId)}`);
            else void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

const DELIVERY_COLUMNS: readonly DenseColumn<ProcessListItem>[] = [
  { key: "deliveredAt", header: "Entregue em", tabular: true, width: "130px", render: (process) => formatDateTime(process.delivery?.deliveredAt) },
  {
    key: "deliveredBy",
    header: "Entregue por",
    width: "120px",
    render: (process) => {
      const name = process.delivery?.deliveredByName;
      return name ? <span title={name}>{name}</span> : <span className="pat-vehicle-types-muted">{DELIVERED_BY_UNKNOWN}</span>;
    },
  },
];

export function panelFocusFromSearchParams(params: URLSearchParams): ListFocus | null {
  if (params.get("origem") !== "painel") return null;
  const periodStart = params.get("periodo_de") ?? "";
  const periodEnd = params.get("periodo_ate") ?? "";
  const periodField = params.get("periodo_campo") === "saida" ? "exit" : params.get("periodo_campo") === "entrada" ? "entry" : undefined;
  if (!periodStart && !periodEnd && !periodField) return null;
  return {
    key: "panel-deeplink",
    label: periodField === "exit" ? "Saídas escolhidas no painel" : "Entradas escolhidas no painel",
    filters: { periodStart, periodEnd, ...(periodField ? { periodField } : {}) },
  };
}

/** Restrições da linha: o 1º tipo com o motivo em texto e "+N"; o hover leva todos. Vazio é neutro (T-03). */
function RestrictionCell({ process }: { readonly process: ProcessListItem }) {
  const alerts = process.restrictionAlerts ?? [];
  if (alerts.length === 0) {
    return (
      <span className="pat-vehicle-types-muted" title={NO_RESTRICTION_TITLE}>
        {NO_RESTRICTION_TEXT}
      </span>
    );
  }
  const [first] = alerts;
  return (
    <span className="pat-processes-ellipsis" title={alerts.map((item) => `${item.typeLabel} — ${item.reason}`).join("\n")}>
      <StatusPill label={first!.typeLabel} bg="color-mix(in srgb, var(--color-status-escalated) 12%, var(--surface-panel))" fg="var(--color-status-escalated)" sm />
      <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{first!.reason}</span>
      {alerts.length > 1 ? <strong className="pat-vehicle-types-muted">+{alerts.length - 1}</strong> : null}
    </span>
  );
}

const listedYard = (process: ProcessListItem) => ({ id: process.yardId, name: process.yardName });
const listedVehicleType = (process: ProcessListItem) => ({ id: process.vehicleTypeId, name: process.vehicleTypeName });

/** O cadastro lido ou, sem ele, os nomes que as linhas já trouxeram nesta organização: filtrar não pode encolher as opções. */
function useListedOptions(
  registered: readonly EntryOption[],
  items: readonly ProcessListItem[],
  tenantId: string | undefined,
  read: (process: ProcessListItem) => { readonly id: string | null | undefined; readonly name: string | null | undefined },
): readonly EntryOption[] {
  const [seen, setSeen] = useState<{ readonly tenantId: string | undefined; readonly options: readonly EntryOption[] }>({ tenantId, options: [] });
  useEffect(() => {
    setSeen((current) => {
      const kept = current.tenantId === tenantId ? current.options : [];
      const names = new Map(kept.map((option) => [option.id, option.name]));
      for (const process of items) {
        const { id, name } = read(process);
        if (id && name) names.set(id, name);
      }
      if (current.tenantId === tenantId && names.size === kept.length) return current;
      return { tenantId, options: [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")) };
    });
  }, [items, read, tenantId]);
  return registered.length > 0 ? registered : seen.tenantId === tenantId ? seen.options : [];
}

/** Detalhe da linha (abre embaixo): propriedades em três colunas e as ações conforme o perfil. */
function ProcessRowDetail({
  process,
  yardName,
  vehicleTypeName,
  canUpdate,
  canAllocate,
  canReceive,
  canRegisterArrival,
  backState,
  extra,
}: {
  readonly process: ProcessListItem;
  readonly yardName: string | null;
  readonly vehicleTypeName: string | null;
  readonly canUpdate: boolean;
  readonly canAllocate: boolean;
  readonly canReceive: boolean;
  readonly canRegisterArrival: boolean;
  readonly backState: { readonly lista: string };
  readonly extra?: ReactNode;
}) {
  const alerts = process.restrictionAlerts ?? [];
  const vehicleText = [process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" ") || "Não informado";
  const colorType = [process.vehicleColor, vehicleTypeName].filter(Boolean).join(" · ") || "Não informado";
  const field = (label: string, value: ReactNode) => (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{value}</span>
    </div>
  );
  const base = `/patios/processos/${process.id}`;
  // O ato de receber mora na ficha (chegada, vistoria e ativação); o detalhe só leva até ele.
  // O processo aberto à mão não tem entrega do guincho: a chegada dele também se registra por aqui.
  const receive = receiptSection(process.status) !== null
    && (process.status === "IN_REMOVAL" ? canRegisterArrival : Boolean(process.delivery) && canReceive);
  return (
    <div className="pat-ab-detail-content" data-detalhe-de={process.id}>
      <div className="pat-ab-detail-grid processos-detail-grid">
        <div className="pat-ab-detail-col">
          <strong>Veículo</strong>
          {field("Chassi", process.vehicleChassis || "Não informado")}
          {field("Marca/modelo", vehicleText)}
          {field("Cor · tipo", colorType)}
          {field("Documento de remoção", process.removalDocumentNumber || "Não informado")}
          {field("Financiado", process.financialInstitutionName || "Não informado")}
        </div>
        <div className="pat-ab-detail-col">
          <strong>Custódia</strong>
          {field("Pátio", yardName ?? "Sem pátio")}
          {field("Setor · UOP", sectorUopLabel(process) ?? "Não informado")}
          {process.delivery ? (
            <>
              {field("Entregue em", process.delivery.deliveredAt ? formatDateTime(process.delivery.deliveredAt) : "Não informado")}
              {field("Entregue por", process.delivery.deliveredByName ?? DELIVERED_BY_UNKNOWN)}
            </>
          ) : null}
          {process.receptionPending ? (
            <>
              {field("Pendência", process.receptionPending.reason)}
              {process.receptionPending.actorName ? field("Registrada por", process.receptionPending.actorName) : null}
              {field("Registrada em", formatDateTime(process.receptionPending.recordedAt))}
            </>
          ) : null}
          {field("Entrada", process.enteredAt ? formatDate(process.enteredAt) : declaredEntryText(process) ?? "Não informada")}
          {field("Autoridade", process.originAuthority || "Não informada")}
          {field("Lacre", process.sealNumber || "Sem lacre")}
          {process.delivery && !process.enteredAt ? (
            <p className="pat-ab-detail-note" style={{ margin: "6px 0 0" }}>A entrada e as diárias só começam quando o pátio registra a chegada.</p>
          ) : null}
        </div>
        <div className="pat-ab-detail-col">
          <strong>Restrições ativas</strong>
          {alerts.length === 0 ? (
            <p className="pat-ab-detail-note" style={{ margin: 0 }}>{NO_RESTRICTION_DETAIL}</p>
          ) : (
            <>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {alerts.map((item, index) => (
                  <li key={`${item.type}-${index}`}>{`${item.typeLabel} — ${item.reason}`}</li>
                ))}
              </ul>
              <p className="pat-ab-detail-note" style={{ margin: "6px 0 0" }}>O número do processo judicial e a origem de cada restrição ficam na ficha do processo.</p>
            </>
          )}
        </div>
      </div>
      {extra}
      <div className="pat-ab-detail-actions">
        {receive ? (
          <Link to={`${base}?acao=receber`} state={backState} className="pat-btn pat-btn--primary">
            {process.status === "IN_REMOVAL" ? "Registrar chegada ao pátio" : "Continuar o recebimento"}
          </Link>
        ) : null}
        <Link to={base} state={backState} className={receive ? "pat-btn" : "pat-btn pat-btn--primary"}>
          Abrir ficha do processo
        </Link>
        {canAllocate ? (
          <Link to={`${base}?acao=mover-vaga`} state={backState} className="pat-btn">
            Escolher vaga
          </Link>
        ) : null}
        {canUpdate && process.status !== "IN_REMOVAL" ? (
          <Link to={`${base}?acao=corrigir`} state={backState} className="pat-btn">
            Corrigir dados
          </Link>
        ) : null}
        <QrLabelPrintAction processId={process.id} plate={process.vehiclePlate} />
      </div>
    </div>
  );
}

// O filtro acha o processo novo (unidade de Órgãos e unidades) e o antigo (UOP do cadastro de Filiais).
export function uopFilterOptions(options: ProcessBranchOptions): readonly ProcessBranchOption[] {
  return [...options.uops, ...(options.formerUops ?? []).map((uop) => ({ id: uop.id, name: `${uop.name} (processos antigos)` }))];
}

// B-LEG-M12-12b — "Setor · UOP" da lista: os nomes que o servidor resolve; sem UOP, só o setor.
export function sectorUopLabel(process: Pick<ProcessListItem, "branchName" | "uopName">): string | null {
  const parts = [process.branchName, process.uopName].filter((part): part is string => Boolean(part && part.trim()));
  return parts.length > 0 ? parts.join(" · ") : null;
}

export default ProcessosPage;
