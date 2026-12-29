import { CarFront, Coins, LogIn, LogOut, RefreshCw } from "lucide-react";
import React, { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { DenseTable, type DenseColumn } from "../../components/dense-list";
import { DetailProp, formatClockTime, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../components/patterns";
import { Skeleton } from "../../components/ui";
import { usePermissions } from "../../providers/PermissionProvider";
import { businessToday } from "../billing-report/billing-report.service";
import { STATUS_OPTIONS } from "../patios/processes/processes.adapter";
import { ActionAlerts, ActiveFilterChips, FiltersButton, ProcessReportStyles } from "../process-reports/pages/ProcessMovementsPage";
import { canExportProcessReport } from "../process-reports/process-reports.service";
import type { ReportActionState } from "../process-reports/process-reports.types";
import { useOnline } from "../report-common/useOnline";
import { FilterSelect, useNarrowScreen } from "../stock-custody/pages/StockCustodyPage";
import {
  monthlyFiltersFromSearch, NO_MONTHLY_SCOPES, searchFromMonthlyFilters,
  type DateMode, type MonthlyFilters, type MonthlyReport, type MonthlyRow, type MonthlyScopes,
} from "./monthly-authority.service";
import { useMonthlyAuthority, type MonthlyStatus } from "./useMonthlyAuthority";

export function canReadMonthlyAuthority(permissions: readonly string[]): boolean {
  return ["reports:read", "reports:money:read"].every((permission) => permissions.includes(permission));
}

type FilterPatch = Partial<Omit<MonthlyFilters, "limit" | "offset">>;

export function MonthlyAuthorityPage() {
  const { permissions } = usePermissions();
  if (!canReadMonthlyAuthority(permissions)) return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar a prestação mensal." />;
  return <MonthlyScreen />;
}

function MonthlyScreen() {
  const { permissions } = usePermissions();
  const [params, setParams] = useSearchParams();
  const currentMonth = businessToday().slice(0, 7);
  const filters = useMemo(() => monthlyFiltersFromSearch(params, currentMonth), [params, currentMonth]);
  const online = useOnline();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const compact = useNarrowScreen();
  const model = useMonthlyAuthority(filters, online);
  const go = (next: MonthlyFilters) => { setExpandedKey(null); setParams(searchFromMonthlyFilters(next, currentMonth), { replace: true }); };
  return (
    <MonthlyContent
      {...model} permissions={permissions} filters={filters} currentMonth={currentMonth} online={online} filtersOpen={filtersOpen} expandedKey={expandedKey} compact={compact}
      onFilters={(change) => go({ ...filters, ...change, offset: 0 })} onPage={(offset) => go({ ...filters, offset })}
      onToggleFilters={() => setFiltersOpen((open) => !open)} onExpand={(key) => setExpandedKey((current) => (current === key ? null : key))}
      onRetry={() => void model.refresh()} onExport={() => void model.runExport()}
    />
  );
}

export type MonthlyContentProps = {
  readonly status: MonthlyStatus;
  readonly report: MonthlyReport | null;
  readonly scopes?: MonthlyScopes;
  readonly stale: boolean;
  readonly online: boolean;
  readonly updatedAt: string | null;
  readonly permissions: readonly string[];
  readonly filters: MonthlyFilters;
  readonly currentMonth: string;
  readonly filtersOpen: boolean;
  readonly expandedKey: string | null;
  readonly exportState: ReportActionState;
  readonly compact?: boolean;
  readonly onFilters: (change: FilterPatch) => void;
  readonly onPage: (offset: number) => void;
  readonly onToggleFilters: () => void;
  readonly onExpand: (key: string) => void;
  readonly onRetry: () => void;
  readonly onExport: () => void;
};

export function MonthlyContent(props: MonthlyContentProps) {
  const { status, report } = props;
  const forbidden = status === "forbidden";
  const canExport = canExportProcessReport(props.permissions) && props.online;
  const actions = (
    <div className="process-report-actions">
      <label className="pat-filter-field" style={{ margin: 0 }}>
        <span className="sr-only">Competência</span>
        <input type="month" aria-label="Competência" value={props.filters.month} max={props.currentMonth} onChange={(event) => { if (event.target.value) props.onFilters({ month: event.target.value }); }} />
      </label>
      <FiltersButton open={props.filtersOpen} onToggle={props.onToggleFilters} />
      {canExport ? <button type="button" className="pat-btn pat-btn--primary" disabled={props.exportState.busy || status !== "ready"} onClick={props.onExport}>{props.exportState.busy ? "Preparando…" : "Baixar planilha"}</button> : null}
    </div>
  );
  return (
    <section className="page-stack process-reports-page" data-screen="monthly-authority" style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
      <ProcessReportStyles />
      <PageHeader kicker="RELATÓRIOS" title="Prestação mensal" subtitle="Movimento e recebimentos do mês, veículo a veículo, para enviar ao órgão." actions={forbidden ? undefined : actions} />
      {forbidden ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar a prestação mensal." />
      ) : (
        <>
          {!props.online ? <div role="status" className="pat-banner pat-banner--warning" data-sem-conexao=""><span>Sem conexão com a internet. Os valores voltam a atualizar quando ela retornar.</span></div> : null}
          {props.filtersOpen ? <MonthlyFilterCard {...props} /> : null}
          <ActionAlerts exportState={props.exportState} />
          {props.stale ? <StaleDataBanner lastUpdatedAt={props.updatedAt} onRetry={props.onRetry} /> : <UpdatedLine at={report ? props.updatedAt : null} onRefresh={props.onRetry} />}
          <Totals {...props} />
          {report ? <Coverage report={report} /> : null}
          <ActiveFilterChips chips={activeChips(props)} />
          <Grid {...props} />
        </>
      )}
    </section>
  );
}

function UpdatedLine({ at, onRefresh }: { readonly at: string | null; readonly onRefresh: () => void }) {
  const time = formatClockTime(at);
  if (!time) return null;
  return (
    <p style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>
      <span>Atualizado às {time}</span>
      <button type="button" className="pat-link" onClick={onRefresh}><RefreshCw size={12} aria-hidden="true" /> Atualizar</button>
    </p>
  );
}

function Totals({ report, filters, onFilters }: MonthlyContentProps) {
  const color = "var(--color-core-primary)";
  const totals = report?.totals;
  const block = (mode: DateMode) => ({
    pressed: filters.dateMode === mode,
    border: filters.dateMode === mode ? "var(--color-status-info)" : undefined,
    onClick: totals ? () => onFilters({ dateMode: filters.dateMode === mode ? "both" : mode }) : undefined,
  });
  const number = (value: number | undefined) => (value === undefined ? "—" : value.toLocaleString("pt-BR"));
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "var(--space-12)" }}>
      <KpiStatCard icon={LogIn} iconColor={color} iconBg="var(--surface-subtle)" value={number(totals?.collected)} label="Recolhidos" hint="entradas no mês" ariaLabel="Recolhidos: ver pela entrada" {...block("entry")} />
      <KpiStatCard icon={LogOut} iconColor={color} iconBg="var(--surface-subtle)" value={number(totals?.released)} label="Liberados" hint="saídas no mês" ariaLabel="Liberados: ver pela saída" {...block("exit")} />
      <KpiStatCard icon={CarFront} iconColor={color} iconBg="var(--surface-subtle)" value={number(totals?.inYard)} label="No pátio" hint="no fim do período" ariaLabel="No pátio: ver entradas e saídas" {...block("both")} />
      <KpiStatCard icon={Coins} iconColor={color} iconBg="var(--surface-subtle)" value={totals ? `R$ ${totals.receivedAmount}` : "—"} label="Valor recebido" hint="pago no período" />
    </div>
  );
}

