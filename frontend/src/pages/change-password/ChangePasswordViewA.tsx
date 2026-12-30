import { useEffect, type ReactNode } from "react";

import { PATIOSUL_LOGO_ALT, PATIOSUL_LOGO_LOGIN_ESCURO, PATIOSUL_NOME } from "../../brand/patiosul";
import { PasswordInput, PasswordStrengthMeter, RequirementChecklist, type RequirementItem, type RequirementStatus } from "../../components/ui";
import { SingleDesignNotice } from "../../modules/appearance";
import { newPasswordRuleChecks } from "../../modules/auth/auth.adapter";

// Troca da senha no cartão de entrada, com requisitos e medidor da biblioteca.

export type ChangePasswordField = "current" | "next" | "confirm";

export type ChangePasswordFocusRequest = {
  readonly field: ChangePasswordField;
  readonly seq: number;
};

export type ChangePasswordViewModel = {
  /** E-mail da PRÓPRIA sessão, na linha "Entrando como" (Emenda 4, item 4). */
  readonly email: string;
  readonly values: Readonly<Record<ChangePasswordField, string>>;
  readonly onChange: (field: ChangePasswordField, value: string) => void;
  readonly onSubmit: () => void;
  readonly onSignOut: () => void;
  /** Envio em curso: campos, "Mostrar", "Alterar" e "Sair" travados; nada de duplo envio. */
  readonly submitting: boolean;
  /** Acesso não permitido (403 do mapa): formulário travado, só "Sair". */
  readonly locked: boolean;
  /** Texto fixo da faixa de erro (mapa de T.1 ou validação local); nunca a mensagem do servidor. */
  readonly banner: string | null;
  /** 401 `invalid_credentials` ou campo obrigatório vazio ao tentar salvar: a provisória fica marcada. */
  readonly invalidCurrent: boolean;
  /** A pessoa já tentou salvar: o requisito pendente passa a "não atendido". */
  readonly attempted: boolean;
  readonly focusRequest: ChangePasswordFocusRequest | null;
  /** Troca pedida em Minhas configurações: "Senha atual" e "Voltar" no lugar da provisória e do "Sair". */
  readonly voluntary?: boolean;
};

export type ChangePasswordViewProps = {
  readonly model: ChangePasswordViewModel;
};

export const FIELD_LABELS: Readonly<Record<ChangePasswordField, string>> = {
  current: "Senha provisória",
  next: "Nova senha",
  confirm: "Confirme a nova senha",
};

const FIELD_AUTOCOMPLETE: Readonly<Record<ChangePasswordField, string>> = {
  current: "current-password",
  next: "new-password",
  confirm: "new-password",
};

export const CHANGE_PASSWORD_TITLE = "Crie sua nova senha";
export const CHANGE_PASSWORD_SUPPORT = "Por segurança, troque a senha provisória antes de continuar.";

