import { useEffect } from "react";

import { PATIOSUL_LOGO_ALT, PATIOSUL_LOGO_LOGIN_ESCURO, PATIOSUL_NOME } from "../../brand/patiosul";
import { PageHeader } from "../../components/patterns/PageHeader";
import { StatePanel } from "../../components/patterns/StatePanel";
import { PasswordInput, Skeleton } from "../../components/ui";
import { ACCOUNT_LINK_MESSAGES } from "../../modules/auth/auth.adapter";
import { ChangePasswordBaseStyles, ChangePasswordErrorBanner } from "../change-password/ChangePasswordViewA";

// B-USUARIO-CONVITE-EMAIL (F4) — as páginas públicas do link do e-mail, aparência A · Padrão fiel (Q5 = A, decisão do
// dono de 20/12: "Todas na recomendação"; sem B e C, porque a página não tem usuário logado e nunca as mostraria).
// Tela-modelo: `pages/change-password/ChangePasswordViewA.tsx` (o cartão do login com outro título): mesma moldura,
// mesmos estilos (`ChangePasswordBaseStyles`, escopo `.troca-senha`), mesma faixa de erro e o `PasswordInput` da
// biblioteca. Sem o campo "senha provisória" e sem "Sair": não há sessão. A view é PURA: o estado e o fluxo moram no
// contêiner (`pages/AccountLinkPage.tsx`). A senha só passa por memória (props).
// Padrão de telas (B-PADRAO-00): cabeçalho, carregamento e fichas de estado vêm da biblioteca. A faixa de dados
// desatualizados não se aplica: a página não mostra dado nenhum que possa envelhecer.

export type AccountLinkField = "next" | "confirm";

/**
 * `reading` = o fragmento ainda não foi lido; `form` = link lido e guardado em memória; `no-code` = o endereço veio sem
 * o código do link; `refused` = o servidor recusou o link (vencido, já usado ou trocado).
 */
export type AccountLinkStage = "reading" | "form" | "no-code" | "refused";

export type AccountLinkViewModel = {
  readonly kind: "invitation" | "recovery" | "email-change";
  readonly stage: AccountLinkStage;
  readonly values: Readonly<Record<AccountLinkField, string>>;
  readonly onChange: (field: AccountLinkField, value: string) => void;
  readonly onSubmit: () => void;
  readonly onGoToLogin: () => void;
  readonly submitting: boolean;
  /** Texto fixo da faixa (validação local ou senha recusada); nunca a mensagem do servidor. */
  readonly banner: string | null;
  /** O último envio não chegou ao fim (rede, prazo ou servidor): ficha de erro acima do formulário, que fica como estava. */
  readonly unavailable: boolean;
  readonly focusField: { readonly field: AccountLinkField; readonly seq: number } | null;
};

export const ACCOUNT_LINK_COPY = {
  invitation: {
    title: "Crie sua senha",
    support: "Você recebeu um convite para o sistema. Defina a sua senha para entrar.",
    submit: "Criar senha",
  },
  "email-change": { title: "Confirme seu e-mail", support: "Confirme o novo e-mail de acesso.", submit: "Confirmar e-mail" },
  recovery: {
    title: "Crie uma nova senha",
    support: "Defina a nova senha da sua conta.",
    submit: "Salvar nova senha",
  },
} as const;

const FIELD_LABELS: Readonly<Record<AccountLinkField, string>> = {
  next: "Nova senha",
  confirm: "Confirme a nova senha",
};

// O cabeçalho da biblioteca reserva 320px para o título; dentro do cartão do login, em tela estreita, isso vazaria.
const HEADER_FIT_CSS = ".troca-senha .lg-card header > div { min-width: 0; }";

function BrandMark() {
  return (
    <div className="lg-marca">
      <div className="lg-marca__in">
        <img className="lg-marca__logo" src={PATIOSUL_LOGO_LOGIN_ESCURO} width={709} height={258} alt={PATIOSUL_LOGO_ALT} />
        <div className="lg-marca__txt">
          <div className="lg-marca__nome">{PATIOSUL_NOME}</div>
          <div className="lg-marca__sub">Plataforma de operações de campo</div>
        </div>
      </div>
    </div>
  );
}

