import { Button } from "../../../../components/ui";
import { DISPATCH_STAGES, dispatchAssignmentLocked, stagesReached } from "../../dispatches/dispatches-view.logic";
import type { DispatchDetail, DispatchEvent, DispatchListItem, DispatchStatus } from "../../dispatches/dispatches.types";
import { DispatchProperty, formatDistance, type DispatchBoxCall } from "./OperationsDispatchForm";

/** Janelas que o acompanhamento pede para abrir. "Despachar de novo" é tratado pela própria caixa. */
export type DispatchFollowUpAction = "status" | "cancel" | "technician" | "vehicle";

/** Cada ação com a chave exata da sua rota. */
export type DispatchFollowUpPermissions = {
  /** `field_dispatch:update` (ativar rascunho pede também `create`) e há próxima situação. */
  readonly changeStatus: boolean;
  /** `field_dispatch:cancel` */
  readonly cancel: boolean;
  /** `field_dispatch:reassign` */
  readonly reassign: boolean;
  /** `field_dispatch:create`: trocar viatura e despachar de novo. */
  readonly create: boolean;
};

export type DispatchTracking = {
  readonly distanceKm?: number | null;
  readonly minutes?: number | null;
  /** Idade da última posição do técnico, em minutos. */
  readonly positionAgeMinutes?: number | null;
};

const CLOSED: readonly DispatchStatus[] = ["completed", "cancelled", "failed"];
const ARRIVED: readonly DispatchStatus[] = ["arrived", "in_service"];