/** Estilos da família do login (`LoginPage.tsx:52-57` e estilos em linha), com os estados da referência; escopo `.troca-senha`. */
export const CHANGE_PASSWORD_BASE_CSS = `
.troca-senha{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:40px 24px;background:var(--tela-neutro-fundo);font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;color:var(--text-strong)}
.troca-senha [hidden]{display:none!important}
.troca-senha .ts-col{width:100%;max-width:420px}
.troca-senha .nw{white-space:nowrap}
.troca-senha .lg-marca{display:flex;justify-content:center;margin-bottom:32px}
.troca-senha .lg-marca__in{display:flex;align-items:center;gap:12px}
.troca-senha .lg-marca__logo{display:block;height:44px;width:auto;flex-shrink:0;mix-blend-mode:multiply}
.troca-senha .lg-marca__txt{display:flex;flex-direction:column}
.troca-senha .lg-marca__nome{font-size:22px;font-weight:800;color:var(--text-strong);letter-spacing:-.3px;white-space:nowrap}
.troca-senha .lg-marca__sub{font-size:13px;font-weight:500;color:var(--tela-texto-3);margin-top:2px}
.troca-senha .lg-card{background:var(--surface-panel);border:1px solid var(--tela-fio);border-radius:16px;padding:36px;box-shadow:var(--tela-sombra-cartao)}
.troca-senha .lg-titulo{margin:0 0 4px;font-size:24px;font-weight:800;color:var(--text-strong)}
.troca-senha .lg-apoio{margin:0 0 20px;font-size:14px;color:var(--tela-texto-3);line-height:1.45}
.troca-senha .lg-apoio--conta{margin-bottom:6px}
.troca-senha .lg-conta{margin:0 0 20px;font-size:12.5px;font-weight:500;color:var(--tela-texto-3);line-height:1.45;overflow-wrap:anywhere}
.troca-senha .lg-conta b{font-weight:600}
.troca-senha .lg-faixa{display:flex;align-items:center;gap:9px;padding:11px 14px;border-radius:10px;background:var(--tela-perigo-fundo);border:1px solid var(--tela-perigo-borda);margin-bottom:18px}
.troca-senha .lg-faixa__ponto{width:7px;height:7px;border-radius:50%;background:var(--tela-perigo-marca);flex-shrink:0}
.troca-senha .lg-faixa__txt{font-size:12.5px;font-weight:600;color:var(--tela-perigo);line-height:1.45}
.troca-senha form{margin:0}
.troca-senha .lg-campo{margin-bottom:16px}
.troca-senha .lg-campo--ultimo{margin-bottom:10px}
.troca-senha .lg-input{display:block;width:100%;padding:12px 14px;border:1.5px solid var(--tela-fio);border-radius:10px;background:var(--surface-panel);font-size:14px;color:var(--text-strong);font-family:inherit;outline:none}
.troca-senha .lg-input:focus{border-color:var(--tela-info);box-shadow:0 0 0 3px var(--tela-anel-acao)}
.troca-senha .lg-input::placeholder{color:var(--tela-texto-4)}
.troca-senha .lg-input:disabled{opacity:.55;cursor:not-allowed}
.troca-senha .lg-input[readonly]{background:var(--surface-panel-muted)}
.troca-senha .lg-input[aria-invalid="true"]{border-color:var(--tela-perigo-marca)}
.troca-senha .lg-input[aria-invalid="true"]:focus{box-shadow:0 0 0 3px var(--tela-anel-perigo)}
.troca-senha .ui-field{display:block}
.troca-senha .ui-field>span:not(.ui-password){display:block;font-size:12.5px;font-weight:700;color:var(--tela-rotulo);margin-bottom:6px}
.troca-senha .ui-password{display:block;position:relative;font-size:14px;font-weight:400;color:var(--text-strong)}
.troca-senha .ui-password .lg-input{padding-right:46px}
.troca-senha .ui-password button{position:absolute;right:5px;top:50%;transform:translateY(-50%);width:34px;height:34px;border:0;border-radius:8px;background:transparent;color:var(--tela-texto-3);display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0}
.troca-senha .ui-password button:hover{background:var(--tela-neutro-fundo);color:var(--text-strong)}
.troca-senha .ui-password button:focus-visible{outline:2px solid var(--tela-info);outline-offset:0}
.troca-senha .lg-dica{margin:0 0 24px;font-size:12.5px;font-weight:500;color:var(--tela-texto-3);line-height:1.45}
.troca-senha .lg-btn{width:100%;padding:13px;background:var(--tela-acao);border:none;border-radius:10px;font-size:14px;font-weight:700;color:var(--tela-sobre-cor);cursor:pointer;font-family:inherit;margin-bottom:16px;display:flex;align-items:center;justify-content:center;gap:8px}
.troca-senha .lg-btn:focus-visible,.troca-senha .lg-btn2:focus-visible{outline:2px solid var(--tela-info);outline-offset:2px}
.troca-senha .lg-btn:disabled{cursor:not-allowed;opacity:.55}
.troca-senha .lg-btn.is-carregando:disabled{opacity:1;cursor:default}
.troca-senha .lg-spin{width:16px;height:16px;border-radius:50%;border:2px solid var(--tela-sobre-cor-leve);border-top-color:var(--tela-sobre-cor);animation:ts-spin .7s linear infinite;flex-shrink:0}
@keyframes ts-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.troca-senha .lg-spin{animation:none}}
.troca-senha .lg-btn2{width:100%;padding:12px;background:var(--surface-panel);border:1.5px solid var(--tela-fio);border-radius:10px;font-size:14px;font-weight:600;color:var(--tela-rotulo);cursor:pointer;font-family:inherit;display:flex;align-items:center;justify-content:center;gap:10px}
.troca-senha .lg-btn2:disabled{cursor:not-allowed;opacity:.55}
`;

export function ChangePasswordBaseStyles() {
  return <style>{CHANGE_PASSWORD_BASE_CSS}</style>;
}

