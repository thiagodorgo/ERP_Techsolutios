import { useEffect, useRef, useState } from "react";
import { Button } from "../../../../components/ui";
import { describeDispatchRefusal, dispatchAssignmentLocked } from "../dispatches-view.logic";
import { changeDispatchVehicle, getDispatchFromApi } from "../dispatches.service";
import type { DispatchListItem, DispatchesApiContext } from "../dispatches.types";
import { changedSince } from "../../map/hooks/useMapDispatchActions";
import { DispatchActionDialog } from "./DispatchActionDialog";
import { DispatchVehiclePicker } from "./DispatchVehiclePicker";

export function DispatchVehicleChangeForm({ context, dispatchId, onChanged, currentDispatch }: { context: DispatchesApiContext; dispatchId: string; onChanged: () => void; currentDispatch?: DispatchListItem }) {
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<DispatchListItem | null>(null);
  const [vehicle, setVehicle] = useState("");
  const [error, setError] = useState<string>();
  const [vehicleConfirmation, setVehicleConfirmation] = useState(false);
  const [snapshot, setSnapshot] = useState<{ scope: string; value: DispatchListItem | null; problem?: string }>();
  const canCreate = context.permissions?.includes("field_dispatch:create") === true;
  const canRead = context.permissions?.includes("field_dispatch:read") === true;
  const scope = JSON.stringify([context.token, context.tenantId, context.branchId, context.role, context.permissions, dispatchId]);
  const currentScope = useRef<string | null>(scope);
  currentScope.current = scope;
  useEffect(() => {
    currentScope.current = scope;
    return () => { currentScope.current = null; };
  }, [scope]);
  useEffect(() => {
    if (!canCreate || !canRead || currentDispatch?.id === dispatchId) return;
    let closed = false;
    void getDispatchFromApi(context, dispatchId, { enrich: false }).then(read => {
      if (!closed) setSnapshot({ scope, value: read.dispatch, problem: read.dispatch ? undefined : read.fallbackReason ?? "O despacho não foi encontrado." });
    });
    return () => { closed = true; };
  }, [scope, currentDispatch, canCreate, canRead]);
  const seen = currentDispatch?.id === dispatchId ? currentDispatch : snapshot?.scope === scope ? snapshot.value : null;
  const locked = Boolean(seen && dispatchAssignmentLocked(seen));
  const terminal = Boolean(seen && ["completed", "cancelled", "failed"].includes(seen.status));
  const selected = vehicle === "none" ? null : vehicle;
  if (!canCreate) return null;
  return <>
    <Button size="sm" variant="secondary" disabled={!seen || locked || terminal}
      title={locked ? "Atendimento iniciado" : terminal ? "Despacho encerrado" : !seen ? "Aguardando conferência do despacho" : undefined}
      onClick={() => { if (seen && !locked && !terminal) { setConfirmation({ ...seen }); setOpen(true); } }}>Trocar viatura deste chamado</Button>
    {snapshot?.scope === scope && snapshot.problem ? <p role="alert">{snapshot.problem}</p> : null}
    {open ? <DispatchActionDialog title="Trocar viatura do chamado" submitLabel="Salvar viatura" busyLabel="Salvando…"
      close={() => setOpen(false)} blocked={!seen || locked || terminal || !vehicle || vehicleConfirmation || selected === (seen.towVehicleId ?? null)} issue={error ? <p role="alert">{error}</p> : null}
      submit={async () => {
        setError(undefined);
        if (!confirmation || !seen || locked || terminal) return;
        const fresh = await getDispatchFromApi(context, dispatchId, { enrich: false });
        if (currentScope.current !== scope) return;
        if (!fresh.dispatch) { setError(fresh.fallbackReason ?? "O despacho não foi encontrado."); return; }
        setSnapshot({ scope, value: fresh.dispatch });
        if (dispatchAssignmentLocked(fresh.dispatch)) { setError("Atendimento iniciado. Não é possível trocar a viatura."); return; }
        if (changedSince(confirmation, fresh.dispatch)) { setError("Atualizado por outra pessoa. Confira o despacho antes de gravar."); return; }
        try {
          const dispatch = await changeDispatchVehicle(context, dispatchId, { towVehicleId: selected });
          if (currentScope.current !== scope) return;
          setSnapshot({ scope, value: dispatch }); setOpen(false);
          try { onChanged(); } catch { /* O resultado da gravação já foi confirmado. */ }
        } catch (failure) {
          if (currentScope.current !== scope) return;
          setError(describeDispatchRefusal(failure));
          const read = await getDispatchFromApi(context, dispatchId, { enrich: false });
          if (currentScope.current !== scope) return;
          if (read.dispatch) setSnapshot({ scope, value: read.dispatch });
        }
      }}>
      <DispatchVehiclePicker context={context} value={vehicle} onChange={setVehicle} onConfirmationChange={setVehicleConfirmation} />
      <p>O aceite e a situação do chamado são preservados.</p>
    </DispatchActionDialog> : null}
  </>;
}
