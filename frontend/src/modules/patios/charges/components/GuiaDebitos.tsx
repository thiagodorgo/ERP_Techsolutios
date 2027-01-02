import { Bell, CalendarDays, CircleDollarSign, PlusCircle, Receipt, Scale, Truck, Wallet, X } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";

import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list/types";
import { KpiStatCard, StatusPill, TablePager } from "../../../../components/patterns";
import { Alert, Badge, Button, Card, Skeleton } from "../../../../components/ui";
import { StaleDataBanner } from "../../../../components/patterns/StaleDataBanner";
import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatRefDate,
  getBillingModeLabel,
  getDailyCapLabel,
  getDailyModelLabel,
  getDailyWindowLabel,
  getLinePrimaryLabel,
} from "../charges.adapter";
import { useCanCheckLegacyBilling } from "../../legacy-billing/ConferenciaPeriodoAba";
import { ConferenciaPeriodoModal } from "../../legacy-billing/ConferenciaPeriodoModal";
import { useLegacyBillingContext } from "../../legacy-billing/useLegacyBilling";
import type { ChargeCommentView, ChargeKind, ChargeLine, ChargeStatementView, ChargeSubtotal, DailyModel } from "../charges.types";
import { ChargeCommentForm } from "./ChargeCommentsPanel";
import { DailyPendingAlert } from "./DailyPendingAlert";
// (5) Guia de débitos — memória de cálculo do processo (RN-DIA-06). B-LEG-M03-03e-a: refeita no padrão do sistema
// (D-TELAS-SEGUEM-O-PADRAO), a partir das telas-modelo `ProcessoDossiePage.tsx` (dossiê), `WorkOrdersPage.tsx` (lista
// e linha) e da própria guia anterior; uma aparência só (§4.5 do plano). Padrão de painel com lista
// (D-PADRAO-BLOCOS-CLICAVEIS): os indicadores filtram a lista, o filtro aparece acima dela e sai com um clique; a linha
// tem uma altura e abre a memória de cálculo embaixo, uma por vez. Componentes da biblioteca: KpiStatCard (pressed),
// DenseTable (renderDetail), TablePager, StatusPill; StatePanel e StaleDataBanner seguem importados de work-orders.
// DINHEIRO (A-29, T-45): a tela só FORMATA as strings que o servidor mandou — nenhum total, saldo, franquia ou teto é
// recalculado aqui; filtrar e paginar não mexem nos indicadores. Cor só por token (bloco C-1 em app.css).