function BrandMark() {
  return (
    <div className="lg-marca">
      <div className="lg-marca__in">
        {/* B-MARCA-LOGIN-SIDEBAR (fatia L): só o nome e o logo da marca Pátio Sul ERP; o logo de letras pretas no fundo claro. */}
        <img className="lg-marca__logo" src={PATIOSUL_LOGO_LOGIN_ESCURO} width={709} height={258} alt={PATIOSUL_LOGO_ALT} />
        <div className="lg-marca__txt">
          <div className="lg-marca__nome">{PATIOSUL_NOME}</div>
          <div className="lg-marca__sub">Plataforma de operações de campo</div>
        </div>
      </div>
    </div>
  );
}

/** Faixa de erro do login (`LoginPage.tsx:89-94`), texto em `#B91C1C` para o AA (nota da referência). */
export function ChangePasswordErrorBanner({ text }: { readonly text: string }) {
  return (
    <div className="lg-faixa" role="alert">
      <span className="lg-faixa__ponto" aria-hidden="true" />
      <span className="lg-faixa__txt">{text}</span>
    </div>
  );
}

/**
 * A moldura comum: marca, cartão, título, apoio, a linha "Entrando como <e-mail>" (texto simples, não é campo nem
 * link), a faixa, o formulário e "Sair". O campo oculto `username` leva o mesmo e-mail ao gerenciador de senhas.
 */
export function ChangePasswordCard({
  model,
  idPrefix,
  children,
}: {
  readonly model: ChangePasswordViewModel;
  readonly idPrefix: string;
  readonly children: ReactNode;
}) {
  const titleId = `${idPrefix}-tit`;
  const accountId = `${idPrefix}-conta`;
  const focusRequest = model.focusRequest;

  // O `PasswordInput` da biblioteca não repassa `ref`: o foco pedido pelo contêiner vai ao campo pelo `id`.
  useEffect(() => {
    if (!focusRequest || typeof document === "undefined" || typeof document.getElementById !== "function") return;
    document.getElementById(`${idPrefix}-${focusRequest.field}`)?.focus();
  }, [focusRequest, idPrefix]);

  return (
    <div className="ts-col">
      <BrandMark />
      <div className="lg-card">
        <h1 className="lg-titulo" id={titleId}>
          {model.voluntary ? "Trocar senha" : CHANGE_PASSWORD_TITLE}
        </h1>
        <p className={model.email ? "lg-apoio lg-apoio--conta" : "lg-apoio"}>
          {model.voluntary
            ? "A senha nova vale em todas as suas organizações. Ao concluir, você sai de todos os aparelhos, inclusive deste."
            : CHANGE_PASSWORD_SUPPORT}
        </p>
        {model.email ? (
          <p className="lg-conta" id={accountId} data-conta="">
            {model.voluntary ? "Conta" : "Entrando como"} <b>{model.email}</b>
          </p>
        ) : null}
        {model.banner ? <ChangePasswordErrorBanner text={model.banner} /> : null}
        <form
          noValidate
          aria-labelledby={titleId}
          aria-describedby={model.email ? accountId : undefined}
          aria-busy={model.submitting ? true : undefined}
          onSubmit={(event) => {
            event.preventDefault();
            model.onSubmit();
          }}
        >
          <input type="email" name="username" autoComplete="username" value={model.email} readOnly hidden />
          {children}
        </form>
        <button type="button" className="lg-btn2" disabled={model.submitting} onClick={model.onSignOut}>
          {model.voluntary ? "Voltar" : "Sair"}
        </button>
      </div>
    </div>
  );
}

/**
 * O campo de senha da tela: o `PasswordInput` da biblioteca (rótulo, campo e o botão "Mostrar senha" / "Ocultar senha"),
 * ligado ao modelo. Envio em curso e acesso não permitido travam o campo.
 */
export function ChangePasswordField({
  model,
  idPrefix,
  field,
  describedBy,
  readOnly = false,
  invalid = false,
}: {
  readonly model: ChangePasswordViewModel;
  readonly idPrefix: string;
  readonly field: ChangePasswordField;
  readonly describedBy?: string;
  readonly readOnly?: boolean;
  readonly invalid?: boolean;
}) {
  return (
    <PasswordInput
      label={model.voluntary && field === "current" ? "Senha atual" : FIELD_LABELS[field]}
      className="lg-input"
      id={`${idPrefix}-${field}`}
      name={field}
      autoComplete={FIELD_AUTOCOMPLETE[field]}
      autoCapitalize="none"
      spellCheck={false}
      placeholder="••••••••"
      value={model.values[field]}
      onChange={(event) => model.onChange(field, event.target.value)}
      aria-describedby={describedBy}
      aria-invalid={invalid ? true : undefined}
      readOnly={readOnly}
      disabled={model.submitting || model.locked}
    />
  );
}

