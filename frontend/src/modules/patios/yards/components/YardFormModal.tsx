import type { CSSProperties, FormEvent } from "react";
import { useRef, useState } from "react";

import { CepField, useCepFill } from "../../../../components/patterns/CepField";
import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { TERM_TEMPLATE_OPTIONS } from "../../../registry/branches/branches.adapter";
import type { TermTemplate } from "../../../registry/branches/branches.types";
import {
  accountChangeNotice,
  buildYardUpdatePatch,
  describeYardSaveError,
  sharedAccountQuestion,
  validateYard,
  validateYardRegistration,
  yardRefusalField,
} from "../yards.adapter";
import { createYard, updateYard } from "../yards.service";
import type { YardCreatePayload, YardField, YardFormDraft, YardGroup, YardItem, YardsApiContext } from "../yards.types";
import { useYardLinkOptions, type YardBranchOptionsStatus, type YardLinkOption } from "../useYardLinkOptions";
import { TIMEZONE_OPTIONS } from "./aparencias/patiosAparencias.shared";

const DEFAULT_TIMEZONE = "America/Sao_Paulo";

// B-CADASTROS-COMPLETOS (F4) — âncora M-08: todo pátio nasce num grupo ativo. Mutação troca `true` por `false`.
const grupoObrigatorio = true;

const FIELD_ID: Record<string, string> = {
  branchId: "yard-field-branch",
  termTemplate: "yard-field-term-template",
  yardGroupId: "yard-field-group",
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
  policeStationId: "yard-field-police-station",
  financialAccountId: "yard-field-financial-account",
};

const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "var(--space-12)" };
const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const sectionStyle: CSSProperties = { gridColumn: "1 / -1", marginTop: "var(--space-8)", fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--tela-texto)" };
const helperStyle: CSSProperties = { display: "block", marginTop: 4, color: "var(--text-secondary)", fontSize: "var(--text-xs)" };
// As ações (e a pergunta da conta dividida) ficam sempre à vista: só os campos rolam.
const actionsStyle: CSSProperties = { position: "sticky", bottom: 0, zIndex: 1, background: "var(--surface-panel)", paddingTop: "var(--space-8)" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-8)" };

function textOrEmpty(value: string | null | undefined): string {
  return value ?? "";
}

