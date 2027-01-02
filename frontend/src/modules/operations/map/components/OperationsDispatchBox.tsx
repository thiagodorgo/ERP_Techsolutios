import { useCallback, useState } from "react";

import { Button } from "../../../../components/ui";
import { getDispatchPriorityLabel, getDispatchStatusLabel, getDispatchStatusTone } from "../../dispatches/dispatches.adapter";
import type { DispatchDetail, DispatchListItem, DispatchStatus } from "../../dispatches/dispatches.types";
import type { AllocationVehicle } from "../vehicle-assignments.service";
import { OperationsDispatchFollowUp, type DispatchFollowUpAction, type DispatchFollowUpPermissions, type DispatchTracking } from "./OperationsDispatchFollowUp";
import {
  EMPTY_DISPATCH_DRAFT,
  OperationsDispatchForm,
  type DispatchBoxCall,
  type DispatchConfirmRequest,
  type DispatchDraft,
  type DispatchTechnicianOption,
} from "./OperationsDispatchForm";

export type { DispatchBoxCall, DispatchConfirmRequest, DispatchDraft, DispatchTechnicianOption, DispatchTechnicianStatus } from "./OperationsDispatchForm";
export { dispatchCreatePayload, EMPTY_DISPATCH_DRAFT } from "./OperationsDispatchForm";
export type { DispatchFollowUpAction, DispatchFollowUpPermissions, DispatchTracking } from "./OperationsDispatchFollowUp";

/** Rascunhos por chamado (id da ordem). Vive fora das releituras. */
export type DispatchDrafts = Readonly<Record<string, DispatchDraft>>;

/** Título ao lado de "Despacho" no cabeçalho da caixa: código, prioridade e situação. */
export function DispatchBoxHeading({ call, status }: { readonly call?: DispatchBoxCall | null; readonly status?: DispatchStatus | null }) {
  if (!call) return null;
  const priority = call.priority;
  return (
    <span className="opmap-dsp-heading">
      <b>{call.code}</b>
      <span className="pat-pill opmap-dsp-pill" data-tone={priority === "urgent" ? "danger" : priority === "high" ? "warning" : "info"}>{getDispatchPriorityLabel(priority)}</span>
      {status ? <span className="pat-pill opmap-dsp-pill" data-tone={getDispatchStatusTone(status)}>{getDispatchStatusLabel(status)}</span> : null}
    </span>
  );
}

export type OperationsDispatchBoxProps = {
  readonly call?: DispatchBoxCall | null;
  /** O despacho que vale para o chamado (o aberto; sem aberto, o mais recente); `null` = nunca despachado. */
  readonly dispatch?: DispatchDetail | DispatchListItem | null;
  /** `false` quando a leitura dos despachos falhou: nunca oferecer Despachar. */
  readonly dispatchesKnown?: boolean;
  /** 403 na leitura (`screen_permission_required`): a caixa diz que não permite. */
  readonly refused?: boolean;
  readonly onRetry?: () => void;
  readonly technicians: readonly DispatchTechnicianOption[];
  readonly vehicles: readonly AllocationVehicle[];
  readonly preferredOperatorUserId?: string | null;
  readonly technicianName?: string | null;
  readonly tracking?: DispatchTracking | null;
  /** `field_dispatch:create` */
  readonly canDispatch: boolean;
  readonly permissions: DispatchFollowUpPermissions;
  /** Controlado pela página para sobreviver à caixa minimizada ou fechada; sem isso, fica na caixa. */
  readonly drafts?: DispatchDrafts;
  readonly onDraftsChange?: (drafts: DispatchDrafts) => void;
  readonly onRequestDispatch: (call: DispatchBoxCall, request: DispatchConfirmRequest) => void;
  readonly onAction: (action: DispatchFollowUpAction) => void;
  readonly onOpenOrder?: () => void;
  readonly onLocate?: () => void;
  readonly historyError?: boolean;
  readonly onRetryHistory?: () => void;
  readonly changedElsewhere?: boolean;
  readonly busy?: boolean;
  readonly now?: number;
};

export function OperationsDispatchBox(props: OperationsDispatchBoxProps) {
  const { call, dispatch, dispatchesKnown = true, refused, onRetry, drafts, onDraftsChange } = props;
  const [ownDrafts, setOwnDrafts] = useState<DispatchDrafts>({});
  const [redispatchOf, setRedispatchOf] = useState<string>();
  const all = drafts ?? ownDrafts;
  const workOrderId = call?.workOrderId;
  const changeDraft = useCallback((draft: DispatchDraft) => {
    if (!workOrderId) return;
    (onDraftsChange ?? setOwnDrafts)({ ...all, [workOrderId]: draft });
  }, [all, onDraftsChange, workOrderId]);

  if (!call) return <p className="opmap-dsp-empty opmap-dsp-blank">Nenhum chamado selecionado</p>;
  if (refused) return <p className="opmap-dsp-empty opmap-dsp-blank" role="alert">O seu perfil não permite ver este despacho.</p>;
  if (!dispatch && !dispatchesKnown) {
    return (
      <div className="opmap-dsp-empty opmap-dsp-blank" role="alert">
        <p>Não foi possível conferir o despacho deste chamado.</p>
        {onRetry ? <Button type="button" size="sm" variant="secondary" onClick={onRetry}>Tentar novamente</Button> : null}
      </div>
    );
  }

  const again = Boolean(dispatch && redispatchOf === dispatch.id && (dispatch.status === "cancelled" || dispatch.status === "failed"));
  const warning = props.changedElsewhere ? <p className="opmap-dsp-note" role="status">Atualizado por outra pessoa</p> : null;

  if (!dispatch || again) {
    return (
      <>
        {warning}
        <OperationsDispatchForm
          key={call.workOrderId}
          call={call}
          technicians={props.technicians}
          vehicles={props.vehicles}
          draft={all[call.workOrderId] ?? EMPTY_DISPATCH_DRAFT}
          onDraftChange={changeDraft}
          preferredOperatorUserId={props.preferredOperatorUserId}
          canDispatch={again ? props.permissions.create : props.canDispatch}
          onRequestDispatch={(request) => props.onRequestDispatch(call, request)}
          onOpenOrder={props.onOpenOrder}
          onLocate={props.onLocate}
          onBack={again ? () => setRedispatchOf(undefined) : undefined}
          busy={props.busy}
        />
      </>
    );
  }

  return (
    <>
      {warning}
      <OperationsDispatchFollowUp
        call={call}
        dispatch={dispatch}
        technicianName={props.technicianName}
        tracking={props.tracking}
        permissions={props.permissions}
        onAction={props.onAction}
        onRedispatch={() => {
          // Falhou (impossibilidade): nada de viatura pré-escolhida.
          changeDraft({ ...(all[call.workOrderId] ?? EMPTY_DISPATCH_DRAFT), vehicle: "", vehicleRequired: dispatch.status === "failed" });
          setRedispatchOf(dispatch.id);
        }}
        onOpenOrder={props.onOpenOrder}
        historyError={props.historyError}
        onRetryHistory={props.onRetryHistory}
        busy={props.busy}
        now={props.now}
      />
    </>
  );
}
