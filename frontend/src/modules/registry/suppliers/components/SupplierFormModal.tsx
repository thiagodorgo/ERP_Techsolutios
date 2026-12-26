import type { CSSProperties, FormEvent } from "react";
import { useMemo, useState } from "react";

import { DENSE_LIST_FETCH_LIMIT } from "../../../../components/dense-list";
import { CepField } from "../../../../components/patterns/CepField";
import { Alert, Button, Checkbox, Input, Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { useBranches } from "../../branches/useBranches";
import type { BranchesFilters } from "../../branches/branches.types";
import { useYards } from "../../../patios/yards/useYards";
import type { YardsFilters } from "../../../patios/yards/yards.types";
import { parseWorkshopSpecialties, validateSupplier } from "../suppliers.adapter";
import { createSupplier, updateSupplier } from "../suppliers.service";
import type {
  SupplierAccessScopeItem,
  SupplierCreatePayload,
  SupplierField,
  SupplierItem,
  SuppliersApiContext,
} from "../suppliers.types";

const SUPPLIER_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  access_scope_requires_yard_or_branch: "Mantenha pelo menos um pátio ou filial vinculado ao fornecedor.",
  supplier_incomplete: "Informe o documento e pelo menos um contato: telefone ou e-mail.",
};

export function supplierSubmitErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.reason && SUPPLIER_ERROR_MESSAGES[error.reason]) return SUPPLIER_ERROR_MESSAGES[error.reason]!;
  if (error instanceof ApiError && error.status === 409) return "Já existe um fornecedor com este nome nesta organização. Informe outro nome.";
  return error instanceof Error ? error.message : "Não foi possível salvar o fornecedor.";
}

const FIELD_ID: Record<string, string> = {
  name: "supplier-field-name",
  document: "supplier-field-document",
  email: "supplier-field-email",
  phone: "supplier-field-phone",
  address: "supplier-field-address",
  category: "supplier-field-category",
  notes: "supplier-field-notes",
  workshopSpecialties: "supplier-field-workshop-specialties",
  accessScopes: "supplier-field-scopes",
};

// O escopo é escolhido por CHECKBOXES de duas listas (read): Pátios (YARD) e Filiais (BRANCH). Mesma janela
// da tela — a busca/paginação client-side não cabe dentro do pop-up; o backend recebe só o `limit`.
const STABLE_YARD_FILTERS: YardsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_BRANCH_FILTERS: BranchesFilters = { search: "", isActive: "all", kind: "FILIAL", limit: DENSE_LIST_FETCH_LIMIT };

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: "var(--space-12)",
};

const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };
const scopeColumns: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-12)" };
const scopeList: CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-4)", marginTop: "var(--space-4)" };
const scopeGroupTitle: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em" };
const scopeFieldset: CSSProperties = { border: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "var(--space-4)" };

function scopeKey(item: SupplierAccessScopeItem): string {
  return `${item.type}:${item.resourceId.toLowerCase()}`;
}

function toggleScopeEntry(
  entries: readonly SupplierAccessScopeItem[],
  item: SupplierAccessScopeItem,
): readonly SupplierAccessScopeItem[] {
  const key = scopeKey(item);
  if (entries.some((entry) => scopeKey(entry) === key)) {
    return entries.filter((entry) => scopeKey(entry) !== key);
  }
  return [...entries, item];
}

type SupplierPatch = SupplierCreatePayload & { isActive?: boolean };

// Na EDIÇÃO só conta o que a pessoa mudou em relação ao cadastro carregado: o antigo incompleto segue editável
// (inclusive desativar) e o que ela não tocou não é reenviado nem cobrado.
function changedKeys(before: SupplierPatch, after: SupplierPatch): Set<keyof SupplierPatch> {
  const changed = new Set<keyof SupplierPatch>();
  for (const key of Object.keys(after) as (keyof SupplierPatch)[]) {
    const same =
      key === "accessScopes"
        ? sameScopeSet(before.accessScopes ?? [], after.accessScopes ?? [])
        : JSON.stringify(before[key] ?? null) === JSON.stringify(after[key] ?? null);
    if (!same) changed.add(key);
  }
  return changed;
}

