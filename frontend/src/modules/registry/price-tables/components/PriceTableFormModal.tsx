import type { FormEvent } from "react";
import { useState } from "react";

import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { resolveVehicleCategoryForUpdate, validatePriceTable } from "../price-tables.adapter";
import { createPriceTable, updatePriceTable } from "../price-tables.service";
import type { PriceTableCreatePayload, PriceTableField, PriceTableItem, PriceTableScope, PriceTablesApiContext } from "../price-tables.types";

// Categoria de veículo: Select CURADO (conveniência PT-BR, espelho do enum fixo MOTORCYCLE|CAR|TRUCK do
// cadastro de tipos de veículo — B-LEG-M12-06 / D-MIG-TIPOS-VEICULO-A-E-B). "Todas" ("") = NULL curinga.
// A autoridade é o backend (price-table.validators.ts): valor novo fora do enum → 400 invalid_vehicle_category.
const VEHICLE_CATEGORY_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  { value: "MOTORCYCLE", label: "Motocicleta" },
  { value: "CAR", label: "Automóvel" },
  { value: "TRUCK", label: "Caminhão / Pesado" },
];

const FIELD_ID: Record<string, string> = {
  name: "price-table-field-name",
  currency: "price-table-field-currency",
  version: "price-table-field-version",
  validFrom: "price-table-field-valid-from",
  validTo: "price-table-field-valid-to",
  description: "price-table-field-description",
  scope: "price-table-field-scope",
};

// Recorta uma data ISO ("2026-07-01T00:00:00.000Z") para o formato de <input type="date"> ("2026-07-01").
function toDateInput(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
}

