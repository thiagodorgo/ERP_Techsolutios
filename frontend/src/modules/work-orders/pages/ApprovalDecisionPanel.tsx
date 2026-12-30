import { CheckCircle2, XCircle } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";

import { Alert, Button } from "../../../components/ui";
import { approveOperationalApproval, rejectOperationalApproval } from "../approval.service";
import type { ApprovalApiContext, OperationalApproval, OperationalApprovalStatus } from "../approval.types";

// Decisão de uma aprovação, igual na fila e no detalhe. A trava é por aprovação e síncrona (ref): o segundo clique do
// clique duplo chega antes de o botão desabilitar. Depois de aplicada, a decisão nunca é reenviada; se falhar, solta.
export const APPROVAL_STATUS_PILL: Record<OperationalApprovalStatus, { label: string; bg: string; fg: string }> = {
  pending_approval: { label: "Aguardando decisão", bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)" },
  approved: { label: "Aprovada", bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" },
  rejected: { label: "Reprovada", bg: "var(--ps-perigo-fundo)", fg: "var(--ps-perigo)" },
};

type DecisionState = { readonly sending: boolean; readonly error: string | null };

export function useApprovalDecision(context: ApprovalApiContext, onDecided: (updated: OperationalApproval) => void) {
  const locked = useRef(new Set<string>());
  const [states, setStates] = useState<Readonly<Record<string, DecisionState>>>({});

  const send = useCallback(
    async (id: string, run: () => Promise<OperationalApproval>, failure: string) => {
      if (locked.current.has(id)) return;
      locked.current.add(id);
      setStates((current) => ({ ...current, [id]: { sending: true, error: null } }));
      try {
        const updated = await run();
        setStates((current) => ({ ...current, [id]: { sending: false, error: null } }));
        onDecided(updated);
      } catch {
        locked.current.delete(id);
        setStates((current) => ({ ...current, [id]: { sending: false, error: failure } }));
      }
    },
    [onDecided],
  );

  return {
    stateOf: (id: string): DecisionState => states[id] ?? { sending: false, error: null },
    approve: (id: string) => void send(id, () => approveOperationalApproval(context, id), "Não foi possível registrar a aprovação."),
    reject: (id: string, reason: string) =>
      void send(id, () => rejectOperationalApproval(context, id, reason), "Não foi possível registrar a reprovação."),
  };
}

export type ApprovalDecision = ReturnType<typeof useApprovalDecision>;

/** `children`: os links do registro, na mesma linha dos botões da decisão. */
export function ApprovalDecisionPanel({ approval, canDecide, decision, children }: { approval: OperationalApproval; canDecide: boolean; decision: ApprovalDecision; children?: ReactNode }) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const { sending, error } = decision.stateOf(approval.id);
  const shownError = reasonMissing ? "Informe o motivo da reprovação." : error;

  // Somente work_orders:approve autoriza o chamador a oferecer os dois POSTs de decisão.
  if (approval.status !== "pending_approval" || !canDecide) {
    return (
      <>
        {approval.status !== "pending_approval" ? (
          <p style={{ margin: 0 }}>{approval.safeMessage}</p>
        ) : (
          <p style={{ margin: 0, color: "var(--text-secondary)" }}>Você não tem permissão para decidir esta aprovação.</p>
        )}
        {children ? <div className="pat-ab-detail-actions">{children}</div> : null}
      </>
    );
  }

  function confirmReject() {
    // Recusa exige motivo — bloqueio CLIENT-SIDE (o backend responde 400 APPROVAL_INVALID sem `reason`).
    if (!reason.trim()) {
      setReasonMissing(true);
      return;
    }
    decision.reject(approval.id, reason);
  }

  return (
    <>
      {shownError ? (
        <Alert title="Decisão não registrada" tone="danger">
          {shownError}
        </Alert>
      ) : null}
      {rejecting ? (
        <>
          <label className="ui-field">
            <span>Motivo da reprovação</span>
            <textarea
              className="ui-input"
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                setReasonMissing(false);
              }}
              placeholder="Motivo da reprovação (obrigatório)"
              aria-required="true"
              aria-invalid={reasonMissing || undefined}
              rows={3}
            />
          </label>
          <div className="pat-ab-detail-actions">
            <Button type="button" size="sm" variant="danger" disabled={sending} onClick={confirmReject}>
              Confirmar reprovação
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={sending}
              onClick={() => {
                setRejecting(false);
                setReason("");
                setReasonMissing(false);
              }}
            >
              Cancelar
            </Button>
            {children}
          </div>
        </>
      ) : (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" disabled={sending} onClick={() => decision.approve(approval.id)}>
            <CheckCircle2 size={14} aria-hidden /> Aprovar
          </Button>
          <Button type="button" size="sm" variant="secondary" disabled={sending} onClick={() => setRejecting(true)}>
            <XCircle size={14} aria-hidden /> Recusar
          </Button>
          {children}
        </div>
      )}
    </>
  );
}
