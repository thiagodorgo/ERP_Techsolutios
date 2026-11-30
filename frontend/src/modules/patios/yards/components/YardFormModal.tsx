import type { CSSProperties, FormEvent } from "react";
import { useState } from "react";

import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { validateYard } from "../yards.adapter";
import { createYard, updateYard } from "../yards.service";
import type { YardCreatePayload, YardField, YardItem, YardsApiContext } from "../yards.types";

const DEFAULT_TIMEZONE = "America/Sao_Paulo";

const FIELD_ID: Record<string, string> = {
  name: "yard-field-name",
  address: "yard-field-address",
  timezone: "yard-field-timezone",
  capacityHint: "yard-field-capacity",
  document: "yard-field-document",
  legalName: "yard-field-legal-name",
  tradeName: "yard-field-trade-name",
  cityIbgeCode: "yard-field-ibge",
  street: "yard-field-street",
  addressNumber: "yard-field-number",
  addressComplement: "yard-field-complement",
  addressNeighborhood: "yard-field-neighborhood",
  addressCity: "yard-field-city",
  addressState: "yard-field-state",
  zipCode: "yard-field-zip",
  phone: "yard-field-phone",
  email: "yard-field-email",
  managerName: "yard-field-manager",
  managerDocument: "yard-field-manager-doc",
  bankCode: "yard-field-bank-code",
  bankAgency: "yard-field-bank-agency",
  bankAgencyDigit: "yard-field-bank-agency-digit",
  bankAccount: "yard-field-bank-account",
  bankAccountDigit: "yard-field-bank-account-digit",
  bankAccountType: "yard-field-bank-account-type",
  latitude: "yard-field-latitude",
  longitude: "yard-field-longitude",
};

const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-12)" };
const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const sectionStyle: CSSProperties = { gridColumn: "1 / -1", marginTop: "var(--space-8)", fontSize: "var(--text-sm)", fontWeight: 700, color: "#334155" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };

function textOrEmpty(value: string | null | undefined): string {
  return value ?? "";
}

