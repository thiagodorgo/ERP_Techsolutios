import { PackageCheck, Truck, Undo2 } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";

import { StatusPill } from "../../../../components/patterns";
import { Button } from "../../../../components/ui";
import { formatDateTime } from "../processes.adapter";
import type { ProcessesApiContext, YardTransferView } from "../processes.types";
import type { YardTransferReach } from "../useYardTransfers";
import { YardTransferArrivalModal, YardTransferCancelModal } from "./YardTransferModals";

const field = (label: string, value: ReactNode) => (
  <div className="pat-ab-detail-field">
    <span className="pat-ab-detail-label">{label}</span>
    <span className="pat-ab-detail-val">{value}</span>
  </div>
);

/** O selo da troca aberta. Só existe quando o servidor diz que há uma. */
export function InTransitPill() {
  return <StatusPill label="Em remoção" bg="color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))" fg="var(--color-status-info)" icon={<Truck size={12} />} />;
}

/**
 * A troca aberta de um veículo: de onde saiu, para onde vai, a vaga reservada, e os gestos de quem o servidor aceita. É a
 * mesma na ficha e no detalhe da lista de chegadas. A dívida não aparece aqui.
 */
export function YardTransferCard({
  transfer,
  reach,
  context,
  extra,
  onArrival,
  onChanged,
}: {
  readonly transfer: YardTransferView;
  readonly reach: YardTransferReach;
  readonly context: ProcessesApiContext;
  readonly extra?: ReactNode;
  readonly onArrival?: (transfer: YardTransferView) => void;
  readonly onChanged: () => void;
}) {
  const [gesture, setGesture] = useState<null | "receive" | "cancel">(null);
  const canReceive = reach.canReceive(transfer);
  const canCancel = reach.canCancel(transfer);
  // Fechar também relê: a recusa pode ter vindo de outra pessoa que já encerrou a troca.
  const close = () => {
    setGesture(null);
    onChanged();
  };
  const Window = gesture === "receive" ? YardTransferArrivalModal : YardTransferCancelModal;

  return (
    <div className="pat-ab-detail-content" data-troca-aberta={transfer.id}>
      <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
        <div className="pat-ab-detail-col">
          {field("Situação", <InTransitPill />)}
          {field("Desde", formatDateTime(transfer.startedAt))}
        </div>
        <div className="pat-ab-detail-col">
          {field("De", transfer.fromYardName)}
          {field("Autorizada por", transfer.authorizedByName ?? "Não informado")}
        </div>
        <div className="pat-ab-detail-col">
          {field("Para", transfer.toYardName)}
          {field("Vaga reservada", transfer.toSpotCode)}
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {canReceive ? (
          <Button type="button" onClick={() => onArrival ? onArrival(transfer) : setGesture("receive")} data-acao="confirmar-chegada">
            <PackageCheck size={15} aria-hidden /> Confirmar chegada
          </Button>
        ) : null}
        {canCancel ? (
          <Button type="button" variant="secondary" onClick={() => setGesture("cancel")} data-acao="cancelar-troca">
            <Undo2 size={15} aria-hidden /> Cancelar troca
          </Button>
        ) : null}
        {extra}
        {reach.failed ? (
          <span className="pat-ab-detail-note" role="alert">
            Não foi possível conferir em quais pátios você trabalha.{" "}
            <Button type="button" size="sm" variant="secondary" onClick={reach.retry}>Tentar novamente</Button>
          </span>
        ) : canReceive ? null : (
          <span className="pat-ab-detail-note" style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>A chegada é confirmada por quem trabalha no pátio de destino.</span>
        )}
      </div>
      {gesture ? <Window key={`${transfer.id}:${gesture}`} transfer={transfer} context={context} onClose={close} /> : null}
    </div>
  );
}
