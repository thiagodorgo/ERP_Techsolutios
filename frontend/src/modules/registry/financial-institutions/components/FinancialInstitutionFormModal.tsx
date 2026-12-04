import { useEffect, useState, type FormEvent } from "react";

import { Alert, Button, Input, Modal } from "../../../../components/ui";
import { createFinancialInstitution, updateFinancialInstitution } from "../financial-institutions.service";
import type { FinancialInstitutionApiContext, FinancialInstitutionItem } from "../financial-institutions.types";

type Props = {
  readonly institution: FinancialInstitutionItem | null;
  readonly context: FinancialInstitutionApiContext;
  readonly suggestions: readonly FinancialInstitutionItem[];
  readonly onClose: () => void;
  readonly onSaved: () => void;
};

export function FinancialInstitutionFormModal({ institution, context, suggestions, onClose, onSaved }: Props) {
  const [name, setName] = useState(institution?.name ?? "");
  const [aliases, setAliases] = useState(institution?.aliases.join(", ") ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const similar = suggestions.filter((item) => item.id !== institution?.id && name.trim().length >= 3 && normalize(item.name).includes(normalize(name))).slice(0, 3);

  useEffect(() => { document.getElementById("financial-institution-name")?.focus(); }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setError("Informe o nome da financeira.");
      document.getElementById("financial-institution-name")?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    const payload = { name: name.trim(), aliases: aliases.split(",").map((value) => value.trim()).filter(Boolean) };
    try {
      if (institution) await updateFinancialInstitution(context, institution.id, payload);
      else await createFinancialInstitution(context, payload);
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar a financeira.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open title={institution ? "Editar financeira" : "Nova financeira"} onClose={onClose}>
      <form onSubmit={submit} noValidate className="page-stack">
        {error ? <div role="alert"><Alert title="Não foi possível salvar" tone="danger">{error}</Alert></div> : null}
        <Input id="financial-institution-name" label="Nome *" maxLength={160} value={name} onChange={(event) => setName(event.target.value)} helper="Até 160 caracteres. O nome não pode repetir o de outra financeira." />
        {similar.length ? <Alert title="É a mesma financeira?" tone="info">Já existe: {similar.map((item) => item.name).join(" · ")}. Use a existente para não criar duplicata.</Alert> : null}
        <Input label="Outros nomes" value={aliases} onChange={(event) => setAliases(event.target.value)} helper="Separe por vírgula os nomes usados em contratos e documentos." />
        <div className="pat-ab-detail-actions">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button type="submit" disabled={saving}>{saving ? "Salvando…" : "Salvar"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function normalize(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}