export function ChangePasswordFieldBlock({
  model,
  idPrefix,
  field,
  last = false,
  describedBy,
  invalid = false,
  after,
}: {
  readonly model: ChangePasswordViewModel;
  readonly idPrefix: string;
  readonly field: ChangePasswordField;
  readonly last?: boolean;
  readonly describedBy?: string;
  readonly invalid?: boolean;
  readonly after?: ReactNode;
}) {
  return (
    <div className={last ? "lg-campo lg-campo--ultimo" : "lg-campo"}>
      <ChangePasswordField model={model} idPrefix={idPrefix} field={field} describedBy={describedBy} invalid={invalid} />
      {after}
    </div>
  );
}

/** A dica de T.1, igual nas 3 aparências. */
export function ChangePasswordHint({ id, className = "lg-dica", voluntary = false }: { readonly id: string; readonly className?: string; readonly voluntary?: boolean }) {
  return (
    <p className={className} id={id}>
      Use pelo menos 8 caracteres, diferente do seu <span className="nw">e-mail</span> e {voluntary ? "da senha atual" : "da senha provisória"}.
    </p>
  );
}

export function ChangePasswordSubmit({ model }: { readonly model: ChangePasswordViewModel }) {
  return (
    <button type="submit" className={model.submitting ? "lg-btn is-carregando" : "lg-btn"} disabled={model.submitting || model.locked}>
      {model.submitting ? (
        <>
          <span className="lg-spin" aria-hidden="true" />
          <span>Salvando…</span>
        </>
      ) : (
        <span>Salvar nova senha</span>
      )}
    </button>
  );
}

export type PasswordRequirementKey = "length" | "email" | "current" | "confirm";

export const PASSWORD_REQUIREMENTS: readonly { readonly key: PasswordRequirementKey; readonly label: string }[] = [
  { key: "length", label: "Pelo menos 8 caracteres" },
  { key: "email", label: "Diferente do seu e-mail" },
  { key: "current", label: "Diferente da senha provisória" },
  { key: "confirm", label: "Confirmação igual à nova senha" },
];

/** Estado de cada requisito (a mesma leitura da referência); depois de tentar salvar, o pendente vira "não atendido". */
export function evaluatePasswordRequirements(
  values: ChangePasswordViewModel["values"],
  email: string,
  attempted: boolean,
): readonly RequirementItem[] {
  const { next, current, confirm } = values;
  const rules = newPasswordRuleChecks(next, current, email);
  const raw: Readonly<Record<PasswordRequirementKey, RequirementStatus>> = {
    length: rules.longEnough ? "met" : "pending",
    email: !next ? "pending" : rules.differsFromEmail ? "met" : "unmet",
    current: !next || !current ? "pending" : rules.differsFromCurrent ? "met" : "unmet",
    confirm: !confirm ? "pending" : confirm === next ? "met" : confirm.length >= next.length ? "unmet" : "pending",
  };

  return PASSWORD_REQUIREMENTS.map((requirement) => {
    const status = raw[requirement.key];
    return { key: requirement.key, label: requirement.label, status: attempted && status === "pending" ? "unmet" : status };
  });
}

export function ChangePasswordViewA({ model, requirements }: ChangePasswordViewProps & { readonly requirements: readonly RequirementItem[] }) {
  const prefix = "wa";
  const guideId = `${prefix}-guia`;

  return (
    <main data-aparencia="A" className="troca-senha">
      <ChangePasswordBaseStyles />
      <ChangePasswordCard model={model} idPrefix={prefix}>
        {model.voluntary ? <SingleDesignNotice screenKey="troca-senha" /> : null}
        <ChangePasswordFieldBlock model={model} idPrefix={prefix} field="current" invalid={model.invalidCurrent} />
        <ChangePasswordFieldBlock
          model={model}
          idPrefix={prefix}
          field="next"
          describedBy={guideId}
          after={<PasswordStrengthMeter password={model.values.next} />}
        />
        <ChangePasswordFieldBlock model={model} idPrefix={prefix} field="confirm" last describedBy={guideId} />
        <RequirementChecklist id={guideId} title="Requisitos da nova senha" items={requirements} />
        <ChangePasswordSubmit model={model} />
      </ChangePasswordCard>
    </main>
  );
}