export function YardFormModal({
  yard,
  context,
  groups = [],
  groupsLoading = false,
  groupsError = null,
  onClose,
  onSaved,
}: {
  readonly yard: YardItem | null;
  readonly context: YardsApiContext;
  readonly groups?: readonly YardGroup[];
  readonly groupsLoading?: boolean;
  readonly groupsError?: string | null;
  readonly onClose: () => void;
  readonly onSaved: (saved?: YardItem) => void;
}) {
  const isEdit = Boolean(yard);
  // B-PATIO-FILIAL-OBRIGATORIA — todo pátio tem filial: campo obrigatório, só filiais ativas do tipo Filial.
  const [branchId, setBranchId] = useState(textOrEmpty(yard?.branchId));
  // O modelo do termo é do cadastro da filial. O pátio só escolhe o seu enquanto não tem filial.
  const showYardTermTemplate = !branchId.trim();
  const [termTemplate, setTermTemplate] = useState<TermTemplate | "">(yard ? yard.termTemplate ?? "" : "DEFAULT");
  const [yardGroupId, setYardGroupId] = useState(textOrEmpty(yard?.yardGroupId));
  const [name, setName] = useState(yard?.name ?? "");
  const [address, setAddress] = useState(yard?.address ?? "");
  const [timezone, setTimezone] = useState(yard?.timezone ?? DEFAULT_TIMEZONE);
  const [capacityHint, setCapacityHint] = useState(yard?.capacityHint != null ? String(yard.capacityHint) : "");
  const [active, setActive] = useState(yard?.active ?? true);
  const [document, setDocument] = useState(textOrEmpty(yard?.document));
  const [legalName, setLegalName] = useState(textOrEmpty(yard?.legalName));
  const [tradeName, setTradeName] = useState(textOrEmpty(yard?.tradeName));
  const [cityIbgeCode, setCityIbgeCode] = useState(textOrEmpty(yard?.cityIbgeCode));
  const cepFill = useCepFill();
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
  const [policeStationId, setPoliceStationId] = useState(textOrEmpty(yard?.policeStationId));
  const [financialAccountId, setFinancialAccountId] = useState(textOrEmpty(yard?.financialAccountId));
  const links = useYardLinkOptions(context, true);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<YardField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // B-GRV-PATIO-CONTA-ALHEIA — pergunta da conta dividida, em aberto até confirmar, voltar ou trocar a conta.
  const [sharedQuestion, setSharedQuestion] = useState<string | null>(null);
  const inFlight = useRef(false);
  const accountNotice = accountChangeNotice(yard, financialAccountId);

  function changeFinancialAccount(value: string) {
    setFinancialAccountId(value);
    setSharedQuestion(null); // a confirmação vale só para a conta que foi perguntada
    setFieldErrors((current) => ({ ...current, financialAccountId: undefined }));
  }

  function optional(value: string): string | undefined {
    return value.trim() ? value.trim() : undefined;
  }

  function optionalNumber(value: string): number | undefined {
    return value.trim() ? Number(value.trim()) : undefined;
  }

  function buildPayload(): YardCreatePayload {
    return {
      branchId: branchId.trim(),
      yardGroupId: yardGroupId.trim(),
      ...(showYardTermTemplate && termTemplate ? { termTemplate } : {}),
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
      policeStationId: optional(policeStationId),
      financialAccountId: optional(financialAccountId),
    };
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(false);
  }

  async function save(confirmShared: boolean) {
    if (inFlight.current) return;
    setServerError(null);
    setSharedQuestion(null);

    const payload = buildPayload();
    // B-CADASTROS-COMPLETOS (F4) — pátio novo precisa de grupo; editar um pátio legado SEM grupo não trava
    // (mesma régua da filial). A âncora `grupoObrigatorio` desliga a exigência na mutação M-08.
    const errors = [
      ...validateYard(payload, {
        legacyWithoutBranch: isEdit && !yard?.branchId,
        requireGroup: grupoObrigatorio && !(isEdit && !yard?.yardGroupId),
      }),
      // B-CADSEM (F16) — conta, município, CEP e fuso: obrigatórios ao criar; ao editar, não se apagam.
      ...validateYardRegistration({ financialAccountId, cityIbgeCode, zipCode, timezone }, yard),
    ];
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<YardField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});
    const confirmation = confirmShared ? ({ confirmSharedAccount: true } as const) : {};

    inFlight.current = true;
    setSaving(true);
    try {
      if (isEdit && yard) {
        // B-LEG-M01-10 (A2) — manda SÓ os campos alterados (undefined = mantém). Campo intocado não vira
        // `null`: editar só o nome preserva CNPJ, IBGE, dados bancários e coordenadas.
        const draft: YardFormDraft = {
          name,
          address,
          timezone,
          capacityHint,
          active,
          document,
          legalName,
          tradeName,
          cityIbgeCode,
          street,
          addressNumber,
          addressComplement,
          addressNeighborhood,
          addressCity,
          addressState,
          zipCode,
          phone,
          email,
          managerName,
          managerDocument,
          bankCode,
          bankAgency,
          bankAgencyDigit,
          bankAccount,
          bankAccountDigit,
          bankAccountType,
          latitude,
          longitude,
          policeStationId,
          financialAccountId,
          branchId,
          yardGroupId,
          ...(showYardTermTemplate ? { termTemplate } : {}),
        };
        const updated = await updateYard(context, yard.id, { ...buildYardUpdatePatch(yard, draft), ...confirmation });
        onSaved(updated ?? undefined);
      } else {
        const created = await createYard(context, { ...payload, ...confirmation });
        onSaved(created ?? undefined);
      }
    } catch (error) {
      if (error instanceof ApiError && error.reason === "shared_account_confirmation_required") {
        setSharedQuestion(sharedAccountQuestion(error.sharedAccount));
        return;
      }
      const translated = error instanceof ApiError ? describeYardSaveError(error.status, error.reason) : undefined;
      if (translated) {
        setServerError(translated);
        const field = error instanceof ApiError ? yardRefusalField(error.reason, error.field) : undefined;
        if (field) {
          setFieldErrors({ [field]: translated });
          focusField(field);
        }
      } else {
        setServerError(error instanceof Error ? error.message : "Não foi possível salvar o pátio.");
      }
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal title={isEdit ? "Editar pátio" : "Novo pátio"} open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        {yard && (!yard.financialAccountId || !yard.cityIbgeCode || !yard.zipCode || !yard.timezone) ? (
          <Alert title="Cadastro incompleto" tone="info">
            Falta conta financeira, município, CEP ou fuso. Complete quando puder; o restante pode ser salvo.
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <Field id={FIELD_ID.name} label="Nome" required value={name} onChange={setName} error={fieldErrors.name} maxLength={160} autoComplete="off" helper="Ex.: Pátio Central" />
          <BranchSelect
            id={FIELD_ID.branchId}
            value={branchId}
            onChange={setBranchId}
            options={links.branches}
            status={links.branchesStatus}
            currentBranchId={yard?.branchId ?? null}
            legacyWithoutBranch={isEdit && !yard?.branchId}
            onRetry={links.reloadBranches}
            error={fieldErrors.branchId}
          />
          <GroupSelect
            id={FIELD_ID.yardGroupId}
            value={yardGroupId}
            onChange={setYardGroupId}
            groups={groups}
            loading={groupsLoading}
            loadError={groupsError}
            currentGroupId={yard?.yardGroupId ?? null}
            error={fieldErrors.yardGroupId}
          />
          {showYardTermTemplate ? (
            <div style={fullWidth}>
              <Select
                id={FIELD_ID.termTemplate}
                label="Modelo do termo de liberação"
                value={termTemplate}
                aria-invalid={fieldErrors.termTemplate ? true : undefined}
                aria-describedby={fieldErrors.termTemplate ? `${FIELD_ID.termTemplate}-error` : undefined}
                onChange={(event) => setTermTemplate(event.target.value as TermTemplate)}
              >
                {isEdit && !yard?.termTemplate ? <option value="">Não carregado</option> : null}
                {TERM_TEMPLATE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
              {fieldErrors.termTemplate ? (
                <small className="form-error" id={`${FIELD_ID.termTemplate}-error`}>
                  {fieldErrors.termTemplate}
                </small>
              ) : null}
            </div>
          ) : (
            <small style={{ ...helperStyle, ...fullWidth }}>O modelo do termo vem da filial deste pátio.</small>
          )}
          <div style={fullWidth}>
            <Field id={FIELD_ID.address} label="Endereço" required value={address} onChange={setAddress} error={fieldErrors.address} maxLength={240} autoComplete="off" helper="Ex.: Av. das Indústrias, 1000" />
          </div>
          <div style={sectionStyle}>Obrigatório para o pátio funcionar</div>
          <AccountSelect
            id={FIELD_ID.financialAccountId}
            value={financialAccountId}
            onChange={changeFinancialAccount}
            options={links.financialAccounts}
            status={links.financialAccountsStatus}
            onRetry={links.reloadFinancialAccounts}
            error={fieldErrors.financialAccountId}
          />
          <Field id={FIELD_ID.cityIbgeCode} label="Código IBGE do município" required={!isEdit} value={cityIbgeCode} onChange={setCityIbgeCode} error={fieldErrors.cityIbgeCode} maxLength={7} inputMode="numeric" autoComplete="off" helper="7 dígitos; é o município da nota fiscal." />
          <div>
            <CepField
              id={FIELD_ID.zipCode}
              label={isEdit ? "CEP" : "CEP *"}
              required={!isEdit}
              helper="Preenche o endereço."
              context={context}
              value={zipCode}
              onValueChange={setZipCode}
              focusId={FIELD_ID.addressNumber}
              aria-invalid={fieldErrors.zipCode ? true : undefined}
              aria-describedby={fieldErrors.zipCode ? `${FIELD_ID.zipCode}-error` : undefined}
              onFound={(found) => {
                setStreet(cepFill("logradouro", street, found.logradouro));
                setAddressNeighborhood(cepFill("bairro", addressNeighborhood, found.bairro));
                setAddressCity(cepFill("cidade", addressCity, found.cidade));
                setAddressState(cepFill("uf", addressState, found.uf));
                setCityIbgeCode(cepFill("ibge", cityIbgeCode, found.ibge));
              }}
            />
            {fieldErrors.zipCode ? (
              <small className="form-error" id={`${FIELD_ID.zipCode}-error`}>
                {fieldErrors.zipCode}
              </small>
            ) : null}
          </div>
          <div>
            {/* V2 — o fuso aparece pelo nome (ex.: "Brasília (UTC−3)"); o identificador técnico fica só no valor. */}
            <Select id={FIELD_ID.timezone} label={isEdit ? "Fuso horário" : "Fuso horário *"} value={timezone} aria-invalid={fieldErrors.timezone ? true : undefined} onChange={(event) => setTimezone(event.target.value)}>
              {TIMEZONE_OPTIONS.some((option) => option.value === timezone) ? null : <option value={timezone}>{timezone}</option>}
              {TIMEZONE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            <small style={helperStyle}>Base do cálculo de diárias.</small>
            {fieldErrors.timezone ? (
              <small className="form-error" id={`${FIELD_ID.timezone}-error`}>
                {fieldErrors.timezone}
              </small>
            ) : null}
          </div>
          <Field id={FIELD_ID.capacityHint} label="Capacidade prevista" value={capacityHint} onChange={setCapacityHint} error={fieldErrors.capacityHint} maxLength={7} inputMode="numeric" helper="Referência (a capacidade real é a soma das vagas)." />

          {accountNotice ? (
            <div style={fullWidth} role="status">
              <Alert title="Atenção ao recebimento" tone="warning">
                {accountNotice}
              </Alert>
            </div>
          ) : null}
          <div style={sectionStyle}>Dados fiscais</div>
          <Field id={FIELD_ID.document} label="CPF/CNPJ" value={document} onChange={setDocument} error={fieldErrors.document} maxLength={18} autoComplete="off" helper="Somente números; CPF (11) ou CNPJ (14)." />
          <Field id={FIELD_ID.legalName} label="Razão social" value={legalName} onChange={setLegalName} error={fieldErrors.legalName} maxLength={240} autoComplete="off" />
          <Field id={FIELD_ID.tradeName} label="Nome fantasia" value={tradeName} onChange={setTradeName} error={fieldErrors.tradeName} maxLength={160} autoComplete="off" />

          <div style={sectionStyle}>Endereço em partes</div>
          <Field id={FIELD_ID.street} label="Logradouro" value={street} onChange={setStreet} error={fieldErrors.street} maxLength={240} autoComplete="off" />
          <Field id={FIELD_ID.addressNumber} label="Número" value={addressNumber} onChange={setAddressNumber} error={fieldErrors.addressNumber} maxLength={20} autoComplete="off" />
          <Field id={FIELD_ID.addressComplement} label="Complemento" value={addressComplement} onChange={setAddressComplement} error={fieldErrors.addressComplement} maxLength={240} autoComplete="off" />
          <Field id={FIELD_ID.addressNeighborhood} label="Bairro" value={addressNeighborhood} onChange={setAddressNeighborhood} error={fieldErrors.addressNeighborhood} maxLength={240} autoComplete="off" />
          <Field id={FIELD_ID.addressCity} label="Cidade" value={addressCity} onChange={setAddressCity} error={fieldErrors.addressCity} maxLength={240} autoComplete="off" />
          <Field id={FIELD_ID.addressState} label="UF" value={addressState} onChange={setAddressState} error={fieldErrors.addressState} maxLength={2} autoComplete="off" helper="Ex.: SP" />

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

          <div style={sectionStyle}>Vínculos</div>
          <LinkSelect
            id={FIELD_ID.policeStationId}
            label="Delegacia de referência"
            helper="Cadastrada em Pontos de interesse."
            value={policeStationId}
            onChange={setPoliceStationId}
            options={links.policeStations}
            loading={links.loading}
          />
          <div style={sectionStyle}>Coordenadas</div>
          <Field id={FIELD_ID.latitude} label="Latitude" value={latitude} onChange={setLatitude} error={fieldErrors.latitude} maxLength={12} inputMode="decimal" autoComplete="off" helper="Entre -90 e 90." />
          <Field id={FIELD_ID.longitude} label="Longitude" value={longitude} onChange={setLongitude} error={fieldErrors.longitude} maxLength={13} inputMode="decimal" autoComplete="off" helper="Entre -180 e 180." />

          {isEdit ? (
            <div style={fullWidth}>
              <Checkbox label="Pátio ativo" checked={active} onChange={(event) => setActive(event.target.checked)} />
            </div>
          ) : null}
        </div>

        {sharedQuestion ? (
          <div role="alert" style={actionsStyle}>
            <Alert title="Conta já usada" tone="warning">
              {sharedQuestion}
            </Alert>
            <footer style={footerStyle}>
              <Button type="button" variant="ghost" onClick={() => setSharedQuestion(null)}>
                Voltar
              </Button>
              <Button type="button" onClick={() => void save(true)}>
                Confirmar
              </Button>
            </footer>
          </div>
        ) : (
          <footer style={{ ...actionsStyle, ...footerStyle }}>
            <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
              Cancelar
            </Button>
            <Button type="submit" disabled={saving || (!isEdit && (branchesBlockCreate(links.branchesStatus, links.branches.length) || branchesBlockCreate(links.financialAccountsStatus, links.financialAccounts.filter((account) => account.active !== false).length)))}>
              {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar pátio"}
            </Button>
          </footer>
        )}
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

// Sem filial para escolher (lista vazia ou sem acesso), a criação não tem como ser salva: o botão fica desabilitado.
function branchesBlockCreate(status: YardBranchOptionsStatus, count: number): boolean {
  return status === "forbidden" || (status === "ready" && count === 0);
}

function BranchSelect({
  id,
  value,
  onChange,
  options,
  status,
  currentBranchId,
  legacyWithoutBranch,
  onRetry,
  error,
}: {
  readonly id: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly YardLinkOption[];
  readonly status: YardBranchOptionsStatus;
  readonly currentBranchId: string | null;
  readonly legacyWithoutBranch: boolean;
  readonly onRetry: () => void;
  readonly error?: string;
}) {
  // Na edição, a filial atual aparece mesmo fora da lista (ex.: ficou inativa): "Filial atual".
  const showCurrent = Boolean(currentBranchId) && !options.some((option) => option.id === currentBranchId);
  const helper =
    legacyWithoutBranch && !value
      ? "Este pátio ainda não tem filial. Escolha uma quando puder; salvar sem ela mantém o pátio como está."
      : status === "loading"
      ? "Carregando filiais…"
      : status === "forbidden"
        ? "Sem acesso às filiais."
        : status === "error"
          ? "Não foi possível carregar as filiais."
          : options.length === 0
            ? "Nenhuma filial ativa. Cadastre uma filial antes do pátio."
            : "Filial a que o pátio pertence.";
  return (
    <div>
      <Select
        id={id}
        label="Filial *"
        value={value}
        required
        aria-required
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        disabled={status === "loading"}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Selecione a filial…</option>
        {showCurrent && currentBranchId ? <option value={currentBranchId}>Filial atual</option> : null}
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </Select>
      <small style={helperStyle}>{helper}</small>
      {status === "error" ? (
        <Button type="button" variant="ghost" onClick={onRetry}>
          Tentar de novo
        </Button>
      ) : null}
      {error ? (
        <small className="form-error" id={`${id}-error`}>
          {error}
        </small>
      ) : null}
    </div>
  );
}

// B-CADASTROS-COMPLETOS (F4) — grupo do pátio: selecionador SÓ de grupos ATIVOS. Na edição, o grupo atual
// aparece mesmo fora da lista (ex.: virou inativo), para o pátio não perder o vínculo ao salvar outra coisa.
function GroupSelect({
  id,
  value,
  onChange,
  groups,
  loading,
  loadError,
  currentGroupId,
  error,
}: {
  readonly id: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly groups: readonly YardGroup[];
  readonly loading: boolean;
  readonly loadError: string | null;
  readonly currentGroupId: string | null;
  readonly error?: string;
}) {
  const selectable = groups.filter((group) => group.active);
  const showCurrent = Boolean(currentGroupId) && !selectable.some((group) => group.id === currentGroupId);
  return (
    <div>
      <Select
        id={id}
        label="Grupo *"
        value={value}
        required
        aria-required
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Selecione o grupo…</option>
        {showCurrent && currentGroupId ? <option value={currentGroupId}>Grupo atual</option> : null}
        {selectable.map((group) => (
          <option key={group.id} value={group.id}>
            {group.name}
          </option>
        ))}
      </Select>
      <small style={helperStyle}>{loading ? "Carregando grupos…" : "Grupo a que o pátio pertence."}</small>
      {loadError ? (
        <small className="form-error" role="alert">
          {loadError}
        </small>
      ) : null}
      {error ? (
        <small className="form-error" id={`${id}-error`}>
          {error}
        </small>
      ) : null}
    </div>
  );
}

// B-CADSEM (F16) — só contas ativas para escolher; a conta atual aparece mesmo inativa, para não sumir o vínculo.
function AccountSelect({
  id,
  value,
  onChange,
  options,
  status,
  onRetry,
  error,
}: {
  readonly id: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly YardLinkOption[];
  readonly status: YardBranchOptionsStatus;
  readonly onRetry: () => void;
  readonly error?: string;
}) {
  const selectable = options.filter((option) => option.active !== false);
  const current = options.find((option) => option.id === value);
  const state =
    status === "loading"
      ? "Carregando contas…"
      : status === "forbidden"
        ? "Sem acesso às contas. Peça a quem cuida do financeiro."
        : status === "error"
          ? "Não foi possível carregar as contas."
          : selectable.length === 0
            ? "Nenhuma conta ativa. Cadastre uma conta no Financeiro."
            : "Conta que recebe os valores do pátio.";
  return (
    <div>
      <Select
        id={id}
        label="Caixa (conta financeira) *"
        value={value}
        aria-required
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        disabled={status === "loading"}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Selecione a conta…</option>
        {value && !selectable.some((option) => option.id === value) ? <option value={value}>{current ? `${current.label} (inativa)` : "Vínculo atual"}</option> : null}
        {selectable.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </Select>
      <small style={helperStyle}>{state}</small>
      <small style={helperStyle}>Sem conta ativa o pátio não abre caixa</small>
      {status === "error" ? (
        <Button type="button" variant="ghost" onClick={onRetry}>
          Tentar de novo
        </Button>
      ) : null}
      {error ? (
        <small className="form-error" id={`${id}-error`}>
          {error}
        </small>
      ) : null}
    </div>
  );
}

function LinkSelect({
  id,
  label,
  helper,
  value,
  onChange,
  options,
  loading,
  error,
}: {
  readonly id: string;
  readonly label: string;
  readonly helper: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly YardLinkOption[];
  readonly loading: boolean;
  readonly error?: string;
}) {
  const known = !value || options.some((option) => option.id === value);
  return (
    <div>
      <Select
        id={id}
        label={label}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Nenhum</option>
        {known ? null : <option value={value}>Vínculo atual</option>}
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </Select>
      <small style={helperStyle}>{loading ? "Carregando opções…" : helper}</small>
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
