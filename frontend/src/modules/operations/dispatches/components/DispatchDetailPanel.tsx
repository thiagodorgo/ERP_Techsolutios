import { Link } from "react-router-dom";
import { MapPin, Route, UserRound } from "lucide-react";
import type { ReactNode } from "react";

import { DetailProp } from "../../../../components/patterns";
import { formatDispatchDate, getDispatchPriorityLabel, getDispatchStatusLabel } from "../dispatches.adapter";
import { DISPATCH_STAGES, dispatchAssignmentLocked } from "../dispatches-view.logic";
import type { DispatchDetail, DispatchListItem } from "../dispatches.types";

export type DispatchPanel = "status" | "reassign" | "tracking";

export function DispatchDetailPanel({
  item,
  detail,
  problem,
  canStatus,
  canReassign,
  canTrack,
  panel,
  onPanel,
  onRetry,
  children,
}: {
  readonly item: DispatchListItem;
  /** Horários e histórico, que só o detalhe do servidor traz; `null` enquanto não chegaram. */
  readonly detail: DispatchDetail | null;
  readonly problem: "refused" | "failed" | null;
  readonly canStatus: boolean;
  readonly canReassign: boolean;
  readonly canTrack: boolean;
  readonly panel: DispatchPanel | null;
  readonly onPanel: (panel: DispatchPanel | null) => void;
  readonly onRetry: () => void;
  readonly children?: ReactNode;
}) {
  const ending = detail?.cancelledAt ?? detail?.failedAt;
  const toggle = (next: DispatchPanel) => onPanel(panel === next ? null : next);
  return (
    <div id={`despacho-${item.id}`} className="pat-ab-detail-row pat-ab-detail-cell" data-detalhe={item.id}>
      <div className="pat-ab-detail-content">
        {problem ? (
          <div role="alert" className="pat-banner pat-banner--warning" style={{ marginBottom: 0 }}>
            <span>{problem === "refused" ? "O seu perfil não permite ver os horários e o histórico deste despacho." : "Não foi possível carregar os detalhes deste despacho."}</span>
            {problem === "failed" ? <button type="button" className="pat-link" onClick={onRetry}>Tentar novamente</button> : null}
          </div>
        ) : null}
        {item.status === "completed" && item.workOrderStatus && !["completed", "cancelled", "rejected"].includes(item.workOrderStatus) ? (
          <div role="status" className="pat-banner pat-banner--warning" style={{ marginBottom: 0 }}>
            <span>O despacho terminou, mas a ordem de serviço ainda não foi concluída.</span>
            <Link className="pat-link" to={`/work-orders/${item.workOrderId}`}>Abrir a ordem para concluir</Link>
          </div>
        ) : null}
        <div className="pat-ab-detail-grid">
          <div className="pat-ab-detail-col">
            <DetailProp label="OS">{item.workOrderCode ?? item.workOrderId}</DetailProp>
            <DetailProp label="Atendimento">{item.workOrderTitle ?? "Título não carregado"}</DetailProp>
            <DetailProp label="Operador">{(detail ?? item).operatorName ?? "Nome indisponível"}</DetailProp>
            <DetailProp label="Situação">{getDispatchStatusLabel(item.status)}</DetailProp>
            <DetailProp label="Prioridade">{getDispatchPriorityLabel(item.priority)}</DetailProp>
            <DetailProp label="Observação">{item.observation ?? "Sem observação"}</DetailProp>
            <DetailProp label="Motivo">{item.reason ?? "Não informado"}</DetailProp>
          </div>
          <div className="pat-ab-detail-col">
            <DetailProp label="Criado em">{formatDispatchDate(item.createdAt)}</DetailProp>
            {DISPATCH_STAGES.slice(1).map((stage) => (
              <DetailProp key={stage.status} label={stage.label}>{detail ? formatDispatchDate(stage.timeOf(detail)) : "—"}</DetailProp>
            ))}
            {ending ? <DetailProp label={getDispatchStatusLabel(detail?.cancelledAt ? "cancelled" : "failed")}>{formatDispatchDate(ending)}</DetailProp> : null}
          </div>
          <div className="pat-ab-detail-col">
            <span className="pat-ab-detail-label">Histórico</span>
            {detail === null ? (
              problem ? <span className="pat-ab-detail-val">—</span> : <span className="pat-skel" role="status" aria-label="Carregando o histórico" style={{ height: 40 }} />
            ) : detail.timeline.length === 0 ? (
              <span className="pat-ab-detail-field">Nenhum registro no histórico.</span>
            ) : (
              detail.timeline.map((event) => (
                <div key={event.id} style={{ fontSize: "var(--text-xs)" }}>
                  <div className="pat-ab-detail-label">{formatDispatchDate(event.createdAt)}</div>
                  <div className="pat-ab-detail-val">
                    {event.message}
                    {event.toStatus ? ` (${event.fromStatus ? `${getDispatchStatusLabel(event.fromStatus)} → ` : ""}${getDispatchStatusLabel(event.toStatus)})` : ""}
                    {event.actorName ? ` · por ${event.actorName}` : ""}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
        {canStatus || canReassign || canTrack ? (
          <div className="pat-ab-detail-actions">
            {canTrack ? (
              <button type="button" className="pat-btn" aria-expanded={panel === "tracking"} onClick={() => toggle("tracking")}>
                <MapPin size={14} aria-hidden="true" /> Acompanhar guincho
              </button>
            ) : null}
            {canStatus ? (
              <button type="button" className="pat-btn" aria-haspopup="dialog" aria-expanded={panel === "status"} onClick={() => toggle("status")}>
                <Route size={14} aria-hidden="true" /> Alterar situação
              </button>
            ) : null}
            {canReassign ? (
              <button
                type="button"
                className="pat-btn"
                aria-haspopup="dialog"
                aria-expanded={panel === "reassign"}
                disabled={dispatchAssignmentLocked(item)}
                title={dispatchAssignmentLocked(item) ? "Atendimento iniciado" : undefined}
                style={dispatchAssignmentLocked(item) ? { opacity: 0.55, cursor: "not-allowed" } : undefined}
                onClick={() => toggle("reassign")}
              >
                <UserRound size={14} aria-hidden="true" /> Reatribuir
              </button>
            ) : null}
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}