function errorTouchesChange(field: SupplierField, changed: ReadonlySet<string>): boolean {
  if (field === "phone") return changed.has("phone") || changed.has("email");
  if (field === "workshopSpecialties") return changed.has("workshopSpecialties") || changed.has("isWorkshop");
  return changed.has(field);
}

function sameScopeSet(a: readonly SupplierAccessScopeItem[], b: readonly SupplierAccessScopeItem[]): boolean {
  const aKeys = new Set(a.map(scopeKey));
  const bKeys = new Set(b.map(scopeKey));
  if (aKeys.size !== bKeys.size) return false;
  for (const key of bKeys) if (!aKeys.has(key)) return false;
  return true;
}

// União de carregados + já vinculados (para pré-marcar vínculos fora da janela carregada, sem sumi-los).
function buildScopeOptions(
  loaded: readonly { id: string; name: string }[],
  type: "YARD" | "BRANCH",
  entries: readonly SupplierAccessScopeItem[],
): readonly { id: string; label: string; checked: boolean }[] {
  const selected = new Set(entries.filter((entry) => entry.type === type).map((entry) => entry.resourceId));
  const known = new Map<string, string>();
  for (const item of loaded) known.set(item.id, item.name);
  for (const id of selected) if (!known.has(id)) known.set(id, "(vínculo existente)");
  return [...known.entries()].map(([id, label]) => ({ id, label, checked: selected.has(id) }));
}

