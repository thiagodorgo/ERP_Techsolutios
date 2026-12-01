import type { CSSProperties, FormEvent } from "react";
import { useState } from "react";

import { Alert, Button, CepField, Checkbox, Input, Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { addressFromCep, type CepAddress } from "../../../../services/geo/cep.service";
import { isBranchActive, validateBranch } from "../branches.adapter";
import { createBranch, updateBranch } from "../branches.service";
import type { BranchCreatePayload, BranchField, BranchItem, BranchesApiContext } from "../branches.types";

const FIELD_ID: Record<string, string> = {
  name: "branch-field-name",
  code: "branch-field-code",
};

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: "var(--space-12)",
};

const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };
const sectionStyle: CSSProperties = { gridColumn: "1 / -1", fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: ".04em", marginTop: "var(--space-8)" };

function textOrNull(value: string): string | null {
  const text = value.trim();
  return text === "" ? null : text;
}

export function BranchFormModal({
  branch,
  context,
  onClose,
  onSaved,
}: {
  readonly branch: BranchItem | null;
  readonly context: BranchesApiContext;
  readonly onClose: () => void;
  readonly onSaved: (saved?: BranchItem) => void;
}) {
  const isEdit = Boolean(branch);
  const [name, setName] = useState(branch?.name ?? "");
  const [code, setCode] = useState(branch?.code ?? "");
  const [isActive, setIsActive] = useState(isBranchActive(branch?.status ?? "active"));
  const [tradeName, setTradeName] = useState(branch?.tradeName ?? "");
  const [stateRegistration, setStateRegistration] = useState(branch?.stateRegistration ?? "");
  const [phone, setPhone] = useState(branch?.phone ?? "");
  const [postalCode, setPostalCode] = useState(branch?.postalCode ?? "");
  const [street, setStreet] = useState(branch?.street ?? "");
  const [number, setNumber] = useState(branch?.number ?? "");
  const [complement, setComplement] = useState(branch?.complement ?? "");
  const [district, setDistrict] = useState(branch?.district ?? "");
  const [city, setCity] = useState(branch?.city ?? "");
  const [cityIbge, setCityIbge] = useState(branch?.cityIbge ?? "");
  const [state, setState] = useState(branch?.state ?? "");
  const [contactName, setContactName] = useState(branch?.contactName ?? "");
  const [contactEmail, setContactEmail] = useState(branch?.contactEmail ?? "");
  const [contactPhone, setContactPhone] = useState(branch?.contactPhone ?? "");
  const [accountantName, setAccountantName] = useState(branch?.accountantName ?? "");
  const [accountantEmail, setAccountantEmail] = useState(branch?.accountantEmail ?? "");
  const [accountantPhone, setAccountantPhone] = useState(branch?.accountantPhone ?? "");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<BranchField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function companyFields() {
    return {
      tradeName: textOrNull(tradeName),
      stateRegistration: textOrNull(stateRegistration),
      phone: textOrNull(phone),
      postalCode: textOrNull(postalCode),
      street: textOrNull(street),
      number: textOrNull(number),
      complement: textOrNull(complement),
      district: textOrNull(district),
      city: textOrNull(city),
      cityIbge: textOrNull(cityIbge),
      state: textOrNull(state),
      contactName: textOrNull(contactName),
      contactEmail: textOrNull(contactEmail),
      contactPhone: textOrNull(contactPhone),
      accountantName: textOrNull(accountantName),
      accountantEmail: textOrNull(accountantEmail),
      accountantPhone: textOrNull(accountantPhone),
    };
  }

  function buildPayload(): BranchCreatePayload {
    return {
      name: name.trim(),
      code: code.trim(),
      ...companyFields(),
    };
  }

  function applyCep(address: CepAddress) {
    const resolved = addressFromCep(address, complement);
    setPostalCode(resolved.postalCode);
    setStreet(resolved.street);
    setComplement(resolved.complement ?? "");
    setDistrict(resolved.district);
    setCity(resolved.city);
    setCityIbge(resolved.cityIbge);
    setState(resolved.state);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);

    const payload = buildPayload();
    const errors = validateBranch(payload);
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<BranchField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && branch) {
        const updated = await updateBranch(context, branch.id, {
          name: payload.name,
          status: isActive ? "active" : "inactive",
          ...companyFields(),
        });
        onSaved(updated ?? undefined);
      } else {
        const created = await createBranch(context, payload);
        onSaved(created ?? undefined);
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setServerError("Já existe uma filial com este código nesta organização. Informe outro código.");
      } else {
        setServerError(error instanceof Error ? error.message : "Não foi possível salvar a filial.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={isEdit ? "Editar filial" : "Nova filial"} open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <div style={fullWidth}>
            <Field id={FIELD_ID.name} label="Nome" required value={name} onChange={setName} error={fieldErrors.name} maxLength={160} autoComplete="off" helper="Ex.: São Paulo — Zona Sul" />
          </div>
          <div style={fullWidth}>
            <Field
              id={FIELD_ID.code}
              label="Código"
              required
              value={code}
              onChange={(next) => setCode(next.toUpperCase())}
              error={fieldErrors.code}
              maxLength={40}
              autoComplete="off"
              disabled={isEdit}
              helper={isEdit ? "Fixo após a criação — o código identifica a filial na organização." : "Identificador único da filial. Ex.: SP-01"}
            />
          </div>

          <span style={sectionStyle}>Dados cadastrais</span>
          <Field label="Nome fantasia" value={tradeName} onChange={setTradeName} maxLength={200} autoComplete="off" />
          <Field label="Inscrição estadual" value={stateRegistration} onChange={setStateRegistration} maxLength={40} autoComplete="off" />
          <Field label="Telefone" value={phone} onChange={setPhone} maxLength={30} autoComplete="off" />

          <span style={sectionStyle}>Endereço</span>
          <CepField value={postalCode} disabled={saving} onValueChange={setPostalCode} onAddressResolved={applyCep} />
          <Field label="Logradouro" value={street} onChange={setStreet} maxLength={200} autoComplete="off" />
          <Field label="Número" value={number} onChange={setNumber} maxLength={20} autoComplete="off" />
          <Field label="Complemento" value={complement} onChange={setComplement} maxLength={120} autoComplete="off" />
          <Field label="Bairro" value={district} onChange={setDistrict} maxLength={120} autoComplete="off" />
          <Field label="Cidade" value={city} onChange={setCity} maxLength={120} autoComplete="off" />
          <Field label="Código IBGE" value={cityIbge} onChange={setCityIbge} maxLength={7} autoComplete="off" />
          <Field label="UF" value={state} onChange={setState} maxLength={2} autoComplete="off" />

          <span style={sectionStyle}>Contato / responsável</span>
          <Field label="Contato" value={contactName} onChange={setContactName} maxLength={200} autoComplete="off" />
          <Field label="E-mail do contato" value={contactEmail} onChange={setContactEmail} maxLength={254} autoComplete="off" />
          <Field label="Telefone do contato" value={contactPhone} onChange={setContactPhone} maxLength={30} autoComplete="off" />

          <span style={sectionStyle}>Contador</span>
          <Field label="Contador" value={accountantName} onChange={setAccountantName} maxLength={200} autoComplete="off" />
          <Field label="E-mail do contador" value={accountantEmail} onChange={setAccountantEmail} maxLength={254} autoComplete="off" />
          <Field label="Telefone do contador" value={accountantPhone} onChange={setAccountantPhone} maxLength={30} autoComplete="off" />

          {isEdit ? (
            <div style={fullWidth}>
              <Checkbox label="Filial ativa" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
            </div>
          ) : null}
        </div>

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar filial"}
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
  maxLength,
  autoComplete,
  helper,
  disabled,
}: {
  readonly id?: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string;
  readonly required?: boolean;
  readonly maxLength?: number;
  readonly autoComplete?: string;
  readonly helper?: string;
  readonly disabled?: boolean;
}) {
  return (
    <div>
      <Input
        id={id}
        label={required ? `${label} *` : label}
        value={value}
        maxLength={maxLength}
        autoComplete={autoComplete}
        helper={helper}
        required={required}
        disabled={disabled}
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

function focusField(field: BranchField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}
