import { useState } from "react";

import { Alert, Button, Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { recordReceptionPending } from "../processes.service";
import type { ProcessesApiContext } from "../processes.types";

// FP-7 — recusa ou pendência do recebimento, na etapa de conferência. Grava só o motivo: o veículo continua em
// recepção. O servidor decide se pode (permissão, pátio, situação e quem fez a entrega).
const footerStyle = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" } as const;

function failureText(error: unknown): string {
  const reason = error instanceof ApiError ? error.reason : undefined;
  const status = error instanceof ApiError ? error.status : undefined;
  if (reason === "reception_deliverer_cannot_receive") return "Quem concluiu a entrega não pode registrar a pendência deste veículo.";
  if (reason === "reception_required") return "O veículo não está mais em recepção. Atualize a página.";
  if (status === 403 || status === 404) return "Acesso não permitido para registrar a pendência deste veículo.";
  return "Não foi possível registrar agora. O motivo continua aqui; tente de novo.";
}

export function RegistrarPendencia({ processId, context }: { readonly processId: string; readonly context: ProcessesApiContext }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function confirm(): Promise<void> {
    if (saving || !reason.trim()) return;
    setError(null);
    setSaving(true);
    try {
      await recordReceptionPending(context, processId, reason.trim());
      setOpen(false);
      setReason("");
      setSaved(true);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ marginTop: "var(--space-12)" }}>
      {saved ? (
        <p role="status" style={{ margin: "0 0 var(--space-8)" }}>
          Pendência registrada. O veículo continua aguardando o recebimento.
        </p>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        onClick={() => {
          setError(null);
          setSaved(false);
          setOpen(true);
        }}
      >
        Registrar pendência
      </Button>
      <Modal title="Registrar pendência do recebimento" open={open} size="lg" onClose={() => setOpen(false)}>
        {error ? (
          <div role="alert">
            <Alert title="Pendência não registrada" tone="danger">
              {error}
            </Alert>
          </div>
        ) : null}
        <label className="ui-field">
          <span>Motivo (obrigatório)</span>
          <textarea className="ui-input" rows={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
            Cancelar
          </Button>
          <Button type="button" onClick={() => void confirm()} disabled={saving || !reason.trim()} aria-label="Salvar pendência">
            {saving ? "Salvando…" : "Salvar pendência"}
          </Button>
        </footer>
      </Modal>
    </div>
  );
}

export default RegistrarPendencia;
