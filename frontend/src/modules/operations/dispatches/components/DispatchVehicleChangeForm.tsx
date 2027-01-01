import { useState } from "react";
import { Button } from "../../../../components/ui";
import { ApiError, apiRequest } from "../../../../services/api/client";
import type { DispatchesApiContext } from "../dispatches.types";
import { DispatchActionDialog } from "./DispatchActionDialog";
import { DispatchVehiclePicker, vehicleChoicePayload } from "./DispatchVehiclePicker";

export function DispatchVehicleChangeForm({ context, dispatchId, onChanged }: { context: DispatchesApiContext; dispatchId: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [vehicle, setVehicle] = useState("");
  const [error, setError] = useState<string>();
  const [vehicleConfirmation, setVehicleConfirmation] = useState(false);
  if (!context.permissions?.includes("field_dispatch:create")) return null;
  return <>
    <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Trocar viatura deste chamado</Button>
    {open ? <DispatchActionDialog title="Trocar viatura do chamado" submitLabel="Salvar viatura" busyLabel="Salvando…"
      close={() => setOpen(false)} blocked={!vehicle || vehicleConfirmation} issue={error ? <p role="alert">{error}</p> : null}
      submit={async () => {
        setError(undefined);
        try { await apiRequest(`/operations/dispatches/${encodeURIComponent(dispatchId)}/vehicle`, { ...context, method: "PATCH", body: vehicleChoicePayload(vehicle) }); setOpen(false); onChanged(); }
        catch (failure) { setError(failure instanceof ApiError ? failure.safeMessage : "Não foi possível trocar a viatura."); }
      }}>
      <DispatchVehiclePicker context={context} value={vehicle} onChange={setVehicle} onConfirmationChange={setVehicleConfirmation} />
      <p>O aceite e a situação do chamado são preservados.</p>
    </DispatchActionDialog> : null}
  </>;
}
