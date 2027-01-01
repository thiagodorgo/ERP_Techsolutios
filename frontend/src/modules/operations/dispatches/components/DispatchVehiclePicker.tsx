import { useEffect, useRef, useState } from "react";
import { Button, Select } from "../../../../components/ui";
import { listAllocationVehicles, type AllocationVehicle } from "../../map/vehicle-assignments.service";
import type { DispatchesApiContext } from "../dispatches.types";

export function vehicleChoicePayload(value: string): { towVehicleId?: string | null } {
  return value === "" ? {} : { towVehicleId: value === "none" ? null : value };
}

export function vehicleHolderWarning(vehicle: AllocationVehicle | undefined, operatorUserId?: string): string | undefined {
  const holder = vehicle?.holder;
  if (!holder || ("operatorUserId" in holder && holder.operatorUserId === operatorUserId)) return undefined;
  return `Este carro está com ${"name" in holder ? holder.name : "um técnico fora do seu alcance"}. Trocar o responsável?`;
}

export function DispatchVehiclePicker({ context, value, onChange, currentVehicleId, operatorUserId, onConfirmationChange }: {
  context: DispatchesApiContext; value: string; onChange: (value: string) => void; currentVehicleId?: string; operatorUserId?: string;
  onConfirmationChange?: (pending: boolean) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<{ context: typeof context; items: AllocationVehicle[]; error?: boolean }>();
  const [candidate, setCandidate] = useState<{ context: typeof context; value: string; warning: string }>();
  const confirmation = useRef(onConfirmationChange);
  confirmation.current = onConfirmationChange;
  useEffect(() => {
    setCandidate(undefined); confirmation.current?.(false);
    return () => confirmation.current?.(false);
  }, [context, operatorUserId]);
  const canList = ["work_orders:create", "work_orders:assign", "field_dispatch:create"].some(key => context.permissions?.includes(key));
  useEffect(() => {
    if (!canList) return;
    const controller = new AbortController();
    void listAllocationVehicles(context, controller.signal).then(items => { if (!controller.signal.aborted) setSnapshot({ context, items }); })
      .catch(() => { if (!controller.signal.aborted) setSnapshot({ context, items: [], error: true }); });
    return () => controller.abort();
  }, [context, canList, attempt]);
  const data = snapshot?.context === context ? snapshot : undefined;
  const fixed = data?.items.find(vehicle => vehicle.holder && "operatorUserId" in vehicle.holder && vehicle.holder.operatorUserId === operatorUserId);
  return <div>
    <Select label="Viatura do chamado" value={candidate?.context === context ? candidate.value : value} onChange={event => {
      const next = event.target.value;
      const warning = vehicleHolderWarning(data?.items.find(vehicle => vehicle.id === next), operatorUserId);
      if (warning) { setCandidate({ context, value: next, warning }); confirmation.current?.(true); }
      else { setCandidate(undefined); confirmation.current?.(false); onChange(next); }
    }}>
      <option value="">Usar a escolha automática do servidor</option>
      <option value="none">Sem viatura neste chamado</option>
      {currentVehicleId && !data?.items.some(vehicle => vehicle.id === currentVehicleId) ? <option value={currentVehicleId}>Manter a viatura atual do chamado</option> : null}
      {data?.items.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} · {vehicle.model}{vehicle.id === currentVehicleId ? " · atual" : ""}{vehicle.id === fixed?.id ? " · fixo do técnico" : ""}</option>)}
    </Select>
    {candidate?.context === context ? <div>
      <p role="alert">{candidate.warning}</p>
      <Button type="button" size="sm" onClick={() => { onChange(candidate.value); setCandidate(undefined); confirmation.current?.(false); }}>Confirmar escolha</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => { setCandidate(undefined); confirmation.current?.(false); }}>Cancelar escolha</Button>
    </div> : null}
    {canList && !data ? <p role="status">Carregando viaturas…</p> : null}
    {data?.error ? <div><p role="alert">Não foi possível carregar as viaturas.</p><Button type="button" size="sm" variant="ghost" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</Button></div> : null}
    {data && !data.error && !data.items.length ? <p>Nenhuma viatura disponível para escolha.</p> : null}
    <p>A escolha vale só para este chamado. O carro fixo do dia continua igual.</p>
  </div>;
}
