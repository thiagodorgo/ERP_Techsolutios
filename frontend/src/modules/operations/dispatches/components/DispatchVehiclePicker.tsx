import { useEffect, useState } from "react";
import { Button, Select } from "../../../../components/ui";
import { listAllocationVehicles, type AllocationVehicle } from "../../map/vehicle-assignments.service";
import type { DispatchesApiContext } from "../dispatches.types";

export function vehicleChoicePayload(value: string): { towVehicleId?: string | null } {
  return value === "" ? {} : { towVehicleId: value === "none" ? null : value };
}

export function DispatchVehiclePicker({ context, value, onChange, currentVehicleId, operatorUserId }: {
  context: DispatchesApiContext; value: string; onChange: (value: string) => void; currentVehicleId?: string; operatorUserId?: string;
}) {
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<{ context: typeof context; items: AllocationVehicle[]; error?: boolean }>();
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
    <Select label="Viatura do chamado" value={value} onChange={event => onChange(event.target.value)}>
      <option value="">Usar a escolha automática do servidor</option>
      <option value="none">Sem viatura neste chamado</option>
      {currentVehicleId && !data?.items.some(vehicle => vehicle.id === currentVehicleId) ? <option value={currentVehicleId}>Manter a viatura atual do chamado</option> : null}
      {data?.items.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} · {vehicle.model}{vehicle.id === currentVehicleId ? " · atual" : ""}{vehicle.id === fixed?.id ? " · fixo do técnico" : ""}</option>)}
    </Select>
    {canList && !data ? <p role="status">Carregando viaturas…</p> : null}
    {data?.error ? <div><p role="alert">Não foi possível carregar as viaturas.</p><Button type="button" size="sm" variant="ghost" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</Button></div> : null}
    {data && !data.error && !data.items.length ? <p>Nenhuma viatura disponível para escolha.</p> : null}
    <p>A escolha vale só para este chamado. O carro fixo do dia continua igual.</p>
  </div>;
}
