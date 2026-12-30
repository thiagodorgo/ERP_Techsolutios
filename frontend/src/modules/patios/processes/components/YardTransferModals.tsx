import { Check } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useState } from "react";

import { Alert, Button, Modal } from "../../../../components/ui";
import { processExitErrorMessage, ProcessExitError } from "../processes.service";
import type { ProcessesApiContext, YardTransferView } from "../processes.types";
import { cancelYardTransfer, receiveYardTransfer } from "../yard-transfers.service";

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
  async function send(run: () => Promise<void>) {
    if (saving) return;
    setSaving(true);
    setFailure(null);
    try {
      await run();
      onClose();
    } catch (error) {
      setFailure(error instanceof ProcessExitError && error.status > 0 ? error.message : "Não foi possível confirmar se a gravação aconteceu. Feche a janela e confira o veículo antes de tentar de novo.");
      setSaving(false);
    }
  }
  return { saving, failure, setFailure, send };
}

function TransferWindow({ title, transfer, failure, saving, submitLabel, submitAction, danger = false, onClose, onSubmit, children }: Pick<WindowProps, "transfer" | "onClose"> & {
  readonly title: string;
  readonly failure: string | null;
  readonly saving: boolean;
  readonly submitLabel: string;
  readonly submitAction: string;
  readonly danger?: boolean;
  readonly onSubmit: () => void;
  readonly children: ReactNode;
}) {
  const vehicle = [transfer.vehiclePlate ?? "Sem placa", [transfer.vehicleBrand, transfer.vehicleModel].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
  return (
    <Modal title={title} open onClose={saving ? undefined : onClose} size="lg">
      <form className="troca-patio-janela" noValidate onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); onSubmit(); }}>
        {failure ? <div role="alert"><Alert title="Nada foi gravado" tone="danger">{failure}</Alert></div> : null}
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
          <Button type="submit" variant={danger ? "danger" : "primary"} disabled={saving} aria-busy={saving ? true : undefined} data-acao={submitAction}>
            <Check size={14} aria-hidden /> {saving ? "Gravando…" : submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function YardTransferArrivalModal({ transfer, context, onClose }: WindowProps) {
  const [plateConfirmed, setPlateConfirmed] = useState(false);
  const [note, setNote] = useState("");
  const { saving, failure, setFailure, send } = useSending(onClose);
  const submit = () => {
    if (!plateConfirmed) {
      setFailure(processExitErrorMessage("plate_confirmation_required", 422));
      return;
    }
    void send(() => receiveYardTransfer(context, transfer, note));
  };
  return (
    <TransferWindow title="Confirmar chegada do veículo" transfer={transfer} failure={failure} saving={saving} submitLabel="Confirmar chegada" submitAction="gravar-chegada" onClose={onClose} onSubmit={submit}>
      <label style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 44, cursor: "pointer" }}>
        <input type="checkbox" checked={plateConfirmed} onChange={(event) => setPlateConfirmed(event.target.checked)} disabled={saving} data-campo="plateConfirmed" />
        <span>{transfer.vehiclePlate ? <>Conferi a placa <strong className="pat-mono">{transfer.vehiclePlate}</strong> no veículo *</> : "Conferi que o veículo é este, sem placa *"}</span>
      </label>
      <label className="ui-field">
        <span>Observação da chegada</span>
        <textarea className="ui-input" rows={3} maxLength={TEXT_LIMIT} value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} data-campo="divergenceNote" />
        <small>Opcional. Escreva aqui se algo chegou diferente.</small>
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
