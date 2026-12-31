import { ArrowDownRight, ArrowUpRight, CalendarCheck, Landmark, Printer, Wallet } from "lucide-react";
import { useCallback, useState } from "react";
import { Link } from "react-router-dom";

import { TrendChart } from "../../../components/charts";
import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list/types";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../../components/patterns";
import { saoPauloDay } from "../../../lib/sao-paulo-day";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { FilterChips } from "../pages/views/FinanceiroViewA";
import { formatBRL } from "../titles/financial-titles.adapter";
import { useServerRead } from "../useServerRead";
import { PeriodFields } from "../yard-stamps/YardStampsFilters";
import { EmptyRows, LoadFailed, LoadingRows } from "../yard-stamps/YardStampsParts";
import { ProjectedCashFlowPrintPortal, type ProjectionDocument } from "./ProjectedCashFlowPrint";
import { getProjection, listProjectionItems, listProjectionYards, PROJECTED_CASH_FLOW_PERMISSIONS, PROJECTION_ITEMS_PAGE, type ProjectionDay, type ProjectionFilters } from "./projected-cash-flow.service";

// B-LEG-M04-07 (07f) — Fluxo de caixa projetado (`/finance?aba=projecao`): dia a dia, o que está previsto e o saldo que resulta.
// Tela-modelo: `yard-stamps/YardStampsPage.tsx`. Saldos e totais vêm somados do servidor; nada se soma aqui.

const MAX_DAYS = 366;
const DAY_MS = 86_400_000;
const PRESETS = [7, 30, 60, 90] as const;
type Show = "all" | "moving" | "in" | "out";

const today = () => saoPauloDay(new Date().toISOString())!;
const plusDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const civil = (day: string) => day.split("-").reverse().join("/");
const upcoming = (days: number): ProjectionFilters => ({ from: today(), to: plusDays(today(), days - 1) });

function periodRefusal({ from, to }: ProjectionFilters): string | null {
  if (!from || !to) return "Preencha as duas datas do período.";
  if (from < today()) return "A projeção começa hoje ou depois. Para o que já passou, use Recebidos, Pagos ou o extrato.";
  if (from > to) return "A data inicial vem depois da final. Ajuste o período.";
  return Date.parse(to) - Date.parse(from) >= MAX_DAYS * DAY_MS ? "O período pode ter até 366 dias. Ajuste as datas." : null;
}

const hasIn = (day: ProjectionDay) => day.forecastIn !== 0;
const hasOut = (day: ProjectionDay) => day.forecastOut !== 0;
const SHOWN: Readonly<Record<Show, (day: ProjectionDay) => boolean>> = {
  all: () => true,
  moving: (day) => hasIn(day) || hasOut(day) || day.confirmedIn !== 0 || day.confirmedOut !== 0,
  in: hasIn,
  out: hasOut,
};
const SHOW_LABEL: Readonly<Record<Exclude<Show, "all">, string>> = { moving: "Só dias com movimento", in: "Dias com valor a receber", out: "Dias com valor a pagar" };

export function ProjectedCashFlowPage() {
  const { can } = usePermissions();
  const { session } = useAuth();
  const { context } = useFinanceApiContext();
  if (!PROJECTED_CASH_FLOW_PERMISSIONS.every((permission) => can(permission))) return <Forbidden />;
  return <ProjectionContent key={`${context.tenantId}|${session?.user.id}`} />;
}

function Header({ onPrint }: { readonly onPrint?: (() => void) | null }) {
  return (
    <PageHeader
      kicker="FINANCEIRO"
      title="Fluxo de caixa projetado"
      subtitle="O que está para receber e para pagar, dia a dia, e o saldo que resulta."
      actions={
        <>
          {onPrint === undefined ? null : (
            <button type="button" className="pat-btn" disabled={!onPrint} onClick={onPrint ?? undefined}>
              <Printer size={15} aria-hidden="true" />
              Imprimir
            </button>
          )}
          <Link className="pat-btn" to="/finance">
            <Landmark size={15} aria-hidden="true" />
            Ir ao Financeiro
          </Link>
        </>
      }
    />
  );
}

function Forbidden() {
  return (
    <div className="sem-patio">
      <Header />
      <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não inclui os relatórios com valores. Fale com o administrador." />
    </div>
  );
}

