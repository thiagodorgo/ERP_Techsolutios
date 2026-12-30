import { useState, type ReactNode } from "react";

import type { DispatchesApiContext } from "../dispatches.types";
import { DispatchActionDialog } from "./DispatchActionDialog";
import { DispatchLookup, type DispatchOption } from "./DispatchLookup";

export function DispatchReassignForm({
  context, canReadUsers, currentOperatorUserId, currentOperatorName, close, issue, onSubmit,
}: {
  readonly context: DispatchesApiContext;
  readonly canReadUsers: boolean;
  readonly currentOperatorUserId: string;
  readonly currentOperatorName?: string;
  readonly close: () => void;
  readonly issue: ReactNode;
  readonly onSubmit: (payload: { operatorUserId: string; observation: string; reason: string }) => Promise<void>;
}) {
  const [operator, setOperator] = useState<DispatchOption | null>(null);
  const [observation, setObservation] = useState("Despacho reatribuído pela operação.");
  const [reason, setReason] = useState("");

  async function submit() {
    if (!canReadUsers || !operator || operator.id === currentOperatorUserId) return;
    await onSubmit({ operatorUserId: operator.id, observation, reason });
  }

  return (
    <DispatchActionDialog
      title="Reatribuir despacho"
      submitLabel="Reatribuir despacho"
      busyLabel="Reatribuindo…"
      close={close}
      issue={issue}
      blocked={!canReadUsers || !operator || operator.id === currentOperatorUserId}
      submit={submit}
    >
      <div className="dispatch-lookup">
        <strong>Operador atual</strong>
        <p>{currentOperatorName ?? "Nome indisponível"}</p>
      </div>
      <DispatchLookup kind="operator" dispatchTarget context={context} allowed={canReadUsers} label="Novo operador" selected={operator} onSelect={setOperator} exclude={currentOperatorUserId} />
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
