import { ArrowRight, FileCheck, Map as MapIcon, Send } from "lucide-react";

import { StatusPill } from "../../../components/patterns";
import { entityTypeLabel } from "../../work-orders/approval.types";
import { relativeTimeFrom, type CriticalQueueItem, type CriticalQueueKind } from "../dashboard.adapter";
import {
  agendaCountdown,
  agendaText,
  BlockRow,
  clock,
  PriorityText,
  QUEUE_KIND,
  queueWorkOrderId,
  RowField,
  statusPill,
  TONE,
} from "./dashboard.shared";
import type { DashboardViewModel } from "./dashboard.view-model";

/** Um assunto só entra quando o perfil pode consultar a fonte e a leitura teve sucesso. */
export function hasPriorityQueueSource(model: DashboardViewModel, type: CriticalQueueKind): boolean {
  if (type === "campo_sem_sinal") return model.access.readLocations && model.locations.status === "ready";
  if (type === "aprovacao_pendente") return model.access.readApprovals && model.approvals?.status === "ready";
  if (type === "os_sem_operador") return model.access.readWorkOrders && model.workOrders?.status === "ready";
  return true;
}

const PRIORITY_LABEL: Readonly<Record<string, string>> = { urgent: "Urgente", high: "Alta", medium: "Média", low: "Baixa" };

/** A OS por trás de um item da fila: a crítica do agregado ou a da página de OS (o que tiver o id). */
function queueOrder(model: DashboardViewModel, workOrderId: string) {
  const critical = model.summary.critical.find((entry) => entry.id === workOrderId);
  if (critical) return critical;
  const listed = model.workOrders?.items.find((entry) => entry.id === workOrderId);
  return listed
    ? { code: listed.code, customerName: listed.customerName ?? null, title: listed.title, scheduledFor: listed.scheduledFor ?? null, priority: listed.priority, priorityLabel: PRIORITY_LABEL[listed.priority] ?? listed.priority }
    : null;
}

/** Rótulo do selo de tipo: "Urgente" quando a OS prioritária é urgente (o `severity` crítico), como a referência. */
function queueTypeLabel(item: CriticalQueueItem): string {
  return item.kind === "os_prioritaria" && item.severity === "critical" ? "Urgente" : QUEUE_KIND[item.kind].label;
}

function QueueDetail({ model, item }: { readonly model: DashboardViewModel; readonly item: CriticalQueueItem }) {
  const workOrderId = queueWorkOrderId(item);
  if (workOrderId) {
    const order = queueOrder(model, workOrderId);
    const countdown = order ? agendaCountdown(order.scheduledFor, model.now) : null;
    return (
      <>
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
          <div className="pat-ab-detail-col">
            <RowField label="OS">
              <span className="pat-mono">{order?.code ?? item.title.split(" · ")[0]}</span>
            </RowField>
            <RowField label="Cliente">{order ? (order.customerName ?? "Sem cliente vinculado") : "—"}</RowField>
            <RowField label="Serviço">{order?.title ?? "—"}</RowField>
          </div>
          <div className="pat-ab-detail-col">
            <RowField label="Agenda">{order && countdown ? <b style={{ color: countdown.color }}>{agendaText(order.scheduledFor, model.now)}</b> : "—"}</RowField>
            <RowField label="Prioridade">{order ? <PriorityText priority={order.priority} label={order.priorityLabel} /> : "—"}</RowField>
            <RowField label="Situação">{statusPill(item.statusLabel, item.tone)}</RowField>
          </div>
        </div>
        <div className="pat-ab-detail-actions">
          {model.access.readWorkOrders ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={() => model.onOpenWorkOrder(workOrderId)}>
              <ArrowRight size={14} aria-hidden="true" />
              Abrir OS
            </button>
          ) : (
            <span className="pat-ab-detail-note">Seu perfil vê esta OS no painel, mas não abre ordens de serviço.</span>
          )}
          {item.kind === "os_sem_operador" && model.access.readDispatches && model.access.can("field_dispatch:create") ? (
            <button type="button" className="pat-btn" onClick={() => model.onNavigate(`/operations/dispatches?workOrderId=${workOrderId}`)}>
              <Send size={14} aria-hidden="true" />
              Despachar
            </button>
          ) : null}
          {model.access.readWorkOrders && model.access.readLocations ? (
            <button type="button" className="pat-btn" onClick={() => model.onNavigate("/operations/map")}>
              <MapIcon size={14} aria-hidden="true" />
              Abrir mapa
            </button>
          ) : null}
        </div>
      </>
    );
  }
  if (item.kind === "campo_sem_sinal") {
    const location = model.locations.items.find((entry) => `stale-${entry.id}` === item.id);
    const os = location?.currentWorkOrder ?? null;
    return (
      <>
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
          <div className="pat-ab-detail-col">
            <RowField label="Operador">{location ? [location.displayName || location.operatorName || "Operador de campo", location.teamName].filter(Boolean).join(" · ") : item.title}</RowField>
            <RowField label="OS atual">{os ? `${os.code} · ${os.title}` : "nenhuma"}</RowField>
          </div>
          <div className="pat-ab-detail-col">
            <RowField label="Última posição">
              {location
                ? `${relativeTimeFrom(location.capturedAt, model.now) || "—"} · ${clock(location.capturedAt)}${typeof location.accuracyMeters === "number" ? ` · precisão ${Math.round(location.accuracyMeters)} m` : ""}`
                : "—"}
            </RowField>
            <RowField label="Bateria">{location && typeof location.batteryLevel === "number" ? `${Math.round(location.batteryLevel)}% na última posição` : "—"}</RowField>
          </div>
        </div>
        <div className="pat-ab-detail-actions">
          <button type="button" className="pat-btn pat-btn--primary" onClick={() => model.onNavigate("/operations/map")}>
            <MapIcon size={14} aria-hidden="true" />
            Abrir mapa
          </button>
          {os && model.access.readWorkOrders ? (
            <button type="button" className="pat-btn" onClick={() => model.onOpenWorkOrder(os.id)}>
              <ArrowRight size={14} aria-hidden="true" />
              Abrir OS
            </button>
          ) : null}
        </div>
      </>
    );
  }
  // Aprovação pendente.
  const approval = model.approvals?.items.find((entry) => `approval-${entry.id}` === item.id);
  return (
    <>
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <RowField label="Entidade">{approval ? entityTypeLabel(approval.entityType) : "—"}</RowField>
          <RowField label="Pendência">{item.description}</RowField>
        </div>
        <div className="pat-ab-detail-col">
          <RowField label="Solicitado em">{approval ? `${clock(approval.requestedAt)} · ${relativeTimeFrom(approval.requestedAt, model.now) || "—"}` : "—"}</RowField>
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {model.access.readWorkOrders ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={() => model.onNavigate(item.action.to)}>
            <FileCheck size={14} aria-hidden="true" />
            {item.action.label}
          </button>
        ) : null}
      </div>
    </>
  );
}

