import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import {
  ACCOUNT_LINK_MESSAGES,
  ACCOUNT_LINK_PASSWORD_MAX_LENGTH,
  AccountLinkError,
  PASSWORD_CONFIRMATION_MISMATCH_MESSAGE,
  type AccountLinkKind,
} from "../modules/auth/auth.adapter";
import { acceptInvitation, completePasswordRecovery, confirmEmailChange } from "../modules/auth/auth.service";
import type { LoginNotice } from "./ChangePasswordPage";
import {
  AccountLinkViewA,
  type AccountLinkField,
  type AccountLinkStage,
  type AccountLinkViewModel,
} from "./account-link/AccountLinkViewA";

// B-USUARIO-CONVITE-EMAIL (F4) — CONTÊINER das páginas públicas que recebem o link do e-mail: `/accept-invitation`
// (criar a senha pelo convite) e `/reset-password` (nova senha pela recuperação). O link é `/<rota>#t=<token>`
// (`email-account-security-delivery.ts`). Tela-modelo: `pages/ChangePasswordPage.tsx` (monta UM modelo e entrega a uma
// view pura). Fora do shell e sem `ProtectedRoute`, como o login.
// Segurança (CA-11): o token é lido do fragmento UMA vez por link e, antes de qualquer requisição, sai da barra de endereço
// (`history.replaceState`); fica só em memória (ref), nunca em armazenamento, log ou telemetria. UMA requisição por
// tentativa. A mensagem do servidor nunca aparece: o texto vem do mapa fixo do adapter.
// Aparência: sempre a A (Q5 = A). Sem usuário logado não há preferência pessoal, então não se usa `useScreenAppearance`.

/** Lê o `t` do fragmento (`#t=<token>`) sem tocar em armazenamento. Vazio ou ausente → `null`. */
export function readLinkToken(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  const token = new URLSearchParams(raw).get("t");
  return token ? token : null;
}

/** Validação local (espelha o servidor; quem decide é o backend): o texto fixo do primeiro problema, ou `null`. */
export function validateAccountLinkPassword(
  values: Readonly<Record<AccountLinkField, string>>,
): { readonly message: string; readonly field: AccountLinkField } | null {
  if (!values.next) return { message: ACCOUNT_LINK_MESSAGES.missing_fields, field: "next" };
  if (!values.confirm) return { message: ACCOUNT_LINK_MESSAGES.missing_fields, field: "confirm" };
  if (values.next.length < 8 || values.next.length > ACCOUNT_LINK_PASSWORD_MAX_LENGTH) {
    return { message: ACCOUNT_LINK_MESSAGES.invalid_password, field: "next" };
  }
  if (values.confirm !== values.next) return { message: PASSWORD_CONFIRMATION_MISMATCH_MESSAGE, field: "confirm" };
  return null;
}

const SUBMITTERS: Readonly<Record<AccountLinkKind, (token: string, password: string) => Promise<void>>> = {
  invitation: acceptInvitation,
  recovery: completePasswordRecovery,
  "email-change": (token) => confirmEmailChange(token),
};

const EMPTY_VALUES: Readonly<Record<AccountLinkField, string>> = { next: "", confirm: "" };

export function useAccountLinkForm(kind: AccountLinkKind): AccountLinkViewModel {
  const navigate = useNavigate();
  const link = useRef<{ read: boolean; token: string | null }>({ read: false, token: null });
  const inFlight = useRef(false);
  const [stage, setStage] = useState<AccountLinkStage>("reading");
  const [values, setValues] = useState<Readonly<Record<AccountLinkField, string>>>(EMPTY_VALUES);
  const [banner, setBanner] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [focusField, setFocusField] = useState<AccountLinkViewModel["focusField"]>(null);

  // Primeiro efeito: lê o fragmento UMA vez (o StrictMode roda o efeito duas vezes; a 2ª leitura acharia o hash vazio e
  // mostraria "link sem código") e apaga o token da barra de endereço antes de qualquer requisição.
  useEffect(() => {
    if (link.current.read) return;
    link.current.read = true;
    const token = readLinkToken(window.location.hash);
    window.history.replaceState(null, "", window.location.pathname);
    link.current.token = token;
    setStage(token ? "form" : "no-code");
  }, []);

  // Link novo na MESMA aba: o navegador só troca o fragmento, sem recarregar a página. O token novo sai da barra e do
  // histórico (o `replaceState` troca a entrada recém-criada) e passa a valer, com o formulário do zero. Um envio do link
  // anterior que ainda esteja no ar deixa de mandar na tela (`onSubmit` compara o token).
  useEffect(() => {
    const onHashChange = () => {
      const token = readLinkToken(window.location.hash);
      if (!token) return;
      window.history.replaceState(null, "", window.location.pathname);
      if (token === link.current.token) return;
      link.current.token = token;
      inFlight.current = false;
      setSubmitting(false);
      setValues(EMPTY_VALUES);
      setBanner(null);
      setUnavailable(false);
      setStage("form");
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const requestFocus = useCallback((field: AccountLinkField) => {
    setFocusField((previous) => ({ field, seq: (previous?.seq ?? 0) + 1 }));
  }, []);

  const onChange = useCallback((field: AccountLinkField, value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
  }, []);

  const onGoToLogin = useCallback(() => {
    if (inFlight.current) return;
    navigate("/login", { replace: true });
  }, [navigate]);

  const onSubmit = useCallback(() => {
    if (inFlight.current || stage !== "form") return;
    const token = link.current.token;
    if (!token) {
      setStage("no-code");
      return;
    }

    setUnavailable(false);

    const problem = kind === "email-change" ? null : validateAccountLinkPassword(values);
    if (problem) {
      setBanner(problem.message);
      requestFocus(problem.field);
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    setBanner(null);
    void (async () => {
      try {
        await SUBMITTERS[kind](token, values.next);
        if (link.current.token !== token) return;
        link.current.token = null;
        inFlight.current = false;
        // B-SENHA-CONVITE (F4): o convite cria a senha, a recuperação troca; o login avisa cada um.
        if (kind === "email-change") {
          navigate("/login", { replace: true });
          return;
        }
        const aviso: LoginNotice = kind === "invitation" ? "senha-criada" : "senha-alterada";
        navigate("/login", { replace: true, state: { aviso } });
        return;
      } catch (error) {
        if (link.current.token !== token) return;
        const failure = error instanceof AccountLinkError ? error.failure : "unavailable";
        if (failure === "invalid_link") {
          // O token não serve mais (vencido, usado ou trocado): some da memória e o formulário sai.
          link.current.token = null;
          setValues(EMPTY_VALUES);
          setStage("refused");
        } else if (failure === "invalid_password") {
          setBanner(ACCOUNT_LINK_MESSAGES.invalid_password);
          requestFocus("next");
        } else {
          // Erro de rede ou do servidor: o formulário fica como estava, para tentar de novo.
          setUnavailable(true);
        }
      }
      inFlight.current = false;
      setSubmitting(false);
    })();
  }, [kind, navigate, requestFocus, stage, values]);

  return {
    kind,
    stage,
    values,
    onChange,
    onSubmit,
    onGoToLogin,
    submitting,
    banner,
    unavailable,
    focusField,
  };
}

export function AccountLinkPage({ kind }: { readonly kind: AccountLinkKind }) {
  return <AccountLinkViewA model={useAccountLinkForm(kind)} />;
}
