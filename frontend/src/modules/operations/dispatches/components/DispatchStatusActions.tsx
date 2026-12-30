import { useState, type ReactNode } from "react";

import { Select } from "../../../../components/ui";
import { getDispatchStatusLabel } from "../dispatches.adapter";
import { DISPATCH_STATUSES, type DispatchStatus } from "../dispatches.types";
import { DispatchActionDialog } from "./DispatchActionDialog";

export function DispatchStatusActions({
  currentStatus, canCancel, close, issue, onSubmit,
}: {
  readonly currentStatus: DispatchStatus;
  readonly canCancel: boolean;
  readonly close: () => void;
  readonly issue: ReactNode;
  readonly onSubmit: (payload: { status: DispatchStatus; observation: string; reason?: string }) => Promise<void>;
}) {
  const [status, setStatus] = useState<DispatchStatus>(currentStatus);
  const [observation, setObservation] = useState("Situação atualizada pela operação.");
  const [reason, setReason] = useState("");
  const options = DISPATCH_STATUSES.filter((item) => item !== "cancelled" || canCancel);
  const cancelled = status === "cancelled";
  const blocked = !options.includes(status) || (cancelled && !reason.trim());

  async function submit() {
    if (blocked) return;
    await onSubmit({ status, observation, ...(cancelled ? { reason } : {}) });
  }

  return (
    <DispatchActionDialog
      title="Alterar situação"
      submitLabel={cancelled ? "Cancelar despacho" : "Alterar situação"}
      busyLabel="Atualizando…"
      close={close}
      issue={issue}
      blocked={blocked}
      submit={submit}
    >
      <div className="dispatch-lookup">
        <strong>Situação atual</strong>
        <p>{getDispatchStatusLabel(currentStatus)}</p>
      </div>
      <Select label="Nova situação" value={status} onChange={(event) => setStatus(event.target.value as DispatchStatus)}>
        {options.map((item) => <option key={item} value={item}>{getDispatchStatusLabel(item)}</option>)}
      </Select>
      <label className="ui-field">
        <span>Observação</span>
        <textarea rows={2} value={observation} onChange={(event) => setObservation(event.target.value)} />
      </label>
      {cancelled ? (
        <label className="ui-field dispatch-action-fields__wide">
          <span>Motivo do cancelamento</span>
          <textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
      ) : null}
    </DispatchActionDialog>
  );
}
