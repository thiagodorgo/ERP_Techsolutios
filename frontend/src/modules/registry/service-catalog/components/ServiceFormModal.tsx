import type { CSSProperties, FormEvent } from "react";
import { useEffect, useMemo, useState } from "react";

import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { SERVICE_STATUS_OPTIONS, validateServiceItem } from "../service-catalog.adapter";
import { createServiceItem, listCustodyProfilesForSelect, updateServiceItem } from "../service-catalog.service";
import type { ServiceCatalogApiContext, ServiceItem, ServiceItemCreatePayload, ServiceItemField, ServicePricingMode } from "../service-catalog.types";

const FIELD_ID: Record<string, string> = {
  name: "service-field-name",
  category: "service-field-category",
  status: "service-field-status",
  estimatedDurationMinutes: "service-field-duration",
  basePrice: "service-field-base-price",
  description: "service-field-description",
  serviceType: "service-field-type",
  pricingMode: "service-field-pricing-mode",
  isVehicleService: "service-field-vehicle",
};

// Recusas do servidor que apontam um campo, em português.
const SERVER_FIELD_ERRORS: Record<string, { readonly field: ServiceItemField; readonly message: string }> = {
  service_is_vehicle_required: { field: "isVehicleService", message: "Responda se é um serviço de veículo." },
  invalid_base_price: { field: "basePrice", message: "Preço base deve ser igual ou maior que zero." },
  invalid_category: { field: "category", message: "Confira a categoria (até 80 caracteres)." },
  invalid_service_type: { field: "serviceType", message: "Escolha o tipo de serviço." },
  duplicate_name: { field: "name", message: "Já existe um serviço com este nome." },
};

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
  alignItems: "start",
  gap: "var(--space-12)",
};

const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };

