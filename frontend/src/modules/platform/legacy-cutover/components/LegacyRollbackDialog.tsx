import { Modal } from "../../../../components/ui";
import type { RollbackCurrent, RollbackEvent } from "../legacy-cutover.types";

const DECISION_LABELS: Readonly<Record<string, string>> = {
  REENTER_OLD: "Reentrar no sistema antigo",
  KEEP_ERP_CONFIRMED: "Manter no ERP (efeito confirmado)",
  FIX_FORWARD_ERP: "Corrigir à frente no ERP",
};

const KIND_LABELS: Readonly<Record<string, string>> = {
  REQUESTED: "Solicitação",
  PLATFORM_APPROVED: "Carimbo da plataforma",
  GROUP_APPROVED: "Carimbo do grupo",
  FINANCE_APPROVED: "Carimbo do Financeiro",
  WRITES_FROZEN: "Escritas congeladas",
  EVENTS_CAPTURED: "Fatos capturados",
  REENTRY_PENDING: "Destino pendente",
  REENTRY_CONFIRMED: "Reentrada confirmada",
  RECONCILED: "Conciliação",
  FINALIZED: "Finalização",
};

function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

function decisionLabel(decision: string | null): string {
  return decision ? DECISION_LABELS[decision] ?? decision : "—";
}

function EventRow({ event }: { readonly event: RollbackEvent }) {
  return (
    <li className="lc-event" data-event-kind={event.kind}>
      <span className="lc-event__kind">{kindLabel(event.kind)}</span>
      <span className="lc-event__decision">{decisionLabel(event.decision)}</span>
      <span className="lc-event__state">{event.destinationConfirmed ? "confirmado" : "pendente"}</span>
      <span className="lc-event__when">{event.when ?? "—"}</span>
    </li>
  );
}

/** Modal paisagem da volta (emenda 28/12: UMA aparência). Cabeçalho, rodapé e ações
 * fixos; só o miolo rola; 2 colunas (fatos e bloqueios/conciliação) nos dois viewports. */
export function LegacyRollbackDialog({ open, current, onClose }: {
  readonly open: boolean;
  readonly current: RollbackCurrent;
  readonly onClose: () => void;
}) {
  const { state, events, pending } = current;
  const facts = events.filter((event) => event.decision !== null);
  const stamps = events.filter((event) => event.decision === null);
  return (
    <Modal
      title="Detalhes da volta"
      open={open}
      onClose={onClose}
      size="landscape"
      footer={
        <div className="lc-dialog__footer">
          <span className="lc-dialog__hint" data-captured={`${state.captured}/${state.confirmed}`}>
            {state.captured} capturados · {state.confirmed} confirmados
          </span>
          <button type="button" className="pat-btn pat-btn--primary" onClick={onClose}>Fechar</button>
        </div>
      }
    >
      <div className="lc-dialog">
        <section className="lc-dialog__col" aria-label="Carimbos e fatos">
          <h3>Carimbos</h3>
          <ul className="lc-events">
            {stamps.map((event, index) => <EventRow key={`stamp-${index}`} event={event} />)}
          </ul>
          <h3>Fatos capturados e destinos</h3>
          {facts.length === 0 ? <p className="lc-muted">Nenhum fato capturado ainda.</p> : (
            <ul className="lc-events">
              {facts.map((event, index) => <EventRow key={`fact-${index}`} event={event} />)}
            </ul>
          )}
        </section>
        <section className="lc-dialog__col" aria-label="Bloqueios e conciliação">
          <h3>Bloqueios</h3>
          {pending ? (
            <div className="lc-pending" data-pending={pending.code}>{pending.message}</div>
          ) : (
            <p className="lc-muted">Nenhum bloqueador pendente.</p>
          )}
          <h3>Conciliação</h3>
          <p className="lc-muted" data-reconciled={state.status === "RECONCILED" || state.status === "FINALIZED" ? "ok" : "pending"}>
            {state.status === "RECONCILED" || state.status === "FINALIZED" ? "Conciliação verde." : "Aguardando a conciliação da captura."}
          </p>
        </section>
      </div>
    </Modal>
  );
}