const GROUP_LABELS: Readonly<Record<string, string>> = {
  L1: "Acionamento de guincho", L2: "Diária", L3: "Deslocamento", L4: "Hora de transbordo", L5: "Hora de destombamento ou içamento",
  L6: "Diária de carga de alto valor", L7: "Condução por motorista",
};

function Coverage({ report }: { readonly report: MonthlyReport }) {
  const { custodyPartial, receiptsPartial, pendingPairGroups } = report.coverage;
  const names = pendingPairGroups.map((key) => GROUP_LABELS[key] ?? key).join(", ");
  if (!custodyPartial && !receiptsPartial && !names) return null;
  return (
    <div role="status" className="pat-banner pat-banner--warning" data-cobertura="">
      <span>
        {custodyPartial ? "Há processos sem posição completa no período. " : ""}
        {receiptsPartial ? "Há recebimentos que não puderam ser comprovados e não entram no valor. " : ""}
        {names ? `As colunas de ${names} seguem vazias até a classificação dos serviços.` : ""}
      </span>
    </div>
  );
}

const MODE_OPTIONS = [{ id: "entry", name: "Pela entrada" }, { id: "exit", name: "Pela saída" }] as const;
const AGREEMENT_OPTIONS = [{ id: "sim", name: "Só do convênio anterior" }, { id: "nao", name: "Sem o convênio anterior" }] as const;

