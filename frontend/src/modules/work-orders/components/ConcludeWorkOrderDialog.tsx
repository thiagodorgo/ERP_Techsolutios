import { useState } from "react";

import { Button, Modal } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { advanceWorkOrderStatus } from "../work-orders.service";
import type { WorkOrdersApiContext, WorkOrderStatus } from "../work-orders.types";

/** Concluir só parte de "Em atendimento" (a mesma transição do servidor); o servidor confere o resto. */
export function canConcludeWorkOrder(permissions: readonly string[], status: WorkOrderStatus): boolean {
  return permissions.includes("work_orders:status") && status === "in_progress";
}

export function concludeRefusalMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.reason === "delivery_checklist_pending") return "Falta concluir a vistoria de entrega. Conclua a vistoria e tente de novo.";
    if (error.reason === "invalid_status_transition" || error.status === 409) return "A situação da ordem mudou. Atualize a tela e confira antes de concluir.";
    if (error.status === 403 || error.status === 404) return "Seu perfil não pode concluir esta ordem. Peça a quem cuida da operação.";
  }
  return "Não foi possível concluir a ordem agora. Tente de novo.";
}

export function ConcludeWorkOrderDialog({
  workOrderId,
  workOrderCode,
  context,
  onClose,
  onDone,
}: {
  readonly workOrderId: string;
  readonly workOrderCode: string;
  readonly context: WorkOrdersApiContext;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setRefusal(null);
    try {
      await advanceWorkOrderStatus(context, workOrderId, "completed");
      onClose();
      onDone();
    } catch (error) {
      setRefusal(concludeRefusalMessage(error));
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Concluir a ordem ${workOrderCode}`}
      open
      size="lg"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Voltar</Button>
          <Button onClick={() => void confirm()} disabled={busy}>{busy ? "Concluindo…" : "Concluir ordem"}</Button>
        </>
      )}
      onClose={busy ? undefined : onClose}
    >
      <p>O serviço será dado como terminado e a ordem seguirá para validação.</p>
      {refusal ? <p role="alert">{refusal}</p> : null}
    </Modal>
  );
}