const KPI_NEUTRAL = { iconColor: "var(--ps-texto)", iconBg: "var(--ps-superficie-2)" } as const;
const KPI_OK = { iconColor: "var(--ps-ok)", iconBg: "var(--ps-ok-fundo)" } as const;
const KPI_WARN = { iconColor: "var(--ps-aviso)", iconBg: "var(--ps-aviso-fundo)" } as const;
const PILL_OK = { bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" } as const;
const PILL_OPEN = { bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)" } as const;
const PILL_SIM = { bg: "var(--ps-superficie-2)", fg: "var(--ps-texto-mudo)" } as const;

export type GuiaFilter = ChargeKind | "open" | "settled";

const FILTER_LABELS: Record<GuiaFilter, string> = {
  DAILY: "Diárias",
  REMOVAL: "Remoção",
  ADDITIONAL: "Adicionais",
  ADJUSTMENT: "Ajustes",
  open: "Em aberto",
  settled: "Quitados",
};

const PAGE_SIZES = [20, 50] as const;

export function matchesFilter(line: ChargeLine, filter: GuiaFilter | null): boolean {
  if (filter === null) return true;
  if (filter === "open") return !line.settledAt && !line.paymentNotRequired;
  if (filter === "settled") return Boolean(line.settledAt) && !line.paymentNotRequired;
  return line.kind === filter;
}

type ConferenceVehicle = {
  readonly label: string;
  readonly enteredAt: string | null;
};

export function GuiaDebitos({
  conferenceVehicle,
  fiscalAction,
  statement,
  loading,
  error,
  denied,
  canCreate,
  onRetry,
  onLaunch,
  canProject = false,
  asOfDate,
  onAsOfDateChange,
  stale = false,
  lastUpdatedAt = null,
  comments = [],
  canComment = false,
  commentSaving = false,
  onComment,
  printing = false,
}: {
  readonly conferenceVehicle?: ConferenceVehicle;
  readonly fiscalAction?: ReactNode;
  readonly statement: ChargeStatementView | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly denied: boolean;
  readonly canCreate: boolean;
  readonly onRetry: () => void;
  readonly onLaunch: () => void;
  readonly canProject?: boolean;
  readonly asOfDate?: string;
  readonly onAsOfDateChange?: (value: string | undefined) => void;
  readonly stale?: boolean;
  readonly lastUpdatedAt?: string | null;
  /** Observações do processo (o servidor manda autor, data e alerta); as de um encargo trazem `chargeId`. */
  readonly comments?: readonly ChargeCommentView[];
  readonly canComment?: boolean;
  readonly commentSaving?: boolean;
  readonly onComment?: (body: string, alert: boolean, chargeId: string) => Promise<boolean>;
  /** Documento impresso: a lista sai inteira, sem paginação (o papel não tem "Próxima"). */
  readonly printing?: boolean;
}) {
  const [filter, setFilter] = useState<GuiaFilter | null>(null);
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showProjectionControls, setShowProjectionControls] = useState(false);
  const projectionAction = canProject && onAsOfDateChange && !denied && !printing ? (
    <button type="button" className="pat-btn" aria-expanded={showProjectionControls} onClick={() => setShowProjectionControls((current) => !current)}>
      {asOfDate ? "Filtrar · 1" : "Filtrar"}
    </button>
  ) : null;

  const launchAction =
    canCreate && !denied ? (
      <Button type="button" size="sm" onClick={onLaunch} aria-label="Lançar encargo manual">
        <PlusCircle size={14} aria-hidden /> Lançar encargo
      </Button>
    ) : undefined;

  const applyFilter = (next: GuiaFilter | null) => {
    setFilter(next);
    setOffset(0);
    setExpandedId(null);
  };

  return (
    <div className="m03-guia-debitos">
      <Card
        title="Guia de débitos"
        action={fiscalAction || projectionAction ? (
          <div className="work-orders-actions">
            {projectionAction}
            {fiscalAction}
            {launchAction}
          </div>
        ) : launchAction}
      >
        {denied ? (
          <StatePanel tone="forbidden" title="Sem acesso à guia de débitos" detail="Você não tem permissão para consultar os encargos deste processo de custódia." embedded />
        ) : loading && !statement ? (
          <Skeleton lines={5} />
        ) : error ? (
          <StatePanel
            tone="error"
            title="Não foi possível carregar a guia"
            detail={`${error} Nenhum valor foi alterado.`}
            actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />}
            embedded
          />
        ) : !statement ? (
          <EmptyGuide />
        ) : (
          <GuideBody
            conferenceVehicle={conferenceVehicle}
            statement={statement}
            filter={filter}
            onFilter={applyFilter}
            offset={offset}
            onOffset={setOffset}
            pageSize={printing && statement.lines.length > 0 ? statement.lines.length : pageSize}
            printing={printing}
            onPageSize={(size) => {
              setPageSize(size);
              setOffset(0);
            }}
            expandedId={expandedId}
            onToggle={(id) => setExpandedId((current) => (current === id ? null : id))}
            canCreate={canCreate}
            onLaunch={onLaunch}
            canProject={canProject && showProjectionControls}
            asOfDate={asOfDate}
            onAsOfDateChange={onAsOfDateChange}
            stale={stale}
            lastUpdatedAt={lastUpdatedAt}
            onRetry={onRetry}
            comments={comments}
            canComment={canComment && Boolean(onComment)}
            commentSaving={commentSaving}
            onComment={onComment}
          />
        )}
      </Card>
    </div>
  );
}

