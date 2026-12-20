import type { FormEvent } from "react";
import { useMemo, useState } from "react";

import { Alert, Button, Input, Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { findSimilarNames, labelForType } from "../financial-classifications.adapter";
import { createClassification, updateClassification } from "../financial-classifications.service";
import type { ClassificationApiContext, ClassificationItem, ClassificationType } from "../financial-classifications.types";

export function FinancialClassificationModal({ type, item, items, context, onClose, onSaved }: {
  readonly type: ClassificationType;
  readonly item: ClassificationItem | null;
  readonly items: readonly ClassificationItem[];
  readonly context: ClassificationApiContext;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const labels = labelForType(type);
  const [name, setName] = useState(item?.name ?? "");
  const [description, setDescription] = useState(item?.description ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const similar = useMemo(() => findSimilarNames(name, items.filter((candidate) => candidate.id !== item?.id)), [item?.id, items, name]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) { setError("Informe o nome da classificação."); focusName(); return; }
    setSaving(true);
    setError(null);
    const payload = {
      name: name.trim(),
      description: description.trim() || undefined,
      ...(type === "origin" ? { kind: "ORIGEM" as const } : type === "history" ? { kind: "HISTORICO" as const } : {}),
    };
    try {
      if (item) await updateClassification(context, item, payload);
      else await createClassification(context, type, payload);
      onSaved();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) setError(`Já existe um ${labels.singular} com este nome nesta organização.`);
      else setError(cause instanceof Error ? cause.message : "Não foi possível salvar a classificação.");
    } finally { setSaving(false); }
  }

  return (
    <Modal title={item ? `Editar ${labels.singular}` : labels.create} open onClose={onClose}>
      <form onSubmit={submit} noValidate>
        {error ? <Alert title="Não foi possível salvar" tone="danger">{error}</Alert> : null}
        <Input id="classification-name" label="Nome *" value={name} maxLength={120} required aria-required="true" onChange={(event) => setName(event.target.value)} />
        {similar.length ? (
          <Alert title="Nomes parecidos" tone="warning">Já existe: {similar.join(", ")}. Confira antes de salvar; o servidor decide conflitos.</Alert>
        ) : null}
        <label className="ui-field">
          <span>Descrição</span>
          <textarea className="ui-input" rows={3} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} />
        </label>
        <footer style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" }}>
          <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>Cancelar</Button>
          <Button type="submit" disabled={saving}>{saving ? "Salvando…" : "Salvar"}</Button>
        </footer>
      </form>
    </Modal>
  );
}

function focusName() {
  if (typeof document === "undefined") return;
  document.getElementById("classification-name")?.focus();
}
