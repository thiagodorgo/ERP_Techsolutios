import type { ChangeEvent, CSSProperties, FormEvent } from "react";
import { useEffect, useRef, useState } from "react";

import { CepAddressFields } from "../../../../components/patterns";
import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { RefusedFormDraft } from "../../RefusedFormDraft";
import { SECTOR_PARENT_MESSAGE, TERM_TEMPLATE_OPTIONS, TERM_TEMPLATE_REFUSED_MESSAGE, getBranchKindLabel, branchMissingFields, branchReceitaSummary, isBranchActive, isValidCnpj, maskCnpjInput, validateBranch } from "../branches.adapter";
import { createBranch, getBranch, removeBranchLogo, updateBranch, uploadBranchLogo } from "../branches.service";
import type { BranchCompanyFields, BranchCreatePayload, BranchField, BranchItem, BranchKind, BranchUpdatePayload, BranchesApiContext, TermTemplate } from "../branches.types";
import { useBranchReceita } from "../useBranchReceita";
import { BranchLogoPreview } from "./BranchLogoPreview";
import { BranchReceitaComparison, type ReceitaField } from "./BranchReceitaComparison";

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
const sectionStyle: CSSProperties = { gridColumn: "1 / -1", fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--text-secondary)" };
const cnpjLookupStyle: CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: "var(--space-12)", gridColumn: "1 / -1" };
const formSections = [
  ["cadastro", "Cadastro"], ["endereco", "Endereço"], ["contatos", "Contatos"], ["marca", "Marca"],
] as const;
type FormSection = (typeof formSections)[number][0] | "receita";
type SelectedField = { readonly before: string; readonly applied: string };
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
  accessRefused = false,
  context,
  onClose,
  onSaved,
  onLogoChanged,
  initialKind,
  canCreateFilial = true,
  parentOptions = [],
  parentName,
  canLookup = context.permissions?.includes("branches:update") === true,
  canSave = true,
}: {
  readonly branch: BranchItem | null;
  /** A leitura foi recusada com a janela aberta: só o que a pessoa digitou fica à vista, sem gravar. */
  readonly accessRefused?: boolean;
  /** F3 — tipo já escolhido ao abrir a criação (a página em Setores abre em Setor). */
  readonly initialKind?: BranchKind;
  readonly canCreateFilial?: boolean;
  /** F3 — filiais ATIVAS que podem ser a mãe do setor. */
  readonly parentOptions?: readonly BranchItem[];
  /** F3 — nome da filial-mãe, na edição do setor (a mãe não muda por aqui). */
  readonly parentName?: string;
  readonly context: BranchesApiContext;
  readonly canLookup?: boolean;
  readonly canSave?: boolean;
  readonly onClose: () => void;
  readonly onSaved: (saved?: BranchItem) => void;
  /** B-LEG-M12-11b — a lista recarrega após upload/remoção do logo (o KPI "Sem logo" muda). */
  readonly onLogoChanged?: () => void;
}) {
  const isEdit = Boolean(branch);
  const [kind, setKind] = useState<BranchKind>(branch?.kind ?? initialKind ?? "FILIAL");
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
  const saveRequest = useRef<AbortController | null>(null);
  const [section, setSection] = useState<FormSection>("cadastro");
  const [focusOn, setFocusOn] = useState<BranchField | null>(null);
  const [saveRefused, setSaveRefused] = useState(false);
  const [savedUnconfirmed, setSavedUnconfirmed] = useState(false);
  const [appliedFields, setAppliedFields] = useState<ReadonlyMap<ReceitaField, SelectedField>>(new Map());
  const [applySituation, setApplySituation] = useState(false);
  const [addressVersion, setAddressVersion] = useState(0);
  const legalCompany = kind === "FILIAL";
  const receita = useBranchReceita(context, canLookup && legalCompany);
  const documentDigits = cnpjDigitsOrNull(cnpj);
  const lookup = canLookup && legalCompany && receita.state.status === "found" && receita.state.lookup.cnpj === documentDigits
    ? receita.state.lookup : null;
  const mayLookup = canLookup && legalCompany && receita.state.status !== "forbidden";
  const maySave = canSave && !accessRefused && !saveRefused && !savedUnconfirmed;
  const missing = branch && !isSector ? branchMissingFields(branch) : [];

  useEffect(() => () => saveRequest.current?.abort(), []);
  useEffect(() => {
    if (!focusOn) return;
    focusField(focusOn);
    setFocusOn(null);
  }, [focusOn, section]);

  const fields = {
    name: { value: name, set: setName },
    tradeName: { value: tradeName, set: setTradeName },
    postalCode: { value: postalCode, set: setPostalCode },
    street: { value: street, set: setStreet },
    number: { value: number, set: setNumber },
    complement: { value: complement, set: setComplement },
    district: { value: district, set: setDistrict },
    city: { value: city, set: setCity },
    state: { value: state, set: setState },
    cityIbge: { value: cityIbge, set: setCityIbge },
  };

  function setReceitaField(field: ReceitaField, value: string) {
    fields[field].set(value);
    // O formulário de CEP mantém seu próprio rascunho. Reinicia com os valores editados
    // apenas quando a comparação altera um campo do endereço.
    if (field !== "name" && field !== "tradeName") setAddressVersion((version) => version + 1);
  }

  function forgetLookup() {
    for (const [field, selection] of appliedFields) {
      if (fields[field].value === selection.applied) setReceitaField(field, selection.before);
    }
    setAppliedFields(new Map());
    setApplySituation(false);
    receita.reset();
  }

  function selectReceitaField(field: ReceitaField, checked: boolean) {
    const applied = lookup?.fields[field];
    if (!applied) return;
    const next = new Map(appliedFields);
    if (checked) {
      next.set(field, { before: fields[field].value, applied });
      setReceitaField(field, applied);
    } else {
      const previous = next.get(field);
      if (previous && fields[field].value === previous.applied) setReceitaField(field, previous.before);
      next.delete(field);
    }
    setAppliedFields(next);
  }

  function handleCnpjChange(value: string) {
    const masked = maskCnpjInput(value);
    if (masked !== cnpj) forgetLookup();
    setCnpj(masked);
  }

  async function searchReceita() {
    if (!mayLookup || !documentDigits || !isValidCnpj(documentDigits) || receita.state.status === "loading") return;
    // Mantém edições manuais feitas depois da consulta anterior.
    if (lookup) {
      setAppliedFields(new Map());
      setApplySituation(false);
    }
    if (await receita.search(documentDigits)) setSection("receita");
  }

  function companyFields(): BranchCompanyFields {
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

  const company = companyFields();
  const initialTermTemplate = branch ? branch.termTemplate : "DEFAULT";
  const changedTerm = !isSector && termTemplate && termTemplate !== initialTermTemplate ? { termTemplate } : {};
  const confirmedLookup = lookup && applySituation ? { receitaLookupId: lookup.lookupId } : {};
  const payload: BranchCreatePayload = {
    name: name.trim(),
    code: code.trim(),
    kind,
    parentBranchId: isSector ? parentBranchId : undefined,
    ...(isSector ? {} : company),
    ...changedTerm,
    ...confirmedLookup,
  };

  const nextStatus = isActive ? "active" : "inactive";
  const patch: BranchUpdatePayload = branch ? {
    ...(payload.name !== branch.name.trim() ? { name: payload.name } : {}),
    ...(nextStatus !== branch.status ? { status: nextStatus } : {}),
    ...(isSector ? {} : changedCompanyFields(company, branch)),
    ...changedTerm,
    ...confirmedLookup,
  } : {};
  const draftDirty = branch ? Object.keys(patch).length > 0 : Boolean(
    payload.name || payload.code || payload.parentBranchId || payload.termTemplate ||
    Object.values(company).some((value) => value !== null),
  );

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
    if (!maySave || saveRequest.current || logoBusy) return;
    setServerError(null);

    const errors = validateBranch(
      payload,
      kind,
      !isEdit || !branch || !branchMissingFields(branch).includes("endereço"),
      !isEdit || !branch || Boolean(branch.cnpj),
    );
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<BranchField, string>>);
      setSection(errors[0].field === "postalCode" ? "endereco" : "cadastro");
      setFocusOn(errors[0].field);
      return;
    }
    setFieldErrors({});

    if (branch && !draftDirty) {
      onClose();
      return;
    }

    const request = new AbortController();
    saveRequest.current = request;
    setSaving(true);
    try {
      const saved = branch
        ? await updateBranch(context, branch.id, patch, request.signal)
        : await createBranch(context, payload, request.signal);
      if (request.signal.aborted) return;
      const id = saved?.id ?? branch?.id;
      const fresh = id ? await getBranch(context, id, request.signal).catch(() => null) : null;
      if (request.signal.aborted) return;
      if (branch && !fresh) {
        setSavedUnconfirmed(true);
        return;
      }
      onSaved(fresh ?? undefined);
    } catch (error) {
      if (request.signal.aborted) return;
      if (error instanceof ApiError && error.status === 422 && SECTOR_PARENT_REASONS.has(error.reason ?? "")) {
        setFieldErrors({ parentBranchId: SECTOR_PARENT_MESSAGE });
        setSection("cadastro");
        setFocusOn("parentBranchId");
      } else if (error instanceof ApiError && error.reason === "invalid_term_template") {
        setFieldErrors({ termTemplate: TERM_TEMPLATE_REFUSED_MESSAGE });
        setSection("cadastro");
        setFocusOn("termTemplate");
      } else if (error instanceof ApiError && error.status === 409) {
        setServerError("Já existe uma filial com este código nesta organização. Informe outro código.");
      } else if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setSaveRefused(true);
        setServerError("Seu acesso mudou e as alterações não foram salvas.");
      } else if (error instanceof ApiError && error.reason === "receita_lookup_mismatch") {
        setSection("cadastro");
        setApplySituation(false);
        setServerError("Confira o CNPJ e pesquise novamente para guardar a situação na Receita.");
      } else {
        setServerError("Não foi possível salvar a filial. Confira os dados e tente novamente.");
      }
    } finally {
      if (saveRequest.current === request) saveRequest.current = null;
      if (!request.signal.aborted) setSaving(false);
    }
  }

  if (accessRefused) {
    const typed: readonly (readonly [string, string, string | null | undefined])[] = [
      ["Nome", name, branch?.name],
      ["Código", code, branch?.code],
      ["CNPJ", cnpj, maskCnpjInput(branch?.cnpj ?? "")],
      ["Nome fantasia", tradeName, branch?.tradeName],
      ["Inscrição estadual", stateRegistration, branch?.stateRegistration],
      ["Telefone", phone, branch?.phone],
      ["E-mail da empresa", companyEmail, branch?.companyEmail],
      ["CEP", postalCode, branch?.postalCode],
      ["Rua", street, branch?.street],
      ["Número", number, branch?.number],
      ["Complemento", complement, branch?.complement],
      ["Bairro", district, branch?.district],
      ["Cidade", city, branch?.city],
      ["UF", state, branch?.state],
      ["Contato", contactName, branch?.contactName],
      ["E-mail do contato", contactEmail, branch?.contactEmail],
      ["Telefone do contato", contactPhone, branch?.contactPhone],
      ["Contador", accountantName, branch?.accountantName],
      ["E-mail do contador", accountantEmail, branch?.accountantEmail],
      ["Telefone do contador", accountantPhone, branch?.accountantPhone],
    ];
    const termLabel = TERM_TEMPLATE_OPTIONS.find((option) => option.value === termTemplate)?.label ?? "";
    return <RefusedFormDraft onClose={onClose} fields={[
      ...typed.map(([label, value, original], index) => ({ id: index === 0 ? FIELD_ID.name : `branch-draft-${index}`, label, value, changed: value !== (original ?? "") })),
      { id: "branch-draft-term", label: "Modelo do termo de liberação", value: termLabel, changed: termTemplate !== (branch ? branch.termTemplate ?? "" : "DEFAULT") },
      { id: "branch-draft-status", label: "Situação", value: isSector ? (isActive ? "Ativo" : "Inativo") : isActive ? "Ativa" : "Inativa", changed: isActive !== isBranchActive(branch?.status ?? "active") },
    ]} />;
  }

  return (
    <Modal title={`${isEdit ? "Editar" : isSector ? "Novo" : "Nova"} ${getBranchKindLabel(kind).toLowerCase()}`} open onClose={saving ? undefined : onClose} size="lg">
      <form className="branch-form" onSubmit={handleSubmit} noValidate>
        {missing.length ? (
          <Alert title="Falta completar" tone="warning">
            {`Esta filial ainda não tem ${missing.join(" e ")}. Ela continua funcionando; complete aqui quando puder.`}
          </Alert>
        ) : null}
        {savedUnconfirmed ? (
          <Alert title="Alterações salvas" tone="warning">
            As alterações foram salvas. Não foi possível conferir o cadastro atualizado.
          </Alert>
        ) : null}
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        {!isSector ? (
          <div className="pat-os-tabs" role="group" aria-label="Seções do cadastro" style={{ marginBottom: "var(--space-12)" }}>
            {formSections.map(([key, label]) => (
              <button key={key} type="button" className={section === key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                aria-pressed={section === key} onClick={() => setSection(key)}>{label}</button>
            ))}
            {lookup ? <button type="button" className={section === "receita" ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
              aria-pressed={section === "receita"} onClick={() => setSection("receita")}>Receita Federal</button> : null}
          </div>
        ) : null}

        <div hidden={section !== "cadastro"}>
          <div style={gridStyle}>
            {!isEdit ? (
              <div style={fullWidth}>
                <Select label="Tipo" value={kind} onChange={(event) => {
                  forgetLookup();
                  setKind(event.target.value as BranchKind);
                }}>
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
            <div>
              <Field id={FIELD_ID.name} label="Nome" required value={name} onChange={setName} error={fieldErrors.name} maxLength={160} autoComplete="off" helper={isSector ? "Ex.: Guincho" : "Ex.: São Paulo — Zona Sul"} />
            </div>
            <div>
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
            <div style={cnpjLookupStyle}>
              <Field
                id={FIELD_ID.cnpj}
                label="CNPJ"
                required
                value={cnpj}
                onChange={handleCnpjChange}
                error={fieldErrors.cnpj}
                maxLength={18}
                autoComplete="off"
                helper="Somente números; a máscara entra sozinha."
              />
              {mayLookup ? (
                <div style={{ paddingTop: "var(--space-24)" }}>
                  <Button type="button" variant="secondary"
                    disabled={saving || !isValidCnpj(cnpj) || receita.state.status === "loading"}
                    onClick={searchReceita}>
                    {receita.state.status === "loading" ? "Pesquisando…" : "Pesquisar na Receita"}
                  </Button>
                </div>
              ) : null}
            </div>
            {legalCompany ? (
              <div style={fullWidth}>
                <p style={notaStyle} aria-live="polite">{branch?.cnpj === documentDigits && branch?.receitaStatus
                  ? `Situação na Receita: ${branchReceitaSummary(branch)}` : "Sem consulta à Receita"}</p>
                {mayLookup && receita.state.status === "error" ? (
                  <Alert tone="warning" title="Pesquisa na Receita">{receita.state.message}</Alert>
                ) : null}
                {receita.state.status === "forbidden" ? (
                  <Alert tone="warning" title="Pesquisa na Receita indisponível">
                    Seu perfil não pode consultar. Continue preenchendo à mão.
                  </Alert>
                ) : null}
              </div>
            ) : null}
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
        </div>

        {!isSector ? (
          <>
          <div hidden={section !== "endereco"}>
            <CepAddressFields
              key={addressVersion}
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

          <div hidden={section !== "contatos"}>
            <div style={gridStyle}>
            <span style={sectionStyle}>Contato / responsável</span>
            <Field label="Contato" value={contactName} onChange={setContactName} maxLength={200} autoComplete="off" />
            <Field label="E-mail do contato" value={contactEmail} onChange={setContactEmail} maxLength={254} autoComplete="off" />
            <Field label="Telefone do contato" value={contactPhone} onChange={setContactPhone} maxLength={30} autoComplete="off" />

            <span style={sectionStyle}>Contador</span>
            <Field label="Contador" value={accountantName} onChange={setAccountantName} maxLength={200} autoComplete="off" />
            <Field label="E-mail do contador" value={accountantEmail} onChange={setAccountantEmail} maxLength={254} autoComplete="off" />
            <Field label="Telefone do contador" value={accountantPhone} onChange={setAccountantPhone} maxLength={30} autoComplete="off" />

            </div>
          </div>
          <div hidden={section !== "marca"}>
            <div style={gridStyle}>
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
          </div>
          {lookup && section === "receita" ? (
            <BranchReceitaComparison branch={branch} lookup={lookup}
              selected={new Set(appliedFields.keys())} onSelect={selectReceitaField}
              applySituation={applySituation} onSelectSituation={setApplySituation} />
          ) : null}
          </>
        ) : null}

        <footer style={footerStyle} className="exit-process-footer">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          {maySave ? (
            <Button type="submit" disabled={saving || logoBusy}>
              {saving ? "Salvando…" : isEdit ? "Salvar alterações" : isSector ? "Criar setor" : "Criar filial"}
            </Button>
          ) : null}
        </footer>
      </form>
    </Modal>
  );
}

function changedCompanyFields(fields: BranchCompanyFields, branch: BranchItem): Partial<BranchCompanyFields> {
  return Object.fromEntries(
    (Object.keys(fields) as (keyof BranchCompanyFields)[])
      .filter((key) => fields[key] !== (key === "cnpj" ? cnpjDigitsOrNull(branch.cnpj ?? "") : textOrNull(branch[key] ?? "")))
      .map((key) => [key, fields[key]]),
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
