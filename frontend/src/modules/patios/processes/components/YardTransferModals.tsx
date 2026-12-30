import { Check } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useState } from "react";

import { Alert, Button, Modal } from "../../../../components/ui";
import type { ApiErrorYardTransferArrival } from "../../../../services/api/client";
import { newEntryClientActionId } from "../../charges/useEntryComposition";
import { processExitErrorMessage, ProcessExitError } from "../processes.service";
import type { ProcessesApiContext, YardTransferView } from "../processes.types";
import { cancelYardTransfer, receiveYardTransfer, YardTransferArrivalConflict } from "../yard-transfers.service";

// As duas janelas que encerram a troca de pátio. O que a pessoa escreveu fica na tela quando o servidor recusa.
type WindowProps = {
  readonly transfer: YardTransferView;
  readonly context: ProcessesApiContext;
  /** Fecha e relê: depois de gravar, ou ao sair. */
  readonly onClose: () => void;
};

const TEXT_LIMIT = 500;
const CANCEL_REASON_MIN = 5;

function useSending(onClose: () => void) {
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  async function send(run: () => Promise<void>, onFailure?: (error: unknown) => string | undefined) {
    if (saving) return;
    setSaving(true);
    setFailure(null);
    try {
      await run();
      onClose();
    } catch (error) {
      setFailure(onFailure?.(error) ?? (error instanceof ProcessExitError && error.status > 0
        ? error.message
        : "Não foi possível confirmar se a gravação aconteceu. Feche a janela e confira o veículo antes de tentar de novo."));
      setSaving(false);
    }
  }
  return { saving, failure, setFailure, send };
}