function MonthlyFilterCard({ filters, scopes = NO_MONTHLY_SCOPES, onFilters }: MonthlyContentProps) {
  return (
    <div className="pat-filter-card" role="group" aria-label="Filtros da prestação">
      <div className="pat-filter-grid">
        <FilterSelect id="pm-modo" label="Data considerada" all="Entrada ou saída" value={filters.dateMode === "both" ? undefined : filters.dateMode} options={MODE_OPTIONS} onChange={(value) => onFilters({ dateMode: (value as DateMode | undefined) ?? "both" })} />
        {scopes.yards.length > 0 ? <FilterSelect id="pm-patio" label="Pátio" all="Todos os seus pátios" value={filters.yardId} options={scopes.yards} onChange={(yardId) => onFilters({ yardId })} /> : null}
        {scopes.authorities.length > 0 ? <FilterSelect id="pm-orgao" label="Órgão" all="Todos os órgãos" value={filters.authorityUnitId} options={scopes.authorities} onChange={(authorityUnitId) => onFilters({ authorityUnitId })} /> : null}
        {scopes.vehicleTypes.length > 0 ? <FilterSelect id="pm-tipo" label="Tipo de veículo" all="Todos os tipos" value={filters.vehicleTypeId} options={scopes.vehicleTypes} onChange={(vehicleTypeId) => onFilters({ vehicleTypeId })} /> : null}
        {scopes.branches.length > 0 ? <FilterSelect id="pm-filial" label="Filial" all="Todas as filiais" value={filters.branchId} options={scopes.branches} onChange={(branchId) => onFilters({ branchId })} /> : null}
        {scopes.origins.length > 0 ? <FilterSelect id="pm-origem" label="Origem" all="Todas as origens" value={filters.origin} options={scopes.origins} onChange={(origin) => onFilters({ origin })} /> : null}
        <FilterSelect id="pm-convenio" label="Convênio anterior" all="Todos os veículos" value={filters.previousAgreement === undefined ? undefined : filters.previousAgreement ? "sim" : "nao"} options={AGREEMENT_OPTIONS} onChange={(value) => onFilters({ previousAgreement: value === undefined ? undefined : value === "sim" })} />
        <button type="button" className="pat-btn" style={{ justifySelf: "start", alignSelf: "end" }} onClick={() => onFilters({ dateMode: "both", yardId: undefined, authorityUnitId: undefined, vehicleTypeId: undefined, branchId: undefined, origin: undefined, previousAgreement: undefined })}>Limpar filtros</button>
      </div>
    </div>
  );
}