function ProjectionContent() {
  const { context } = useFinanceApiContext();
  const { activeContext } = useTenantContext();
  const [printing, setPrinting] = useState<ProjectionDocument | null>(null);
  const printed = useCallback(() => setPrinting(null), []);
  const [filters, setFilters] = useState<ProjectionFilters>(() => upcoming(30));
  const [show, setShow] = useState<Show>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [size, setSize] = useState(50);

  const problem = periodRefusal(filters);
  const read = useServerRead(JSON.stringify(filters), () => getProjection(context, filters), problem === null);
  const yards = useServerRead("patios", () => listProjectionYards(context));
  if (read.status === "forbidden") return <Forbidden />;

  const data = problem ? null : read.data;
  const refresh = () => void Promise.all([read.refresh(), yards.refresh()]);
  // Outro recorte (pátio, período ou dias mostrados) descarta a folha do anterior, mesmo que a impressão já tenha sido pedida.
  const restart = () => {
    setPrinting(null);
    setOpen(null);
    setOffset(0);
  };
  const filter = (next: ProjectionFilters) => {
    setFilters(next);
    restart();
  };
  const choose = (next: Show) => {
    setShow(show === next ? "all" : next);
    restart();
  };
  const waiting = problem ? "—" : read.status === "loading" ? "…" : "Indisponível";
  const money = (value: number | null | undefined) => (data ? (value === null || value === undefined ? "Não calculado" : formatBRL(value)) : waiting);

  const last = data?.days[data.days.length - 1];
  const shown = data?.days.filter(SHOWN[show]) ?? [];
  const page = shown.slice(offset, offset + size);
  const openLast = () => {
    if (!last) return;
    if (show !== "all") setPrinting(null);
    setShow("all");
    setOffset(Math.floor((data!.days.length - 1) / size) * size);
    setOpen(last.date);
  };
  const yardName = filters.yardId ? (yards.data?.find((yard) => yard.id === filters.yardId)?.label ?? "Pátio escolhido") : null;
  const chips = [
    ...(yardName ? [{ key: "patio", label: `Pátio: ${yardName}`, clearLabel: "Limpar o pátio", onClear: () => filter({ from: filters.from, to: filters.to }) }] : []),
    ...(show !== "all" ? [{ key: "dias", label: SHOW_LABEL[show], clearLabel: "Mostrar todos os dias", onClear: () => choose(show) }] : []),
  ];

  const print = () => {
    if (!data) return;
    const scope = [`De ${civil(filters.from)} a ${civil(filters.to)}`, yardName ? `Pátio: ${yardName}` : "Todos os pátios", ...(show === "all" ? [] : [SHOW_LABEL[show]])].join(" · ");
    setPrinting({ organizationName: activeContext?.tenantName ?? "", scope, projection: data, days: shown });
  };

  const amount = (value: number) => (value === 0 ? <span className="pat-cell-muted">—</span> : formatBRL(value));
  const columns: readonly DenseColumn<ProjectionDay>[] = [
    { key: "date", header: "DIA", width: "16%", tabular: true, render: (day) => <b>{day.date === today() ? `Hoje, ${civil(day.date).slice(0, 5)}` : civil(day.date)}</b> },
    { key: "confirmedIn", header: "JÁ ENTROU", align: "right", tabular: true, render: (day) => amount(day.confirmedIn) },
    { key: "confirmedOut", header: "JÁ SAIU", align: "right", tabular: true, render: (day) => amount(day.confirmedOut) },
    { key: "forecastIn", header: "A RECEBER", align: "right", tabular: true, render: (day) => amount(day.forecastIn) },
    { key: "forecastOut", header: "A PAGAR", align: "right", tabular: true, render: (day) => amount(day.forecastOut) },
    { key: "projected", header: "SALDO PROJETADO", width: "18%", align: "right", tabular: true, render: (day) => <b>{day.projectedBalance === null ? "—" : formatBRL(day.projectedBalance)}</b> },
  ];

  return (
    <div className="sem-patio">
      <Header onPrint={read.status === "ready" && shown.length > 0 && !read.stale ? print : null} />
      {printing ? <ProjectedCashFlowPrintPortal key={printing.scope} {...printing} onDone={printed} /> : null}
      {read.stale ? <StaleDataBanner lastUpdatedAt={read.lastUpdatedAt} onRetry={refresh} /> : null}
      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={read.status === "loading" ? true : undefined}>
        <KpiStatCard
          icon={Wallet}
          iconColor="var(--color-status-info)"
          iconBg="var(--color-neutral-50)"
          value={money(data?.openingBalance)}
          label="Saldo confirmado hoje"
          pressed={show === "all"}
          onClick={() => {
            setShow("all");
            restart();
          }}
          ariaLabel={`Saldo confirmado hoje: ${money(data?.openingBalance)} — ver todos os dias`}
        />
        <KpiStatCard
          icon={ArrowDownRight}
          iconColor="var(--color-status-success)"
          iconBg="var(--color-neutral-50)"
          value={money(data?.totals.forecastIn)}
          label="A receber no período"
          pressed={show === "in"}
          onClick={() => choose("in")}
          ariaLabel={`A receber no período: ${money(data?.totals.forecastIn)} — filtrar os dias`}
        />
        <KpiStatCard
          icon={ArrowUpRight}
          iconColor="var(--color-status-danger)"
          iconBg="var(--color-neutral-50)"
          value={money(data?.totals.forecastOut)}
          label="A pagar no período"
          pressed={show === "out"}
          onClick={() => choose("out")}
          ariaLabel={`A pagar no período: ${money(data?.totals.forecastOut)} — filtrar os dias`}
        />
        <KpiStatCard
          icon={CalendarCheck}
          iconColor="var(--color-status-info)"
          iconBg="var(--color-neutral-50)"
          value={money(last?.projectedBalance)}
          label={last ? `Saldo projetado em ${civil(last.date)}` : "Saldo projetado"}
          onClick={openLast}
          ariaLabel={`Saldo projetado no fim do período: ${money(last?.projectedBalance)} — abrir o último dia`}
        />
      </div>
      <section className="financeiro-bc__panel" aria-label="Projeção por dia">
        <div className="financeiro-bc__toolbar">
          <select className="ui-input sem-patio__account" aria-label="Pátio" name="patio" value={filters.yardId ?? ""} disabled={!yards.data && !filters.yardId} onChange={(event) => filter({ from: filters.from, to: filters.to, ...(event.currentTarget.value ? { yardId: event.currentTarget.value } : {}) })}>
            <option value="">{yards.status === "error" || yards.status === "forbidden" ? "Pátios indisponíveis" : "Todos os pátios"}</option>
            {yards.data?.map((yard) => (
              <option key={yard.id} value={yard.id}>
                {yard.label}
              </option>
            ))}
          </select>
          <PeriodFields value={{ from: filters.from, to: filters.to }} onChange={(value) => filter({ ...filters, ...value })} hint="De hoje em diante, até 366 dias." />
        </div>
        <div className="financeiro-bc__blocks" role="group" aria-label="Período e dias — clique para escolher">
          {PRESETS.map((days) => {
            const preset = upcoming(days);
            return (
              <button key={days} type="button" className="financeiro-bc__block" aria-pressed={filters.from === preset.from && filters.to === preset.to} onClick={() => filter({ ...filters, ...preset })}>
                {`Próximos ${days} dias`}
              </button>
            );
          })}
          <button type="button" className="financeiro-bc__block" aria-pressed={show === "moving"} onClick={() => choose("moving")}>
            Só dias com movimento
          </button>
        </div>
        {chips.length > 0 ? <FilterChips items={chips} /> : null}
        {problem ? (
          <p className="pat-banner pat-banner--error" role="alert">
            {problem}
          </p>
        ) : read.status === "loading" ? (
          <LoadingRows />
        ) : !data ? (
          <LoadFailed what="a projeção" onRetry={refresh} />
        ) : (
          <>
            {data.overdue.count > 0 ? (
              <div className="financeiro-bc__blocks" role="group" aria-label="Vencidos em aberto, fora da projeção">
                <Link className="financeiro-bc__block" to="/finance?aba=rec&filtro=venc">
                  Vencido a receber <b>{formatBRL(data.overdue.receivable)}</b>
                </Link>
                <Link className="financeiro-bc__block" to="/finance?aba=pag&filtro=venc">
                  Vencido a pagar <b>{formatBRL(data.overdue.payable)}</b>
                </Link>
                <span className="sem-patio__blocks-note">Títulos vencidos em aberto não entram no saldo projetado.</span>
              </div>
            ) : null}
            {data.consolidated ? (
              <TrendChart
                data={data.days.flatMap((day) => (day.projectedBalance === null ? [] : [day.projectedBalance]))}
                labels={data.days.flatMap((day) => (day.projectedBalance === null ? [] : [civil(day.date)]))}
                type="area"
                height={96}
                showTooltip={data.days.length <= 7}
                valueFormat={formatBRL}
                ariaLabel="Saldo projetado por dia"
              />
            ) : (
              <p className="sem-patio__note" role="note">
                Há conta usada também fora deste recorte. Por isso o saldo não é calculado aqui; os valores a receber e a pagar continuam certos.
              </p>
            )}
            {shown.length === 0 ? (
              <EmptyRows>{show === "all" ? "Nenhum dia neste período." : "Nenhum dia com este movimento no período."}</EmptyRows>
            ) : (
              <>
                <div className="sem-patio__scroll">
                  <DenseTable
                    columns={columns}
                    rows={page}
                    keyForRow={(day) => day.date}
                    sort={null}
                    onSort={() => undefined}
                    onRowClick={(day) => setOpen((current) => (current === day.date ? null : day.date))}
                    expandedKey={open}
                    renderDetail={(day) => <DayItems key={`${day.date}|${filters.yardId}`} day={day.date} yardId={filters.yardId} />}
                  />
                </div>
                <TablePager
                  pageSize={size}
                  onPageSize={(next) => {
                    setSize(next);
                    restart();
                  }}
                  rangeLabel={`${offset + 1}–${offset + page.length} de ${shown.length.toLocaleString("pt-BR")} ${shown.length === 1 ? "dia" : "dias"}`}
                  onPrev={() => {
                    setOpen(null);
                    setOffset(Math.max(0, offset - size));
                  }}
                  onNext={() => {
                    setOpen(null);
                    setOffset(offset + size);
                  }}
                  canPrev={offset > 0}
                  canNext={offset + size < shown.length}
                />
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}

/** O que compõe o dia, lido só quando a linha abre. */
function DayItems({ day, yardId }: { readonly day: string; readonly yardId?: string }) {
  const { context } = useFinanceApiContext();
  const [offset, setOffset] = useState(0);
  const read = useServerRead(JSON.stringify([day, yardId, offset]), () => listProjectionItems(context, { from: day, to: day, yardId }, offset));
  if (read.status === "loading") return <LoadingRows />;
  if (!read.data) {
    return <StatePanel tone="error" embedded title="Não foi possível carregar os títulos deste dia" detail="A consulta ao servidor falhou. Nada foi alterado." actions={<StatePanelAction label="Tentar novamente" onClick={() => void read.refresh()} />} />;
  }
  const { items, total } = read.data;
  if (total === 0) return <EmptyRows>Nada previsto para este dia.</EmptyRows>;
  return (
    <div className="pat-ab-detail-content">
      <ul className="sem-patio__linked" aria-label={`Movimento de ${civil(day)}`}>
        {items.map((item) => (
          <li key={`${item.source}:${item.id}`}>
            <span>{item.source === "entry" ? (item.direction === "in" ? "Já entrou" : "Já saiu") : item.direction === "in" ? "A receber" : "A pagar"}</span>
            <b>
              {item.source === "title" ? <Link to={`/finance?aba=${item.direction === "in" ? "rec" : "pag"}&filtro=titulo:${item.id}`}>{item.partyName ?? item.description ?? "Título sem descrição"}</Link> : (item.description ?? "Lançamento sem descrição")}
            </b>
            {item.source === "title" && item.partyName && item.description ? <span>{item.description}</span> : null}
            <span className="sem-patio__money">{formatBRL(item.amount)}</span>
          </li>
        ))}
      </ul>
      {total > PROJECTION_ITEMS_PAGE ? (
        <TablePager
          pageSize={PROJECTION_ITEMS_PAGE}
          onPageSize={() => undefined}
          rangeLabel={`${offset + 1}–${offset + items.length} de ${total.toLocaleString("pt-BR")}`}
          onPrev={() => setOffset(Math.max(0, offset - PROJECTION_ITEMS_PAGE))}
          onNext={() => setOffset(offset + PROJECTION_ITEMS_PAGE)}
          canPrev={offset > 0}
          canNext={offset + PROJECTION_ITEMS_PAGE < total}
        />
      ) : null}
    </div>
  );
}
