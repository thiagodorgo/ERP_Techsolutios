import { useState, type ReactNode } from "react";

import { Select } from "../../../../components/ui";
import { getDispatchStatusLabel } from "../dispatches.adapter";
import type { DispatchStatus } from "../dispatches.types";
import { nextDispatchStatuses } from "../dispatches-view.logic";
import { DispatchActionDialog } from "./DispatchActionDialog";

export function DispatchStatusActions({
  currentStatus, canUpdate, canCancel, canCreate = false, viewerIsAssigned = false, close, issue, onSubmit,
}: {
  readonly currentStatus: DispatchStatus;
  readonly canUpdate: boolean;
  readonly canCancel: boolean;
  readonly canCreate?: boolean;
  readonly viewerIsAssigned?: boolean;
  readonly close: () => void;
  readonly issue: ReactNode;
  readonly onSubmit: (payload: { status: DispatchStatus; observation: string; reason?: string }) => Promise<void>;
}) {
  const [status, setStatus] = useState<string>(() => {
    if (!canUpdate) return "cancelled";
    return "";
  });
  const [observation, setObservation] = useState("");
  const [reason, setReason] = useState("");
  const options: DispatchStatus[] = canUpdate && (currentStatus !== "draft" || canCreate)
    ? nextDispatchStatuses(currentStatus, { viewerIsAssigned }) : [];
  if (canCancel && !["completed", "cancelled", "failed"].includes(currentStatus)) options.push("cancelled");
  const chosen = options.find((option) => option === status);
  const cancelled = chosen === "cancelled";
  const blocked = !chosen || (cancelled && !reason.trim());

  async function submit() {
    if (!chosen || blocked) return;
    await onSubmit({ status: chosen, observation, ...(cancelled ? { reason } : {}) });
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
      <Select label="Nova situação" value={chosen ?? ""} onChange={(event) => setStatus(event.target.value)}>
        {!chosen ? <option value="" disabled>Selecione uma situação</option> : null}
        {options.map((item) => <option key={item} value={item}>{getDispatchStatusLabel(item)}</option>)}
      </Select>
      <label className="ui-field">
        <span>Observação</span>
        <textarea className="ui-input" rows={2} value={observation} onChange={(event) => setObservation(event.target.value)} />
      </label>
      {cancelled ? (
        <label className="ui-field dispatch-action-fields__wide">
          <span>Motivo do cancelamento</span>
          <textarea className="ui-input" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
      ) : null}
    </DispatchActionDialog>
  );
}
