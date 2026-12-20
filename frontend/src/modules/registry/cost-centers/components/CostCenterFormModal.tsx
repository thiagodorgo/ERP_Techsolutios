import { useEffect, useState, type CSSProperties, type FormEvent } from "react";

import { Alert, Button, Input, Modal } from "../../../../components/ui";
import { describeCostCenterError } from "../cost-centers.errors";
import { createCostCenter, updateCostCenter } from "../cost-centers.service";
import type { CostCenterApiContext, CostCenterItem } from "../cost-centers.types";

type Props = {
  readonly center: CostCenterItem | null;
  readonly context: CostCenterApiContext;
  readonly onClose: () => void;
  readonly onSaved: (saved: CostCenterItem) => void;
};

const fields: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 18rem), 1fr))", gap: "var(--space-16)", alignItems: "start" };
const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const footer: CSSProperties = { position: "sticky", bottom: 0, background: "var(--surface-panel)", paddingBlock: "var(--space-12)", marginTop: "var(--space-8)" };

export function CostCenterFormModal({ center, context, onClose, onSaved }: Props) {
  const [name, setName] = useState(center?.name ?? "");
  const [description, setDescription] = useState(center?.description ?? "");
  const [isActive, setIsActive] = useState(center?.isActive ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { document.getElementById("cost-center-name")?.focus(); }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setError("Informe o nome do centro de custo.");
      document.getElementById("cost-center-name")?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    const payload = { name: name.trim(), description: description.trim() || null, isActive };
    try {
      const saved = center
        ? await updateCostCenter(context, center.id, payload)
        : await createCostCenter(context, payload);
      onSaved(saved);
    } catch (cause) {
      setError(describeCostCenterError(cause, "Não foi possível salvar o centro de custo."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open size="lg" title={center ? "Editar centro de custo" : "Novo centro de custo"} onClose={onClose}>
      <form onSubmit={submit} noValidate className="page-stack">
        {error ? <div role="alert"><Alert title="Não foi possível salvar" tone="danger">{error}</Alert></div> : null}
        <div style={fields}>
          <Input id="cost-center-name" label="Nome *" maxLength={160} value={name} onChange={(event) => setName(event.target.value)} helper="Use o nome empregado nos lançamentos financeiros." />
          <label className="ui-field">
            <span>Situação</span>
            <span className="pat-filtro-chip-bar">
              <input id="cost-center-active" type="checkbox" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
              <span>Ativo</span>
            </span>
            <small>Centros inativos permanecem no histórico.</small>
          </label>
          <label className="ui-field" style={fullWidth}>
            <span>Descrição</span>
            <textarea className="ui-input" rows={3} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} />
            <small>Opcional. Explique quando este centro deve ser usado.</small>
          </label>
        </div>
        <div className="pat-ab-detail-actions" style={footer}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button type="submit" disabled={saving}>{saving ? "Salvando…" : center ? "Salvar" : "Registrar"}</Button>
        </div>
      </form>
    </Modal>
  );
}
