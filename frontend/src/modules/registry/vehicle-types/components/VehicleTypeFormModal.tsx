import type { CSSProperties, FormEvent } from "react";
import { useState } from "react";

import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { RefusedFormDraft } from "../../RefusedFormDraft";
import { getVehicleCategoryLabel, getVehicleTypeStatusLabel, VEHICLE_CATEGORY_OPTIONS, validateVehicleType } from "../vehicle-types.adapter";
import { createVehicleType, updateVehicleType } from "../vehicle-types.service";
import type { VehicleTypeCreatePayload, VehicleTypeField, VehicleTypeItem, VehicleTypesApiContext } from "../vehicle-types.types";

const FIELD_ID: Record<string, string> = {
  name: "vehicle-type-field-name",
  category: "vehicle-type-field-category",
  description: "vehicle-type-field-description",
};

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
  gap: "var(--space-12)",
};

const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };

export function VehicleTypeFormModal({
  vehicleType,
  accessRefused = false,
  context,
  onClose,
  onSaved,
}: {
  readonly vehicleType: VehicleTypeItem | null;
  readonly accessRefused?: boolean;
  readonly context: VehicleTypesApiContext;
  readonly onClose: () => void;
  readonly onSaved: (saved?: VehicleTypeItem) => void;
}) {
  const isEdit = Boolean(vehicleType);
  const [name, setName] = useState(vehicleType?.name ?? "");
  const [category, setCategory] = useState<string>(vehicleType?.category ?? "");
  const [description, setDescription] = useState(vehicleType?.description ?? "");
  const [isActive, setIsActive] = useState(vehicleType?.isActive ?? true);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<VehicleTypeField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function buildPayload(): VehicleTypeCreatePayload {
    return {
      name: name.trim(),
      category: category.toUpperCase() as VehicleTypeCreatePayload["category"],
      description: description.trim() || undefined,
    };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (accessRefused || saving) return;
    setServerError(null);

    const payload = buildPayload();
    const errors = validateVehicleType(payload);
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<VehicleTypeField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && vehicleType) {
        const patch = {
          ...(name !== vehicleType.name ? { name: payload.name } : {}),
          ...(category !== vehicleType.category ? { category: payload.category } : {}),
          ...(description !== (vehicleType.description ?? "") ? { description: description.trim() } : {}),
          ...(isActive !== vehicleType.isActive ? { isActive } : {}),
        };
        if (Object.values(patch).every((value) => value === undefined)) {
          onClose();
          return;
        }
        const updated = await updateVehicleType(context, vehicleType.id, patch);
        onSaved(updated ?? undefined);
      } else {
        const created = await createVehicleType(context, payload);
        onSaved(created ?? undefined);
      }
    } catch (error) {
      // 409 = nome duplicado (chave natural por organização) — mensagem específica PT-BR.
      if (error instanceof ApiError && error.status === 409) {
        setServerError("Já existe um tipo de veículo com este nome nesta organização.");
      } else {
        setServerError(error instanceof Error ? error.message : "Não foi possível salvar o tipo de veículo.");
      }
    } finally {
      setSaving(false);
    }
  }

  if (accessRefused) {
    return <RefusedFormDraft onClose={onClose} fields={[
      { id: FIELD_ID.name, label: "Nome", value: name, changed: name !== (vehicleType?.name ?? "") },
      { id: FIELD_ID.category, label: "Categoria", value: VEHICLE_CATEGORY_OPTIONS.find((option) => option.value === category)?.label ?? "", changed: category !== (vehicleType?.category ?? "") },
      { id: FIELD_ID.description, label: "Descrição", value: description, changed: description !== (vehicleType?.description ?? "") },
      { id: "vehicle-type-field-status", label: "Situação", value: getVehicleTypeStatusLabel(isActive), changed: isActive !== (vehicleType?.isActive ?? true) },
    ]} />;
  }

  return (
    <Modal title={isEdit ? "Editar tipo de veículo" : "Novo tipo de veículo"} open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <div>
            <Field
              id={FIELD_ID.name}
              label="Nome"
              required
              value={name}
              onChange={setName}
              error={fieldErrors.name}
              maxLength={80}
              autoComplete="off"
              helper="Nome único do tipo de veículo na organização."
            />
          </div>

          <div>
            <Select
              id={FIELD_ID.category}
              label="Categoria *"
              required
              value={category}
              aria-required
              aria-invalid={fieldErrors.category ? true : undefined}
              aria-describedby={fieldErrors.category ? `${FIELD_ID.category}-error` : undefined}
              onChange={(event) => setCategory(event.target.value)}
            >
              <option value="" disabled>
                Selecione uma categoria
              </option>
              {VEHICLE_CATEGORY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            {fieldErrors.category ? (
              <small className="form-error" id={`${FIELD_ID.category}-error`}>
                {fieldErrors.category}
              </small>
            ) : null}
          </div>

          {isEdit ? (
            <div>
              <Checkbox label="Tipo de veículo ativo" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
            </div>
          ) : null}

          <label className="ui-field" style={fullWidth}>
            <span>Descrição</span>
            <textarea
              id={FIELD_ID.description}
              className="ui-input"
              style={{ minHeight: 92, padding: "var(--space-10)", resize: "vertical" }}
              rows={3}
              value={description}
              maxLength={500}
              onChange={(event) => setDescription(event.target.value)}
              aria-invalid={fieldErrors.description ? true : undefined}
              aria-describedby={fieldErrors.description ? `${FIELD_ID.description}-error` : undefined}
            />
            {fieldErrors.description ? (
              <small className="form-error" id={`${FIELD_ID.description}-error`}>
                {fieldErrors.description}
              </small>
            ) : null}
          </label>


        </div>

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar tipo"}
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
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string;
  readonly required?: boolean;
  readonly maxLength?: number;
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

function focusField(field: VehicleTypeField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}