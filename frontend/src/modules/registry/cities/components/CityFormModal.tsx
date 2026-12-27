import type { CSSProperties, FormEvent } from "react";
import { useState } from "react";

import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { changedFields } from "../../../../services/api/changedFields";
import { ApiError } from "../../../../services/api/client";
import { validateCity } from "../cities.adapter";
import { createCity, updateCity } from "../cities.service";
import type { CitiesApiContext, CityCreatePayload, CityField, CityItem, CityKind } from "../cities.types";

const FIELD_ID: Record<string, string> = {
  kind: "city-field-kind",
  code: "city-field-code",
  name: "city-field-name",
  uf: "city-field-uf",
  version: "city-field-version",
};

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: "var(--space-12)",
};

const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };

export function CityFormModal({
  city,
  context,
  onClose,
  onSaved,
}: {
  readonly city: CityItem | null;
  readonly context: CitiesApiContext;
  readonly onClose: () => void;
  readonly onSaved: (saved?: CityItem) => void;
}) {
  const isEdit = Boolean(city);
  // Na edição, kind/code/version são a identidade do registro (o backend não os aceita no PATCH).
  const [kind, setKind] = useState<CityKind>(city?.kind ?? "MUNICIPIO");
  const [code, setCode] = useState(city?.code ?? "");
  const [name, setName] = useState(city?.name ?? "");
  const [uf, setUf] = useState(city?.uf ?? "");
  const [version, setVersion] = useState(city?.version ?? "");
  const [isAttended, setIsAttended] = useState(city?.isAttended ?? true);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<CityField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function buildPayload(): CityCreatePayload {
    return {
      kind,
      code: code.trim(),
      name: name.trim(),
      uf: uf.trim().toUpperCase() || undefined,
      version: version.trim(),
      isAttended,
    };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);

    const payload = buildPayload();
    const errors = validateCity(payload);
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<CityField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && city) {
        const before = { name: city.name, uf: city.uf || undefined, isAttended: city.isAttended };
        const updated = await updateCity(context, city.id, changedFields(before, { name: payload.name, uf: payload.uf, isAttended }));
        onSaved(updated ?? undefined);
      } else {
        const created = await createCity(context, payload);
        onSaved(created ?? undefined);
      }
    } catch (error) {
      // 409 = código duplicado (chave natural kind/code/version por organização).
      if (error instanceof ApiError && error.status === 409) {
        setServerError("Já existe uma cidade com este código nesta organização.");
      } else {
        setServerError(error instanceof Error ? error.message : "Não foi possível salvar a cidade.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={isEdit ? "Editar cidade" : "Nova cidade atendida"} open onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <div>
            <Select label="Tipo *" id={FIELD_ID.kind} value={kind} disabled={isEdit} onChange={(event) => setKind(event.target.value as CityKind)}>
              <option value="MUNICIPIO">Município</option>
              <option value="UF">UF</option>
            </Select>
            {fieldErrors.kind ? (
              <small className="form-error" id={`${FIELD_ID.kind}-error`}>
                {fieldErrors.kind}
              </small>
            ) : null}
          </div>

          <div>
            <Field id={FIELD_ID.code} label="Código IBGE" required value={code} onChange={setCode} error={fieldErrors.code} maxLength={7} disabled={isEdit} autoComplete="off" helper="7 dígitos (município) ou 2 (UF)." />
          </div>

          <div style={fullWidth}>
            <Field id={FIELD_ID.name} label="Nome" required value={name} onChange={setName} error={fieldErrors.name} maxLength={160} autoComplete="off" helper="Nome do município ou da UF." />
          </div>

          <div>
            <Field id={FIELD_ID.uf} label="UF" value={uf} onChange={(value) => setUf(value.toUpperCase())} error={fieldErrors.uf} maxLength={2} autoComplete="off" helper="Sigla com 2 letras." />
          </div>

          <div>
            <Field id={FIELD_ID.version} label="Versão do catálogo" required value={version} onChange={setVersion} error={fieldErrors.version} maxLength={64} disabled={isEdit} autoComplete="off" helper="Ex.: 2025." />
          </div>

          {isEdit ? (
            <div style={fullWidth}>
              <Checkbox label="Cidade atendida" checked={isAttended} onChange={(event) => setIsAttended(event.target.checked)} />
            </div>
          ) : null}
        </div>

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar cidade"}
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
  disabled,
  autoComplete,
  helper,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string;
  readonly required?: boolean;
  readonly maxLength?: number;
  readonly disabled?: boolean;
  readonly autoComplete?: string;
  readonly helper?: string;
}) {
  return (
    <div>
      <Input
        id={id}
        label={required ? `${label} *` : label}
        value={value}
        maxLength={maxLength}
        disabled={disabled}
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

function focusField(field: CityField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}