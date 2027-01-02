import { useEffect, useRef, type ReactNode } from "react";

import { Button, Modal } from "../../../../components/ui";
import { getDispatchStatusLabel, getDispatchStatusTone } from "../../dispatches/dispatches.adapter";
import type { DispatchStatus } from "../../dispatches/dispatches.types";
import { DispatchProperty } from "./OperationsDispatchForm";
import { formatElapsed } from "./OperationsDispatchFollowUp";

export type FichaCall = {
  readonly workOrderId: string;
  readonly code: string;
  /** Cliente (ficha do técnico) ou técnico (ficha da viatura). */
  readonly detail?: string | null;
  readonly status?: DispatchStatus | null;
};

/**
 * Janela de ficha sobre o `Modal` do sistema, com o que ele não traz: foco dentro, Esc fecha só a janela
 * e o foco volta a quem a abriu.
 */
export function OperationsFichaModal({ title, onClose, busy, footer, children }: {
  readonly title: string;
  readonly onClose: () => void;
  readonly busy?: boolean;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const latest = useRef({ onClose, busy });
  latest.current = { onClose, busy };
  const requestClose = () => { if (!latest.current.busy) latest.current.onClose(); };

  useEffect(() => {
    const dialog = content.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    const before = document.activeElement;
    const focusable = () => Array.from(dialog.querySelectorAll<HTMLButtonElement | HTMLSelectElement>("button, select"))
      .filter((element) => !element.disabled && element.tabIndex >= 0);
    const close = dialog.querySelector<HTMLElement>("header button");
    (focusable().find((element) => element !== close) ?? close)?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        requestClose();
      }
      if (event.key !== "Tab") return;
      const controls = focusable();
      const first = controls[0];
      const last = controls.at(-1);
      const active = document.activeElement;
      if (!first || !last || (dialog.contains(active) && active !== (event.shiftKey ? first : last))) return;
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (before?.isConnected && "focus" in before && typeof before.focus === "function") before.focus();
    };
  }, []);

  return (
    <Modal open size="landscape" title={title} onClose={requestClose} footer={footer}>
      <div ref={content} className="opmap-dsp-window opmap-dsp-ficha">{children}</div>
    </Modal>
  );
}

export function FichaCalls({ calls, onOpenCall }: { readonly calls: readonly FichaCall[]; readonly onOpenCall: (workOrderId: string) => void }) {
  return (
    <div>
      <p className="opmap-dsp-sec">Chamados</p>
      {calls.length ? (
        <ul className="opmap-dsp-history">
          {calls.map((call) => (
            <li key={call.workOrderId}>
              <button type="button" onClick={() => onOpenCall(call.workOrderId)}>
                <b>{call.code}</b>
                <span>{call.detail}</span>
                {call.status ? <span className="pat-pill opmap-dsp-pill" data-tone={getDispatchStatusTone(call.status)}>{getDispatchStatusLabel(call.status)}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="opmap-dsp-empty">Nenhum chamado</p>}
    </div>
  );
}

export type OperationsTechnicianWindowProps = {
  readonly name: string;
  readonly statusLabel: string;
  /** `null` = sem carro fixo; ausente = a pessoa não pode ver viaturas. */
  readonly fixedVehicleLabel?: string | null;
  readonly positionAgeMinutes?: number | null;
  readonly calls: readonly FichaCall[];
  /** Há chamado escolhido que este técnico pode receber (abre a confirmação). */
  readonly allocateCode?: string | null;
  readonly onAllocate?: () => void;
  readonly onLocate?: () => void;
  readonly onOpenCall: (workOrderId: string) => void;
  readonly onClose: () => void;
};

export function OperationsTechnicianWindow({
  name, statusLabel, fixedVehicleLabel, positionAgeMinutes, calls, allocateCode, onAllocate, onLocate, onOpenCall, onClose,
}: OperationsTechnicianWindowProps) {
  return (
    <OperationsFichaModal title={name} onClose={onClose} footer={
      <>
        <Button type="button" variant="secondary" onClick={onClose}>Voltar</Button>
        {onLocate ? <Button type="button" variant="secondary" onClick={onLocate}>Localizar no mapa</Button> : null}
        {allocateCode && onAllocate ? <Button type="button" onClick={onAllocate}>{`Alocar ${allocateCode}`}</Button> : null}
      </>
    }>
      <dl className="opmap-dsp-props opmap-dsp-props--four">
        <DispatchProperty label="Situação" value={statusLabel} />
        <DispatchProperty label="Carro fixo" value={fixedVehicleLabel === null ? "Sem viatura" : fixedVehicleLabel} />
        <DispatchProperty label="Posição" value={positionAgeMinutes === null || positionAgeMinutes === undefined ? "Sem posição" : formatElapsed(positionAgeMinutes)} />
        <DispatchProperty label="Chamados" value={String(calls.length)} />
      </dl>
      <FichaCalls calls={calls} onOpenCall={onOpenCall} />
    </OperationsFichaModal>
  );
}
