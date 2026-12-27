import { useState, type FormEvent, type ReactNode } from "react";

import { Alert, Button, Checkbox, Input, MaskedInput, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { saveRefusal } from "../fiscal-configuration.labels";
import { createFiscalRecord } from "../fiscal-configuration.service";
import type { FiscalApiContext, FiscalOption, FiscalRecordKind } from "../fiscal-configuration.types";

// Cadastro de classificação de serviço, regra de imposto e emissor: só salva completo (o servidor decide) e entra como
// rascunho. A referência do certificado vai para o servidor e nunca volta.
const TITLES: Record<FiscalRecordKind, string> = { classification: "Nova classificação de serviço", rule: "Nova regra de imposto", issuer: "Novo emissor" };

function Field({ error, children }: { readonly error?: string; readonly children: ReactNode }) {
  return (
    <div>
      {children}
      {error ? (
        <span role="alert" className="fiscal-config-form__error">
          {error}
        </span>
      ) : null}
    </div>
  );
}

// Onde cada recusa do servidor aparece, e com que frase.
const REFUSALS: Readonly<Record<string, readonly [field: string | null, text: string]>> = {
  fiscal_vigency_required: ["effectiveFrom", "Informe o início da vigência."],
  fiscal_scope_required: ["scope", "Escolha onde vale: uma filial ou toda a organização."],
  fiscal_source_required: ["source", "Informe a fonte da regra."],
  fiscal_service_code_exists: ["serviceCode", "Já existe uma classificação em uso com este código."],
  fiscal_tax_rule_ambiguous: ["taxCode", "Já existe uma regra em uso com este código para o mesmo alcance."],
  must_be_after_effective_from: ["effectiveTo", "O fim da vigência precisa ser depois do início."],
  invalid_rate: ["ratePercent", "Informe a alíquota de 0 a 100, com até seis casas."],
  secret_reference_required: ["credential", "Informe o endereço do certificado no cofre de segredos."],
  not_found: ["scope", "Este local não foi encontrado. Escolha outro."],
  yard_scope_forbidden: ["scope", "O seu acesso não inclui este pátio."],
  org_scope_forbidden: ["scope", "Só quem tem acesso a toda a organização cadastra para ela inteira."],
  not_group_manager: ["scope", "Só o gestor do grupo econômico cadastra para o grupo."],
};

const ORGANIZATION = "organization";

export function FiscalRecordModal({ kind, context, yards, branches, groupId, onClose, onSaved }: {
  readonly kind: FiscalRecordKind;
  readonly context: FiscalApiContext;
  readonly yards: readonly FiscalOption[];
  readonly branches: readonly FiscalOption[];
  readonly groupId: string | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({ scope: "", taxLevel: "MUNICIPAL" });
  const [withheld, setWithheld] = useState(false);
  const [cte, setCte] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const value = (name: string) => values[name] ?? "";
  const set = (name: string) => (next: string) => setValues((current) => ({ ...current, [name]: next }));
  const text = (name: string, label: string, maxLength: number, required = true, extra: { type?: string; placeholder?: string; helper?: string } = {}) => (
    <Field error={errors[name]}>
      <Input
        label={required ? `${label} *` : label}
        value={value(name)}
        onChange={(event) => set(name)(event.target.value)}
        maxLength={maxLength}
        required={required}
        aria-invalid={Boolean(errors[name])}
        {...extra}
      />
    </Field>
  );

  function validate(): Record<string, string> {
    const found: Record<string, string> = {};
    const need = (name: string, message: string) => {
      if (!value(name).trim()) found[name] = message;
    };
    need("scope", "Escolha onde vale.");
    need("effectiveFrom", "Informe o início da vigência.");
    if (value("effectiveTo") && value("effectiveTo") <= value("effectiveFrom")) found.effectiveTo = "O fim da vigência precisa ser depois do início.";
    if (kind === "classification") {
      need("serviceCode", "Informe o código do serviço.");
      need("description", "Informe a descrição.");
    }
    if (kind === "rule") {
      need("taxCode", "Informe o código do imposto.");
      need("regime", "Informe o regime.");
      need("source", "Informe a fonte da regra.");
      if (!/^(?:100(?:\.0{1,6})?|\d{1,2}(?:\.\d{1,6})?)$/.test(value("ratePercent").trim().replace(",", "."))) found.ratePercent = "Informe a alíquota de 0 a 100, com até seis casas.";
      if (value("incidence") && !/^\d{7}$/.test(value("incidence"))) found.incidence = "O código do município tem 7 números.";
    }
    if (kind === "issuer") {
      if (value("document").length !== 14) found.document = "Informe o CNPJ com 14 números.";
      if (!/^\d{7}$/.test(value("municipality"))) found.municipality = "O código do município tem 7 números.";
      if (!/^(secret:\/\/|arn:aws:secretsmanager:)/.test(value("credential").trim())) found.credential = "Informe o endereço do certificado no cofre de segredos.";
    }
    return found;
  }

  function body(): Record<string, unknown> {
    const scope = value("scope");
    const vigency = { effective_from: value("effectiveFrom"), effective_to: value("effectiveTo") || undefined };
    if (kind === "classification") {
      return {
        ...vigency,
        ...(scope === ORGANIZATION ? { all_branches: true } : { branch_id: scope }),
        service_code: value("serviceCode").trim(),
        description: value("description").trim(),
        national_service_code: value("national").trim() || undefined,
        municipal_service_code: value("municipal").trim() || undefined,
        cnae_code: value("cnae").trim() || undefined,
        is_withheld: withheld,
        is_cte: cte,
      };
    }
    const group = scope === groupId;
    if (kind === "rule") {
      return {
        ...vigency,
        scope_type: group ? "GROUP" : "YARD",
        ...(group ? { economic_group_id: scope } : { yard_id: scope }),
        tax_level: value("taxLevel"),
        tax_code: value("taxCode").trim(),
        rate_percent: value("ratePercent").trim().replace(",", "."),
        regime: value("regime").trim(),
        incidence_municipality_code: value("incidence") || undefined,
        source: value("source").trim(),
      };
    }
    return {
      ...vigency,
      scope_type: group ? "GROUP" : "TENANT",
      economic_group_id: group ? scope : undefined,
      issuer_document: value("document"),
      issuer_municipality_code: value("municipality"),
      credential_secret_ref: value("credential").trim(),
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setRefusal(null);
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await createFiscalRecord(context, kind, body());
      onSaved();
    } catch (error) {
      const known = error instanceof ApiError && error.reason ? REFUSALS[error.reason] : undefined;
      if (known?.[0]) setErrors({ [known[0]]: known[1] });
      else setRefusal(known?.[1] ?? saveRefusal(error));
      setBusy(false);
    }
  }

  const places: readonly FiscalOption[] =
    kind === "classification"
      ? [{ id: ORGANIZATION, name: "Toda a organização" }, ...branches]
      : kind === "rule"
        ? yards
        : [{ id: ORGANIZATION, name: "Toda a organização" }];
  const scopeOptions = kind !== "classification" && groupId ? [...places, { id: groupId, name: "Grupo econômico" }] : places;
  const group = Boolean(groupId) && value("scope") === groupId;

  return (
    <Modal title={TITLES[kind]} open onClose={onClose} size="lg">
      <form className="fiscal-config-form" onSubmit={(event) => void submit(event)} noValidate>
        {refusal ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {refusal}
          </Alert>
        ) : null}
        <div className="fiscal-config-form__grid">
          <Field error={errors.scope}>
            <Select
              label="Onde vale *"
              value={value("scope")}
              onChange={(event) => {
                const scope = event.target.value;
                // Estadual e federal só existem no grupo.
                setValues((current) => ({ ...current, scope, taxLevel: scope === groupId ? (current.taxLevel ?? "MUNICIPAL") : "MUNICIPAL" }));
              }}
              required
              autoFocus
              aria-invalid={Boolean(errors.scope)}
            >
              <option value="">Selecione</option>
              {scopeOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </Select>
          </Field>
          {kind === "classification" ? (
            <>
              {text("serviceCode", "Código do serviço", 80)}
              {text("description", "Descrição", 240)}
              {text("national", "Código nacional", 80, false)}
              {text("municipal", "Código municipal", 80, false)}
              {text("cnae", "CNAE", 20, false)}
            </>
          ) : null}
          {kind === "rule" ? (
            <>
              <Select label="Esfera *" value={value("taxLevel")} onChange={(event) => set("taxLevel")(event.target.value)}>
                <option value="MUNICIPAL">Municipal</option>
                {group ? (
                  <>
                    <option value="STATE">Estadual</option>
                    <option value="FEDERAL">Federal</option>
                  </>
                ) : null}
              </Select>
              {text("taxCode", "Código do imposto", 40)}
              {text("ratePercent", "Alíquota (%)", 12, true, { placeholder: "Ex.: 5" })}
              {text("regime", "Regime", 40)}
              {text("incidence", "Código do município de incidência", 7, false)}
              {text("source", "Fonte da regra", 240, true, { placeholder: "Ex.: lei municipal" })}
            </>
          ) : null}
          {kind === "issuer" ? (
            <>
              <Field error={errors.document}>
                <MaskedInput label="CNPJ do emissor *" mask="document" value={value("document")} onValueChange={set("document")} required aria-invalid={Boolean(errors.document)} />
              </Field>
              {text("municipality", "Código do município", 7, true, { helper: "Código do IBGE, 7 números." })}
              {text("credential", "Referência do certificado no cofre", 500, true, { helper: "O endereço no cofre de segredos; o certificado não é enviado por aqui." })}
            </>
          ) : null}
          {text("effectiveFrom", "Início da vigência", 10, true, { type: "date" })}
          {text("effectiveTo", "Fim da vigência", 10, false, { type: "date" })}
        </div>
        {kind === "classification" ? (
          <div className="fiscal-config-form__checks">
            <Checkbox label="Imposto retido" checked={withheld} onChange={(event) => setWithheld(event.target.checked)} />
            <Checkbox label="Serviço de transporte (CT-e)" checked={cte} onChange={(event) => setCte(event.target.checked)} />
          </div>
        ) : null}
        <footer className="fiscal-config-form__footer">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Salvando…" : "Salvar"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
