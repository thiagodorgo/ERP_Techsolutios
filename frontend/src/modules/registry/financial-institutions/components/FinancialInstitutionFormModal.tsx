import { useEffect, useState, type FormEvent } from "react";

import { Alert, Button, Input, Modal } from "../../../../components/ui";
import { RefusedFormDraft } from "../../RefusedFormDraft";
import { findSimilarFinancialInstitutions } from "../financial-institutions.adapter";
import { describeFinancialInstitutionError, isDuplicateFinancialInstitution, normalizeFinancialInstitutionName } from "../financial-institutions.errors";
import { createFinancialInstitution, updateFinancialInstitution } from "../financial-institutions.service";
import type { FinancialInstitutionApiContext, FinancialInstitutionItem } from "../financial-institutions.types";

type Props = {
  readonly institution: FinancialInstitutionItem | null;
  readonly accessRefused?: boolean;
  readonly context: FinancialInstitutionApiContext;
  readonly suggestions: readonly FinancialInstitutionItem[];
  readonly onClose: () => void;
  readonly onSaved: (saved: FinancialInstitutionItem) => void;
  /** "Usar a existente" / "Abrir «nome»": quem abriu o formulário decide o que fazer com a financeira já cadastrada. */
  readonly onUseExisting?: (existing: FinancialInstitutionItem) => void;
};

export function FinancialInstitutionFormModal({ institution, accessRefused = false, context, suggestions, onClose, onSaved, onUseExisting }: Props) {
  const [name, setName] = useState(institution?.name ?? "");
  const [aliases, setAliases] = useState(institution?.aliases.join(", ") ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<FinancialInstitutionItem | null>(null);
  const similar = findSimilarFinancialInstitutions(suggestions, name, institution?.id);

  useEffect(() => { document.getElementById("financial-institution-name")?.focus(); }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (accessRefused || saving) return;
    setDuplicate(null);
    if (!name.trim()) {
      setError("Informe o nome da financeira.");
      document.getElementById("financial-institution-name")?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    const payload = { name: name.trim(), aliases: aliases.split(",").map((value) => value.trim()).filter(Boolean) };
    const patch = institution ? {
      ...(payload.name !== institution.name ? { name: payload.name } : {}),
      ...(aliases !== institution.aliases.join(", ") ? { aliases: payload.aliases } : {}),
    } : null;
    if (patch && Object.keys(patch).length === 0) {
      setSaving(false);
      onClose();
      return;
    }
    try {
      const saved = institution && patch
        ? await updateFinancialInstitution(context, institution.id, patch)
        : await createFinancialInstitution(context, payload);
      onSaved(saved);
    } catch (cause) {
      setError(describeFinancialInstitutionError(cause, "Não foi possível salvar a financeira."));
      if (isDuplicateFinancialInstitution(cause)) {
        const typed = normalizeFinancialInstitutionName(payload.name);
        setDuplicate(suggestions.find((item) => item.id !== institution?.id && normalizeFinancialInstitutionName(item.name) === typed) ?? null);
      }
    } finally {
      setSaving(false);
    }
  }

  if (accessRefused) {
    return <RefusedFormDraft onClose={onClose} fields={[
      { id: "financial-institution-name", label: "Nome", value: name, changed: name !== (institution?.name ?? "") },
      { id: "financial-institution-aliases", label: "Outros nomes", value: aliases, changed: aliases !== (institution?.aliases.join(", ") ?? "") },
    ]} />;
  }

  return (
    <Modal open title={institution ? "Editar financeira" : "Nova financeira"} onClose={onClose} size="lg">
      <form onSubmit={submit} noValidate className="page-stack">
        {error ? (
          <div role="alert">
            <Alert title="Não foi possível salvar" tone="danger">
              {error}
              {duplicate && onUseExisting ? <> <button type="button" className="pat-link" onClick={() => onUseExisting(duplicate)}>Abrir “{duplicate.name}”</button></> : null}
            </Alert>
          </div>
        ) : null}
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
          <Input id="financial-institution-name" label="Nome *" maxLength={160} value={name} onChange={(event) => setName(event.target.value)} helper="Até 160 caracteres. O nome não pode repetir o de outra financeira." />
          <Input label="Outros nomes" value={aliases} onChange={(event) => setAliases(event.target.value)} helper="Como aparece em contratos e documentos. Separe por vírgula." />
        </div>
        {similar.length ? (
          <Alert title="Parecidas com o que você digitou" tone="info">
            <span className="page-stack" style={{ gap: "var(--space-6)" }}>
              {similar.map((item) => (
                <span key={item.id}>
                  <strong>{item.name}</strong>
                  {item.aliases.length ? <span style={{ color: "var(--text-secondary)" }}> · também “{item.aliases.join("”, “")}”</span> : null}
                  {item.isActive ? null : <span style={{ color: "var(--text-secondary)" }}> · inativa</span>}
                  {onUseExisting ? <> · É a mesma? <button type="button" className="pat-link" onClick={() => onUseExisting(item)}>Usar a existente</button></> : null}
                </span>
              ))}
            </span>
          </Alert>
        ) : null}
        <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button type="submit" disabled={saving}>{saving ? "Salvando…" : "Salvar"}</Button>
        </div>
      </form>
    </Modal>
  );
}