function TransferWindow({ title, transfer, failure, saving, submitLabel, submitAction, blocked = false, danger = false, onClose, onSubmit, children }: Pick<WindowProps, "transfer" | "onClose"> & {
  readonly title: string;
  readonly failure: string | null;
  readonly saving: boolean;
  readonly submitLabel: string;
  readonly submitAction: string;
  readonly danger?: boolean;
  readonly blocked?: boolean;
  readonly onSubmit: () => void;
  readonly children: ReactNode;
}) {
  const vehicle = [transfer.vehiclePlate ?? "Sem placa", [transfer.vehicleBrand, transfer.vehicleModel].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
  return (
    <Modal title={title} open onClose={saving ? undefined : onClose} size="lg">
      <form className="troca-patio-janela" noValidate onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (!blocked) onSubmit(); }}>
        {failure ? <div role="alert"><Alert title="Ação não confirmada" tone="danger">{failure}</Alert></div> : null}
        <div className="pat-ab-detail-grid troca-patio-janela__campos">
          <div className="pat-ab-detail-col">
            <div className="pat-ab-detail-field">
              <span className="pat-ab-detail-label">Veículo</span>
              <span className="pat-ab-detail-val">{vehicle}</span>
            </div>
            <div className="pat-ab-detail-field">
              <span className="pat-ab-detail-label">De</span>
              <span className="pat-ab-detail-val">{transfer.fromYardName}</span>
            </div>
          </div>
          <div className="pat-ab-detail-col">
            <div className="pat-ab-detail-field">
              <span className="pat-ab-detail-label">Para</span>
              <span className="pat-ab-detail-val">{transfer.toYardName}</span>
            </div>
            <div className="pat-ab-detail-field">
              <span className="pat-ab-detail-label">Vaga reservada</span>
              <span className="pat-ab-detail-val">{transfer.toSpotCode}</span>
            </div>
          </div>
          <div className="pat-ab-detail-col">{children}</div>
        </div>
        <div className="exit-process-footer">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Voltar</Button>
          <Button type="submit" variant={danger ? "danger" : "primary"} disabled={saving || blocked} aria-busy={saving ? true : undefined} data-acao={submitAction}>
            <Check size={14} aria-hidden /> {saving ? "Gravando…" : submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function YardTransferArrivalModal({ transfer, context, onClose, transferClosed = false }: WindowProps & {
  readonly transferClosed?: boolean;
}) {
  const [plateConfirmed, setPlateConfirmed] = useState(false);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState<ApiErrorYardTransferArrival>(() => ({
    vehiclePlate: transfer.vehiclePlate || null, toSpotId: transfer.toSpotId, toSpotCode: transfer.toSpotCode, available: true,
  }));
  const [rejectedAsClosed, setRejectedAsClosed] = useState(false);
  const [clientActionId] = useState(newEntryClientActionId);
  const { saving, failure, setFailure, send } = useSending(onClose);
  const closed = transferClosed || rejectedAsClosed;
  const blocked = closed || !confirmed.available;
  const submit = () => {
    if (!plateConfirmed) {
      setFailure(processExitErrorMessage("arrival_confirmation_required", 422));
      return;
    }
    if (!clientActionId) {
      setFailure("Recarregue a página para confirmar a chegada.");
      return;
    }
    void send(() => receiveYardTransfer(context, transfer, confirmed, clientActionId, note), (error) => {
      if (error instanceof YardTransferArrivalConflict) {
        setConfirmed(error.current);
        setPlateConfirmed(false);
        return error.current.available ? error.message : "A vaga indicada não está mais reservada para este veículo. Confira a reserva antes de confirmar a chegada.";
      }
      if (error instanceof ProcessExitError && error.reason === "yard_transfer_closed") {
        setRejectedAsClosed(true);
        setPlateConfirmed(false);
      }
    });
  };
  const shown = { ...transfer, vehiclePlate: confirmed.vehiclePlate, toSpotCode: confirmed.toSpotCode ?? "Indisponível" };
  return (
    <TransferWindow title="Confirmar chegada do veículo" transfer={shown} failure={closed ? "Esta troca já foi encerrada por outra pessoa." : failure} saving={saving} blocked={blocked} submitLabel="Confirmar chegada" submitAction="gravar-chegada" onClose={onClose} onSubmit={submit}>
      <label style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 44, cursor: "pointer" }}>
        <input type="checkbox" checked={plateConfirmed} onChange={(event) => setPlateConfirmed(event.target.checked)} disabled={saving || blocked} data-campo="plateConfirmed" />
        <span>{confirmed.vehiclePlate ? <>Conferi a placa {confirmed.vehiclePlate} e a vaga indicada *</> : "Conferi o veículo sem placa e a vaga indicada *"}</span>
      </label>
      <label className="ui-field">
        <span>Observação da chegada</span>
        <textarea className="ui-input" rows={3} maxLength={TEXT_LIMIT} value={note} onChange={(event) => setNote(event.target.value)} readOnly={closed} disabled={saving} data-campo="divergenceNote" />
        <small>{closed ? "Selecione o texto para copiar a observação." : "Opcional. Escreva aqui se algo chegou diferente."}</small>
      </label>
    </TransferWindow>
  );
}

export function YardTransferCancelModal({ transfer, context, onClose }: WindowProps) {
  const [reason, setReason] = useState("");
  const { saving, failure, setFailure, send } = useSending(onClose);
  const submit = () => {
    if (reason.trim().length < CANCEL_REASON_MIN) {
      setFailure(processExitErrorMessage("cancel_reason_required", 422));
      return;
    }
    void send(() => cancelYardTransfer(context, transfer, reason));
  };
  return (
    <TransferWindow title="Cancelar troca de pátio" transfer={transfer} failure={failure} saving={saving} submitLabel="Cancelar troca" submitAction="gravar-cancelamento" danger onClose={onClose} onSubmit={submit}>
      <label className="ui-field">
        <span>Motivo do cancelamento *</span>
        <textarea className="ui-input" rows={3} maxLength={TEXT_LIMIT} value={reason} onChange={(event) => setReason(event.target.value)} disabled={saving} data-campo="cancelReason" />
        <small>O veículo continua em {transfer.fromYardName}, sem vaga. Escolha uma vaga para ele depois.</small>
      </label>
    </TransferWindow>
  );
}