export function SupplierFormModal({
  supplier,
  context,
  onClose,
  onSaved,
  canManageWorkshop = false,
}: {
  readonly supplier: SupplierItem | null;
  // `suppliers:workshop` (nasce bloqueada). Sem a chave, os campos de oficina não aparecem
  // e não vão no corpo (D-DONO-1312: escondido, não desabilitado).
  readonly canManageWorkshop?: boolean;
  readonly context: SuppliersApiContext;
  readonly onClose: () => void;
  readonly onSaved: (saved?: SupplierItem) => void;
}) {
  const isEdit = Boolean(supplier);
  const yards = useYards(STABLE_YARD_FILTERS);
  const branches = useBranches(STABLE_BRANCH_FILTERS);

  // O NOME é a chave natural do 409, mas o backend aceita renomear — na edição ele
  // permanece EDITÁVEL (diferente do `code` de Filiais, que é imutável).
  const [name, setName] = useState(supplier?.name ?? "");
  const [documentValue, setDocumentValue] = useState(supplier?.document ?? "");
  const [email, setEmail] = useState(supplier?.email ?? "");
  const [phone, setPhone] = useState(supplier?.phone ?? "");
  const [address, setAddress] = useState(supplier?.address ?? "");
  const [category, setCategory] = useState(supplier?.category ?? "");
  const [notes, setNotes] = useState(supplier?.notes ?? "");
  const [isActive, setIsActive] = useState(supplier?.isActive ?? true);
  const [isWorkshop, setIsWorkshop] = useState(supplier?.isWorkshop ?? false);
  const [specialtiesText, setSpecialtiesText] = useState((supplier?.workshopSpecialties ?? []).join(", "));
  // CA-F12-4 (linha 18): vínculo (pátio/filial) obrigatório. Edição pré-marca os vínculos do detalhe
  // (a página resolve o DTO único antes de abrir); vínculos AUTHORITY existentes são mantidos sem checkbox.
  const [scopeEntries, setScopeEntries] = useState<readonly SupplierAccessScopeItem[]>(supplier?.accessScopes ?? []);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<SupplierField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const yardOptions = useMemo(() => buildScopeOptions(yards.items, "YARD", scopeEntries), [yards.items, scopeEntries]);
  const branchOptions = useMemo(() => buildScopeOptions(branches.items, "BRANCH", scopeEntries), [branches.items, scopeEntries]);
  const otherScopes = useMemo(() => scopeEntries.filter((entry) => entry.type === "AUTHORITY"), [scopeEntries]);

  function buildPayload(): SupplierCreatePayload {
    return {
      name: name.trim(),
      document: documentValue.trim() || undefined,
      email: email.trim() || undefined,
      phone: phone.trim() || undefined,
      address: address.trim() || undefined,
      category: category.trim() || undefined,
      notes: notes.trim() || undefined,
      accessScopes: scopeEntries.map((entry) => ({ type: entry.type, resourceId: entry.resourceId })),
      ...(canManageWorkshop
        ? { isWorkshop, workshopSpecialties: isWorkshop ? parseWorkshopSpecialties(specialtiesText) : [] }
        : {}),
    };
  }

  // O mesmo formato do corpo, montado com o que veio do cadastro (a base de comparação da edição).
  function originalPayload(item: SupplierItem): SupplierPatch {
    return {
      name: item.name.trim(),
      document: item.document?.trim() || undefined,
      email: item.email?.trim() || undefined,
      phone: item.phone?.trim() || undefined,
      address: item.address?.trim() || undefined,
      category: item.category?.trim() || undefined,
      notes: item.notes?.trim() || undefined,
      accessScopes: (item.accessScopes ?? []).map((entry) => ({ type: entry.type, resourceId: entry.resourceId })),
      ...(canManageWorkshop
        ? {
            isWorkshop: item.isWorkshop ?? false,
            workshopSpecialties: item.isWorkshop ? parseWorkshopSpecialties((item.workshopSpecialties ?? []).join(", ")) : [],
          }
        : {}),
      isActive: item.isActive ?? true,
    };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);

    const payload = buildPayload();
    const current: SupplierPatch = { ...payload, isActive };
    const changed = isEdit && supplier ? changedKeys(originalPayload(supplier), current) : null;
    const errors = validateSupplier(payload).filter((error) => !changed || errorTouchesChange(error.field, changed));
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<SupplierField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && supplier && changed) {
        // Só o que mudou vai no corpo: reenviar os vínculos apagaria os que a tela não mostrou (AUTHORITY ou fora da
        // janela), e reenviar o resto cobraria do cadastro antigo o que ninguém tocou.
        if (changed.size === 0) {
          onClose();
          return;
        }
        const patch = Object.fromEntries([...changed].map((key) => [key, current[key]])) as SupplierPatch;
        const updated = await updateSupplier(context, supplier.id, patch);
        onSaved(updated ?? undefined);
      } else {
        const created = await createSupplier(context, payload);
        onSaved(created ?? undefined);
      }
    } catch (error) {
      setServerError(supplierSubmitErrorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={isEdit ? "Editar fornecedor" : "Novo fornecedor"} open onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <div style={fullWidth}>
            <Field id={FIELD_ID.name} label="Nome" required value={name} onChange={setName} error={fieldErrors.name} maxLength={160} autoComplete="off" helper="Nome único do fornecedor na organização." />
          </div>
          <Field id={FIELD_ID.document} label="CNPJ/CPF" required value={documentValue} onChange={setDocumentValue} error={fieldErrors.document} maxLength={18} inputMode="numeric" helper="Obrigatório no cadastro." />
          <Field id={FIELD_ID.category} label="Categoria" value={category} onChange={setCategory} error={fieldErrors.category} maxLength={80} autoComplete="off" helper="Ex.: Peças, Combustível, Serviços" />
          <Field id={FIELD_ID.email} label="E-mail" type="email" value={email} onChange={setEmail} error={fieldErrors.email} autoComplete="off" helper="Informe e-mail ou telefone." />
          <Field id={FIELD_ID.phone} label="Telefone" value={phone} onChange={setPhone} error={fieldErrors.phone} maxLength={20} inputMode="tel" helper="Informe telefone ou e-mail." />
          <CepField label="CEP (preenche o endereço)" context={context} line={{ value: address, onChange: setAddress, withCity: true }} />
          <div style={fullWidth}>
            <Field id={FIELD_ID.address} label="Endereço" value={address} onChange={setAddress} error={fieldErrors.address} />
          </div>

          <div style={fullWidth}>
            <fieldset id={FIELD_ID.accessScopes} style={scopeFieldset} tabIndex={-1} aria-invalid={fieldErrors.accessScopes ? true : undefined}>
              <legend style={{ ...scopeGroupTitle, padding: 0 }}>Pátios e filiais *</legend>
              <span style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>Vincule ao menos um pátio ou uma filial.</span>
              {fieldErrors.accessScopes ? (
                <small className="form-error" id={`${FIELD_ID.accessScopes}-error`}>
                  {fieldErrors.accessScopes}
                </small>
              ) : null}
              <div style={scopeColumns}>
                <div>
                  <span style={scopeGroupTitle}>Pátios</span>
                  <div style={scopeList} role="group" aria-label="Pátios">
                    {yardOptions.length === 0 ? <span style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>Nenhum pátio disponível.</span> : null}
                    {yardOptions.map((option) => (
                      <Checkbox
                        key={option.id}
                        label={option.label}
                        checked={option.checked}
                        onChange={() => setScopeEntries((current) => toggleScopeEntry(current, { type: "YARD", resourceId: option.id }))}
                      />
                    ))}
                  </div>
                </div>
                <div>
                  <span style={scopeGroupTitle}>Filiais</span>
                  <div style={scopeList} role="group" aria-label="Filiais">
                    {branchOptions.length === 0 ? <span style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>Nenhuma filial disponível.</span> : null}
                    {branchOptions.map((option) => (
                      <Checkbox
                        key={option.id}
                        label={option.label}
                        checked={option.checked}
                        onChange={() => setScopeEntries((current) => toggleScopeEntry(current, { type: "BRANCH", resourceId: option.id }))}
                      />
                    ))}
                  </div>
                </div>
              </div>
              {otherScopes.length > 0 ? (
                <span style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>Outros vínculos existentes são mantidos.</span>
              ) : null}
            </fieldset>
          </div>

          {isEdit ? (
            <div style={fullWidth}>
              <Checkbox label="Fornecedor ativo" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
            </div>
          ) : null}
          {canManageWorkshop ? (
            <>
              <div style={fullWidth}>
                <Checkbox label="É oficina" checked={isWorkshop} onChange={(event) => setIsWorkshop(event.target.checked)} />
              </div>
              {isWorkshop ? (
                <div style={fullWidth}>
                  <Field
                    id={FIELD_ID.workshopSpecialties}
                    label="Especialidades da oficina"
                    value={specialtiesText}
                    onChange={setSpecialtiesText}
                    error={fieldErrors.workshopSpecialties}
                    autoComplete="off"
                    helper="Separe por vírgula. Ex.: Mecânica, Elétrica, Funilaria"
                  />
                </div>
              ) : null}
            </>
          ) : null}
          <label className="ui-field" style={fullWidth}>
            <span>Observações</span>
            <textarea
              id={FIELD_ID.notes}
              className="ui-input"
              style={{ minHeight: 92, padding: "var(--space-10)", resize: "vertical" }}
              rows={3}
              value={notes}
              maxLength={2000}
              onChange={(event) => setNotes(event.target.value)}
              aria-invalid={fieldErrors.notes ? true : undefined}
              aria-describedby={fieldErrors.notes ? `${FIELD_ID.notes}-error` : undefined}
            />
            {fieldErrors.notes ? (
              <small className="form-error" id={`${FIELD_ID.notes}-error`}>
                {fieldErrors.notes}
              </small>
            ) : null}
          </label>
        </div>

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar fornecedor"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  error,
  required,
  type,
  maxLength,
  inputMode,
  autoComplete,
  helper,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string;
  readonly required?: boolean;
  readonly type?: string;
  readonly maxLength?: number;
  readonly inputMode?: "numeric" | "tel";
  readonly autoComplete?: string;
  readonly helper?: string;
}) {
  return (
    <div>
      <Input
        id={id}
        label={required ? `${label} *` : label}
        type={type}
        value={value}
        maxLength={maxLength}
        inputMode={inputMode}
        autoComplete={autoComplete}
        helper={helper}
        required={required}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <small className="form-error" id={`${id}-error`}>
          {error}
        </small>
      ) : null}
    </div>
  );
}

function focusField(field: SupplierField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}