function EmptyGuide() {
  return (
    <StatePanel
      tone="empty"
      title="Nenhum encargo registrado"
      detail="Os encargos aparecem aqui conforme as diárias vencem e os lançamentos manuais são registrados."
      embedded
    />
  );
}

function GuideBody({
  conferenceVehicle,
  statement,
  filter,
  onFilter,
  offset,
  onOffset,
  pageSize,
  printing,
  onPageSize,
  expandedId,
  onToggle,
  canCreate,
  onLaunch,
  canProject,
  asOfDate,
  onAsOfDateChange,
  stale,
  lastUpdatedAt,
  onRetry,
  comments,
  canComment,
  commentSaving,
  onComment,
}: {
  readonly conferenceVehicle?: ConferenceVehicle;
  readonly statement: ChargeStatementView;
  readonly filter: GuiaFilter | null;
  readonly onFilter: (next: GuiaFilter | null) => void;
  readonly offset: number;
  readonly onOffset: (next: number) => void;
  readonly pageSize: number;
  readonly printing: boolean;
  readonly onPageSize: (size: number) => void;
  readonly expandedId: string | null;
  readonly onToggle: (id: string) => void;
  readonly canCreate: boolean;
  readonly onLaunch: () => void;
  readonly canProject: boolean;
  readonly asOfDate?: string;
  readonly onAsOfDateChange?: (value: string | undefined) => void;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly onRetry: () => void;
  readonly comments: readonly ChargeCommentView[];
  readonly canComment: boolean;
  readonly commentSaving: boolean;
  readonly onComment?: (body: string, alert: boolean, chargeId: string) => Promise<boolean>;
}) {
  const model: DailyModel = statement.cap?.model ?? "ROLLING_24H";
  const pending = statement.reconciliationPending || statement.overAccruedDailies > 0;
  // Honestidade: sob reconciliação pendente o ledger (append-only) inclui diárias que a liberação estornará — o rótulo
  // vira "apurado" (memória de cálculo), não "devido".
  const totalLabel = pending ? "Total apurado (memória de cálculo)" : "Total devido";
  const filtered = statement.lines.filter((line) => matchesFilter(line, filter));
  const pageEnd = offset + pageSize < filtered.length ? offset + pageSize : filtered.length;
  const page = filtered.slice(offset, pageEnd);
  const rangeLabel = filtered.length === 0 ? "0 de 0" : `${offset + 1}–${pageEnd} de ${filtered.length}`;
  const alertCharges = new Set(comments.filter((comment) => comment.alert && comment.chargeId).map((comment) => comment.chargeId));

  // Largura em px: Unitário e Total cabem até dezenas de milhões; em tela estreita a lista rola (P-GUIA-VALOR-CORTADO).
  const columns: DenseColumn<ChargeLine>[] = [
    {
      key: "encargo",
      header: "Encargo",
      render: (line) => (
        <span className="m03-guia-debitos__encargo">
          <span className="m03-guia-debitos__nome">{getLinePrimaryLabel(line)}</span>
          {alertCharges.has(line.id) ? <Bell size={13} aria-label="Observação em alerta" role="img" /> : null}
        </span>
      ),
    },
    {
      key: "cobranca", header: "Cobrança", width: printing ? 140 : "var(--m03-largura-cobranca, 17%)",
      render: (line) => line.kind === "DAILY" ? `Diária · ${getDailyWindowLabel(model)}` : getBillingModeLabel(line),
    },
    { key: "data", header: "Data", width: printing ? 102 : "var(--m03-largura-data, 15%)", tabular: true, render: (line) => (line.kind === "DAILY" ? `ref. ${formatRefDate(line.refDate)}` : formatDate(line.createdAt)) },
    ...(printing ? ([
      { key: "informada", header: "Informada", width: 82, align: "right", tabular: true, render: (line) => line.informedQuantity ?? "—" },
      { key: "franquia", header: "Franquia", width: 74, align: "right", tabular: true, render: (line) => line.franchiseApplied ?? "—" },
      { key: "teto", header: "Teto", width: 58, align: "right", tabular: true, render: (line) => line.capApplied ?? "—" },
      { key: "cobrada", header: "Cobrada", width: 72, align: "right", tabular: true, render: (line) => line.quantity },
    ] satisfies readonly DenseColumn<ChargeLine>[]) : []),
    { key: "unitario", header: "Unitário", width: 114, align: "right", tabular: true, render: (line) => formatMoney(line.unitAmount, line.currency) },
    { key: "total", header: "Total", width: 114, align: "right", tabular: true, render: (line) => formatMoney(line.totalAmount, line.currency) },
    {
      key: "situacao",
      header: "Situação",
      width: printing ? 94 : "max(88px, 16%)",
      render: (line) => line.paymentNotRequired
        ? <StatusPill sm label={line.kind === "ADJUSTMENT" ? "Ajuste" : "Sem cobrança"} {...PILL_SIM} />
        : line.settledAt
          ? <StatusPill sm label="Quitado" {...PILL_OK} />
          : <StatusPill sm label="Em aberto" {...PILL_OPEN} />,
    },
  ];

  return (
    <>
      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={onRetry} /> : null}
      {pending ? (
        <Alert title="Reconciliação pendente" tone="warning">
          {`${statement.overAccruedDailies} ${statement.overAccruedDailies === 1 ? "diária lançada" : "diárias lançadas"} depois do início da liberação. O estorno é feito na liberação. Valor exibido apenas para conferência.`}
        </Alert>
      ) : null}

      {canProject && onAsOfDateChange ? (
        <div className="m03-guia-debitos__simular">
          <label htmlFor="m03-guia-retirar-em">Retirar em</label>
          <input id="m03-guia-retirar-em" type="date" value={asOfDate ?? ""} onChange={(event) => onAsOfDateChange(event.currentTarget.value || undefined)} />
          {asOfDate ? (
            <button type="button" className="pat-btn" onClick={() => onAsOfDateChange(undefined)}>
              Voltar ao valor de hoje
            </button>
          ) : null}
        </div>
      ) : null}

      <GuideKpis statement={statement} totalLabel={totalLabel} filter={filter} onFilter={onFilter} />
      <DailyPendingAlert pending={statement.dailyPending} />

      {statement.exemption ? (
        <Alert tone="info" title="Isento — valor zero">
          <p>{statement.exemption.reason}</p>
          <p>{`Registrada por ${statement.exemption.authorName} em ${formatDateTime(statement.exemption.registeredAt)}.`}</p>
        </Alert>
      ) : null}
      {statement.legacyRemovalState === "settled_in_legacy" ? (
        <Alert tone="info" title="Remoção">Reboque: recebido no sistema antigo</Alert>
      ) : null}
      {statement.legacyRemovalState === "unconfirmed" || statement.legacyRemovalState === "needs_correction" ? (
        <Alert tone="warning" title={statement.legacyRemovalState === "needs_correction"
          ? "Corrija a conferência do reboque no sistema antigo"
          : "Falta conferir o reboque no sistema antigo"}>
          {conferenceVehicle && !stale ? (
            <LegacyRemovalConference key={statement.processId} processId={statement.processId} vehicle={conferenceVehicle} onDone={onRetry} />
          ) : null}
        </Alert>
      ) : null}

      {filter ? (
        <div className="pat-filtro-chip-bar">
          <span className="pat-filtro-chip" data-filtro-ativo="">
            <span>{`Filtro: ${FILTER_LABELS[filter]}`}</span>
            <button type="button" aria-label="Limpar filtro" onClick={() => onFilter(null)}>
              <X size={11} aria-hidden="true" />
            </button>
          </span>
        </div>
      ) : null}

      {statement.lines.length === 0 ? (
        statement.exemption
          ? <StatePanel tone="empty" title="Veículo isento" detail="Não há cobranças lançadas. A liberação continua sujeita à conferência dos documentos e das demais exigências." embedded />
          : <EmptyGuide />
      ) : filtered.length === 0 ? (
        <StatePanel tone="empty" title="Nenhum encargo neste filtro" detail="Limpe o filtro para ver todos os encargos do processo." actions={<StatePanelAction label="Limpar filtro" variant="secondary" onClick={() => onFilter(null)} />} embedded />
      ) : (
        <>
          <div className={printing ? "m03-guia-debitos__rolagem" : "m03-guia-debitos__rolagem m03-guia-debitos__rolagem--compacta"}>
            <DenseTable
              columns={columns}
              rows={page}
              keyForRow={(line) => line.id}
              sort={null}
              onSort={() => undefined}
              onRowClick={(line) => onToggle(line.id)}
              expandedKey={expandedId}
              cellTitle={(line, key) => (key === "encargo" ? getLinePrimaryLabel(line) : undefined)}
              detailColumnWidth={40}
              renderDetail={(line) => (
                <ChargeLineDetail
                  line={line}
                  model={model}
                  comments={comments.filter((comment) => comment.chargeId === line.id)}
                  canComment={canComment}
                  commentSaving={commentSaving}
                  onComment={onComment}
                  canCreate={canCreate}
                  onLaunch={onLaunch}
                />
              )}
            />
          </div>
          {printing ? null : (
            <TablePager
              pageSize={pageSize}
              onPageSize={onPageSize}
              pageSizeOptions={PAGE_SIZES}
              rangeLabel={rangeLabel}
              onPrev={() => onOffset(offset - pageSize < 0 ? 0 : offset - pageSize)}
              onNext={() => onOffset(offset + pageSize)}
              canPrev={offset > 0}
              canNext={pageEnd < filtered.length}
            />
          )}
        </>
      )}

      <SubtotalsTable statement={statement} totalLabel={totalLabel} />
      <ProjectionBlock statement={statement} />

      {statement.cap ? (
        <div className="ondas-guiadebitos-1" >
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: "var(--ps-texto)" }}>Teto de diárias</span>
            {statement.cap.capReached ? <Badge tone="warning">Teto atingido</Badge> : null}
          </div>
          <div className="ondas-guiadebitos-2" >
            <CapField label="Modelo" value={getDailyModelLabel(statement.cap.model)} />
            <CapField label="Teto" value={statement.cap.capCount != null ? `${statement.cap.capCount} diárias` : getDailyCapLabel(statement.cap.cap)} />
            <CapField label="Diárias devidas" value={`${statement.cap.nAccrue}${statement.cap.capCount != null ? ` de ${statement.cap.capCount}` : ""}`} />
          </div>
        </div>
      ) : null}

      <p className="ondas-guiadebitos-3" >{`Calculado até ${formatDateTime(statement.asOf)} (${asOfSourceLabel(statement.asOfSource)}).`}</p>
    </>
  );
}

