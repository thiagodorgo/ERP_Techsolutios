import { CalendarClock, ChevronDown, ChevronRight, Clock, Truck, UserRound } from "lucide-react";
import type { ReactNode } from "react";

import { formatDispatchDate, getDispatchStatusTone } from "../dispatches.adapter";
import { DISPATCH_STAGES, stagesReached } from "../dispatches-view.logic";
import type { DispatchListItem } from "../dispatches.types";
import { DispatchPriorityBadge } from "./DispatchPriorityBadge";
import { DispatchStatusBadge } from "./DispatchStatusBadge";

// O cartão da referência (`despachos.png`): código, prioridade, conteúdo, situação e hora em cima; a trilha no meio; quem
// atende e o progresso embaixo. A referência desenha paradas de rota, que o sistema não tem: a trilha mostra as ETAPAS reais.

const ACCENT = {
  success: "var(--color-status-success)",
  danger: "var(--color-status-danger)",
  warning: "var(--color-status-warning)",
  info: "var(--color-status-info)",
  pending: "var(--color-status-pending)",
} as const;

const STEP = 100 / DISPATCH_STAGES.length;

function StageTrack({ item, accent }: { readonly item: DispatchListItem; readonly accent: string }) {
  const reached = stagesReached(item.status);
  const current = (reached ?? 0) - 1;
  return (
    <span data-trilha={reached ?? "encerrado"} style={{ position: "relative", display: "grid", gridTemplateColumns: `repeat(${DISPATCH_STAGES.length}, minmax(0, 1fr))`, margin: "14px 0 12px" }}>
      <span aria-hidden="true" className="despacho-cartao__trilha" style={{ left: `${STEP / 2}%`, width: `${100 - STEP}%`, background: "var(--color-neutral-100)" }} />
      {current > 0 ? <span aria-hidden="true" className="despacho-cartao__trilha" style={{ left: `${STEP / 2}%`, width: `${current * STEP}%`, background: accent }} /> : null}
      {DISPATCH_STAGES.map((stage, index) => {
        const done = index <= current;
        const moving = index === current && (item.status === "on_route" || item.status === "arrived");
        return (
          <span key={stage.status} style={{ position: "relative", display: "flex", flexDirection: "column", alignItems: "center", gap: 5, minWidth: 0 }}>
            <span style={{ height: 20, display: "flex", alignItems: "center" }} aria-hidden="true">
              {moving ? (
                <span style={{ width: 22, height: 22, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--surface-panel)", border: `2px solid ${accent}`, color: accent }}>
                  <Truck size={12} />
                </span>
              ) : (
                <span style={{ width: 13, height: 13, borderRadius: "50%", background: done ? accent : "var(--color-neutral-200)", boxShadow: "0 0 0 3px var(--surface-panel)" }} />
              )}
            </span>
            <span className="despacho-cartao__texto" style={{ maxWidth: "100%", fontSize: 11, fontWeight: index === current ? 800 : 600, color: done ? "var(--text-strong)" : "var(--text-secondary)" }}>{stage.label}</span>
          </span>
        );
      })}
    </span>
  );
}

export function DispatchCard({
  item,
  open,
  onToggle,
  children,
}: {
  readonly item: DispatchListItem;
  readonly open: boolean;
  readonly onToggle: () => void;
  /** O detalhe, logo abaixo do cartão aberto. */
  readonly children?: ReactNode;
}) {
  const accent = ACCENT[getDispatchStatusTone(item.status)];
  const reached = stagesReached(item.status);
  const code = item.workOrderCode ?? item.workOrderId;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <article data-despacho={item.id} style={{ minWidth: 0 }}>
      <button
        type="button"
        className="pat-kpi pat-kpi--clickable"
        aria-expanded={open}
        aria-controls={open ? `despacho-${item.id}` : undefined}
        onClick={onToggle}
        style={{ borderLeft: `3px solid ${accent}` }}
      >
        <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 9, minWidth: 0 }}>
          <span className="despacho-cartao__texto" title={code} style={{ maxWidth: "30%", fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--color-status-info)" }}>{code}</span>
          <DispatchPriorityBadge priority={item.priority} />
          <span className="despacho-cartao__texto" title={item.workOrderTitle} style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: "var(--text-secondary)" }}>{item.workOrderTitle ?? "Título não carregado"}</span>
          <DispatchStatusBadge status={item.status} />
          <span className="despacho-cartao__rodape-item" style={{ flexShrink: 0, fontSize: 11.5 }}>
            <Clock size={13} aria-hidden="true" />
            atualizado <strong style={{ color: "var(--text-strong)", fontVariantNumeric: "tabular-nums" }}>{formatDispatchDate(item.updatedAt ?? item.createdAt)}</strong>
          </span>
        </span>
        <StageTrack item={item} accent={accent} />
        <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 16, paddingTop: 11, borderTop: "1px solid var(--border-subtle)", fontSize: 12 }}>
          <span className="despacho-cartao__rodape-item">
            <UserRound size={14} aria-hidden="true" style={{ flexShrink: 0 }} />
            <span title={item.operatorName} className="despacho-cartao__texto">{item.operatorName ?? "Nome indisponível"}</span>
          </span>
          <span className="despacho-cartao__rodape-item" style={{ flexShrink: 0 }}>
            <CalendarClock size={14} aria-hidden="true" />
            criado {formatDispatchDate(item.createdAt)}
          </span>
          <span>{item.towVehicle ? `Viatura: ${item.towVehicle.plate} · ${item.towVehicle.model}` : "Viatura não informada"}</span>
          {item.fixedVehicleSkipped ? <span role="status">O carro fixo não está disponível. Escolha outro no chamado.</span> : null}
          <span style={{ marginLeft: "auto", flexShrink: 0, display: "inline-flex", alignItems: "center", gap: 7, fontWeight: 700, color: "var(--text-strong)" }}>
            {reached === null ? (
              "Encerrado sem conclusão"
            ) : (
              <>
                {`${reached}/${DISPATCH_STAGES.length} etapas`}
                <span style={{ color: accent }}>{`${Math.round((reached / DISPATCH_STAGES.length) * 100)}%`}</span>
              </>
            )}
            <Chevron size={15} aria-hidden="true" />
          </span>
        </span>
      </button>
      {children}
    </article>
  );
}