function hour(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export function formatElapsed(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  if (total === 0) return "agora";
  return total < 60 ? `há ${total} min` : `há ${Math.floor(total / 60)} h ${String(total % 60).padStart(2, "0")}`;
}

/** P-02 do dono: em Atribuído e Reatribuído, o tempo desde o último despacho ou troca (pelo histórico). */
function unansweredFor(dispatch: DispatchListItem, events: readonly DispatchEvent[], now: number): string | null {
  if (dispatch.status !== "assigned" && dispatch.status !== "reassigned") return null;
  const marks = events.filter((event) => event.toStatus === "assigned" || event.toStatus === "reassigned").map((event) => Date.parse(event.createdAt)).filter(Number.isFinite);
  const since = marks.length ? Math.max(...marks) : Date.parse(dispatch.createdAt);
  return Number.isFinite(since) ? formatElapsed((now - since) / 60_000) : null;
}

export type OperationsDispatchFollowUpProps = {
  readonly call: DispatchBoxCall;
  /** O detalhe traz as horas e o histórico; enquanto não chega, a linha da lista serve. */
  readonly dispatch: DispatchDetail | DispatchListItem;
  readonly technicianName?: string | null;
  readonly tracking?: DispatchTracking | null;
  readonly permissions: DispatchFollowUpPermissions;
  readonly onAction: (action: DispatchFollowUpAction) => void;
  readonly onRedispatch: () => void;
  readonly onOpenOrder?: () => void;
  readonly historyError?: boolean;
  readonly onRetryHistory?: () => void;
  readonly busy?: boolean;
  readonly now?: number;
};

export function OperationsDispatchFollowUp({
  call, dispatch, technicianName, tracking, permissions, onAction, onRedispatch, onOpenOrder, historyError, onRetryHistory, busy, now = Date.now(),
}: OperationsDispatchFollowUpProps) {
  const detail = dispatch;
  const events = "timeline" in dispatch ? dispatch.timeline : [];
  const closed = CLOSED.includes(dispatch.status);
  // A mesma trava da tela Despachos: técnico e viatura param no "No local" (ou com a chegada registrada).
  const locked = dispatchAssignmentLocked(dispatch);
  const reached = stagesReached(dispatch.status);
  const stages = DISPATCH_STAGES.map((stage, index) => {
    // Sem a hora no despacho (Deslocamento), vale a do histórico.
    const time = stage.timeOf(detail) ?? events.filter((event) => event.toStatus === stage.status).at(-1)?.createdAt;
    return { stage, time: hour(time), done: Boolean(time) || (reached !== null && index < reached) };
  });
  const last = stages.reduce((found, entry, index) => (entry.done ? index : found), -1);
  const travelling = !closed && !ARRIVED.includes(dispatch.status);
  const distance = travelling ? formatDistance(tracking?.distanceKm) : null;
  const minutes = tracking?.minutes;
  const age = tracking?.positionAgeMinutes;
  const reason = dispatch.reason;

  return (
    <div className="opmap-dsp-panel">
      <div className="opmap-dsp-body">
        <ol className="opmap-dsp-stages" aria-label="Etapas">
          {stages.map(({ stage, time, done }, index) => (
            <li key={stage.status} className={`${done ? "done" : ""}${index === last && !closed ? " current" : ""}`} aria-current={index === last && !closed ? "step" : undefined}>
              {stage.label}
              <small>{time ?? "—"}</small>
              {done ? <span className="opmap-dsp-sr">Alcançada</span> : null}
            </li>
          ))}
        </ol>
        <div className="opmap-dsp-cols">
          <dl className="opmap-dsp-props">
            <DispatchProperty label="Técnico" value={technicianName ?? dispatch.operatorName ?? "Nome indisponível"} />
            <DispatchProperty label="Viatura" value={dispatch.towVehicle?.plate ?? (dispatch.towVehicleId ? null : "Sem viatura")} />
            {distance ? (
              <>
                <DispatchProperty label="Distância" value={distance} />
                <DispatchProperty label="Tempo" value={minutes === null || minutes === undefined ? null : `${Math.max(1, Math.round(minutes))} min`} />
              </>
            ) : (
              <>
                <DispatchProperty label={call.agency ? "Órgão" : "Cliente"} value={call.agency ?? call.customerName} />
                <DispatchProperty label="Placa" value={call.plate} />
              </>
            )}
            <DispatchProperty label="Posição" value={closed || age === null || age === undefined ? null : formatElapsed(age)} />
            <DispatchProperty label="Sem resposta" value={unansweredFor(dispatch, events, now)} />
            <DispatchProperty label="Bairro" value={call.neighborhood} />
            {reason && closed ? <DispatchProperty label="Motivo" value={reason} wide />
              : dispatch.observation ? <DispatchProperty label="Observação" value={dispatch.observation} wide />
              : null}
            <DispatchProperty label="Local" value={call.address} wide />
          </dl>
          <div>
            <p className="opmap-dsp-sec">Histórico</p>
            {historyError ? (
              <div className="opmap-dsp-note" role="alert">
                <span>Não foi possível carregar o histórico.</span>
                {onRetryHistory ? <Button type="button" size="sm" variant="ghost" onClick={onRetryHistory}>Tentar novamente</Button> : null}
              </div>
            ) : !("timeline" in dispatch) ? (
              <p className="opmap-dsp-empty" role="status">Carregando</p>
            ) : events.length ? (
              <ol className="opmap-dsp-history" tabIndex={0} aria-label="Histórico">
                {[...events].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map((event) => (
                  <li key={event.id}><time dateTime={event.createdAt}>{hour(event.createdAt)}</time><span title={event.message}>{event.message}</span></li>
                ))}
              </ol>
            ) : <p className="opmap-dsp-empty">Nenhum registro</p>}
          </div>
        </div>
      </div>
      <div className="opmap-dsp-foot">
        {!closed && permissions.cancel ? <Button type="button" size="sm" variant="ghost" className="ui-button ui-button--ghost ui-button--sm opmap-dsp-danger" disabled={busy} onClick={() => onAction("cancel")}>Cancelar despacho</Button> : null}
        {onOpenOrder ? <Button type="button" size="sm" variant="ghost" onClick={onOpenOrder}>Abrir a ordem</Button> : null}
        <span className="opmap-dsp-spacer" />
        {!closed && permissions.create ? (
          <Button type="button" size="sm" variant="secondary" disabled={busy || locked} title={locked ? "Atendimento iniciado" : undefined} onClick={() => onAction("vehicle")}>Trocar viatura</Button>
        ) : null}
        {!closed && permissions.reassign && dispatch.status !== "draft" ? (
          <Button type="button" size="sm" variant="secondary" disabled={busy || locked} title={locked ? "Atendimento iniciado" : undefined} onClick={() => onAction("technician")}>Trocar técnico</Button>
        ) : null}
        {!closed && permissions.changeStatus ? <Button type="button" size="sm" disabled={busy} onClick={() => onAction("status")}>Mudar situação</Button> : null}
        {(dispatch.status === "cancelled" || dispatch.status === "failed") && permissions.create ? <Button type="button" size="sm" disabled={busy} onClick={onRedispatch}>Despachar de novo</Button> : null}
      </div>
    </div>
  );
}
