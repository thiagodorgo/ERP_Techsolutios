import { FilterChip } from "../../../components/patterns";
import { AlertTriangle, FileCheck, LayoutGrid, UserX, WifiOff, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { CriticalQueueKind } from "../dashboard.adapter";
import { ACTIVE_DISPATCH_STATUSES, dispatchStatusMeta, fieldStatusMeta, relativeTimeFrom } from "../dashboard.adapter";
import {
  BlockEmpty,
  BlockForbidden,
  BlockTable,
  buildPriorityQueue,
  DashHeader,
  DashStatusStrip,
  groupRecentEvents,
  KpiPanel,
  REGISTRY,
  SkeletonRows,
  SummaryFailure,
  TONE,
  VolumeBars,
  volumeBody,
} from "./dashboard.shared";
import type { DashboardState, DashboardViewModel } from "./dashboard.view-model";
import { hasPriorityQueueSource, PriorityQueueRows, PriorityQueueUniverse } from "./DashboardPriorityQueue";

// B-APAR-DASH — APARÊNCIA C "Central de prioridades" (referência aprovada `screen-refs/dashboard-3opcoes.reference.html`,
// `renderC`/`railC`/`linhaFila`): o que pede decisão agora numa FILA ÚNICA, pela ordem de `buildCriticalQueue` (1 OS
// atrasada · 2 OS prioritária · 3 operador sem sinal · 4 aprovação pendente · 5 OS sem operador; uma entidade aparece uma
// vez), com blocos que filtram a fila; e, ao lado, a coluna fixa com o "Resumo do dia" (os 5 números, que abrem o detalhe
// do cartão), o volume de 14 dias (recorte da MESMA série de 30) e o "Agora" (campo, despachos, eventos). O selo de tipo
// é o `StatusPill` da biblioteca, com o ponto da cor do tipo (o plano mandou medir antes de criar componente: ele serve).
// Sem `work_orders:read` (Suporte) a fila tem só as atrasadas e as prioritárias que o agregado manda. VIEW PURA.

type BlockKey = "todas" | CriticalQueueKind;

const BLOCKS: readonly { readonly key: BlockKey; readonly label: string; readonly icon: LucideIcon; readonly fg: string; readonly bg: string }[] = [
  { key: "todas", label: "Todas as prioridades", icon: LayoutGrid, fg: "var(--tela-info)", bg: "var(--tela-info-fundo)" },
  { key: "os_atrasada", label: "Atrasadas", icon: AlertTriangle, fg: "var(--tela-perigo)", bg: "var(--tela-perigo-fundo)" },
  { key: "os_prioritaria", label: "Prioridade alta/urgente", icon: AlertTriangle, fg: "var(--tela-aviso)", bg: "var(--tela-aviso-fundo)" },
  { key: "campo_sem_sinal", label: "Sem sinal recente", icon: WifiOff, fg: "var(--tela-aviso)", bg: "var(--tela-aviso-fundo)" },
  { key: "aprovacao_pendente", label: "Pendentes de aprovação", icon: FileCheck, fg: "var(--tela-roxo)", bg: "var(--tela-roxo-fundo)" },
  { key: "os_sem_operador", label: "Sem técnico", icon: UserX, fg: "var(--tela-texto-2)", bg: "var(--tela-neutro-fundo)" },
];

function RailItems({ model, rail }: { readonly model: DashboardViewModel; readonly rail: DashboardState["rail"] }) {
  if (rail === "campo") {
    const { locations } = model;
    if (!model.access.readLocations || locations.status === "forbidden") return <BlockForbidden>Seu perfil não vê a localização.</BlockForbidden>;
    if (locations.status === "loading") return <SkeletonRows cols={2} />;
    if (locations.status === "error") return <BlockEmpty state="error">Não foi possível carregar as localizações.</BlockEmpty>;
    if (locations.items.length === 0) return <BlockEmpty>Nenhum operador com localização recente.</BlockEmpty>;
    return (
      <>
        {/* Mesma ordem do "Status de campo" (deriveFieldStatusRows): sem sinal primeiro, depois a posição mais recente. */}
        {[...locations.items].sort((a, b) => Number(b.isStale) - Number(a.isStale) || b.capturedAt.localeCompare(a.capturedAt)).map((location) => {
          const meta = fieldStatusMeta(location);
          const name = location.displayName || location.operatorName || "Operador de campo";
          const os = location.currentWorkOrder;
          return (
            <button key={location.id} type="button" className="apardash-rail-item" onClick={() => model.onNavigate("/operations/map")} aria-label={`${name} · ${meta.label} — abrir mapa`}>
              <span className="apardash-rail-item__av" style={{ background: TONE[meta.tone].bg, color: TONE[meta.tone].fg }} aria-hidden="true">
                {initials(name)}
              </span>
              <span className="apardash-rail-item__txt">
                <span className="apardash-rail-item__t">{name}</span>
                <span className="apardash-rail-item__m">{os ? `${os.code} · ${os.title}` : `atualizado ${relativeTimeFrom(location.capturedAt, model.now) || "—"}`}</span>
              </span>
              <span className="apardash-rail-item__r" style={{ color: TONE[meta.tone].fg }}>
                {meta.label}
              </span>
            </button>
          );
        })}
      </>
    );
  }
  if (rail === "desp") {
    const { dispatches } = model;
    if (!model.access.readDispatches || dispatches.status === "forbidden") return <BlockForbidden>Seu perfil não acompanha despachos.</BlockForbidden>;
    if (dispatches.status === "loading") return <SkeletonRows cols={2} />;
    if (dispatches.status === "error") return <BlockEmpty state="error">Não foi possível carregar os despachos.</BlockEmpty>;
    // Mesma regra de `deriveActiveDispatchRows`: situação não terminal, ou desconhecida (tolerada).
    const active = dispatches.items.filter((dispatch) => ACTIVE_DISPATCH_STATUSES.has(dispatch.status) || dispatchStatusMeta(dispatch.status).label === "Status desconhecido");
    if (active.length === 0) return <BlockEmpty>Nenhum despacho ativo no momento.</BlockEmpty>;
    return (
      <>
        {active.map((dispatch) => {
          const meta = dispatchStatusMeta(dispatch.status);
          const title = `${dispatch.workOrderCode ?? "Despacho"} · ${dispatch.workOrderTitle ?? dispatch.observation ?? "Sem descrição"}`;
          const open = () => (model.access.readWorkOrders ? model.onOpenWorkOrder(dispatch.workOrderId) : model.onNavigate("/operations/dispatches"));
          return (
            <button key={dispatch.id} type="button" className="apardash-rail-item" onClick={open} aria-label={`${title} · ${meta.label} — ${model.access.readWorkOrders ? "abrir OS" : "abrir despachos"}`}>
              <span className="pat-dash-dot" style={{ background: TONE[meta.tone].dot }} aria-hidden="true" />
              <span className="apardash-rail-item__txt">
                <span className="apardash-rail-item__t">{title}</span>
                <span className="apardash-rail-item__m">{relativeTimeFrom(dispatch.updatedAt ?? dispatch.createdAt, model.now) || "—"}</span>
              </span>
              <span className="apardash-rail-item__r" style={{ color: TONE[meta.tone].fg }}>
                {meta.label}
              </span>
            </button>
          );
        })}
      </>
    );
  }
  const { summary } = model;
  if (summary.status === "loading") return <SkeletonRows cols={2} />;
  if (summary.status !== "ready") return <BlockEmpty state="error">Não foi possível carregar os eventos recentes.</BlockEmpty>;
  const groups = groupRecentEvents(summary.events);
  if (groups.length === 0) return <BlockEmpty>Sem atividade recente.</BlockEmpty>;
  return (
    <>
      {groups.map((group) => {
        const workOrderId = group.items[0].workOrderId;
        const inner: ReactNode = (
          <>
            <span className="pat-dash-dot" style={{ background: TONE[group.tone].dot }} aria-hidden="true" />
            <span className="apardash-rail-item__txt">
              <span className="apardash-rail-item__t">{group.items.length > 1 ? `${group.label} · ${group.items.length} eventos` : group.label}</span>
              <span className="apardash-rail-item__m">{group.message}</span>
            </span>
            <span className="apardash-rail-item__r apardash-rail-item__r--ago">{relativeTimeFrom(group.items[0].createdAt, model.now) || "—"}</span>
          </>
        );
        // Sem `work_orders:read` o evento é só leitura (nada de botão morto).
        return model.access.readWorkOrders && workOrderId ? (
          <button key={group.id} type="button" className="apardash-rail-item" onClick={() => model.onOpenWorkOrder(workOrderId)} aria-label={`${group.label} · ${group.message} — abrir OS`}>
            {inner}
          </button>
        ) : (
          <div key={group.id} className="apardash-rail-item apardash-rail-item--static">
            {inner}
          </div>
        );
      })}
    </>
  );
}

const initials = (name: string) =>
  name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

function Rail({ model }: { readonly model: DashboardViewModel }) {
  const { summary, state } = model;
  if (summary.status === "loading") {
    return (
      <aside className="apardash-c-rail" aria-label="Resumo e campo" data-state="loading">
        <section className="pat-card">
          <span className="pat-skel" style={{ display: "block", height: 180 }} />
        </section>
      </aside>
    );
  }
  if (summary.status !== "ready") {
    return (
      <aside className="apardash-c-rail" aria-label="Resumo e campo">
        <section className="pat-card">
          <h2 className="pat-card__title">Resumo</h2>
          <BlockEmpty state="error">Indicadores indisponíveis no momento.</BlockEmpty>
        </section>
      </aside>
    );
  }
  const byId = new Map(summary.kpis.map((kpi) => [kpi.id, kpi]));
  const overdue = Number(byId.get("overdue")?.value ?? 0);
  const toggleTile = (key: string): DashboardState => {
    const opening = state.cartao !== key;
    // "Atrasadas" filtra a fila pelo bloco de atrasadas (referência); fechá-lo devolve a fila inteira.
    const bloco = opening && key === "overdue" ? "os_atrasada" : state.cartao === "overdue" && state.bloco === "os_atrasada" ? "todas" : state.bloco;
    return { ...state, cartao: opening ? key : null, bloco, linha: null };
  };
  const tile = (key: string, full = false) => {
    const kpi = byId.get(key);
    if (!kpi) return null;
    return (
      <button
        key={key}
        type="button"
        className={full ? "apardash-c-kpi apardash-c-kpi--full" : "apardash-c-kpi"}
        aria-pressed={state.cartao === key}
        aria-label={`${kpi.label}: ${kpi.value} — ver detalhes`}
        onClick={() => model.onState(toggleTile(key))}
      >
        <b style={{ color: key === "overdue" && overdue > 0 ? "var(--tela-perigo)" : "var(--text-strong)" }}>{kpi.value}</b>
        <span>{kpi.label}</span>
      </button>
    );
  };
  const days = model.series.items.slice(-14);
  const tabs = [
    { key: "campo", label: "Campo", allowed: model.access.readLocations },
    { key: "desp", label: "Despachos", allowed: model.access.readDispatches },
    { key: "evt", label: "Eventos", allowed: true },
  ] as const;
  const visibleTabs = tabs.filter((tab) => tab.allowed);
  const rail = visibleTabs.find((tab) => tab.key === state.rail)?.key ?? visibleTabs[0]!.key;
  return (
    <aside className="apardash-c-rail" aria-label="Resumo e campo">
      <section className="pat-card apardash-c-card">
        <div className="pat-card__head">
          <h2 className="pat-card__title">Resumo do dia</h2>
          <span className="pat-card__subtitle" style={{ margin: 0 }}>
            recarrega sozinho
          </span>
        </div>
        <div className="apardash-c-kpis">
          {tile("open")}
          {tile("in_progress")}
          {tile("overdue")}
          {tile("created_today")}
          {tile("completed", true)}
        </div>
        {/* Na C só "Atrasadas" filtra a fila (pelo bloco); os demais números só explicam. */}
        <KpiPanel model={model} rail filterText={state.cartao === "overdue" && state.bloco === "os_atrasada" ? "A fila está filtrada por “Atrasadas”." : undefined} />
        <div className="apardash-c-cads">
          {REGISTRY.flatMap((entry) => {
            const kpi = byId.get(entry.id);
            return kpi ? [{ id: entry.id, label: entry.label, value: kpi.value }] : [];
          }).map((entry, index) => (
            <span key={entry.id}>
              {index > 0 ? <span aria-hidden="true">· </span> : null}
              <b>{entry.value}</b> {entry.label}
            </span>
          ))}
        </div>
      </section>
      <section className="pat-card apardash-c-card">
        <div className="pat-dash-chart-head" style={{ marginBottom: 10 }}>
          <div>
            <h2 className="pat-card__title">Volume · 14 dias</h2>
            <div className="pat-card__subtitle">abertas, concluídas e canceladas</div>
          </div>
        </div>
        {volumeBody(model, days, () => <VolumeBars points={days} compact />)}
      </section>
      <section className="pat-card apardash-c-card">
        <div className="pat-card__head">
          <h2 className="pat-card__title">Agora</h2>
        </div>
        <div className="pat-os-tabs" role="group" aria-label="O que mostrar" style={{ marginTop: 6 }}>
          {visibleTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={rail === tab.key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
              aria-pressed={rail === tab.key}
              onClick={() => model.onState({ ...state, rail: tab.key })}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="apardash-rail-lista">
          <RailItems model={model} rail={rail} />
        </div>
      </section>
    </aside>
  );
}

export function DashboardViewC(model: DashboardViewModel) {
  const header = <DashHeader model={model} kicker="VISÃO GERAL · CENTRAL DE PRIORIDADES" subtitle="O que pede decisão agora, numa fila só — e o resumo do dia ao lado" />;
  if (model.summary.status === "forbidden") {
    return (
      <div data-aparencia="C" className="apardash apardash--c">
        {header}
        <SummaryFailure model={model} />
      </div>
    );
  }
  const { state } = model;
  const blocks = BLOCKS.filter(({ key }) => key === "todas" || hasPriorityQueueSource(model, key));
  const bloco: BlockKey = blocks.some((block) => block.key === state.bloco) ? (state.bloco as BlockKey) : "todas";

  let blocksNode: ReactNode = null;
  let body: ReactNode;
  let count = "";
  let universe: ReactNode = null;
  if (model.summary.status === "loading") {
    blocksNode = (
      <div className="apardash-c-blocos" data-state="loading" aria-hidden="true">
        {Array.from({ length: 5 }).map((_, index) => (
          <div key={index} className="apardash-bloco-c">
            <span className="pat-skel" style={{ width: 30, height: 30 }} />
            <span className="pat-skel" style={{ width: "60%", height: 12 }} />
          </div>
        ))}
      </div>
    );
    body = <SkeletonRows cols={4} rows={5} />;
  } else if (model.summary.status === "error") {
    body = (
      <div className="apardash-lista-vazia" data-state="error">
        <b>Não foi possível carregar a fila de prioridades</b>
        <span>
          Tentaremos novamente na próxima atualização —{" "}
          <button type="button" className="pat-link" onClick={model.onRetry}>
            Tentar novamente
          </button>
        </span>
      </div>
    );
  } else {
    const queue = buildPriorityQueue(model).items;
    const visible = bloco === "todas" ? queue : queue.filter((item) => item.kind === bloco);
    count = `${visible.length !== queue.length ? `${visible.length} de ` : ""}${queue.length} ${queue.length === 1 ? "item" : "itens"}`;
    blocksNode = (
      <div className="apardash-c-blocos">
        {blocks.map((block) => {
          const n = block.key === "todas" ? queue.length : queue.filter((item) => item.kind === block.key).length;
          const Icon = block.icon;
          return (
            <button
              key={block.key}
              type="button"
              className="apardash-bloco-c"
              aria-pressed={bloco === block.key}
              aria-label={`${block.label}: ${n} — filtrar a fila`}
              onClick={() => {
                const next = bloco === block.key || block.key === "todas" ? "todas" : block.key;
                model.onState({ ...state, bloco: next, cartao: state.cartao === "overdue" && next !== "os_atrasada" ? null : state.cartao, linha: null });
              }}
            >
              <span className="pat-kpi__tile" style={{ background: block.bg, color: block.fg, width: 32, height: 32, flexShrink: 0 }} aria-hidden="true">
                <Icon size={16} />
              </span>
              <span>
                <b style={{ color: n && block.key !== "todas" ? block.fg : "var(--text-strong)" }}>{n}</b>
                <span className="apardash-bloco-c__rot">{block.label}</span>
              </span>
            </button>
          );
        })}
      </div>
    );
    universe = <PriorityQueueUniverse model={model} />;
    const blockLabel = bloco === "todas" ? null : (BLOCKS.find((block) => block.key === bloco)?.label ?? null);
    body = (
      <>
        <FilterChip label={blockLabel} onClear={() => model.onState({ ...state, bloco: "todas", cartao: state.cartao === "overdue" ? null : state.cartao, linha: null })} />
        <BlockTable widths={[138, null, 140, 40]} head={["TIPO", "ITEM", "SITUAÇÃO", ""]}>
          {visible.length === 0 ? (
            <tr>
              <td colSpan={4} style={{ padding: 0 }}>
                <div className="apardash-lista-vazia" data-state="empty">
                  <b>{queue.length > 0 ? "Nada neste filtro" : "Nenhuma prioridade no momento"}</b>
                  <span>{queue.length > 0 ? "Escolha outro bloco acima." : "Atrasos, prioridades, operadores sem sinal e aprovações aparecem aqui."}</span>
                </div>
              </td>
            </tr>
          ) : (
            <PriorityQueueRows model={model} items={visible} />
          )}
        </BlockTable>
      </>
    );
  }

  return (
    <div data-aparencia="C" className="apardash apardash--c">
      {header}
      <DashStatusStrip model={model} />
      {model.summary.status === "error" ? <SummaryFailure model={model} /> : null}
      {blocksNode}
      {universe}
      <div className="apardash-c-mesa">
        <section className="pat-table">
          <div className="pat-table__topbar">
            <h2 className="pat-card__title">Fila de prioridades</h2>
            {count ? <span className="pat-table__count">{count}</span> : null}
          </div>
          {body}
        </section>
        <Rail model={model} />
      </div>
    </div>
  );
}
