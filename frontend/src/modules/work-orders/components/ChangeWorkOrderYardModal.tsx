import type { CSSProperties, FormEvent } from "react";
import { useState } from "react";

import { Alert, Button, Modal } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { useWorkOrderYardOptions, useYardPendingCount } from "../useWorkOrderYardOptions";
import { WORK_ORDER_YARD_REQUIRED_MESSAGE, workOrderYardLabel, workOrderYardRefusal } from "../work-orders.adapter";
import { changeWorkOrderYard } from "../work-orders.service";
import type { WorkOrderDetail, WorkOrdersApiContext } from "../work-orders.types";
import { WorkOrderYardField } from "./WorkOrderForm";

// B-REQUISITOS-DE-CRIACAO (F3) — completar ou trocar o pátio responsável da OS. O servidor é a autoridade; a tela só
// esconde o que ele recusaria. A sugestão da unidade aparece como texto e nunca vem marcada. No conflito, o pátio atual é
// relido e o que foi digitado fica.

const columnsStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 250px), 1fr))", gap: "var(--space-16)", alignItems: "start" };
const noteStyle: CSSProperties = { margin: 0, padding: "10px 13px", background: "var(--surface-muted, #F8FAFC)", border: "1px solid var(--border-subtle)", borderRadius: 9, fontSize: 12.5 };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10, paddingTop: 8, position: "sticky", bottom: 0, background: "var(--surface-panel)" };

const CHANGE_MESSAGES: Readonly<Record<string, string>> = {
  yard_changed: "O pátio desta ordem de serviço mudou enquanto você editava. Confira o pátio atual e salve de novo.",
  yard_change_reason_required: "Explique por que o pátio está sendo trocado.",
  yard_change_closed_work_order: "Ordem de serviço encerrada não troca de pátio.",
  work_order_yard_busy: "O pátio ou o seu acesso está sendo alterado neste momento. Nada foi gravado. Tente de novo em instantes.",
};

export function ChangeWorkOrderYardModal({
  workOrder,
  context,
  onClose,
  onChanged,
}: {
  readonly workOrder: WorkOrderDetail;
  readonly context: WorkOrdersApiContext;
  readonly onClose: () => void;
  /** Relê a OS: depois de salvar e no conflito. */
  readonly onChanged: () => void;
}) {
  const completing = Boolean(workOrder.yardPending);
  const yard = useWorkOrderYardOptions(context);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFieldError(yard.yardId ? null : WORK_ORDER_YARD_REQUIRED_MESSAGE);
    if (!yard.yardId) return;
    if (!completing && !reason.trim()) return setError(CHANGE_MESSAGES.yard_change_reason_required);
    setSaving(true);
    try {
      await changeWorkOrderYard(context, workOrder.id, {
        yard_id: yard.yardId,
        expected_yard_id: completing ? null : (workOrder.yardId ?? null),
        ...(!completing ? { reason: reason.trim() } : {}),
      });
      onChanged();
      onClose();
    } catch (err) {
      const reasonCode = err instanceof ApiError ? (err.reason ?? "") : "";
      const refusal = workOrderYardRefusal(reasonCode);
      if (refusal) yard.reload();
      if (reasonCode === "yard_changed") onChanged();
      setError(
        CHANGE_MESSAGES[reasonCode] ??
          refusal?.message ??
          (err instanceof ApiError && err.status === 404
            ? "Ordem de serviço não encontrada."
            : err instanceof ApiError && err.status === 403
              ? "Você não tem permissão para trocar o pátio."
              : "Não foi possível salvar o pátio. Tente de novo."),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={completing ? "Completar pátio" : "Trocar pátio"} size="lg" open onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        {error ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {error}
          </Alert>
        ) : null}

        <div style={columnsStyle}>
          <div>
            <p style={{ margin: "0 0 10px", fontSize: 13 }}>
              {workOrder.code} · Pátio atual: <strong>{completing ? "Sem pátio" : (workOrderYardLabel(workOrder) ?? "Não informado")}</strong>
            </p>
            {completing && workOrder.suggestedYardName ? (
              <p style={{ margin: "0 0 10px", fontSize: 13 }}>Sugestão pela unidade do órgão: {workOrder.suggestedYardName}</p>
            ) : null}
            <WorkOrderYardField yard={yard} id="change-work-order-yard" error={yard.yardId ? null : fieldError} />
          </div>

          {completing ? null : (
            <label className="ui-field">
              <span>Motivo da troca *</span>
              <textarea value={reason} maxLength={500} aria-required onChange={(event) => setReason(event.target.value)} />
            </label>
          )}

          <p style={noteStyle}>O veículo não muda de lugar. Só muda o pátio que responde por esta ordem de serviço.</p>
        </div>

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Voltar
          </Button>
          <Button type="submit" disabled={saving || !yard.canSubmit}>
            {saving ? "Salvando…" : "Salvar pátio"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

/**
 * O botão do detalhe. Completar: só quem vê a empresa inteira. Trocar: quem alcança o pátio atual (ele está na lista de
 * pátios da pessoa, ou ela vê a empresa inteira); OS encerrada não troca. Sem permissão, o botão não aparece.
 */
export function WorkOrderYardAction({
  workOrder,
  context,
  permissions,
  onChanged,
}: {
  readonly workOrder: WorkOrderDetail;
  readonly context: WorkOrdersApiContext;
  readonly permissions: readonly string[];
  readonly onChanged: () => void;
}) {
  // Sem `yardPending` nem pátio informado não se sabe o que esperar (resposta de escrita): nada a oferecer.
  const completing = Boolean(workOrder.yardPending);
  const closed = workOrder.status === "completed" || workOrder.status === "cancelled";
  const offered = workOrder.mayChangeYard === true && permissions.includes("work_orders:update") && (completing || (Boolean(workOrder.yardId) && !closed));
  if (!offered) return null;
  return <YardActionButton key={`${context.tenantId}|${workOrder.id}`} workOrder={workOrder} context={context} onChanged={onChanged} />;
}

function YardActionButton({
  workOrder,
  context,
  onChanged,
}: {
  readonly workOrder: WorkOrderDetail;
  readonly context: WorkOrdersApiContext;
  readonly onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const completing = Boolean(workOrder.yardPending);
  const wholeCompany = useYardPendingCount(context, true).status === "ready";
  const own = useWorkOrderYardOptions(context);
  const visible = completing ? wholeCompany : wholeCompany || own.yards.some((option) => option.id === workOrder.yardId);
  if (!visible && !open) return null;
  return (
    <div style={{ padding: "0 16px 16px" }}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() => {
          onChanged();
          setOpen(true);
        }}
      >
        {completing ? "Completar pátio" : "Trocar pátio"}
      </Button>
      {open ? <ChangeWorkOrderYardModal workOrder={workOrder} context={context} onClose={() => setOpen(false)} onChanged={onChanged} /> : null}
    </div>
  );
}