export function AccountLinkViewA({ model }: { readonly model: AccountLinkViewModel }) {
  const prefix = "al";
  const titleId = `${prefix}-tit`;
  const copy = ACCOUNT_LINK_COPY[model.kind];
  const focusField = model.focusField;

  // O `PasswordInput` da biblioteca não repassa `ref`: o foco pedido pelo contêiner vai ao campo pelo `id`.
  useEffect(() => {
    if (!focusField || typeof document === "undefined" || typeof document.getElementById !== "function") return;
    document.getElementById(`${prefix}-${focusField.field}`)?.focus();
  }, [focusField]);

  return (
    <main data-aparencia="A" data-link={model.kind} className="troca-senha">
      <ChangePasswordBaseStyles />
      <style>{HEADER_FIT_CSS}</style>
      <div className="ts-col">
        <BrandMark />
        <div className="lg-card">
          <PageHeader
            kicker="Acesso"
            title={<span id={titleId}>{copy.title}</span>}
            subtitle={model.stage === "form" ? copy.support : undefined}
          />
          {model.stage === "reading" ? (
            <Skeleton lines={3} />
          ) : model.stage !== "form" ? (
            <>
              {/* O formulário some: o leitor de tela precisa ouvir o motivo. */}
              <div role="alert">
                {model.stage === "no-code" ? (
                  <StatePanel
                    embedded
                    tone="empty"
                    title="Endereço sem o código do link"
                    detail={ACCOUNT_LINK_MESSAGES.invalid_link[model.kind]}
                  />
                ) : (
                  <StatePanel
                    embedded
                    tone="forbidden"
                    title="Link recusado"
                    detail={ACCOUNT_LINK_MESSAGES.invalid_link[model.kind]}
                  />
                )}
              </div>
              <button type="button" className="lg-btn" onClick={model.onGoToLogin}>
                Ir para o login
              </button>
            </>
          ) : (
            <>
              {model.unavailable ? (
                <StatePanel embedded tone="error" title="Serviço indisponível" detail={ACCOUNT_LINK_MESSAGES.unavailable} />
              ) : null}
              {model.banner ? <ChangePasswordErrorBanner text={model.banner} /> : null}
              <form
                noValidate
                aria-labelledby={titleId}
                aria-busy={model.submitting ? true : undefined}
                onSubmit={(event) => {
                  event.preventDefault();
                  model.onSubmit();
                }}
              >
                {model.kind !== "email-change" ? <>
                {(["next", "confirm"] as const).map((field) => (
                  <div key={field} className={field === "confirm" ? "lg-campo lg-campo--ultimo" : "lg-campo"}>
                    <PasswordInput
                      label={FIELD_LABELS[field]}
                      className="lg-input"
                      id={`${prefix}-${field}`}
                      name={field}
                      autoComplete="new-password"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="••••••••"
                      value={model.values[field]}
                      onChange={(event) => model.onChange(field, event.target.value)}
                      aria-describedby={field === "next" ? `${prefix}-dica` : undefined}
                      disabled={model.submitting}
                    />
                  </div>
                ))}
                <p className="lg-dica" id={`${prefix}-dica`}>
                  Use pelo menos 8 caracteres, diferente do seu <span className="nw">e-mail</span>.
                </p>
                </> : null}
                <button type="submit" className={model.submitting ? "lg-btn is-carregando" : "lg-btn"} disabled={model.submitting}>
                  {model.submitting ? (
                    <>
                      <span className="lg-spin" aria-hidden="true" />
                      <span>Enviando…</span>
                    </>
                  ) : (
                    <span>{copy.submit}</span>
                  )}
                </button>
              </form>
              <button type="button" className="lg-btn2" disabled={model.submitting} onClick={model.onGoToLogin}>
                Ir para o login
              </button>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