export function ServiceFormModal({
  service,
  reactivating = false,
  context,
  onClose,
  onSaved,
}: {
  readonly service: ServiceItem | null;
  /** Veio do "Reativar" recusado: a edição já abre marcada como ativa e diz o que completar. */
  readonly reactivating?: boolean;
  readonly context: ServiceCatalogApiContext;
  readonly onClose: () => void;
  // B2: devolve o cadastro salvo para quem abriu o modal (ex.: seleção rápida na OS).
  // Callers legados (`() => void`) seguem válidos — o argumento extra é ignorado.
  readonly onSaved: (created?: ServiceItem) => void;
}) {
  const isEdit = Boolean(service);
  const { permissions } = usePermissions();
  // Mesma permissão que a rota GET /jurisdiction-profiles exige, sem atalho de papel.
  const canReadProfiles = permissions.includes("jurisdiction:read");
  const [name, setName] = useState(service?.name ?? "");
  const [category, setCategory] = useState(service?.category ?? "");
  // Ω3F-2b — discriminador de tipo (C4): dirige os campos dinâmicos e a exigência de destino no form de OS.
  const [serviceType, setServiceType] = useState(service?.serviceType ?? "");
  const [requiresDestination, setRequiresDestination] = useState(service?.requiresDestination ?? false);
  const [status, setStatus] = useState(service?.status && SERVICE_STATUS_OPTIONS.some((o) => o.value === service.status) ? service.status : "active");
  const [duration, setDuration] = useState(service?.estimatedDurationMinutes != null ? String(service.estimatedDurationMinutes) : "");
  const [basePrice, setBasePrice] = useState(
    service?.basePrice != null ? service.basePrice.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "",
  );
  const [description, setDescription] = useState(service?.description ?? "");
  // "" = sem resposta. Nada vem marcado: quem cadastra escolhe.
  const [pricingMode, setPricingMode] = useState<ServicePricingMode | "">(service?.pricingMode ?? "");
  const [vehicle, setVehicle] = useState<"yes" | "no" | "">(service?.isVehicleService == null ? "" : service.isVehicleService ? "yes" : "no");
  // D-DONO-2312-CHAMADO-SERVICO-RECIBO — "" = "Não abre custódia"; uuid = perfil escolhido.
  const [custodyProfileId, setCustodyProfileId] = useState(service?.custodyProfileId ?? "");
  const [profiles, setProfiles] = useState<readonly { id: string; name: string }[]>([]);
  const [profileLoad, setProfileLoad] = useState<"loading" | "success" | "error">("loading");
  const [profileAttempt, setProfileAttempt] = useState(0);
  const [isActive, setIsActive] = useState(reactivating || (service?.isActive ?? true));
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ServiceItemField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!canReadProfiles) return;
    let cancelled = false;
    setProfileLoad("loading");
    void listCustodyProfilesForSelect(context).then((options) => {
      if (!cancelled) {
        setProfiles(options);
        setProfileLoad("success");
      }
    }).catch(() => {
      if (!cancelled) setProfileLoad("error");
    });
    return () => { cancelled = true; };
  }, [context, canReadProfiles, profileAttempt]);

  // Perfis ATIVOS da organização + (se existir) a seleção atual fora dessa lista (ex.: perfil desativado depois).
  const profileOptions = useMemo(() => {
    const options = profiles.map((profile) => ({ value: profile.id, label: profile.name }));
    if (service?.custodyProfileId && service.custodyProfileName && !options.some((o) => o.value === service.custodyProfileId)) {
      options.unshift({ value: service.custodyProfileId, label: service.custodyProfileName });
    }
    return options;
  }, [profiles, service]);

  const missing = service
    ? [
        service.category ? null : "categoria",
        service.serviceType ? null : "tipo de serviço",
        service.pricingMode ? null : "forma de preço",
        service.pricingMode === "fixed" && !(service.basePrice != null && service.basePrice > 0) ? "preço base" : null,
        service.isVehicleService == null ? "se é de veículo" : null,
      ].filter(Boolean)
    : [];

  function buildPayload(): ServiceItemCreatePayload {
    const trimmedDuration = duration.trim();
    // pt-BR money: remove separador de milhar (ponto antes de 3 dígitos) e usa vírgula como decimal.
    const trimmedPrice = basePrice.trim().replace(/\.(?=\d{3}\b)/g, "").replace(",", ".");
    return {
      name: name.trim(),
      category: category.trim() || undefined,
      serviceType: serviceType.trim() || undefined,
      requiresDestination,
      ...(canReadProfiles && (!isEdit || custodyProfileId !== (service?.custodyProfileId ?? ""))
        ? { custodyProfileId: custodyProfileId || null }
        : {}),
      status: status.trim() || undefined,
      estimatedDurationMinutes: trimmedDuration ? Number(trimmedDuration) : undefined,
      basePrice: pricingMode === "on_estimate" ? null : trimmedPrice ? Number(trimmedPrice) : undefined,
      pricingMode: pricingMode || undefined,
      isVehicleService: vehicle ? vehicle === "yes" : undefined,
      description: description.trim() || undefined,
    };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);

    const payload = buildPayload();
    const errors = validateServiceItem(payload);
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<ServiceItemField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && service) {
        const updated = await updateServiceItem(context, service.id, { ...payload, isActive });
        onSaved(updated ?? undefined);
      } else {
        const created = await createServiceItem(context, payload);
        onSaved(created ?? undefined);
      }
    } catch (error) {
      const reason = error instanceof ApiError ? error.reason : undefined;
      const refused = reason ? SERVER_FIELD_ERRORS[reason] : undefined;
      if (refused) {
        setFieldErrors({ [refused.field]: refused.message });
        setServerError(refused.message);
      } else if (reason === "service_incomplete") {
        setServerError("Cadastro incompleto: confira categoria, tipo de serviço, forma de preço e valor.");
      } else {
        setServerError(error instanceof Error ? error.message : "Não foi possível salvar o serviço.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={isEdit ? "Editar serviço" : "Novo serviço"} size="lg" open onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        {reactivating ? (
          <div role="alert">
            <Alert title="Cadastro antigo incompleto" tone="warning">
              Para reativar, complete: {missing.length ? missing.join(", ") : "forma de preço e preço base"}. Depois salve.
            </Alert>
          </div>
        ) : missing.length ? (
          <Alert title="Cadastro antigo incompleto" tone="warning">
            Falta completar: {missing.join(", ")}.
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <Field id={FIELD_ID.name} label="Nome" required value={name} onChange={setName} error={fieldErrors.name} maxLength={120} autoComplete="off" />
          <Field id={FIELD_ID.category} label="Categoria" required value={category} onChange={setCategory} error={fieldErrors.category} maxLength={80} />
          {/* Ω3F-2b — tipo de serviço (dirige campos dinâmicos + exigência de destino no form de OS) */}
          <div>
            <Select id="service-field-type" label="Tipo de serviço *" value={serviceType} aria-required aria-invalid={fieldErrors.serviceType ? true : undefined} onChange={(event) => setServiceType(event.target.value)}>
              <option value="">Escolha o tipo…</option>
              <option value="reboque">Reboque</option>
              <option value="socorro">Socorro mecânico</option>
              <option value="residencial">Reparo residencial</option>
              <option value="outro">Outro</option>
              {serviceType && !["reboque", "socorro", "residencial", "outro"].includes(serviceType) ? <option value={serviceType}>{serviceType}</option> : null}
            </Select>
            {fieldErrors.serviceType ? <small className="form-error">{fieldErrors.serviceType}</small> : null}
          </div>
          <ChoiceField
            id={FIELD_ID.pricingMode}
            legend="Forma de preço *"
            name="pricingMode"
            value={pricingMode}
            options={[{ value: "fixed", label: "Preço fixo" }, { value: "on_estimate", label: "Sob orçamento" }]}
            onChange={(value) => setPricingMode(value as ServicePricingMode)}
            error={fieldErrors.pricingMode}
          />
          <Field
            id={FIELD_ID.basePrice}
            label="Preço base"
            required={pricingMode === "fixed"}
            disabled={pricingMode !== "fixed"}
            value={pricingMode === "on_estimate" ? "" : basePrice}
            onChange={setBasePrice}
            error={fieldErrors.basePrice}
            maxLength={12}
            inputMode="decimal"
            helper={pricingMode === "on_estimate" ? "Sob orçamento não tem preço base." : pricingMode === "fixed" ? "Em reais (R$). Ex.: 150,00" : "Escolha a forma de preço."}
          />
          <ChoiceField
            id={FIELD_ID.isVehicleService}
            legend="É de veículo? *"
            name="isVehicleService"
            value={vehicle}
            options={[{ value: "yes", label: "Sim" }, { value: "no", label: "Não" }]}
            onChange={(value) => setVehicle(value as "yes" | "no")}
            error={fieldErrors.isVehicleService}
          />
          <div>
            <Select id={FIELD_ID.status} label="Status" value={status} onChange={(event) => setStatus(event.target.value)}>
              {SERVICE_STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <Field
            id={FIELD_ID.estimatedDurationMinutes}
            label="Duração estimada (min)"
            value={duration}
            onChange={setDuration}
            error={fieldErrors.estimatedDurationMinutes}
            maxLength={6}
            inputMode="numeric"
          />
          {canReadProfiles ? (
            <div>
              {profileLoad === "error" ? (
                <div role="alert">
                  <Alert title="Não foi possível carregar os perfis de custódia" tone="danger">
                    <Button type="button" variant="ghost" onClick={() => setProfileAttempt((attempt) => attempt + 1)}>
                      Tentar novamente
                    </Button>
                  </Alert>
                </div>
              ) : profileLoad === "loading" ? (
                <p>Carregando perfis de custódia…</p>
              ) : (
                <>
                  <Select
                    id="service-field-custody"
                    label="Abre custódia com o perfil"
                    value={custodyProfileId}
                    onChange={(event) => setCustodyProfileId(event.target.value)}
                  >
                    <option value="">Não abre custódia</option>
                    {profileOptions.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </Select>
                  <small>Só um serviço ativo por organização pode abrir custódia no portal do órgão.</small>
                </>
              )}
            </div>
          ) : null}
          <div style={{ ...fullWidth, display: "flex", alignItems: "center", gap: "var(--space-24)", flexWrap: "wrap" }}>
            <Checkbox label="Exige endereço de destino" checked={requiresDestination} onChange={(event) => setRequiresDestination(event.target.checked)} />
            {isEdit ? <Checkbox label="Serviço ativo" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} /> : null}
          </div>
          <label className="ui-field" style={fullWidth}>
            <span>Descrição</span>
            <textarea
              id={FIELD_ID.description}
              className="ui-input"
              style={{ minHeight: 56, padding: "var(--space-10)", resize: "vertical" }}
              rows={2}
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

        <footer style={footerStyle} className="exit-process-footer">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving || (canReadProfiles && profileLoad !== "success" && (!isEdit || custodyProfileId !== (service?.custodyProfileId ?? "")))}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar serviço"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

function ChoiceField({
  id,
  legend,
  name,
  value,
  options,
  onChange,
  error,
}: {
  readonly id: string;
  readonly legend: string;
  readonly name: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onChange: (value: string) => void;
  readonly error?: string;
}) {
  return (
    <fieldset id={id} tabIndex={-1} aria-describedby={error ? `${id}-error` : undefined} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <legend style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700, padding: 0, marginBottom: "var(--space-6)" }}>{legend}</legend>
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-16)", minHeight: 38 }}>
        {options.map((option) => (
          <label key={option.value} className="ui-checkbox">
            <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />
            {option.label}
          </label>
        ))}
      </div>
      {error ? (
        <small className="form-error" id={`${id}-error`}>
          {error}
        </small>
      ) : null}
    </fieldset>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  error,
  required,
  disabled,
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
  readonly disabled?: boolean;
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

function focusField(field: ServiceItemField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}