export function YardFormModal({
  yard,
  context,
  onClose,
  onSaved,
}: {
  readonly yard: YardItem | null;
  readonly context: YardsApiContext;
  readonly onClose: () => void;
  readonly onSaved: (saved?: YardItem) => void;
}) {
  const isEdit = Boolean(yard);
  const [name, setName] = useState(yard?.name ?? "");
  const [address, setAddress] = useState(yard?.address ?? "");
  const [timezone, setTimezone] = useState(yard?.timezone ?? DEFAULT_TIMEZONE);
  const [capacityHint, setCapacityHint] = useState(yard?.capacityHint != null ? String(yard.capacityHint) : "");
  const [active, setActive] = useState(yard?.active ?? true);
  const [document, setDocument] = useState(textOrEmpty(yard?.document));
  const [legalName, setLegalName] = useState(textOrEmpty(yard?.legalName));
  const [tradeName, setTradeName] = useState(textOrEmpty(yard?.tradeName));
  const [cityIbgeCode, setCityIbgeCode] = useState(textOrEmpty(yard?.cityIbgeCode));
  const [street, setStreet] = useState(textOrEmpty(yard?.street));
  const [addressNumber, setAddressNumber] = useState(textOrEmpty(yard?.addressNumber));
  const [addressComplement, setAddressComplement] = useState(textOrEmpty(yard?.addressComplement));
  const [addressNeighborhood, setAddressNeighborhood] = useState(textOrEmpty(yard?.addressNeighborhood));
  const [addressCity, setAddressCity] = useState(textOrEmpty(yard?.addressCity));
  const [addressState, setAddressState] = useState(textOrEmpty(yard?.addressState));
  const [zipCode, setZipCode] = useState(textOrEmpty(yard?.zipCode));
  const [phone, setPhone] = useState(textOrEmpty(yard?.phone));
  const [email, setEmail] = useState(textOrEmpty(yard?.email));
  const [managerName, setManagerName] = useState(textOrEmpty(yard?.managerName));
  const [managerDocument, setManagerDocument] = useState(textOrEmpty(yard?.managerDocument));
  const [bankCode, setBankCode] = useState(textOrEmpty(yard?.bankCode));
  const [bankAgency, setBankAgency] = useState(textOrEmpty(yard?.bankAgency));
  const [bankAgencyDigit, setBankAgencyDigit] = useState(textOrEmpty(yard?.bankAgencyDigit));
  const [bankAccount, setBankAccount] = useState(textOrEmpty(yard?.bankAccount));
  const [bankAccountDigit, setBankAccountDigit] = useState(textOrEmpty(yard?.bankAccountDigit));
  const [bankAccountType, setBankAccountType] = useState(textOrEmpty(yard?.bankAccountType));
  const [latitude, setLatitude] = useState(yard?.latitude != null ? String(yard.latitude) : "");
  const [longitude, setLongitude] = useState(yard?.longitude != null ? String(yard.longitude) : "");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<YardField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function optional(value: string): string | undefined {
    return value.trim() ? value.trim() : undefined;
  }

  function optionalNumber(value: string): number | undefined {
    return value.trim() ? Number(value.trim()) : undefined;
  }

  function buildPayload(): YardCreatePayload {
    return {
      name: name.trim(),
      address: address.trim(),
      timezone: timezone.trim() || DEFAULT_TIMEZONE,
      capacityHint: capacityHint.trim() ? Number(capacityHint.trim()) : undefined,
      document: optional(document),
      legalName: optional(legalName),
      tradeName: optional(tradeName),
      cityIbgeCode: optional(cityIbgeCode),
      street: optional(street),
      addressNumber: optional(addressNumber),
      addressComplement: optional(addressComplement),
      addressNeighborhood: optional(addressNeighborhood),
      addressCity: optional(addressCity),
      addressState: optional(addressState),
      zipCode: optional(zipCode),
      phone: optional(phone),
      email: optional(email),
      managerName: optional(managerName),
      managerDocument: optional(managerDocument),
      bankCode: optional(bankCode),
      bankAgency: optional(bankAgency),
      bankAgencyDigit: optional(bankAgencyDigit),
      bankAccount: optional(bankAccount),
      bankAccountDigit: optional(bankAccountDigit),
      bankAccountType: optional(bankAccountType),
      latitude: optionalNumber(latitude),
      longitude: optionalNumber(longitude),
    };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);

    const payload = buildPayload();
    const errors = validateYard(payload);
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<YardField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && yard) {
        const updated = await updateYard(context, yard.id, {
          name: payload.name,
          address: payload.address,
          timezone: payload.timezone,
          capacityHint: capacityHint.trim() ? Number(capacityHint.trim()) : null,
          active,
          document: payload.document ?? null,
          legalName: payload.legalName ?? null,
          tradeName: payload.tradeName ?? null,
          cityIbgeCode: payload.cityIbgeCode ?? null,
          street: payload.street ?? null,
          addressNumber: payload.addressNumber ?? null,
          addressComplement: payload.addressComplement ?? null,
          addressNeighborhood: payload.addressNeighborhood ?? null,
          addressCity: payload.addressCity ?? null,
          addressState: payload.addressState ?? null,
          zipCode: payload.zipCode ?? null,
          phone: payload.phone ?? null,
          email: payload.email ?? null,
          managerName: payload.managerName ?? null,
          managerDocument: payload.managerDocument ?? null,
          bankCode: payload.bankCode ?? null,
          bankAgency: payload.bankAgency ?? null,
          bankAgencyDigit: payload.bankAgencyDigit ?? null,
          bankAccount: payload.bankAccount ?? null,
          bankAccountDigit: payload.bankAccountDigit ?? null,
          bankAccountType: payload.bankAccountType ?? null,
          latitude: payload.latitude ?? null,
          longitude: payload.longitude ?? null,
        });
        onSaved(updated ?? undefined);
      } else {
        const created = await createYard(context, payload);
        onSaved(created ?? undefined);
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setServerError("Já existe um pátio com estes dados nesta organização.");
      } else {
        setServerError(error instanceof Error ? error.message : "Não foi possível salvar o pátio.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={isEdit ? "Editar pátio" : "Novo pátio"} open onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <div style={fullWidth}>
            <Field id={FIELD_ID.name} label="Nome" required value={name} onChange={setName} error={fieldErrors.name} maxLength={160} autoComplete="off" helper="Ex.: Pátio Central" />
          </div>
          <div style={fullWidth}>
            <Field id={FIELD_ID.address} label="Endereço" required value={address} onChange={setAddress} error={fieldErrors.address} maxLength={240} autoComplete="off" helper="Ex.: Av. das Indústrias, 1000" />
          </div>
          <Field id={FIELD_ID.timezone} label="Fuso horário" value={timezone} onChange={setTimezone} error={fieldErrors.timezone} maxLength={64} autoComplete="off" helper="Base do cálculo de diárias. Ex.: America/Sao_Paulo" />
          <Field id={FIELD_ID.capacityHint} label="Capacidade prevista" value={capacityHint} onChange={setCapacityHint} error={fieldErrors.capacityHint} maxLength={7} inputMode="numeric" helper="Referência (a capacidade real é a soma das vagas)." />

          <div style={sectionStyle}>Dados fiscais</div>
          <Field id={FIELD_ID.document} label="CPF/CNPJ" value={document} onChange={setDocument} error={fieldErrors.document} maxLength={18} autoComplete="off" helper="Somente números; CPF (11) ou CNPJ (14)." />
          <Field id={FIELD_ID.cityIbgeCode} label="Código IBGE do município" value={cityIbgeCode} onChange={setCityIbgeCode} error={fieldErrors.cityIbgeCode} maxLength={7} inputMode="numeric" autoComplete="off" />
          <Field id={FIELD_ID.legalName} label="Razão social" value={legalName} onChange={setLegalName} error={fieldErrors.legalName} maxLength={240} autoComplete="off" />
          <Field id={FIELD_ID.tradeName} label="Nome fantasia" value={tradeName} onChange={setTradeName} error={fieldErrors.tradeName} maxLength={160} autoComplete="off" />

          <div style={sectionStyle}>Endereço em partes</div>
          <Field id={FIELD_ID.street} label="Logradouro" value={street} onChange={setStreet} error={fieldErrors.street} maxLength={240} autoComplete="off" />
          <Field id={FIELD_ID.addressNumber} label="Número" value={addressNumber} onChange={setAddressNumber} error={fieldErrors.addressNumber} maxLength={20} autoComplete="off" />
          <Field id={FIELD_ID.addressComplement} label="Complemento" value={addressComplement} onChange={setAddressComplement} error={fieldErrors.addressComplement} maxLength={240} autoComplete="off" />
          <Field id={FIELD_ID.addressNeighborhood} label="Bairro" value={addressNeighborhood} onChange={setAddressNeighborhood} error={fieldErrors.addressNeighborhood} maxLength={240} autoComplete="off" />
          <Field id={FIELD_ID.addressCity} label="Cidade" value={addressCity} onChange={setAddressCity} error={fieldErrors.addressCity} maxLength={240} autoComplete="off" />
          <Field id={FIELD_ID.addressState} label="UF" value={addressState} onChange={setAddressState} error={fieldErrors.addressState} maxLength={2} autoComplete="off" helper="Ex.: SP" />
          <Field id={FIELD_ID.zipCode} label="CEP" value={zipCode} onChange={setZipCode} error={fieldErrors.zipCode} maxLength={9} inputMode="numeric" autoComplete="off" helper="Somente números (8 dígitos)." />

          <div style={sectionStyle}>Contato e responsável</div>
          <Field id={FIELD_ID.phone} label="Telefone" value={phone} onChange={setPhone} error={fieldErrors.phone} maxLength={16} inputMode="tel" autoComplete="off" helper="Com DDD; somente números." />
          <Field id={FIELD_ID.email} label="E-mail" value={email} onChange={setEmail} error={fieldErrors.email} maxLength={254} autoComplete="off" />
          <Field id={FIELD_ID.managerName} label="Responsável" value={managerName} onChange={setManagerName} error={fieldErrors.managerName} maxLength={160} autoComplete="off" />
          <Field id={FIELD_ID.managerDocument} label="CPF do responsável" value={managerDocument} onChange={setManagerDocument} error={fieldErrors.managerDocument} maxLength={14} inputMode="numeric" autoComplete="off" />

          <div style={sectionStyle}>Dados bancários</div>
          <Field id={FIELD_ID.bankCode} label="Banco (código)" value={bankCode} onChange={setBankCode} error={fieldErrors.bankCode} maxLength={20} autoComplete="off" />
          <Field id={FIELD_ID.bankAgency} label="Agência" value={bankAgency} onChange={setBankAgency} error={fieldErrors.bankAgency} maxLength={20} autoComplete="off" />
          <Field id={FIELD_ID.bankAgencyDigit} label="Dígito da agência" value={bankAgencyDigit} onChange={setBankAgencyDigit} error={fieldErrors.bankAgencyDigit} maxLength={10} autoComplete="off" />
          <Field id={FIELD_ID.bankAccount} label="Conta" value={bankAccount} onChange={setBankAccount} error={fieldErrors.bankAccount} maxLength={30} autoComplete="off" />
          <Field id={FIELD_ID.bankAccountDigit} label="Dígito da conta" value={bankAccountDigit} onChange={setBankAccountDigit} error={fieldErrors.bankAccountDigit} maxLength={10} autoComplete="off" />
          <div>
            <Select
              id={FIELD_ID.bankAccountType}
              label="Tipo de conta"
              value={bankAccountType}
              onChange={(event) => setBankAccountType(event.target.value)}
            >
              <option value="">Selecione…</option>
              <option value="CONTA_CORRENTE">Conta corrente</option>
              <option value="CONTA_POUPANCA">Conta poupança</option>
            </Select>
            {fieldErrors.bankAccountType ? (
              <small className="form-error" id={`${FIELD_ID.bankAccountType}-error`}>
                {fieldErrors.bankAccountType}
              </small>
            ) : null}
          </div>

          <div style={sectionStyle}>Coordenadas</div>
          <Field id={FIELD_ID.latitude} label="Latitude" value={latitude} onChange={setLatitude} error={fieldErrors.latitude} maxLength={12} inputMode="decimal" autoComplete="off" helper="Entre -90 e 90." />
          <Field id={FIELD_ID.longitude} label="Longitude" value={longitude} onChange={setLongitude} error={fieldErrors.longitude} maxLength={13} inputMode="decimal" autoComplete="off" helper="Entre -180 e 180." />

          {isEdit ? (
            <div style={fullWidth}>
              <Checkbox label="Pátio ativo" checked={active} onChange={(event) => setActive(event.target.checked)} />
            </div>
          ) : null}
        </div>

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar pátio"}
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

function focusField(field: YardField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}
