import type { ChangeEvent, CSSProperties, FormEvent } from "react";
import { useEffect, useRef, useState } from "react";

import { CepAddressFields } from "../../../../components/patterns";
import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { SECTOR_PARENT_MESSAGE, TERM_TEMPLATE_OPTIONS, TERM_TEMPLATE_REFUSED_MESSAGE, getBranchKindLabel, branchMissingFields, isBranchActive, maskCnpjInput, validateBranch } from "../branches.adapter";
import { createBranch, getBranch, removeBranchLogo, updateBranch, uploadBranchLogo } from "../branches.service";
import type { BranchCreatePayload, BranchField, BranchItem, BranchKind, BranchesApiContext, BranchUpdatePayload, TermTemplate } from "../branches.types";
import { BranchLogoPreview } from "./BranchLogoPreview";

const FIELD_ID: Record<string, string> = {
  name: "branch-field-name",
  postalCode: "branch-field-address",
  code: "branch-field-code",
  cnpj: "branch-field-cnpj",
  companyEmail: "branch-field-company-email",
  parentBranchId: "branch-field-parent",
  termTemplate: "branch-field-term-template",
};

// F3 — o cadastro cria Filial ou Setor; UOP pede setor e pátio e fica para o passo do fluxo de UOP.
const CREATE_KINDS: readonly BranchKind[] = ["FILIAL", "SETOR"];
const SECTOR_PARENT_REASONS = new Set(["sector_parent_required", "invalid_parent"]);

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
  gap: "var(--space-12)",
};

const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };
const sectionStyle: CSSProperties = { gridColumn: "1 / -1", fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--text-secondary)", marginTop: "var(--space-8)" };
// B-LEG-M12-11b — seção "Marca" (t3-05/t3-06): caixa do logo + prévia estática de onde ele aparece.
const notaStyle: CSSProperties = { margin: "2px 0 8px", fontSize: "var(--text-xs)", color: "var(--text-secondary)" };
const logoBoxStyle: CSSProperties = { ...fullWidth, display: "flex", gap: "var(--space-12)", alignItems: "flex-start" };
const logoPlaceholderStyle: CSSProperties = { width: 84, height: 40, flexShrink: 0, borderRadius: 8, border: "1px dashed var(--border-subtle)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "var(--text-xs)", color: "var(--text-secondary)" };
const docCardStyle: CSSProperties = { flex: "1 1 150px", maxWidth: 220, border: "1px solid var(--border-subtle)", borderRadius: 8, padding: 10 };
const docLogoPlaceholderStyle: CSSProperties = { width: 56, height: 26, flexShrink: 0, borderRadius: 5, border: "1px dashed var(--border-subtle)", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 9, color: "var(--text-secondary)" };
const docBarStyle: CSSProperties = { display: "block", height: 6, borderRadius: 3, background: "var(--surface-panel-muted)", margin: "4px 0" };

const LOGO_MAX_BYTES = 1048576;
// SVG entrou por decisão do dono (03/12, emenda E-M12-11b-A2-A3 item 3'); o servidor recusa SVG com conteúdo ativo.
const LOGO_TYPES = ["image/png", "image/jpeg", "image/svg+xml"] as const;
const LOGO_ACCEPT = LOGO_TYPES.join(",");
const DOC_PREVIEWS = ["Recibo de liberação", "Notificação ao proprietário", "Dossiê impresso"] as const;

function textOrNull(value: string): string | null {
  const text = value.trim();
  return text === "" ? null : text;
}

function cnpjDigitsOrNull(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  return digits === "" ? null : digits;
}

function logoErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    // O discriminador estável do backend é o `reason` ({ code: "BRANCH_LOGO_INVALID", reason: "logo_…" }).
    const key = error.reason ?? error.code;
    if (key === "logo_too_large") return "Arquivo maior que 1 MB — escolha uma imagem menor.";
    if (key === "logo_unsupported_type") return "Formato não aceito — envie PNG, JPG ou SVG.";
    if (key === "logo_unsafe_svg") return "Este SVG tem script, evento ou link externo — exporte um SVG simples.";
  }
  return error instanceof Error ? error.message : "Não foi possível salvar o logo.";
}

