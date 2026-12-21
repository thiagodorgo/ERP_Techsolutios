import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import {
  ACCOUNT_LINK_MESSAGES,
  ACCOUNT_LINK_PASSWORD_MAX_LENGTH,
  AccountLinkError,
  PASSWORD_CONFIRMATION_MISMATCH_MESSAGE,
  type AccountLinkKind,
} from "../modules/auth/auth.adapter";
import { acceptInvitation, completePasswordRecovery } from "../modules/auth/auth.service";
import type { LoginNotice } from "./ChangePasswordPage";
import { AccountLinkViewA, type AccountLinkField, type AccountLinkViewModel } from "./account-link/AccountLinkViewA";

// B-USUARIO-CONVITE-EMAIL (F4) — CONTÊINER das páginas públicas que recebem o link do e-mail: `/accept-invitation`
// (criar a senha pelo convite) e `/reset-password` (nova senha pela recuperação). O link é `/<rota>#t=<token>`
// (`email-account-security-delivery.ts`). Tela-modelo: `pages/ChangePasswordPage.tsx` (monta UM modelo e entrega a uma
// view pura). Fora do shell e sem `ProtectedRoute`, como o login.
// Segurança (CA-11): o token é lido do fragmento UMA vez e, antes de qualquer requisição, sai da barra de endereço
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
};

/** O login já mostra este aviso (`LoginPage.tsx`, estado da navegação): "Senha alterada. Entre com a nova senha." */
const SUCCESS_NOTICE: LoginNotice = "senha-alterada";

const EMPTY_VALUES: Readonly<Record<AccountLinkField, string>> = { next: "", confirm: "" };

type Stage = "reading" | "form" | "invalid";

export function useAccountLinkForm(kind: AccountLinkKind): Omit<AccountLinkViewModel, "stage"> & { readonly stage: Stage } {
  const navigate = useNavigate();
  const link = useRef<{ read: boolean; token: string | null }>({ read: false, token: null });
  const inFlight = useRef(false);
  const [stage, setStage] = useState<Stage>("reading");
  const [values, setValues] = useState<Readonly<Record<AccountLinkField, string>>>(EMPTY_VALUES);
  const [banner, setBanner] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [focusField, setFocusField] = useState<AccountLinkViewModel["focusField"]>(null);

  // Primeiro efeito: lê o fragmento UMA vez (o StrictMode roda o efeito duas vezes; a 2ª leitura acharia o hash vazio e
  // mostraria "link inválido") e apaga o token da barra de endereço antes de qualquer requisição.
  useEffect(() => {
    if (link.current.read) return;
    link.current.read = true;
    const token = readLinkToken(window.location.hash);
    window.history.replaceState(null, "", window.location.pathname);
    link.current.token = token;
    if (token) {
      setStage("form");
    } else {
      setBanner(ACCOUNT_LINK_MESSAGES.invalid_link[kind]);
      setStage("invalid");
    }
  }, [kind]);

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
      setBanner(ACCOUNT_LINK_MESSAGES.invalid_link[kind]);
      setStage("invalid");
      return;
    }

    const problem = validateAccountLinkPassword(values);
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
        link.current.token = null;
        inFlight.current = false;
        navigate("/login", { replace: true, state: { aviso: SUCCESS_NOTICE } });
        return;
      } catch (error) {
        const failure = error instanceof AccountLinkError ? error.failure : "unavailable";
        if (failure === "invalid_link") {
          // O token não serve mais (vencido, usado ou trocado): some da memória e o formulário sai.
          link.current.token = null;
          setValues(EMPTY_VALUES);
          setBanner(ACCOUNT_LINK_MESSAGES.invalid_link[kind]);
          setStage("invalid");
        } else if (failure === "invalid_password") {
          setBanner(ACCOUNT_LINK_MESSAGES.invalid_password);
          requestFocus("next");
        } else {
          // Erro de rede ou do servidor: o formulário fica como estava, para tentar de novo.
          setBanner(ACCOUNT_LINK_MESSAGES.unavailable);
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
    focusField,
  };
}

export function AccountLinkPage({ kind }: { readonly kind: AccountLinkKind }) {
  const { stage, ...model } = useAccountLinkForm(kind);
  if (stage === "reading") return null;
  return <AccountLinkViewA model={{ ...model, stage }} />;
}
