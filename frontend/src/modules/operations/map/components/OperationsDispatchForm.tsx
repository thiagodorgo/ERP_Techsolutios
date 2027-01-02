import { useEffect, type ReactNode } from "react";

import { Button, Input, Select } from "../../../../components/ui";
import type { WorkOrderPriority } from "../../../work-orders/work-orders.types";
import { vehicleChoicePayload } from "../../dispatches/components/DispatchVehiclePicker";
import type { DispatchCreatePayload } from "../../dispatches/dispatches.types";
import type { AllocationVehicle } from "../vehicle-assignments.service";

/** Chamado escolhido, já com os textos prontos para mostrar. Campo sem valor não aparece (nem rótulo, nem traço). */
export type DispatchBoxCall = {
  readonly workOrderId: string;
  readonly code: string;
  readonly priority: WorkOrderPriority;
  /** Órgão do pedido da autoridade: troca Cliente/Vence por Órgão/Pátio e o botão vira "Designar guincho". */
  readonly agency?: string | null;
  readonly yardName?: string | null;
  readonly customerName?: string | null;
  readonly dueLabel?: string | null;
  readonly serviceLabel?: string | null;
  readonly plate?: string | null;
  readonly vehicleDescription?: string | null;
  readonly neighborhood?: string | null;
  readonly address?: string | null;
  /** Viatura gravada na ordem: é a primeira escolha automática do servidor. */
  readonly orderVehicleId?: string | null;
  /** Só `true` quando não há posição, há endereço e a pessoa pode localizar. */
  readonly canLocate?: boolean;
};

export type DispatchTechnicianStatus = "available" | "route" | "service" | "off";

export type DispatchTechnicianOption = {
  readonly userId: string;
  readonly name: string;
  readonly status: DispatchTechnicianStatus;
  readonly statusLabel: string;
  readonly distanceKm?: number | null;
  readonly minutes?: number | null;
};

/** `vehicle`: "" = automática, "none" = sem viatura, ou o id (mesma convenção de `vehicleChoicePayload`). */
export type DispatchDraft = {
  readonly operatorUserId?: string;
  readonly operatorName?: string;
  readonly vehicle: string;
  readonly status: "assigned" | "draft";
  readonly observation: string;
  /** Depois de uma impossibilidade: a viatura tem de ser escolhida, sem a automática (que repetiria a que não serviu). */
  readonly vehicleRequired?: boolean;
};

export const EMPTY_DISPATCH_DRAFT: DispatchDraft = { vehicle: "", status: "assigned", observation: "" };

export type DispatchConfirmRequest = DispatchDraft & { readonly operatorUserId: string };

export function dispatchCreatePayload(workOrderId: string, draft: DispatchConfirmRequest): DispatchCreatePayload {
  const observation = draft.observation.trim();
  return {
    workOrderId,
    operatorUserId: draft.operatorUserId,
    status: draft.status,
    ...(observation ? { observation } : {}),
    ...vehicleChoicePayload(draft.vehicle),
  };
}

export function formatDistance(km: number | null | undefined): string | null {
  if (km === null || km === undefined || !Number.isFinite(km)) return null;
  return km < 10 ? `${km.toFixed(1).replace(".", ",")} km` : `${Math.round(km)} km`;
}

export function formatTravel(technician: Pick<DispatchTechnicianOption, "distanceKm" | "minutes">): string | null {
  const distance = formatDistance(technician.distanceKm);
  if (!distance) return null;
  return technician.minutes === null || technician.minutes === undefined ? distance : `${distance} · ${Math.max(1, Math.round(technician.minutes))} min`;
}

function fixedVehicleOf(vehicles: readonly AllocationVehicle[], operatorUserId: string | undefined) {
  return vehicles.find((vehicle) => vehicle.holder && "operatorUserId" in vehicle.holder && vehicle.holder.operatorUserId === operatorUserId);
}

/** A placa que o servidor usaria na escolha automática: a da ordem e, sem ela, a fixa do técnico. */
export function automaticVehicle(vehicles: readonly AllocationVehicle[], orderVehicleId: string | null | undefined, operatorUserId: string | undefined): AllocationVehicle | undefined {
  // A viatura da ordem vence mesmo fora da lista: aí não há placa para anunciar, e a fixa seria a errada.
  return orderVehicleId ? vehicles.find((vehicle) => vehicle.id === orderVehicleId) : fixedVehicleOf(vehicles, operatorUserId);
}