function activeChips({ filters, scopes = NO_MONTHLY_SCOPES, onFilters }: MonthlyContentProps) {
  const chip = (key: string, label: string | null, clear: FilterPatch) => (label === null ? [] : [{ key, label, clear: () => onFilters(clear) }]);
  const named = (list: readonly { id: string; name: string }[], id: string) => list.find((item) => item.id === id)?.name ?? "selecionado";
  return [
    ...chip("modo", filters.dateMode === "both" ? null : filters.dateMode === "entry" ? "Pela entrada" : "Pela saída", { dateMode: "both" }),
    ...chip("patio", filters.yardId ? `Pátio: ${named(scopes.yards, filters.yardId)}` : null, { yardId: undefined }),
    ...chip("orgao", filters.authorityUnitId ? `Órgão: ${named(scopes.authorities, filters.authorityUnitId)}` : null, { authorityUnitId: undefined }),
    ...chip("tipo", filters.vehicleTypeId ? `Tipo: ${named(scopes.vehicleTypes, filters.vehicleTypeId)}` : null, { vehicleTypeId: undefined }),
    ...chip("filial", filters.branchId ? `Filial: ${named(scopes.branches, filters.branchId)}` : null, { branchId: undefined }),
    ...chip("origem", filters.origin ? `Origem: ${named(scopes.origins, filters.origin)}` : null, { origin: undefined }),
    ...chip("convenio", filters.previousAgreement === undefined ? null : filters.previousAgreement ? "Do convênio anterior" : "Sem o convênio anterior", { previousAgreement: undefined }),
  ];
}

/** Processo do ERP vem em código; o do acervo já vem escrito em português e passa como está. Código desconhecido não aparece. */
export const statusLabel = (status: string | null): string => (!status ? "—" : /^[A-Z_]+$/.test(status) ? STATUS_OPTIONS.find((option) => option.value === status)?.label ?? "Situação não informada" : status);
const COMPACT_KEYS: ReadonlySet<string> = new Set(["plate", "vehicle", "entryDate", "receivedAmount"]);

function cellText(row: MonthlyRow, key: string): string {
  if (key === "vehicle") return [row.make, row.model].filter(Boolean).join(" ") || "—";
  if (key === "vehicleStatus") return statusLabel(row.vehicleStatus ?? null);
  return row[key] ?? "—";
}

const COLUMNS: readonly DenseColumn<MonthlyRow>[] = [
  { key: "plate", header: "Placa", width: "96px" },
  { key: "vehicle", header: "Marca / modelo" },
  { key: "entryDate", header: "Entrada", width: "100px", tabular: true },
  { key: "exitDate", header: "Saída", width: "100px", tabular: true },
  { key: "authorityUnit", header: "Unidade", width: "14%" },
  { key: "yard", header: "Pátio", width: "16%" },
  { key: "vehicleStatus", header: "Situação", width: "14%" },
  { key: "receivedAmount", header: "Recebido (R$)", width: "124px", align: "right" as const, tabular: true },
].map((column) => ({ ...column, render: (row: MonthlyRow) => cellText(row, column.key) }));

