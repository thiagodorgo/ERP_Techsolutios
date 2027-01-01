import { useState, type ReactNode } from "react";

import { Select } from "../../../../components/ui";
import type { DispatchesApiContext } from "../dispatches.types";
import { DispatchActionDialog } from "./DispatchActionDialog";
import { DispatchLookup, type DispatchOption } from "./DispatchLookup";
import { DispatchVehiclePicker, vehicleChoicePayload } from "./DispatchVehiclePicker";

export function DispatchCreateForm({
  context, canReadWorkOrders, canReadUsers, close, issue, onSubmit,
}: {
  readonly context: DispatchesApiContext;
  readonly canReadWorkOrders: boolean;
  readonly canReadUsers: boolean;
  readonly close: () => void;
  readonly issue: ReactNode;
  readonly onSubmit: (payload: { workOrderId: string; operatorUserId: string; status: "draft" | "assigned"; observation: string; towVehicleId?: string | null }) => Promise<void>;
}) {
  const [workOrder, setWorkOrder] = useState<DispatchOption | null>(null);
  const [operator, setOperator] = useState<DispatchOption | null>(null);
  const [status, setStatus] = useState<"draft" | "assigned">("assigned");
  const [observation, setObservation] = useState("");
  const [vehicle, setVehicle] = useState("");
  const [vehicleConfirmation, setVehicleConfirmation] = useState(false);

  async function submit() {
    if (!canReadWorkOrders || !canReadUsers || !workOrder || !operator || vehicleConfirmation) return;
    await onSubmit({ workOrderId: workOrder.id, operatorUserId: operator.id, status, observation, ...vehicleChoicePayload(vehicle) });
  }

  return (
    <DispatchActionDialog
      title="Criar despacho"
      submitLabel="Criar despacho"
      busyLabel="Criando…"
      close={close}
      issue={issue}
      blocked={!canReadWorkOrders || !canReadUsers || !workOrder || !operator || vehicleConfirmation}
      submit={submit}
    >
      <DispatchLookup kind="order" context={context} allowed={canReadWorkOrders} label="Ordem de serviço" selected={workOrder} onSelect={setWorkOrder} />
      <DispatchLookup kind="operator" dispatchTarget context={context} allowed={canReadUsers} label="Operador" selected={operator} onSelect={option => { setOperator(option); setVehicle(""); setVehicleConfirmation(false); }} />
      <DispatchVehiclePicker context={context} value={vehicle} onChange={setVehicle} operatorUserId={operator?.id} onConfirmationChange={setVehicleConfirmation} />
      <Select label="Situação inicial" value={status} onChange={(event) => setStatus(event.target.value === "draft" ? "draft" : "assigned")}>
        <option value="assigned">Atribuído</option>
        <option value="draft">Rascunho</option>
      </Select>
      <label className="ui-field dispatch-action-fields__wide">
        <span>Observação</span>
        <textarea className="ui-input" rows={2} value={observation} onChange={(event) => setObservation(event.target.value)} />
      </label>
    </DispatchActionDialog>
  );
}
