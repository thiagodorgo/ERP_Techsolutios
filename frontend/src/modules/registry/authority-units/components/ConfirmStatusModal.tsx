import { useRef, useState } from "react";

import { StatePanel } from "../../../../components/patterns";
import { Button, Modal } from "../../../../components/ui";
import { describeRegistryError } from "../authority-units.errors";

/** Confirma a desativação (ou a volta) dizendo o efeito antes; a janela fica aberta se o servidor recusar. */
export function ConfirmStatusModal({
  title,
  effects,
  confirmLabel,
  danger,
  onClose,
  onConfirm,
}: {
  readonly title: string;
  readonly effects: readonly string[];
  readonly confirmLabel: string;
  readonly danger: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => Promise<void>;
}) {
  const sending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    setSaving(true);
    setError(null);
    try {
      await onConfirm();
    } catch (cause) {
      setError(describeRegistryError(cause, "Não tivemos resposta. Confira a situação na lista e tente de novo."));
      sending.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal open title={title} onClose={onClose}>
      <div className="page-stack">
        {error ? (
          <StatePanel embedded tone="error" title="A situação não foi mudada" detail={error} />
        ) : null}
        {effects.map((effect) => (
          <p key={effect} className="pat-authority-units-effect">
            {effect}
          </p>
        ))}
        <footer className="quitacao__rodape">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="button" variant={danger ? "danger" : "primary"} onClick={() => void confirm()} disabled={saving}>
            {saving ? "Salvando…" : confirmLabel}
          </Button>
        </footer>
      </div>
    </Modal>
  );
}
