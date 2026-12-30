import type { CSSProperties, FormEvent } from "react";
import { useState } from "react";

import { CepField, useCepFill } from "../../../../components/patterns/CepField";
import { Alert, Button, Checkbox, Input, Modal } from "../../../../components/ui";
import { formatPhoneBr, normalizeDigits } from "../../../../lib/mascaras-br";
import { changedFields } from "../../../../services/api/changedFields";
import { validateCustomer } from "../customers.adapter";
import { createCustomer, updateCustomer } from "../customers.service";
import type { Customer, CustomerCreatePayload, CustomerField, CustomersApiContext } from "../customers.types";

const FIELD_ID: Record<string, string> = {
  name: "customer-field-name",
  document: "customer-field-document",
  phone: "customer-field-phone",
  email: "customer-field-email",
  address: "customer-field-address",
  city: "customer-field-city",
  state: "customer-field-state",
  zipCode: "customer-field-zipcode",
  notes: "customer-field-notes",
};

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(max(200px, 22%), 1fr))",
  gap: "var(--space-12)",
};

const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const half: CSSProperties = { gridColumn: "span 2" };

export function CustomerFormModal({
  customer,
  context,
  onClose,
  onSaved,
}: {
  readonly customer: Customer | null;
  readonly context: CustomersApiContext;
  readonly onClose: () => void;
  // B2: devolve o cadastro salvo para quem abriu o modal (ex.: seleção rápida na OS).
  // Callers legados (`() => void`) seguem válidos — o argumento extra é ignorado.
  readonly onSaved: (created?: Customer) => void;
}) {
  const isEdit = Boolean(customer);
  const [name, setName] = useState(customer?.name ?? "");
  const [documentValue, setDocumentValue] = useState(customer?.document ?? "");
  const initialPhone = formatPhoneBr(customer?.phone);
  const [phone, setPhone] = useState(initialPhone);
  const [email, setEmail] = useState(customer?.email ?? "");
  const [address, setAddress] = useState(customer?.address ?? "");
  const cepFill = useCepFill();
  const [city, setCity] = useState(customer?.city ?? "");
  const [state, setState] = useState(customer?.state ?? "");
  const [zipCode, setZipCode] = useState(customer?.zipCode ?? "");
  const [notes, setNotes] = useState(customer?.notes ?? "");
  const [isActive, setIsActive] = useState(customer?.isActive ?? true);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<CustomerField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function buildPayload(): CustomerCreatePayload {
    return {
      name: name.trim(),
      document: documentValue.trim() || undefined,
      phone: phone.trim() === initialPhone ? customer?.phone?.trim() || undefined : phone.trim() || undefined,
      email: email.trim() || undefined,
      address: address.trim() || undefined,
      city: city.trim() || undefined,
      state: state.trim() || undefined,
      zipCode: zipCode.trim() || undefined,
      notes: notes.trim() || undefined,
    };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);

    const payload = buildPayload();
    const errors = validateCustomer(payload, customer ?? undefined);
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<CustomerField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && customer) {
        // Documento que não mudou não vai no pedido: o servidor confere todo documento que recebe.
        const unchanged = normalizeDigits(payload.document) === normalizeDigits(customer.document);
        const before = {
          name: customer.name,
          phone: customer.phone ?? undefined,
          email: customer.email ?? undefined,
          address: customer.address ?? undefined,
          city: customer.city ?? undefined,
          state: customer.state ?? undefined,
          zipCode: customer.zipCode ?? undefined,
          notes: customer.notes ?? undefined,
          isActive: customer.isActive,
        };
        const { document: typedDocument, ...fields } = payload;
        const patch = changedFields<Record<string, unknown>>(before, { ...fields, isActive });
        if (!unchanged) patch.document = typedDocument;
        const updated = await updateCustomer(context, customer.id, patch);
        onSaved(updated ?? undefined);
      } else {
        const created = await createCustomer(context, payload);
        onSaved(created ?? undefined);
      }
    } catch (error) {
      setServerError(error instanceof Error ? error.message : "Não foi possível salvar o cliente.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={isEdit ? "Editar cliente" : "Novo cliente"} open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <div style={half}>
            <Field id={FIELD_ID.name} label="Nome" required value={name} onChange={setName} error={fieldErrors.name} maxLength={160} autoComplete="off" />
          </div>
          <Field id={FIELD_ID.document} label="Documento (CPF/CNPJ)" required value={documentValue} onChange={setDocumentValue} error={fieldErrors.document} maxLength={18} inputMode="numeric" />
          <Field id={FIELD_ID.phone} label="Telefone" value={phone} onChange={setPhone} error={fieldErrors.phone} maxLength={20} inputMode="tel" helper="Informe telefone ou e-mail." />
          <div style={half}>
            <Field id={FIELD_ID.email} label="E-mail" type="email" value={email} onChange={setEmail} error={fieldErrors.email} autoComplete="off" />
          </div>
          <div style={half}>
            <Field id={FIELD_ID.address} label="Endereço" value={address} onChange={setAddress} error={fieldErrors.address} />
          </div>
          <Field id={FIELD_ID.city} label="Cidade" value={city} onChange={setCity} error={fieldErrors.city} />
          <Field id={FIELD_ID.state} label="UF" value={state} onChange={(next) => setState(next.toUpperCase())} error={fieldErrors.state} maxLength={2} />
          <div>
            <CepField
              id={FIELD_ID.zipCode}
              label="CEP"
              context={context}
              value={zipCode}
              onValueChange={setZipCode}
              line={{ value: address, onChange: setAddress }}
              aria-invalid={fieldErrors.zipCode ? true : undefined}
              aria-describedby={fieldErrors.zipCode ? `${FIELD_ID.zipCode}-error` : undefined}
              onFound={(found) => {
                setCity(cepFill("cidade", city, found.cidade));
                setState(cepFill("uf", state, found.uf));
              }}
            />
            {fieldErrors.zipCode ? (
              <small className="form-error" id={`${FIELD_ID.zipCode}-error`}>
                {fieldErrors.zipCode}
              </small>
            ) : null}
          </div>
          {isEdit ? (
            <div style={fullWidth}>
              <Checkbox label="Cliente ativo" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
            </div>
          ) : null}
          <label className="ui-field" style={fullWidth}>
            <span>Observações</span>
            <textarea
              id={FIELD_ID.notes}
              className="ui-input"
              style={{ minHeight: 56, padding: "var(--space-10)", resize: "vertical" }}
              rows={2}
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

        <div className="exit-process-footer" data-rodape-modal="">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar cliente"}
          </Button>
        </div>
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
        required={required}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={[helper ? `${id}-helper` : undefined, error ? `${id}-error` : undefined].filter(Boolean).join(" ") || undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {helper ? <small id={`${id}-helper`} style={{ color: "var(--text-secondary)", fontWeight: "normal" }}>{helper}</small> : null}
      {error ? (
        <small className="form-error" id={`${id}-error`}>
          {error}
        </small>
      ) : null}
    </div>
  );
}

function focusField(field: CustomerField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}