function asOfSourceLabel(source: ChargeStatementView["asOfSource"]): string {
  if (source === "frozen") return "valores fixados no início da liberação";
  if (source === "requested") return "data pedida";
  return "agora";
}

function subtotalOf(statement: ChargeStatementView, kind: ChargeKind): ChargeSubtotal | undefined {
  return statement.subtotals.find((subtotal) => subtotal.kind === kind);
}

function GuideKpis({
  statement,
  totalLabel,
  filter,
  onFilter,
}: {
  readonly statement: ChargeStatementView;
  readonly totalLabel: string;
  readonly filter: GuiaFilter | null;
  readonly onFilter: (next: GuiaFilter | null) => void;
}) {
  const money = (value: string | null | undefined) => (value == null ? "Indisponível" : formatMoney(value, statement.currency));
  const simulated = statement.projectedLines && !statement.projectionBlocked;
  const kindCard = (kind: ChargeKind, label: string, icon: typeof Receipt, hint?: string) => {
    const subtotal = subtotalOf(statement, kind);
    return (
      <KpiStatCard
        icon={icon}
        {...KPI_NEUTRAL}
        value={subtotal ? formatMoney(subtotal.total, statement.currency) : "—"}
        label={label}
        hint={subtotal ? hint ?? `Pago ${formatMoney(subtotal.paid, statement.currency)}` : "Sem lançamento deste tipo"}
        pressed={filter === kind}
        onClick={() => onFilter(filter === kind ? null : kind)}
        ariaLabel={`${label}: ${subtotal ? formatMoney(subtotal.total, statement.currency) : "sem lançamento"} — filtrar a lista`}
      />
    );
  };
  const dailyHint = statement.cap ? `${statement.cap.nAccrue}${statement.cap.capCount != null ? ` de ${statement.cap.capCount}` : ""} diárias` : undefined;
  return (
    <div className="pat-kpi-row pat-kpi-row--6">
      <KpiStatCard
        icon={Receipt}
        {...KPI_NEUTRAL}
        value={money(statement.total)}
        label={totalLabel}
        hint={simulated ? `Simulado: ${money(statement.projectedTotal)}` : "Todos os encargos"}
        pressed={filter === null}
        onClick={() => onFilter(null)}
        ariaLabel={`${totalLabel}: ${money(statement.total)} — mostrar todos os encargos`}
      />
      <KpiStatCard
        icon={Wallet}
        {...KPI_OK}
        value={money(statement.paidTotal)}
        label="Pago"
        hint="Encargos quitados"
        pressed={filter === "settled"}
        onClick={() => onFilter(filter === "settled" ? null : "settled")}
        ariaLabel={`Pago: ${money(statement.paidTotal)} — filtrar os quitados`}
      />
      <KpiStatCard
        icon={Scale}
        {...KPI_WARN}
        value={money(statement.balance)}
        label="Saldo devido"
        hint={simulated ? `Simulado: ${money(statement.projectedBalance)}` : "Encargos em aberto"}
        pressed={filter === "open"}
        onClick={() => onFilter(filter === "open" ? null : "open")}
        ariaLabel={`Saldo devido: ${money(statement.balance)} — filtrar os em aberto`}
      />
      {kindCard("DAILY", "Diárias", CalendarDays, dailyHint)}
      {kindCard("REMOVAL", "Remoção", Truck)}
      {kindCard("ADDITIONAL", "Adicionais", CircleDollarSign)}
    </div>
  );
}

