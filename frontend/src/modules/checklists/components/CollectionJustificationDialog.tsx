import { useEffect, useState } from "react";

import { Alert, Button, Modal } from "../../../components/ui";
import { CorrectionReasonField } from "../../patios/processes/components/CorrectionReasonField";
import { justificationError } from "../checklist-collection";

/** A justificativa é o primeiro passo: nenhuma resposta é escrita antes dela. */
export function CollectionJustificationDialog({
  open,
  saving,
  error,
  onCancel,
  onSubmit,
}: {
  readonly open: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onSubmit: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setReason("");
      setInvalid(null);
    }
  }, [open]);

  return (
    <Modal title="Vistoria pela web: por que não foi feita no local?" open={open} onClose={onCancel} size="lg">
      <form className="ckl-collection-justification"
        onSubmit={(event) => {
          event.preventDefault();
          const problem = justificationError(reason);
          setInvalid(problem);
          if (!problem) onSubmit(reason.trim());
        }}
      >
        <p className="ckl-muted" style={{ marginBottom: "var(--space-16)" }}>
          A coleta e a entrega são feitas no aplicativo, pelo guincheiro. A justificativa é obrigatória, fica gravada na vistoria e não pode ser alterada depois.
        </p>
        <CorrectionReasonField
          id="justificativa-vistoria-web"
          label="Justificativa *"
          hint="Fica no dossiê e na comparação, para quem pode consultá-los."
          autoFocus
          value={reason}
          onChange={(value) => {
            setReason(value);
            setInvalid(null);
          }}
          placeholder="Ex.: o aparelho do guincheiro ficou sem bateria no local."
        />
        {invalid || error ? <Alert title="Atenção" tone="danger">{invalid ?? error}</Alert> : null}
        <footer className="pat-ab-detail-actions" style={{ justifyContent: "flex-end", marginTop: "var(--space-16)" }}>
          <Button type="button" variant="secondary" onClick={onCancel} disabled={saving}>
            Voltar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Registrando..." : "Registrar e preencher"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