export function PriceTableFormModal({
  priceTable,
  context,
  onClose,
  onSaved,
}: {
  readonly priceTable: PriceTableItem | null;
  readonly context: PriceTablesApiContext;
  readonly onClose: () => void;
  readonly onSaved: (saved?: PriceTableItem) => void;
}) {
  const isEdit = Boolean(priceTable);
  const [name, setName] = useState(priceTable?.name ?? "");
  const [currency, setCurrency] = useState(priceTable?.currency ?? "BRL");
  const [version, setVersion] = useState(priceTable?.version != null ? String(priceTable.version) : "1");
  const [validFrom, setValidFrom] = useState(toDateInput(priceTable?.validFrom));
  const [validTo, setValidTo] = useState(toDateInput(priceTable?.validTo));
  const [description, setDescription] = useState(priceTable?.description ?? "");
  const [isActive, setIsActive] = useState(priceTable?.isActive ?? true);
  const [scope, setScope] = useState<string>(priceTable?.scope ?? "");
  const [vehicleCategory, setVehicleCategory] = useState<string>(priceTable?.vehicleCategory ?? "");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<PriceTableField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function buildPayload(): PriceTableCreatePayload {
    return {
      name: name.trim(),
      currency: currency.trim() ? currency.trim().toUpperCase() : undefined,
      version: version.trim() ? Number(version.trim()) : undefined,
      validFrom: validFrom.trim() || undefined,
      validTo: validTo.trim() || undefined,
      description: description.trim() || undefined,
      // Escopo/categoria omitidos ("") = NULL curinga no backend (vale para os dois / todas as categorias).
      scope: scope ? (scope as PriceTableScope) : undefined,
      vehicleCategory: isEdit
        ? resolveVehicleCategoryForUpdate(priceTable?.vehicleCategory, vehicleCategory)
        : (vehicleCategory.trim() ? vehicleCategory.trim().toUpperCase() : undefined),
    };
  }

  // Mostra a categoria atual na edição mesmo que seja um app-code legado fora do conjunto curado; se não
  // for tocada, buildPayload a omite do PATCH (resolveVehicleCategoryForUpdate) para preservar o valor.
  const categoryOptions =
    vehicleCategory && !VEHICLE_CATEGORY_OPTIONS.some((option) => option.value === vehicleCategory)
      ? [{ value: vehicleCategory, label: vehicleCategory }, ...VEHICLE_CATEGORY_OPTIONS]
      : VEHICLE_CATEGORY_OPTIONS;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);

    const payload = buildPayload();
    // Só na criação: tabela antiga sem escopo continua valendo para os dois até ser alterada.
    const errors: { field: PriceTableField; message: string }[] = [
      ...validatePriceTable(payload),
      ...(!isEdit && !scope ? [{ field: "scope" as const, message: "Escolha o escopo: convênio público ou contrato privado." }] : []),
    ];
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<PriceTableField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && priceTable) {
        const updated = await updatePriceTable(context, priceTable.id, { ...payload, isActive });
        onSaved(updated ?? undefined);
      } else {
        const created = await createPriceTable(context, payload);
        onSaved(created ?? undefined);
      }
    } catch (error) {
      setServerError(error instanceof Error ? error.message : "Não foi possível salvar a tabela de valores.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={isEdit ? "Editar tabela de valores" : "Nova tabela de valores"} open onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        {!isEdit ? (
          <p style={{ margin: "0 0 var(--space-12)", fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>
            A tabela é criada como <strong>Rascunho</strong>. Publique-a depois pela lista, quando estiver pronta.
          </p>
        ) : null}

        <div className="pat-form-pair">
          <div className="pat-form-span">
            <Field id={FIELD_ID.name} label="Nome" required value={name} onChange={setName} error={fieldErrors.name} maxLength={160} autoComplete="off" />
          </div>
          <Field
            id={FIELD_ID.currency}
            label="Moeda"
            value={currency}
            onChange={setCurrency}
            error={fieldErrors.currency}
            maxLength={3}
            helper="Código de 3 letras. Ex.: BRL"
          />
          <Field
            id={FIELD_ID.version}
            label="Versão"
            value={version}
            onChange={setVersion}
            error={fieldErrors.version}
            maxLength={6}
            inputMode="numeric"
            helper="Número inteiro. Ex.: 1"
          />
          <Field id={FIELD_ID.validFrom} label="Início da vigência" type="date" value={validFrom} onChange={setValidFrom} error={fieldErrors.validFrom} />
          <Field id={FIELD_ID.validTo} label="Fim da vigência" type="date" value={validTo} onChange={setValidTo} error={fieldErrors.validTo} />
          <div>
            <Select
              id={FIELD_ID.scope}
              label={isEdit ? "Escopo" : "Escopo *"}
              value={scope}
              onChange={(event) => setScope(event.target.value)}
              required={!isEdit}
              aria-invalid={fieldErrors.scope ? true : undefined}
              aria-describedby={fieldErrors.scope ? `${FIELD_ID.scope}-error` : undefined}
            >
              <option value="">{isEdit ? "Todos (público e privado)" : "Escolha o escopo"}</option>
              <option value="PUBLIC_AGREEMENT">Convênio público</option>
              <option value="PRIVATE_CONTRACT">Contrato privado</option>
            </Select>
            {fieldErrors.scope ? (
              <small className="form-error" id={`${FIELD_ID.scope}-error`}>
                {fieldErrors.scope}
              </small>
            ) : null}
          </div>
          <Select id="price-table-field-category" label="Categoria de veículo" value={vehicleCategory} onChange={(event) => setVehicleCategory(event.target.value)}>
            <option value="">Todas as categorias</option>
            {categoryOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          {isEdit ? (
            <div className="pat-form-span">
              <Checkbox label="Tabela ativa" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
            </div>
          ) : null}
          <label className="ui-field pat-form-span">
            <span>Descrição</span>
            <textarea
              id={FIELD_ID.description}
              className="ui-input"
              style={{ minHeight: 92, padding: "var(--space-10)", resize: "vertical" }}
              rows={3}
              value={description}
              maxLength={2000}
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

        <footer className="pat-form-footer">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar tabela"}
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
  readonly inputMode?: "numeric" | "decimal" | "tel";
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

function focusField(field: PriceTableField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}