export function BranchFormModal({
  branch,
  context,
  onClose,
  onSaved,
  onLogoChanged,
  initialKind,
  canCreateFilial = true,
  parentOptions = [],
  parentName,
}: {
  readonly branch: BranchItem | null;
  /** F3 — tipo já escolhido ao abrir a criação (a página em Setores abre em Setor). */
  readonly initialKind?: BranchKind;
  readonly canCreateFilial?: boolean;
  /** F3 — filiais ATIVAS que podem ser a mãe do setor. */
  readonly parentOptions?: readonly BranchItem[];
  /** F3 — nome da filial-mãe, na edição do setor (a mãe não muda por aqui). */
  readonly parentName?: string;
  readonly context: BranchesApiContext;
  readonly onClose: () => void;
  readonly onSaved: (saved?: BranchItem) => void;
  /** B-LEG-M12-11b — a lista recarrega após upload/remoção do logo (o KPI "Sem logo" muda). */
  readonly onLogoChanged?: () => void;
}) {
  const isEdit = Boolean(branch);
  const [kind, setKind] = useState<BranchKind>(branch?.kind ?? initialKind ?? "FILIAL");
  const [section, setSection] = useState("Cadastro");
  const [savedUnconfirmed, setSavedUnconfirmed] = useState(false);
  const [parentBranchId, setParentBranchId] = useState("");
  const isSector = kind === "SETOR";
  const [name, setName] = useState(branch?.name ?? "");
  const [code, setCode] = useState(branch?.code ?? "");
  const [isActive, setIsActive] = useState(isBranchActive(branch?.status ?? "active"));
  const [cnpj, setCnpj] = useState(maskCnpjInput(branch?.cnpj ?? ""));
  const [tradeName, setTradeName] = useState(branch?.tradeName ?? "");
  const [stateRegistration, setStateRegistration] = useState(branch?.stateRegistration ?? "");
  const [phone, setPhone] = useState(branch?.phone ?? "");
  const [companyEmail, setCompanyEmail] = useState(branch?.companyEmail ?? "");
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
  const [termTemplate, setTermTemplate] = useState<TermTemplate | "">(branch ? branch.termTemplate ?? "" : "DEFAULT");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<BranchField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [logoAttachmentId, setLogoAttachmentId] = useState<string | null>(branch?.logoAttachmentId ?? null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const firstInvalid = useRef<BranchField | null>(null);

  useEffect(() => {
    if (firstInvalid.current) {
      focusField(firstInvalid.current);
      firstInvalid.current = null;
    }
  }, [fieldErrors, section]);

  function companyFields() {
    return {
      cnpj: cnpjDigitsOrNull(cnpj),
      tradeName: textOrNull(tradeName),
      stateRegistration: textOrNull(stateRegistration),
      phone: textOrNull(phone),
      companyEmail: textOrNull(companyEmail),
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

  // O modelo do termo só viaja quando muda; o que o servidor não informou não é regravado.
  function changedTermTemplate(): { termTemplate?: TermTemplate } {
    return !isSector && termTemplate && termTemplate !== (branch?.termTemplate ?? (isEdit ? undefined : "DEFAULT")) ? { termTemplate } : {};
  }

  function buildPayload(): BranchCreatePayload {
    return {
      name: name.trim(),
      code: code.trim(),
      kind,
      parentBranchId: kind === "SETOR" ? parentBranchId : undefined,
      // Setor não é empresa: nenhum dado cadastral viaja com ele.
      ...(isSector ? {} : companyFields()),
      ...changedTermTemplate(),
    };
  }

  // B-LEG-M12-11b — upload do logo com checagem client honesta; o servidor revalida tamanho/tipo
  // e é a autoridade final (413 logo_too_large / 415 logo_unsupported_type).
  async function handleLogoFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !branch) return;
    setLogoError(null);
    if (!(LOGO_TYPES as readonly string[]).includes(file.type)) {
      setLogoError("Formato não aceito — envie PNG, JPG ou SVG.");
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      setLogoError("Arquivo maior que 1 MB — escolha uma imagem menor.");
      return;
    }
    setLogoBusy(true);
    try {
      const updated = await uploadBranchLogo(context, branch.id, file);
      if (updated) setLogoAttachmentId(updated.logoAttachmentId);
      onLogoChanged?.();
    } catch (error) {
      setLogoError(logoErrorMessage(error));
    } finally {
      setLogoBusy(false);
    }
  }

  async function handleRemoveLogo() {
    if (!branch) return;
    setLogoError(null);
    setLogoBusy(true);
    try {
      const updated = await removeBranchLogo(context, branch.id);
      setLogoAttachmentId(updated ? updated.logoAttachmentId : null);
      onLogoChanged?.();
    } catch (error) {
      setLogoError(logoErrorMessage(error));
    } finally {
      setLogoBusy(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || savedUnconfirmed) return;
    setServerError(null);

    const payload = buildPayload();
    const errors = validateBranch(
      payload,
      kind,
      !isEdit || !branch || !branchMissingFields(branch).includes("endereço"),
      !isEdit || !branch || Boolean(branch.cnpj),
    );
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<BranchField, string>>);
      const first = errors[0].field;
      firstInvalid.current = first;
      setSection(first === "postalCode" ? "Endereço e contatos" : "Cadastro");
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && branch) {
        const status = isActive ? "active" : "inactive";
        const companyPatch = Object.fromEntries(
          Object.entries(companyFields()).filter(([key, value]) => {
            const original = branch[key as keyof ReturnType<typeof companyFields>];
            return value !== (original?.trim() || null);
          }),
        );
        const patch: BranchUpdatePayload = {
          ...(payload.name !== branch.name.trim() ? { name: payload.name } : {}),
          ...(status !== branch.status ? { status } : {}),
          ...(isSector ? {} : companyPatch),
          ...changedTermTemplate(),
        };
        if (Object.keys(patch).length === 0) {
          onSaved(branch);
          return;
        }
        await updateBranch(context, branch.id, patch);
        try {
          const confirmed = await getBranch(context, branch.id);
          if (!confirmed) throw new Error("Missing updated branch");
          onSaved(confirmed);
        } catch {
          setSavedUnconfirmed(true);
          setServerError("As alterações foram salvas. Não foi possível conferir o cadastro atualizado.");
        }
      } else {
        const created = await createBranch(context, payload);
        onSaved(created ?? undefined);
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 422 && SECTOR_PARENT_REASONS.has(error.reason ?? "")) {
        firstInvalid.current = "parentBranchId";
        setFieldErrors({ parentBranchId: SECTOR_PARENT_MESSAGE });
        setSection("Cadastro");
      } else if (error instanceof ApiError && error.reason === "invalid_term_template") {
        firstInvalid.current = "termTemplate";
        setFieldErrors({ termTemplate: TERM_TEMPLATE_REFUSED_MESSAGE });
        setSection("Cadastro");
      } else if (error instanceof ApiError && error.status === 409) {
        setServerError("Já existe uma filial com este código nesta organização. Informe outro código.");
      } else {
        setServerError(error instanceof ApiError && error.status === 403
          ? "Seu perfil não pode salvar este cadastro."
          : "Não foi possível salvar o cadastro. Tente novamente.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={`${isEdit ? "Editar" : isSector ? "Novo" : "Nova"} ${getBranchKindLabel(kind).toLowerCase()}`} open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate>
        {isEdit && branch && !isSector && branchMissingFields(branch).length > 0 ? (
          <Alert title="Falta completar" tone="warning">
            {`Esta filial ainda não tem ${branchMissingFields(branch).join(" e ")}. Ela continua funcionando; complete aqui quando puder.`}
          </Alert>
        ) : null}
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        {!isSector ? (
          <div className="pat-os-tabs" role="group" aria-label="Seções do cadastro">
            {["Cadastro", "Endereço e contatos", "Marca"].map((label) => (
              <button key={label} type="button" className={`pat-os-tab${section === label ? " pat-os-tab--active" : ""}`}
                aria-pressed={section === label} onClick={() => setSection(label)}>
                {label}
              </button>
            ))}
          </div>
        ) : null}
        <div style={isSector || section === "Cadastro" ? gridStyle : { display: "none" }}>
          {!isEdit ? (
            <div style={fullWidth}>
              <Select label="Tipo" value={kind} onChange={(event) => { setKind(event.target.value as BranchKind); setSection("Cadastro"); }}>
                {CREATE_KINDS.filter((option) => option !== "FILIAL" || canCreateFilial).map((option) => (
                  <option key={option} value={option}>
                    {getBranchKindLabel(option)}
                  </option>
                ))}
              </Select>
            </div>
          ) : (
            <div style={fullWidth}>
              <b style={{ fontSize: "var(--text-sm)" }}>Tipo: </b>
              <span>{getBranchKindLabel(kind)}</span>
            </div>
          )}
          {isSector ? (
            <div style={fullWidth}>
              {isEdit ? (
                <div>
                  <b style={{ fontSize: "var(--text-sm)" }}>Filial: </b>
                  <span>{parentName ?? "não carregada"}</span>
                </div>
              ) : (
                <>
                  <Select
                    id={FIELD_ID.parentBranchId}
                    label="Filial *"
                    value={parentBranchId}
                    required
                    aria-required
                    aria-invalid={fieldErrors.parentBranchId ? true : undefined}
                    aria-describedby={fieldErrors.parentBranchId ? `${FIELD_ID.parentBranchId}-error` : undefined}
                    onChange={(event) => setParentBranchId(event.target.value)}
                  >
                    <option value="">Selecione a filial do setor</option>
                    {parentOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </Select>
                  {fieldErrors.parentBranchId ? (
                    <small className="form-error" id={`${FIELD_ID.parentBranchId}-error`}>
                      {fieldErrors.parentBranchId}
                    </small>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
          <div style={fullWidth}>
            <Field id={FIELD_ID.name} label="Nome" required value={name} onChange={setName} error={fieldErrors.name} maxLength={160} autoComplete="off" helper={isSector ? "Ex.: Guincho" : "Ex.: São Paulo — Zona Sul"} />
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
              helper={
                isEdit
                  ? `Fixo após a criação — o código identifica ${isSector ? "o setor" : "a filial"} na organização.`
                  : isSector
                    ? "Identificador único do setor. Ex.: GUI-01"
                    : "Identificador único da filial. Ex.: SP-01"
              }
            />
          </div>

          {!isSector ? (
            <>
          <span style={sectionStyle}>Dados cadastrais</span>
          <div style={fullWidth}>
            <Field
              id={FIELD_ID.cnpj}
              label="CNPJ"
              required
              value={cnpj}
              onChange={(next) => setCnpj(maskCnpjInput(next))}
              error={fieldErrors.cnpj}
              maxLength={18}
              autoComplete="off"
              helper="Somente números; a máscara entra sozinha. O dígito verificador é conferido."
            />
          </div>
          <Field label="Nome fantasia" value={tradeName} onChange={setTradeName} maxLength={200} autoComplete="off" />
          <Field label="Inscrição estadual" value={stateRegistration} onChange={setStateRegistration} maxLength={40} autoComplete="off" />
          <Field label="Telefone" value={phone} onChange={setPhone} maxLength={30} autoComplete="off" />
          <Field
            id={FIELD_ID.companyEmail}
            label="E-mail da empresa"
            value={companyEmail}
            onChange={setCompanyEmail}
            error={fieldErrors.companyEmail}
            maxLength={254}
            autoComplete="off"
            placeholder="financeiro@empresa.com.br"
          />

          <div>
            <Select
              id={FIELD_ID.termTemplate}
              label="Modelo do termo de liberação"
              value={termTemplate}
              aria-invalid={fieldErrors.termTemplate ? true : undefined}
              aria-describedby={fieldErrors.termTemplate ? `${FIELD_ID.termTemplate}-error` : undefined}
              onChange={(event) => setTermTemplate(event.target.value as TermTemplate)}
            >
              {isEdit && !branch?.termTemplate ? <option value="">Não carregado</option> : null}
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

            </>
          ) : null}
          {isEdit ? (
            <div style={fullWidth}>
              <Checkbox label={isSector ? "Setor ativo" : "Filial ativa"} checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
            </div>
          ) : null}
        </div>

        {!isSector ? (
          <div style={section === "Endereço e contatos" ? gridStyle : { display: "none" }}>
          <span style={sectionStyle}>Endereço</span>
          <div style={fullWidth}>
            <CepAddressFields
              context={context}
              disabled={saving}
              value={{ cep: postalCode, logradouro: street, numero: number, complemento: complement, bairro: district, cidade: city, uf: state, ibge: cityIbge }}
              onChange={(address) => {
                setPostalCode(address.cep);
                setStreet(address.logradouro);
                setNumber(address.numero);
                setComplement(address.complemento);
                setDistrict(address.bairro);
                setCity(address.cidade);
                setState(address.uf);
                setCityIbge(address.ibge);
              }}
            />
            {fieldErrors.postalCode ? (
              <small className="form-error" id={FIELD_ID.postalCode} tabIndex={-1}>
                {fieldErrors.postalCode}
              </small>
            ) : null}
          </div>

          <span style={sectionStyle}>Contato / responsável</span>
          <Field label="Contato" value={contactName} onChange={setContactName} maxLength={200} autoComplete="off" />
          <Field label="E-mail do contato" value={contactEmail} onChange={setContactEmail} maxLength={254} autoComplete="off" />
          <Field label="Telefone do contato" value={contactPhone} onChange={setContactPhone} maxLength={30} autoComplete="off" />

          <span style={sectionStyle}>Contador</span>
          <Field label="Contador" value={accountantName} onChange={setAccountantName} maxLength={200} autoComplete="off" />
          <Field label="E-mail do contador" value={accountantEmail} onChange={setAccountantEmail} maxLength={254} autoComplete="off" />
          <Field label="Telefone do contador" value={accountantPhone} onChange={setAccountantPhone} maxLength={30} autoComplete="off" />

          </div>
        ) : null}
        {!isSector ? (
          <div style={section === "Marca" ? gridStyle : { display: "none" }}>
          <span style={sectionStyle}>Marca</span>
          <div style={logoBoxStyle}>
            {branch && logoAttachmentId ? (
              <BranchLogoPreview key={`${branch.id}:${logoAttachmentId}`} context={context} branchId={branch.id} logoAttachmentId={logoAttachmentId} width={84} height={40} alt={`Logo de ${branch.name}`} style={{ flexShrink: 0 }} />
            ) : (
              <div style={logoPlaceholderStyle} aria-hidden="true">
                sem logo
              </div>
            )}
            <div style={{ flex: 1, minWidth: 200 }}>
              <b style={{ fontSize: "var(--text-sm)" }}>Logo da empresa</b>
              {branch ? (
                <>
                  <p style={notaStyle}>PNG, JPG ou SVG, até 1 MB. Fundo transparente fica melhor.</p>
                  <div style={{ display: "flex", gap: "var(--space-8)", flexWrap: "wrap" }}>
                    <Button type="button" variant="secondary" size="sm" disabled={logoBusy || saving} onClick={() => logoInputRef.current?.click()}>
                      {logoBusy ? "Enviando…" : "Escolher arquivo"}
                    </Button>
                    {logoAttachmentId ? (
                      <Button type="button" variant="danger" size="sm" disabled={logoBusy || saving} onClick={() => void handleRemoveLogo()}>
                        Remover logo
                      </Button>
                    ) : null}
                  </div>
                  {logoError ? (
                    <small className="form-error" role="alert">
                      {logoError}
                    </small>
                  ) : null}
                  <input ref={logoInputRef} type="file" accept={LOGO_ACCEPT} aria-label="Arquivo do logo" style={{ display: "none" }} onChange={(event) => void handleLogoFile(event)} />
                </>
              ) : (
                <p style={notaStyle}>Salve a filial para enviar o logo.</p>
              )}
            </div>
          </div>
          <div style={fullWidth}>
            <div style={{ fontSize: "var(--text-xs)", fontWeight: 700, marginBottom: 6 }}>Onde o logo aparece</div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {DOC_PREVIEWS.map((doc) => (
                <div key={doc} style={docCardStyle}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                    {branch && logoAttachmentId ? (
                      <BranchLogoPreview key={`${branch.id}:${logoAttachmentId}`} context={context} branchId={branch.id} logoAttachmentId={logoAttachmentId} width={56} height={26} alt="" />
                    ) : (
                      <span style={docLogoPlaceholderStyle}>sem logo</span>
                    )}
                    <b style={{ fontSize: "var(--text-xs)" }}>{doc}</b>
                  </div>
                  <span style={{ ...docBarStyle, width: "90%" }} />
                  <span style={{ ...docBarStyle, width: "70%" }} />
                  <span style={{ ...docBarStyle, width: "80%" }} />
                </div>
              ))}
            </div>
          </div>

          </div>
        ) : null}

        <footer style={footerStyle} className="exit-process-footer">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving || savedUnconfirmed}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : isSector ? "Criar setor" : "Criar filial"}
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
  placeholder,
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
  readonly placeholder?: string;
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
        placeholder={placeholder}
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
