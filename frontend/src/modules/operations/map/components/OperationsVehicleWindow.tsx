import { useRef, useState } from "react";

import { Button, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import type { AllocationVehicle, VehicleResponsibilityPeriod } from "../vehicle-assignments.service";
import { DispatchProperty } from "./OperationsDispatchForm";
import { formatElapsed } from "./OperationsDispatchFollowUp";
import { FichaCalls, OperationsFichaModal, type FichaCall } from "./OperationsTechnicianWindow";

export type OperationsVehicleWindowProps = {
  readonly vehicle: AllocationVehicle;
  /** Ausente = o servidor não entrega posição de viatura; `null` = sem posição. */
  readonly positionAgeMinutes?: number | null;
  readonly calls: readonly FichaCall[];
  readonly technicians: readonly { readonly userId: string; readonly name: string }[];
  /** `field_dispatch:create`: fixar, trocar, soltar e ver o histórico. */
  readonly canEdit: boolean;
  /** Ausente = ainda carregando. */
  readonly history?: readonly VehicleResponsibilityPeriod[];
  readonly historyError?: boolean;
  readonly onRetryHistory?: () => void;
  /** `replace` vai `true` só depois da confirmação. Recusa: lançar o erro da chamada. */
  readonly onSave: (operatorUserId: string, replace: boolean) => Promise<void>;
  readonly onRelease: () => Promise<void>;
  readonly onLocate?: () => void;
  readonly onOpenCall: (workOrderId: string) => void;
  readonly onClose: () => void;
};

function moment(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "");
}

export function OperationsVehicleWindow({
  vehicle, positionAgeMinutes, calls, technicians, canEdit, history, historyError, onRetryHistory, onSave, onRelease, onLocate, onOpenCall, onClose,
}: OperationsVehicleWindowProps) {
  const holder = vehicle.holder;
  const holderName = holder ? ("name" in holder ? holder.name : "Técnico fora do seu alcance") : "Livre";
  const holderId = holder && "operatorUserId" in holder ? holder.operatorUserId : "";
  const [chosen, setChosen] = useState(holderId);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const sending = useRef(false);
  const unchanged = !chosen || chosen === holderId;

  async function write(action: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.safeMessage : "Não foi possível confirmar a alteração.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function save() {
    if (unchanged) return;
    if (holder && !confirm) return setConfirm(true);
    void write(() => onSave(chosen, Boolean(holder)));
  }

  return (
    <OperationsFichaModal title={`Viatura ${vehicle.plate}`} onClose={onClose} busy={busy} footer={
      <>
        <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Voltar</Button>
        {canEdit && holder ? <Button type="button" variant="secondary" disabled={busy} onClick={() => void write(onRelease)}>Soltar fixo</Button> : null}
        {onLocate ? <Button type="button" variant="secondary" onClick={onLocate} disabled={busy}>Localizar no mapa</Button> : null}
        {canEdit ? <Button type="button" disabled={busy || unchanged} onClick={save}>{busy ? "Salvando…" : confirm ? "Confirmar troca" : "Salvar fixo"}</Button> : null}
      </>
    }>
      <dl className="opmap-dsp-props opmap-dsp-props--four">
        <DispatchProperty label="Modelo" value={vehicle.model} />
        <DispatchProperty label="Técnico do carro" value={holderName} />
        <DispatchProperty label="Chamados" value={String(calls.length)} />
        {positionAgeMinutes !== undefined ? <DispatchProperty label="Posição" value={positionAgeMinutes === null ? "Sem posição" : formatElapsed(positionAgeMinutes)} /> : null}
      </dl>
      <div className={canEdit ? "opmap-dsp-cols" : undefined}>
        <div className="opmap-dsp-window">
          {canEdit ? (
            <div className="opmap-dsp-fields opmap-dsp-fields--two">
              <Select label="Técnico do carro fixo" value={chosen} disabled={busy} onChange={(event) => { setChosen(event.target.value); setConfirm(false); }}>
                {!holderId ? <option value="" disabled>{holder ? holderName : "Livre"}</option> : null}
                {holderId && !technicians.some((technician) => technician.userId === holderId) ? <option value={holderId}>{holderName}</option> : null}
                {technicians.map((technician) => <option key={technician.userId} value={technician.userId}>{technician.name}</option>)}
              </Select>
            </div>
          ) : null}
          {confirm && holder ? <p className="opmap-dsp-error" role="alert">{`Este carro está com ${"name" in holder ? holder.name : "um técnico fora do seu alcance"}. Trocar o responsável?`}</p> : null}
          {error ? <p className="opmap-dsp-error" role="alert">{error}</p> : null}
          <FichaCalls calls={calls} onOpenCall={onOpenCall} />
        </div>
        {canEdit ? (
          <div>
            <p className="opmap-dsp-sec">Histórico</p>
            {historyError ? (
              <div className="opmap-dsp-note" role="alert">
                <span>Não foi possível carregar o histórico.</span>
                {onRetryHistory ? <Button type="button" size="sm" variant="ghost" onClick={onRetryHistory}>Tentar novamente</Button> : null}
              </div>
            ) : !history ? <p className="opmap-dsp-empty" role="status">Carregando</p>
              : !history.length ? <p className="opmap-dsp-empty">Nenhum registro</p>
              : (
                <ol className="opmap-dsp-history" tabIndex={0} aria-label="Histórico">
                  {history.map((period) => (
                    <li key={period.id}>
                      <span>{"name" in period.holder ? period.holder.name : "hidden" in period.holder ? "Responsável fora do seu alcance" : "Responsável não comprovado"}</span>
                      <time dateTime={period.startedAt}>{`${moment(period.startedAt)} – ${period.endedAt ? moment(period.endedAt) : "agora"}`}</time>
                    </li>
                  ))}
                </ol>
              )}
          </div>
        ) : null}
      </div>
    </OperationsFichaModal>
  );
}