function Grid(props: MonthlyContentProps) {
  const { report, status } = props;
  return (
    <section className="ui-card" aria-label="Veículos do mês">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 10 }}>
        {report ? <span className="pat-os-count" data-totais=""><b>{report.total.toLocaleString("pt-BR")}</b> {report.total === 1 ? "veículo" : "veículos"}</span> : null}
      </div>
      {status === "loading" ? <div className="pat-skel" data-state="loading"><Skeleton lines={8} /></div> : null}
      {status === "error" ? <StatePanel embedded tone="error" title={props.online ? "Não foi possível carregar a prestação" : "Sem conexão"} detail={props.online ? "Tente novamente para consultar os dados do servidor." : "Conecte-se à internet para consultar a prestação."} actions={props.online ? <StatePanelAction label="Tentar novamente" onClick={props.onRetry} /> : undefined} /> : null}
      {status === "empty" ? <StatePanel embedded tone="empty" title="Nenhum veículo neste recorte" detail="Mude a competência ou os filtros." /> : null}
      {status === "ready" && report ? (
        <>
          <div style={{ overflowX: "auto" }}>
            <DenseTable
              rows={report.items.map((row, index) => ({ ...row, rowKey: String(report.offset + index) }))} keyForRow={(row) => row.rowKey as string}
              sort={null} onSort={() => undefined} expandedKey={props.expandedKey} onRowClick={(row) => props.onExpand(row.rowKey as string)}
              columns={COLUMNS.filter((column) => !props.compact || COMPACT_KEYS.has(column.key))}
              cellTitle={(row, key) => cellText(row, key)}
              renderDetail={(row) => <Detail row={row} />}
            />
          </div>
          <TablePager pageSize={report.limit} pageSizeOptions={[report.limit]} onPageSize={() => undefined} rangeLabel={`${(report.offset + 1).toLocaleString("pt-BR")}–${(report.offset + report.items.length).toLocaleString("pt-BR")} de ${report.total.toLocaleString("pt-BR")}`} canPrev={report.offset > 0} canNext={report.offset + report.items.length < report.total} onPrev={() => props.onPage(Math.max(0, report.offset - report.limit))} onNext={() => props.onPage(report.offset + report.limit)} />
        </>
      ) : null}
    </section>
  );
}

const PAIRS = ["1", "2", "3", "4", "5", "6", "7"] as const;

function Detail({ row }: { readonly row: MonthlyRow }) {
  const value = (key: string) => cellText(row, key);
  const column = (items: readonly (readonly [string, string])[]) => (
    <div className="pat-ab-detail-col">{items.map(([label, key]) => <DetailProp key={key} label={label}>{value(key)}</DetailProp>)}</div>
  );
  const pairs = PAIRS.filter((number) => row[`l${number}Quantity`] || row[`l${number}Amount`]);
  const fiscal = ["fiscalLink1", "fiscalLink2", "fiscalLink3", "fiscalLink4"].map((key) => row[key]).filter(Boolean);
  return (
    <div className="pat-ab-detail-content" data-monthly-detail-expanded="">
      <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
        {column([["DRV", "drv"], ["Chassi", "chassis"], ["Proprietário", "ownerName"], ["CPF ou CNPJ do proprietário", "ownerDocument"]])}
        {column([["Condutor", "driverName"], ["CPF ou CNPJ do condutor", "driverDocument"], ["Hora do chamado", "callTime"], ["Hora da chegada", "arrivalTime"]])}
        {column([["KM percorrido", "distanceKm"], ["Valor recebido (R$)", "receivedAmount"], ["Número do CT-e", "transportDocumentNumber"], ["Observação", "notes"]])}
        {column([["Chave da nota", "fiscalKey"], ["Número da nota", "fiscalNumber"], ["Emissão da nota", "fiscalIssueDate"], ["Observação da nota", "fiscalNotes"]])}
      </div>
      {pairs.length > 0 ? (
        <table className="ui-table" aria-label="Itens cobrados" style={{ marginTop: 12 }}>
          <thead><tr><th scope="col">Item</th><th scope="col" style={{ textAlign: "right" }}>Quantidade</th><th scope="col" style={{ textAlign: "right" }}>Valor (R$)</th></tr></thead>
          <tbody>{pairs.map((number) => <tr key={number}><td>{GROUP_LABELS[`L${number}`]}</td><td style={{ textAlign: "right" }}>{row[`l${number}Quantity`] ?? "—"}</td><td style={{ textAlign: "right" }}>{row[`l${number}Amount`] ?? "—"}</td></tr>)}</tbody>
        </table>
      ) : null}
      {fiscal.length > 0 ? <p className="pat-ab-detail-note" style={{ margin: "8px 0 0" }}>Notas vinculadas: {fiscal.join(" · ")}</p> : null}
    </div>
  );
}