export function DispatchProperty({ label, value, wide }: { readonly label: string; readonly value: ReactNode; readonly wide?: boolean }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className={wide ? "opmap-dsp-wide" : undefined}>
      <dt>{label}</dt>
      <dd title={typeof value === "string" ? value : undefined}>{value}</dd>
    </div>
  );
}

export function DispatchVehicleSelect({
  label = "Viatura", vehicles, value, onChange, operatorUserId, orderVehicleId, allowAutomatic = true, currentVehicleId,
}: {
  readonly label?: string;
  readonly vehicles: readonly AllocationVehicle[];
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly operatorUserId?: string;
  readonly orderVehicleId?: string | null;
  readonly allowAutomatic?: boolean;
  readonly currentVehicleId?: string | null;
}) {
  const automatic = automaticVehicle(vehicles, orderVehicleId, operatorUserId);
  const fixed = fixedVehicleOf(vehicles, operatorUserId);
  const holder = vehicles.find((vehicle) => vehicle.id === value)?.holder;
  const elsewhere = holder && !("operatorUserId" in holder && holder.operatorUserId === operatorUserId);
  return (
    <div className="opmap-dsp-vehicle">
      <Select label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        {allowAutomatic ? <option value="">{automatic ? `Automática · ${automatic.plate}` : "Automática"}</option> : null}
        {!allowAutomatic && value === "" ? <option value="" disabled>Escolha a viatura</option> : null}
        {currentVehicleId && !vehicles.some((vehicle) => vehicle.id === currentVehicleId) ? <option value={currentVehicleId}>Viatura atual</option> : null}
        {vehicles.map((vehicle) => (
          <option key={vehicle.id} value={vehicle.id}>{`${vehicle.plate} · ${vehicle.model}${vehicle.id === fixed?.id ? " · fixo do técnico" : ""}`}</option>
        ))}
        <option value="none">Sem viatura</option>
      </Select>
      {elsewhere ? <span className="pat-pill opmap-dsp-holder">{"name" in holder ? `Com ${holder.name}` : "Com técnico fora do seu alcance"}</span> : null}
    </div>
  );
}

export type OperationsDispatchFormProps = {
  readonly call: DispatchBoxCall;
  /** Já ordenados do mais perto ao mais longe. */
  readonly technicians: readonly DispatchTechnicianOption[];
  readonly vehicles: readonly AllocationVehicle[];
  readonly draft: DispatchDraft;
  readonly onDraftChange: (draft: DispatchDraft) => void;
  /** Ordem em andamento sem despacho: o técnico que a ordem já tem. */
  readonly preferredOperatorUserId?: string | null;
  /** `field_dispatch:create`. Sem ela, só a leitura do chamado. */
  readonly canDispatch: boolean;
  /** Só abre a confirmação; não grava. */
  readonly onRequestDispatch: (request: DispatchConfirmRequest) => void;
  readonly onOpenOrder?: () => void;
  readonly onLocate?: () => void;
  /** Presente no "Despachar de novo". */
  readonly onBack?: () => void;
  readonly busy?: boolean;
};

