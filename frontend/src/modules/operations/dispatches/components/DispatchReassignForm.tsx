import { useState, type ReactNode } from "react";

import type { DispatchesApiContext } from "../dispatches.types";
import { DispatchActionDialog } from "./DispatchActionDialog";
import { DispatchLookup, type DispatchOption } from "./DispatchLookup";
import { DispatchVehiclePicker, vehicleChoicePayload } from "./DispatchVehiclePicker";

export function DispatchReassignForm({
  context, canReadUsers, currentOperatorUserId, currentOperatorName, currentVehicleId, close, issue, onSubmit,
}: {
  readonly context: DispatchesApiContext;
  readonly canReadUsers: boolean;
  readonly currentOperatorUserId: string;
  readonly currentOperatorName?: string;
  readonly currentVehicleId?: string;
  readonly close: () => void;
  readonly issue: ReactNode;
  readonly onSubmit: (payload: { operatorUserId: string; observation: string; reason: string; towVehicleId?: string | null }) => Promise<void>;
}) {
  const [operator, setOperator] = useState<DispatchOption | null>(null);
  const [observation, setObservation] = useState("Despacho reatribuído pela operação.");
  const [reason, setReason] = useState("");
  const [vehicle, setVehicle] = useState("");
  const [vehicleConfirmation, setVehicleConfirmation] = useState(false);

  async function submit() {
    if (!canReadUsers || !operator || operator.id === currentOperatorUserId || vehicleConfirmation) return;
    await onSubmit({ operatorUserId: operator.id, observation, reason, ...vehicleChoicePayload(vehicle) });
  }

  return (
    <DispatchActionDialog
      title="Reatribuir despacho"
      submitLabel="Reatribuir despacho"
      busyLabel="Reatribuindo…"
      close={close}
      issue={issue}
      blocked={!canReadUsers || !operator || operator.id === currentOperatorUserId || vehicleConfirmation}
      submit={submit}
    >
      <div className="dispatch-lookup">
        <strong>Operador atual</strong>
        <p>{currentOperatorName ?? "Nome indisponível"}</p>
      </div>
      <DispatchLookup kind="operator" dispatchTarget context={context} allowed={canReadUsers} label="Novo operador" selected={operator} onSelect={option => { setOperator(option); setVehicle(""); setVehicleConfirmation(false); }} exclude={currentOperatorUserId} />
      <DispatchVehiclePicker context={context} value={vehicle} onChange={setVehicle} currentVehicleId={currentVehicleId} operatorUserId={operator?.id} onConfirmationChange={setVehicleConfirmation} />
      <label className="ui-field">
        <span>Motivo</span>
        <textarea className="ui-input" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} />
      </label>
      <label className="ui-field dispatch-action-fields__wide">
        <span>Observação</span>
        <textarea className="ui-input" rows={2} value={observation} onChange={(event) => setObservation(event.target.value)} />
      </label>
    </DispatchActionDialog>
  );
}