/** Chave da linha da fila: o código da OS para os itens de OS (o id interno nunca vai ao HTML); o id do registro para os demais. */
function queueRowKey(model: DashboardViewModel, item: CriticalQueueItem): string {
  const workOrderId = queueWorkOrderId(item);
  const code = workOrderId ? queueOrder(model, workOrderId)?.code : null;
  return code ? `fila:${item.kind}:${code}` : `fila:${item.id}`;
}

export function PriorityQueueRows({ model, items }: { readonly model: DashboardViewModel; readonly items: readonly CriticalQueueItem[] }) {
  return (
    <>
      {items.map((item) => {
        const kind = QUEUE_KIND[item.kind];
        const tone = TONE[kind.tone];
        const situation =
          item.kind === "campo_sem_sinal" ? statusPill("Sem sinal recente", "warning") : item.kind === "aprovacao_pendente" ? statusPill("Aguardando decisão", "accent") : statusPill(item.statusLabel, item.tone);
        return (
          <BlockRow
            key={item.id}
            model={model}
            rowKey={queueRowKey(model, item)}
            colSpan={4}
            cells={[
              { key: "tipo", content: <StatusPill label={queueTypeLabel(item)} bg={tone.bg} fg={tone.fg} dot={tone.dot} sm /> },
              {
                key: "item",
                title: `${item.title} · ${item.description}`,
                content: (
                  <>
                    <span className="apardash-cel-main">{item.title}</span>
                    <span className="apardash-cel-meta">{item.description}</span>
                  </>
                ),
              },
              { key: "situacao", content: situation, className: "apardash-right" },
            ]}
            detail={() => <QueueDetail model={model} item={item} />}
          />
        );
      })}
    </>
  );
}

/**
 * D-007: o universo de cada contagem da fila. As atrasadas e prioritárias vêm das OS críticas que o painel recebe (e da
 * lista de OS, quando lida); "Sem técnico" vem da lista de OS lida por inteiro, com o total que o servidor informa — com
 * "Ver todas" para a lista já recortada se ainda houver OS fora do que foi carregado. Falha ou 403 da página: o tipo some com o aviso.
 */
export function PriorityQueueUniverse({ model }: { readonly model: DashboardViewModel }) {
  const critical = model.summary.critical.length;
  const page = model.access.readWorkOrders ? model.workOrders : null;
  const ready = page?.status === "ready";
  return (
    <div className="apardash-universo" data-universo="">
      <span>{`OS atrasadas e prioritárias: entre as ${critical} OS críticas que o painel recebe${ready ? ` e as ${page.loaded} OS carregadas` : ""}.`}</span>
      {ready ? (
        <>
          {" "}
          <span>{`OS sem técnico: entre as ${page.loaded} OS carregadas, de ${page.serverTotal}.`}</span>
          {page.partial ? (
            <>
              {" "}
              <button type="button" className="pat-link" onClick={() => model.onNavigate("/work-orders?aba=sem-tecnico")}>
                Ver todas
              </button>
            </>
          ) : null}
        </>
      ) : page?.status === "loading" ? (
        <span data-state="loading"> Carregando as OS sem técnico…</span>
      ) : page?.status === "forbidden" ? (
        <span data-state="forbidden"> Acesso não permitido à lista de OS: o tipo “Sem técnico” não aparece.</span>
      ) : page?.status === "error" ? (
        <span data-state="error">
          {" "}
          Não foi possível carregar as OS sem técnico.{" "}
          <button type="button" className="pat-link" onClick={model.onRetry}>
            Tentar novamente
          </button>
        </span>
      ) : null}
    </div>
  );
}
