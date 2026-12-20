import { useEffect, useState, type FormEvent } from "react";

import { Alert, Button, Input, Modal } from "../../../components/ui";
import type { ExternalLookupLimitItem } from "../../registry/parties/external-lookup/external-lookup.types";

export function ExternalLookupLimitModal({
  item,
  open,
  onClose,
  onSaved,
  save,
  initialError = null,
}: {
  readonly item: ExternalLookupLimitItem | null;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onSaved: () => void;
  readonly save: (userId: string, dailyLimit: number | null) => Promise<void>;
  readonly initialError?: string | null;
}) {
  const [value, setValue] = useState(item ? String(item.dailyLimit) : "");
  const [error, setError] = useState<string | null>(initialError);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setValue(item ? String(item.dailyLimit) : "");
    setError(initialError);
  }, [initialError, item]);

  if (!item) return null;
  const activeItem = item;
  const parsed = Number(value);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 10000;

  async function submit(dailyLimit: number | null, event?: FormEvent) {
    event?.preventDefault();
    if (dailyLimit !== null && !valid) {
      setError("Informe um número inteiro de 1 a 10000.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await save(activeItem.userId, dailyLimit);
      onSaved();
      onClose();
    } catch {
      setError("Não foi possível salvar. O teto anterior foi mantido. Tente novamente.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={`Teto de ${activeItem.name}`} open={open} onClose={saving ? () => undefined : onClose} size="lg">
      <form className="external-lookup-limit-form" onSubmit={(event) => void submit(parsed, event)}>
        <p>Defina quantas consultas externas esta pessoa pode iniciar por dia. Sem teto, a consulta falha fechada.</p>
        <Input label="Teto diário" type="number" min={1} max={10000} step={1} value={value} onChange={(event) => setValue(event.currentTarget.value)} helper="Use um número inteiro de 1 a 10000." disabled={saving} />
        {error ? <Alert title="O teto não foi alterado" tone="warning">{error}</Alert> : null}
        <div className="external-lookup-modal-actions">
          <Button type="button" variant="danger" disabled={saving} onClick={() => void submit(null)}>Remover teto</Button>
          <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>Cancelar</Button>
          <Button type="submit" disabled={saving || !valid}>{error ? "Tentar novamente" : "Confirmar novo teto"}</Button>
        </div>
      </form>
    </Modal>
  );
}