function LegacyRemovalConference({ processId, vehicle, onDone }: {
  readonly processId: string;
  readonly vehicle: ConferenceVehicle;
  readonly onDone: () => void;
}) {
  const canCheck = useCanCheckLegacyBilling();
  const context = useLegacyBillingContext();
  const [open, setOpen] = useState(false);
  if (!canCheck) return null;

  return (
    <>
      <Button type="button" size="sm" onClick={() => setOpen(true)}>Conferir período</Button>
      {open ? (
        <ConferenciaPeriodoModal
          processId={processId}
          vehicleLabel={vehicle.label}
          enteredAt={vehicle.enteredAt}
          context={context}
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            onDone();
          }}
        />
      ) : null}
    </>
  );
}

function SubtotalsTable({ statement, totalLabel }: { readonly statement: ChargeStatementView; readonly totalLabel: string }) {
  if (statement.subtotals.length === 0 && statement.lines.length === 0) return null;
  return (
    <div className="ui-table-wrap" style={{ marginTop: 14 }}>
      <table className="ui-table" aria-label="Subtotais por tipo">
        <thead>
          <tr>
            <th>Tipo</th>
            <th className="ondas-guiadebitos-4" >Total</th>
            <th className="ondas-guiadebitos-4" >Pago</th>
            <th className="ondas-guiadebitos-4" >Saldo</th>
          </tr>
        </thead>
        <tbody>
          {statement.subtotals.map((subtotal) => (
            <tr key={subtotal.kind}>
              <td>{`Subtotal · ${subtotal.kindLabel}`}</td>
              <td className="ondas-guiadebitos-4" >{formatMoney(subtotal.total, statement.currency)}</td>
              <td className="ondas-guiadebitos-4" >{formatMoney(subtotal.paid, statement.currency)}</td>
              <td className="ondas-guiadebitos-4" >{formatMoney(subtotal.balance, statement.currency)}</td>
            </tr>
          ))}
          <tr className="m03-guia-debitos__total">
            <td>{totalLabel}</td>
            <td className="ondas-guiadebitos-4" >{statement.total == null ? "Indisponível" : formatMoney(statement.total, statement.currency)}</td>
            <td className="ondas-guiadebitos-4" >{formatMoney(statement.paidTotal, statement.currency)}</td>
            <td className="ondas-guiadebitos-4" >{statement.balance == null ? "Indisponível" : formatMoney(statement.balance, statement.currency)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// Simulação da retirada (charging:project): só o que o servidor projetou. Sem tarifa, o aviso — e nenhum valor antigo
// aparece rotulado como simulado.
function ProjectionBlock({ statement }: { readonly statement: ChargeStatementView }) {
  if (!statement.projectedLines && !statement.projectionBlocked) return null;
  return (
    <section aria-label="Simulação de retirada" className="m03-guia-debitos__simulacao">
      <strong>Simulação de retirada</strong>
      {statement.projectionBlocked ? (
        <Alert title="Simulação indisponível" tone="warning">
          {statement.projectionBlockedBy === "no_daily_service"
            ? "O perfil do convênio está sem serviço de diária. Nada foi gravado."
            : "Não há tarifa vigente para projetar as diárias. Nada foi gravado."}
        </Alert>
      ) : (
        <>
          <dl className="m03-guia-debitos__valores-simulados">
            <ProjectionValue label="Total simulado" value={formatMoney(statement.projectedTotal, statement.currency)} />
            <ProjectionValue label="Saldo simulado" value={formatMoney(statement.projectedBalance, statement.currency)} />
            {statement.projectedSubtotals?.map((subtotal) => (
              <ProjectionValue key={subtotal.kind} label={`Subtotal simulado · ${subtotal.kindLabel}`} value={formatMoney(subtotal.total, statement.currency)} />
            ))}
          </dl>
          {statement.projectedLines && statement.projectedLines.length > 0 ? (
            <div className="ui-table-wrap">
              <table className="ui-table" aria-label="Diárias simuladas">
                <thead>
                  <tr>
                    <th>Encargo</th>
                    <th>Data</th>
                    <th className="ondas-guiadebitos-4" >Cobrada</th>
                    <th className="ondas-guiadebitos-4" >Unitário</th>
                    <th className="ondas-guiadebitos-4" >Total</th>
                    <th>Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {statement.projectedLines.map((line) => (
                    <tr key={`sim-${line.periodSeq}`}>
                      <td>{`Diária #${line.periodSeq}`}</td>
                      <td>{`ref. ${formatRefDate(line.refDate)}`}</td>
                      <td className="ondas-guiadebitos-4" >{line.quantity}</td>
                      <td className="ondas-guiadebitos-4" >{formatMoney(line.unitAmount, line.currency)}</td>
                      <td className="ondas-guiadebitos-4" >{formatMoney(line.totalAmount, line.currency)}</td>
                      <td>
                        <StatusPill sm label="Simulada" {...PILL_SIM} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function DetailField({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{value}</span>
    </div>
  );
}

function ProjectionValue({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div>
      <dt>{label}: </dt>
      <dd>{value}</dd>
    </div>
  );
}

// Memória de cálculo de UMA linha, em passos, com os valores que o servidor gravou. A base do teto e o autor
// são snapshots vindos do servidor: nada é reconstruído nem inventado.
function ChargeLineDetail({
  line,
  model,
  comments,
  canComment,
  commentSaving,
  onComment,
  canCreate,
  onLaunch,
}: {
  readonly line: ChargeLine;
  readonly model: DailyModel;
  readonly comments: readonly ChargeCommentView[];
  readonly canComment: boolean;
  readonly commentSaving: boolean;
  readonly onComment?: (body: string, alert: boolean, chargeId: string) => Promise<boolean>;
  readonly canCreate: boolean;
  readonly onLaunch: () => void;
}) {
  const steps: readonly (readonly [string, string])[] =
    line.kind === "DAILY"
      ? [
          ["Modelo", getDailyWindowLabel(model)],
          ["Período", `Diária #${line.periodSeq ?? "—"} · ref. ${formatRefDate(line.refDate)}`],
          ["Cobrada", line.quantity],
          ["Unitário", formatMoney(line.unitAmount, line.currency)],
          ["Total", formatMoney(line.totalAmount, line.currency)],
        ]
      : [
          ["1. Informada", line.informedQuantity ?? "—"],
          ["2. Franquia", line.franchiseApplied ?? "—"],
          ["3. Teto", line.capApplied ?? "—"],
          ["4. Cobrada", line.quantity],
          ["5. Unitário", formatMoney(line.unitAmount, line.currency)],
          ["6. Total", formatMoney(line.totalAmount, line.currency)],
        ];
  return (
    <div className="pat-ab-detail-content" data-detalhe-de={line.id}>
      <div className="pat-ab-detail-grid m03-guia-debitos__detalhe">
        <div className="pat-ab-detail-col" aria-label="Memória de cálculo">
          <strong>Memória de cálculo</strong>
          {steps.map(([label, value]) => (
            <DetailField key={label} label={label} value={value} />
          ))}
          {line.capReached ? <StatusPill sm label="Teto atingido" {...PILL_OPEN} /> : null}
        </div>
        <div className="pat-ab-detail-col">
          <strong>Propriedades</strong>
          <DetailField label="Tipo" value={line.kindLabel} />
          <DetailField label="Cobrança" value={line.kind === "DAILY" ? `Diária · ${getDailyWindowLabel(model)}` : getBillingModeLabel(line)} />
          <DetailField label="Lançado em" value={line.kind === "DAILY" ? `ref. ${formatRefDate(line.refDate)}` : formatDateTime(line.createdAt)} />
          <DetailField label="Lançado por" value={line.authorName ?? "não registrado"} />
          <DetailField label="Base do teto neste lançamento" value={line.capBaseQuantity ?? "não registrado"} />
          {line.description && line.description.trim() !== getLinePrimaryLabel(line) ? <DetailField label="Descrição" value={line.description.trim()} /> : null}
          <DetailField label="Situação" value={line.paymentNotRequired ? (line.kind === "ADJUSTMENT" ? "Ajuste registrado" : "Sem cobrança") : line.settledAt ? `Quitado em ${formatDateTime(line.settledAt)}` : "Em aberto"} />
        </div>
        <ChargeLineComments chargeId={line.id} comments={comments} canComment={canComment} saving={commentSaving} onComment={onComment} />
      </div>
      {canCreate ? (
        <div className="pat-ab-detail-actions">
          <button type="button" className="pat-btn" onClick={onLaunch}>
            Lançar ajuste
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ChargeLineComments({
  chargeId,
  comments,
  canComment,
  saving,
  onComment,
}: {
  readonly chargeId: string;
  readonly comments: readonly ChargeCommentView[];
  readonly canComment: boolean;
  readonly saving: boolean;
  readonly onComment?: (body: string, alert: boolean, chargeId: string) => Promise<boolean>;
}) {
  return (
    <div className="pat-ab-detail-col m03-guia-debitos__comentarios">
      <strong>Observações deste encargo</strong>
      {comments.length === 0 ? <span className="ondas-guiadebitos-5" >Nenhuma observação neste encargo.</span> : null}
      <ul className="m03-guia-debitos__obs">
        {comments.map((comment) => (
          <li key={comment.id}>
            <span>
              <strong>{comment.authorName}</strong> · <time dateTime={comment.createdAt}>{formatDateTime(comment.createdAt)}</time>
            </span>
            {comment.alert ? <StatusPill sm label="Alerta" {...PILL_OPEN} /> : null}
            <p>{comment.body}</p>
          </li>
        ))}
      </ul>
      {canComment && onComment ? (
        <ChargeCommentForm label="Nova observação do encargo" saving={saving} onCreate={(body, alert) => onComment(body, alert, chargeId)} />
      ) : null}
    </div>
  );
}

function CapField({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <span className="ondas-guiadebitos-6" >{label}</span>
      <span className="ondas-guiadebitos-7" >{value}</span>
    </div>
  );
}

export default GuiaDebitos;