export function OperationsDispatchForm({
  call, technicians, vehicles, draft, onDraftChange, preferredOperatorUserId, canDispatch, onRequestDispatch, onOpenOrder, onLocate, onBack, busy,
}: OperationsDispatchFormProps) {
  const preferred = technicians.find((technician) => technician.userId === preferredOperatorUserId)
    ?? technicians.find((technician) => technician.status === "available")
    ?? technicians[0];
  // A primeira sugestão é gravada no rascunho: a releitura reordena a lista, mas não troca a escolha.
  useEffect(() => {
    if (canDispatch && !draft.operatorUserId && preferred) onDraftChange({ ...draft, operatorUserId: preferred.userId, operatorName: preferred.name });
  }, [canDispatch, draft, preferred, onDraftChange]);

  const missing = draft.operatorUserId && !technicians.some((technician) => technician.userId === draft.operatorUserId);
  const choose = (userId: string, name: string) => onDraftChange({ ...draft, operatorUserId: userId, operatorName: name });
  const name = `opmap-dsp-tec-${call.workOrderId}`;

  return (
    <form
      className="opmap-dsp-panel"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canDispatch || busy || !draft.operatorUserId || (draft.vehicleRequired && !draft.vehicle)) return;
        onRequestDispatch({ ...draft, operatorUserId: draft.operatorUserId });
      }}
    >
      <fieldset className="opmap-dsp-body" disabled={busy}>
        <div className={canDispatch ? "opmap-dsp-cols" : undefined}>
          <dl className="opmap-dsp-props">
            {call.agency ? (
              <><DispatchProperty label="Órgão" value={call.agency} /><DispatchProperty label="Pátio" value={call.yardName} /></>
            ) : (
              <><DispatchProperty label="Cliente" value={call.customerName} /><DispatchProperty label="Vence em" value={call.dueLabel} /></>
            )}
            <DispatchProperty label="Serviço" value={call.serviceLabel} />
            <DispatchProperty label="Placa" value={call.plate} />
            <DispatchProperty label="Veículo" value={call.vehicleDescription} />
            <DispatchProperty label="Bairro" value={call.neighborhood} />
            <DispatchProperty label="Local" value={call.address} wide />
          </dl>
          {canDispatch ? (
            <div>
              <p className="opmap-dsp-sec">Técnico</p>
              {technicians.length || missing ? (
                <div className="opmap-dsp-techs" role="radiogroup" aria-label="Técnico">
                  {missing ? (
                    <label>
                      <input type="radio" name={name} checked onChange={() => undefined} />
                      <span className="opmap-dsp-dot" data-status="off" aria-hidden="true" />
                      <span className="opmap-dsp-techname">{draft.operatorName ?? "Nome indisponível"}</span>
                      <span className="opmap-dsp-travel">Sem posição</span>
                    </label>
                  ) : null}
                  {technicians.map((technician) => {
                    const travel = formatTravel(technician);
                    const minutes = technician.minutes;
                    const tone = travel && minutes !== null && minutes !== undefined ? (minutes <= 15 ? "good" : minutes <= 40 ? "mid" : undefined) : undefined;
                    return (
                      <label key={technician.userId}>
                        <input type="radio" name={name} value={technician.userId} checked={draft.operatorUserId === technician.userId} onChange={() => choose(technician.userId, technician.name)} />
                        <span className="opmap-dsp-dot" data-status={technician.status} title={technician.statusLabel} aria-hidden="true" />
                        <span className="opmap-dsp-techname">{technician.name}</span>
                        <span className="opmap-dsp-sr">{technician.statusLabel}</span>
                        <span className="opmap-dsp-travel" data-tone={tone}>{travel ?? "Sem posição"}</span>
                      </label>
                    );
                  })}
                </div>
              ) : <p className="opmap-dsp-empty">Nenhum técnico</p>}
            </div>
          ) : null}
        </div>
        {canDispatch ? (
          <div className="opmap-dsp-fields">
            <DispatchVehicleSelect vehicles={vehicles} value={draft.vehicle} onChange={(vehicle) => onDraftChange({ ...draft, vehicle })} operatorUserId={draft.operatorUserId} orderVehicleId={call.orderVehicleId} allowAutomatic={!draft.vehicleRequired} />
            <Select label="Situação inicial" value={draft.status} onChange={(event) => onDraftChange({ ...draft, status: event.target.value as DispatchDraft["status"] })}>
              <option value="assigned">Atribuído</option>
              <option value="draft">Rascunho</option>
            </Select>
            <Input label="Observação" maxLength={200} value={draft.observation} onChange={(event) => onDraftChange({ ...draft, observation: event.target.value })} />
          </div>
        ) : null}
      </fieldset>
      <div className="opmap-dsp-foot">
        {onOpenOrder ? <Button type="button" variant="ghost" size="sm" onClick={onOpenOrder}>Abrir a ordem</Button> : null}
        {call.canLocate && onLocate ? <Button type="button" variant="secondary" size="sm" onClick={onLocate} disabled={busy}>Localizar no mapa</Button> : null}
        <span className="opmap-dsp-spacer" />
        {onBack ? <Button type="button" variant="secondary" size="sm" onClick={onBack} disabled={busy}>Voltar</Button> : null}
        {canDispatch ? <Button type="submit" size="sm" disabled={busy || !draft.operatorUserId || Boolean(draft.vehicleRequired && !draft.vehicle)}>{call.agency ? "Designar guincho" : "Despachar"}</Button> : null}
      </div>
    </form>
  );
}
