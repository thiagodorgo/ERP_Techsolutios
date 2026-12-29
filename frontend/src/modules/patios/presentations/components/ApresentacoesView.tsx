import { AlarmClock, BellRing, CalendarClock, CheckCircle2, XCircle, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { DenseTable } from "../../../../components/dense-list/DenseTable";
import { ProportionBars } from "../../../../components/charts";
import type { DenseColumn } from "../../../../components/dense-list/types";
import { KpiStatCard, PageHeader, StatePanel, StatePanelAction, StaleDataBanner, StatusPill, TablePager } from "../../../../components/patterns";
import { formatInstantDate, monthLabel, presentationDueLabel, presentationNotificationLabel, presentationVehicleLabel, presentationState, presentationStateTone, STATE_LABELS, TARGET_LABELS } from "../presentations.adapter";
import type { LoadStatus, PresentationCounts, PresentationItem, PresentationList, PresentationTarget } from "../presentations.types";

export type ApresentacoesViewModel = {
  readonly list: PresentationList; readonly counts: PresentationCounts; readonly status: LoadStatus; readonly stale: boolean; readonly lastUpdatedAt: string | null;
  readonly target: PresentationTarget | null; readonly page: number; readonly pageSize: number; readonly openKey: string | null;
  readonly onTarget: (target: PresentationTarget | null) => void; readonly onPage: (page: number) => void; readonly onPageSize: (size: number) => void;
  readonly onToggle: (id: string) => void; readonly onRetry: () => void; readonly renderDetail: (item: PresentationItem) => ReactNode;
};

const BLOCKS: readonly { readonly target: PresentationTarget; readonly label: string; readonly hint: string; readonly icon: LucideIcon; readonly color: string }[] = [
  { target: "vencidas", label: "Apresentação vencida", hint: "fora do prazo do termo", icon: AlarmClock, color: "var(--color-status-danger)" },
  { target: "no-prazo", label: "No prazo", hint: "aguardando o retorno", icon: CalendarClock, color: "var(--color-status-info)" },
  { target: "sem-notificacao", label: "Vencidas sem notificação emitida", hint: "o próximo passo", icon: BellRing, color: "var(--color-status-warning)" },
  { target: "apresentados", label: "Apresentados", hint: "obrigação cumprida", icon: CheckCircle2, color: "var(--color-status-success)" },
  { target: "anuladas", label: "Anuladas", hint: "com motivo na trilha", icon: XCircle, color: "var(--color-status-pending)" },
];

const columns = (serverNow: string | null | undefined): readonly DenseColumn<PresentationItem>[] => [
  { key: "placa", header: "PLACA", width: "16%", render: (item) => <strong>{item.vehicle.plate ?? "sem placa"}</strong> },
  { key: "veiculo", header: "VEÍCULO", width: "20%", render: (item) => presentationVehicleLabel(item.vehicle) },
  { key: "prazo", header: "PRAZO", width: "24%", tabular: true, render: (item) => `${formatInstantDate(item.dueAt)} · ${presentationDueLabel(item, serverNow)}` },
  { key: "situacao", header: "SITUAÇÃO", width: "16%", render: (item) => {
    const tone = presentationStateTone(item, serverNow);
    return <StatusPill sm label={STATE_LABELS[presentationState(item, serverNow)]} bg={tone.bg} fg={tone.fg} dot={tone.fg} />;
  } },
  { key: "notificacao", header: "NOTIFICAÇÃO", width: "18%", render: (item) => presentationNotificationLabel(item.notification) },
];

function body(model: ApresentacoesViewModel) {
  if (model.status === "forbidden") return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Você não tem acesso aos veículos que precisam voltar ao pátio. Fale com o administrador da organização." />;
  if (model.status === "error") return <StatePanel tone="error" title="Não foi possível carregar os veículos a apresentar" detail="A conexão com o servidor falhou." actions={<StatePanelAction label="Tentar de novo" onClick={model.onRetry} />} />;
  if (model.status === "loading") return <div aria-busy="true">{Array.from({ length: 7 }, (_, index) => <div className="pat-skel" key={index} />)}</div>;
  if (model.list.total === 0) return <StatePanel tone="empty" embedded title={model.target ? "Nada neste filtro" : "Nenhum veículo a apresentar"} detail={model.target ? "Tire o filtro para ver todos." : "Entram aqui os veículos liberados para reparo com prazo de voltar ao pátio. A obrigação nasce no dossiê, a partir do termo de liberação para reparo."} />;
  return <DenseTable columns={columns(model.list.serverNow)} rows={model.list.items} keyForRow={(item) => item.id} sort={null} onSort={() => undefined} onRowClick={(item) => model.onToggle(item.id)} expandedKey={model.openKey} renderDetail={model.renderDetail} cellTitle={(item, key) => key === "veiculo" ? presentationVehicleLabel(item.vehicle) : key === "prazo" ? `${formatInstantDate(item.dueAt)} · ${presentationDueLabel(item, model.list.serverNow)}` : key === "notificacao" ? presentationNotificationLabel(item.notification) : undefined} />;
}

// Só leitura: o servidor não filtra por mês, então a barra não finge ser clicável. Os seis meses mais recentes.
function MonthlyPanel({ list }: { readonly list: PresentationList }) {
  const months = (list.monthly ?? []).slice(-6);
  const items = months.flatMap((point) => [
    { key: `${point.month}-prazo`, label: `${monthLabel(point.month)} no prazo`, value: point.onTime, displayValue: String(point.onTime), color: "var(--color-status-success)" },
    { key: `${point.month}-atraso`, label: `${monthLabel(point.month)} atrasadas`, value: point.late, displayValue: String(point.late), color: "var(--color-status-danger)" },
  ]);
  return <div className="pat-table" data-grafico-apresentacoes="" style={{ marginBottom: 16 }}>
    <div className="pat-table__topbar"><div>
      <div className="pat-table__title">Apresentações no prazo × atrasadas, por mês</div>
      <div className="pat-table__subtitle">Fonte: apresentações baixadas no sistema, pelo mês da apresentação. Anuladas e em aberto não entram.</div>
    </div></div>
    {items.length === 0 ? <p className="pat-ab-detail-note" style={{ padding: "12px 16px" }}>Sem dados</p> : <div style={{ padding: "12px 16px", maxWidth: 420 }}><ProportionBars kind="list" ariaLabel="Apresentações no prazo e atrasadas por mês" items={items} /></div>}
  </div>;
}

export function ApresentacoesView({ model }: { readonly model: ApresentacoesViewModel }) {
  const first = model.list.total === 0 ? 0 : (model.page - 1) * model.pageSize + 1;
  const last = Math.min(model.page * model.pageSize, model.list.total);
  return <div className="aparos aparos--a">
    <PageHeader kicker="PÁTIOS" title="Veículos a apresentar" subtitle="Veículos liberados para reparo que têm de voltar ao pátio até o prazo do termo." />
    {model.stale ? <StaleDataBanner lastUpdatedAt={model.lastUpdatedAt} onRetry={model.onRetry} /> : null}
    {model.status === "forbidden" ? null : <div className="pat-kpi-row pat-kpi-row--5">
      {BLOCKS.slice(0, 2).map((block) => <KpiStatCard key={block.target} icon={block.icon} iconColor={block.color} iconBg="var(--surface-panel-muted)" value={model.counts[block.target]} label={block.label} hint={block.hint} onClick={() => model.onTarget(model.target === block.target ? null : block.target)} pressed={model.target === block.target} ariaLabel={`${block.label}: ${model.counts[block.target]}. Filtrar a lista`} />)}
      <KpiStatCard icon={BLOCKS[2].icon} iconColor={BLOCKS[2].color} iconBg="var(--surface-panel-muted)" value={model.counts["sem-notificacao"]} label={BLOCKS[2].label} hint={BLOCKS[2].hint} onClick={() => model.onTarget(model.target === "sem-notificacao" ? null : "sem-notificacao")} pressed={model.target === "sem-notificacao"} ariaLabel={`${BLOCKS[2].label}: ${model.counts["sem-notificacao"]}. Filtrar a lista`} />
      {BLOCKS.slice(3).map((block) => <KpiStatCard key={block.target} icon={block.icon} iconColor={block.color} iconBg="var(--surface-panel-muted)" value={model.counts[block.target]} label={block.label} hint={block.hint} onClick={() => model.onTarget(model.target === block.target ? null : block.target)} pressed={model.target === block.target} ariaLabel={`${block.label}: ${model.counts[block.target]}. Filtrar a lista`} />)}
    </div>}
    {model.status === "ready" ? <MonthlyPanel list={model.list} /> : null}
    <div className="pat-table">
      <div className="pat-table__topbar">
        <div>
          <div className="pat-table__title">Lista</div>
          <div className="pat-table__subtitle">Ordenada pelo prazo</div>
        </div>
      </div>
      {model.target ? <div className="pat-filtro-chip-bar"><span className="pat-filtro-chip">{`Filtro: ${TARGET_LABELS[model.target]}`}<button type="button" aria-label={`Remover o filtro ${TARGET_LABELS[model.target]}`} onClick={() => model.onTarget(null)}>✕</button></span></div> : null}
      {body(model)}
      {model.status === "ready" && model.list.total > 0 ? <TablePager pageSize={model.pageSize} pageSizeOptions={[25, 50, 100]} rangeLabel={`${first}–${last} de ${model.list.total}`} onPrev={() => model.onPage(model.page - 1)} onNext={() => model.onPage(model.page + 1)} canPrev={model.page > 1} canNext={last < model.list.total} onPageSize={model.onPageSize} /> : null}
    </div>
  </div>;
}
