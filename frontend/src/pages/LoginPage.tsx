import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";

import { PATIOSUL_LOGO_ALT, PATIOSUL_LOGO_LOGIN, PATIOSUL_LOGO_LOGIN_ESCURO, PATIOSUL_NOME, PATIOSUL_SLOGAN } from "../brand/patiosul";
import { PasswordInput } from "../components/ui";
import { isMockMode, readFrontendEnv } from "../config/env";
import {
  OWN_PASSWORD_CHANGED_NOTICE,
  PASSWORD_CHANGE_MESSAGES,
  PASSWORD_CHANGED_NOTICE,
  PASSWORD_CREATED_NOTICE,
  PASSWORD_RECOVERY_DELIVERY_OFF_NOTICE,
  PASSWORD_RECOVERY_REQUEST_ERROR_MESSAGE,
  PASSWORD_RECOVERY_SENT_NOTICE,
  requestPasswordRecovery,
  SecondFactorChallengeError,
  SecondFactorVerificationError,
} from "../modules/auth/auth.adapter";
import { confirmForcedEnrollment, startForcedEnrollment, storeCompletedSecondFactorSession, takeSecondFactorChallenge, verifySecondFactor } from "../modules/auth/auth.service";
import type { AuthSession, SecondFactorChallenge, SecondFactorEnrollment } from "../modules/auth/types";
import { platformStartPageGroups, resolveStartRoute } from "../modules/account/start-page";
import { isPlatformAdmin } from "../navigation/types";
import { useAuth } from "../providers/AuthProvider";
import type { LoginNotice } from "./ChangePasswordPage";
import { SecondFactorEnrollmentStep } from "./login/SecondFactorEnrollmentStep";
import { SecondFactorPasswordStep } from "./login/SecondFactorPasswordStep";
import { SecondFactorStep } from "./login/SecondFactorStep";

async function signedInDestination(session: AuthSession): Promise<string> {
  if (!isPlatformAdmin(session.user)) return "/select-context";
  const destinations = platformStartPageGroups(session.user).flatMap((group) => group.items.map((item) => item.path));
  const fallback = destinations.includes("/platform/tenants") ? "/platform/tenants" : destinations[0] ?? "/platform/tenants";
  if (!session.tenant?.id) return fallback;
  return resolveStartRoute({ token: session.accessToken, tenantId: session.tenant.id }, session.user, fallback, "platform");
}

// Login web · alvo: docs/claude-code-handoff/Login.dc.html (card único centrado).

/**
 * B-USERS-ACESSO-SEG (T1) — o desvio da sessão restrita, num ponto só (RQ-1: o mesmo teste `=== true` da rota
 * /change-password): quem entra com a senha provisória, ou chega aqui com essa sessão, vai para a troca de senha.
 */
function isPasswordChangeSession(session: AuthSession | null): boolean {
  return session?.mustChangePassword === true;
}

/** O aviso que a troca de senha deixa no estado da navegação (nunca na URL). */
function readLoginNotice(state: unknown): LoginNotice | null {
  const notice = state && typeof state === "object" ? (state as { aviso?: unknown }).aviso : undefined;
  return notice === "senha-alterada" || notice === "senha-propria-alterada" || notice === "senha-criada" || notice === "sessao-expirada" ? notice : null;
}

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { session: currentSession, signIn } = useAuth();
  const useMocks = isMockMode();
  const defaultTenantId = readFrontendEnv("VITE_DEFAULT_TENANT_ID", useMocks ? "ten-industrial-01" : "");
  const [tenantId] = useState(defaultTenantId);
  const [email, setEmail] = useState(useMocks ? "marina.costa@techsolutions.example" : "");
  const [password, setPassword] = useState(useMocks ? "operacao-demo" : "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<LoginNotice | null>(() => readLoginNotice(location.state));

  // B-SENHA-CONVITE (F4): o aviso já foi lido; sai do histórico para recarregar a página não o repetir.
  useEffect(() => {
    if (readLoginNotice(location.state)) navigate(location.pathname, { replace: true, state: null });
  }, [location.pathname, location.state, navigate]);
  const [challenge, setChallenge] = useState<SecondFactorChallenge | null>(() => takeSecondFactorChallenge());
  // O passe vale a partir da resposta do servidor; daqui sai o prazo escrito na tela do cadastro.
  const [challengeExpiresAt, setChallengeExpiresAt] = useState<number | null>(() => challenge ? Date.now() + challenge.expiresIn * 1000 : null);
  const [failure, setFailure] = useState<SecondFactorVerificationError["failure"] | null>(null);
  const [enrollment, setEnrollment] = useState<{ id: number; details: SecondFactorEnrollment } | null>(null);
  const nextEnrollmentId = useRef(0);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [completedSession, setCompletedSession] = useState<AuthSession | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [recoveryNotice, setRecoveryNotice] = useState("");
  const [recoveryDeliveryOff, setRecoveryDeliveryOff] = useState(false);

  async function authenticate() {
    setLoading(true);
    setError("");
    setNotice(null);
    try {
      const session = await signIn({ tenantId, email, password });
      if (isPasswordChangeSession(session)) {
        navigate("/change-password", { replace: true });
        return;
      }
      navigate(await signedInDestination(session));
    } catch (currentError) {
      if (currentError instanceof SecondFactorChallengeError) {
        setChallenge(currentError.challenge);
        setChallengeExpiresAt(Date.now() + currentError.challenge.expiresIn * 1000);
        if (currentError.challenge.purpose === "enroll") {
          try {
            const details = await startForcedEnrollment(currentError.challenge.challengeToken);
            setEnrollment({ id: ++nextEnrollmentId.current, details });
          } catch (enrollmentError) {
            setChallenge(null);
            setError(enrollmentError instanceof Error ? enrollmentError.message : "Não foi possível iniciar a confirmação.");
          }
        }
        return;
      }
      setError(currentError instanceof Error ? currentError.message : "Falha de autenticação. Verifique os dados e tente novamente.");
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void authenticate();
  }

  function openRecovery() {
    setError("");
    setRecoveryError("");
    setRecoveryNotice("");
    setRecoveryDeliveryOff(false);
    setRecovering(true);
  }

  async function sendRecovery() {
    if (!email.trim() || recoveryBusy) return;
    setRecoveryBusy(true);
    setRecoveryError("");
    setRecoveryNotice("");
    setRecoveryDeliveryOff(false);
    try {
      const result = await requestPasswordRecovery({ email: email.trim(), ...(tenantId ? { tenantId } : {}) });
      setRecoveryNotice(result.deliveryEnabled ? PASSWORD_RECOVERY_SENT_NOTICE : PASSWORD_RECOVERY_DELIVERY_OFF_NOTICE);
      setRecoveryDeliveryOff(!result.deliveryEnabled);
    } catch {
      setRecoveryError(PASSWORD_RECOVERY_REQUEST_ERROR_MESSAGE);
    } finally {
      setRecoveryBusy(false);
    }
  }

  function handleRecoverySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void sendRecovery();
  }

  if (isPasswordChangeSession(currentSession)) return <Navigate to="/change-password" replace />;

  async function confirmSecondFactor(code: string) {
    if (!challenge) return;
    setLoading(true);
    setError("");
    try {
      const session = await verifySecondFactor(challenge.challengeToken, code);
      window.location.assign(await signedInDestination(session));
    } catch (currentError) {
      setError(currentError instanceof Error ? currentError.message : "Não foi possível confirmar agora. Tente de novo.");
    } finally {
      setLoading(false);
    }
  }

  async function confirmEnrollment(code: string) {
    if (!challenge) return;
    setLoading(true);
    setError("");
    try {
      const result = await confirmForcedEnrollment(challenge.challengeToken, code);
      setCompletedSession(result.session);
      setRecoveryCodes(result.recoveryCodes);
      setEnrollment(null);
    } catch (currentError) {
      setFailure(currentError instanceof SecondFactorVerificationError ? currentError.failure : null);
      setError(currentError instanceof Error ? currentError.message : "Não foi possível confirmar agora. Tente de novo.");
    } finally {
      setLoading(false);
    }
  }

  /** Vencida a etapa, a chave não serve mais: sai da memória e a tela segue explicando como recomeçar. */
  function expireEnrollment() {
    setEnrollment(null);
    setFailure("expired");
  }

  function resetSecondFactor() {
    setChallenge(null);
    setEnrollment(null);
    setRecoveryCodes([]);
    setCompletedSession(null);
    setChallengeExpiresAt(null);
    setFailure(null);
    setError("");
  }

  // B-SEG-2FA-PASSE (F1) — a tela que não existia (lev2fa §1.6): o passe `enroll` vindo da TROCA DE PÁTIO
  // chega aqui sem cadastro iniciado; com a senha ATUAL o cadastro forçado começa (o servidor exige a senha
  // só nessa origem; o `login` segue iniciando o cadastro direto, no `catch`).
  async function startEnrollmentFromSwitch(currentPassword: string) {
    if (!challenge) return;
    setLoading(true);
    setError("");
    try {
      const details = await startForcedEnrollment(challenge.challengeToken, currentPassword);
      setEnrollment({ id: ++nextEnrollmentId.current, details });
    } catch (currentError) {
      setError(currentError instanceof Error ? currentError.message : "Não foi possível iniciar o cadastro.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="ps-login">
      {/* B-MARCA-LOGIN-SIDEBAR (fatia L) — alvo: docs/claude-code-handoff/screen-refs/login-patiosul.reference.html, nas 3 cores.
          A cor é o `data-tema` do elemento raiz (theme.boot.ts); esta tela só usa os tokens `--ps-*` (styles/marca.css). */}
      <section className="ps-login__marca" aria-label="Marca do sistema">
        <span className="ps-login__brasa" aria-hidden="true" />
        <img className="ps-login__logo ps-login__logo--amarelo" src={PATIOSUL_LOGO_LOGIN} width={709} height={259} alt={PATIOSUL_LOGO_ALT} />
        <img className="ps-login__logo ps-login__logo--escuro" src={PATIOSUL_LOGO_LOGIN_ESCURO} width={709} height={258} alt={PATIOSUL_LOGO_ALT} />
        <div className="ps-login__texto">
          <p className="ps-login__nome">{PATIOSUL_NOME}</p>
          <p className="ps-login__frase">{PATIOSUL_SLOGAN}</p>
        </div>
        <span className="ps-login__filete" aria-hidden="true" />
      </section>

      <div className="ps-login__entrada">
        <div className="ps-login__cartao">
          {challenge?.purpose === "verify" ? (
            <SecondFactorStep busy={loading} error={error} onConfirm={confirmSecondFactor} onBack={resetSecondFactor} />
          ) : challenge?.purpose === "enroll" && (enrollment || recoveryCodes.length > 0 || failure === "expired") ? (
            <SecondFactorEnrollmentStep
              key={enrollment?.id}
              enrollment={enrollment?.details ?? null}
              busy={loading}
              error={error}
              failure={failure}
              expiresAt={challengeExpiresAt}
              recoveryCodes={recoveryCodes}
              onConfirm={confirmEnrollment}
              onBack={resetSecondFactor}
              onExpired={expireEnrollment}
              onFinish={() => {
                if (!completedSession) return;
                storeCompletedSecondFactorSession(completedSession);
                void signedInDestination(completedSession).then((path) => window.location.assign(path));
              }}
            />
          ) : challenge?.purpose === "enroll" && challenge.origin === "tenant_switch" ? (
            <SecondFactorPasswordStep busy={loading} error={error} onContinue={startEnrollmentFromSwitch} onBack={resetSecondFactor} />
          ) : (
          <>
          <h1 className="ps-login__titulo">{recovering ? "Recuperar acesso" : "Entrar"}</h1>
          <p className="ps-login__sub">{recovering ? (!recoveryNotice ? "Digite o seu e-mail para receber o link" : recoveryDeliveryOff ? "Peça ao administrador a redefinição do seu acesso" : "Confira a sua caixa de entrada") : "Acesse sua organização"}</p>

          {!recovering && useMocks ? (
            <div className="ps-login__faixa ps-login__faixa--aviso" data-faixa="demonstracao">
              <TriangleAlert size={16} aria-hidden="true" />
              <p>Ambiente de demonstração · dados fictícios. Use qualquer e-mail e senha para entrar.</p>
            </div>
          ) : null}

          {/* B-USERS-ACESSO-SEG (T1) — os avisos da troca de senha, agora nas faixas da marca. */}
          {!recovering && (notice === "senha-alterada" || notice === "senha-propria-alterada") ? (
            <div role="status" data-aviso="senha-alterada" className="ps-login__faixa ps-login__faixa--ok">
              <CircleCheck size={16} aria-hidden="true" />
              <p>{notice === "senha-propria-alterada" ? OWN_PASSWORD_CHANGED_NOTICE : PASSWORD_CHANGED_NOTICE}</p>
            </div>
          ) : null}
          {!recovering && notice === "senha-criada" ? (
            <div role="status" data-aviso="senha-criada" className="ps-login__faixa ps-login__faixa--ok">
              <CircleCheck size={16} aria-hidden="true" />
              <p>{PASSWORD_CREATED_NOTICE}</p>
            </div>
          ) : null}
          {!recovering && notice === "sessao-expirada" ? (
            <div role="alert" data-aviso="sessao-expirada" className="ps-login__faixa">
              <CircleAlert size={16} aria-hidden="true" />
              <p>{PASSWORD_CHANGE_MESSAGES.session_expired}</p>
            </div>
          ) : null}

          {!recovering && error ? (
            <div role="alert" data-faixa="erro" className="ps-login__faixa">
              <CircleAlert size={16} aria-hidden="true" />
              <p>{error}</p>
            </div>
          ) : null}

          {recovering ? (
            <div id="login-esqueci-recuperacao">
              {recoveryError ? (
                <div role="alert" data-faixa="erro" className="ps-login__faixa">
                  <CircleAlert size={16} aria-hidden="true" />
                  <p>{recoveryError}</p>
                </div>
              ) : null}
              {recoveryNotice ? (
                recoveryDeliveryOff ? (
                  <div role="status" data-aviso="recuperacao" className="ps-login__faixa ps-login__faixa--aviso">
                    <TriangleAlert size={16} aria-hidden="true" />
                    <p>{recoveryNotice}</p>
                  </div>
                ) : (
                  <div role="status" data-aviso="recuperacao" className="ps-login__faixa ps-login__faixa--ok">
                    <CircleCheck size={16} aria-hidden="true" />
                    <p>{recoveryNotice}</p>
                  </div>
                )
              ) : (
                <form className="ps-login__form" onSubmit={handleRecoverySubmit}>
                  <div className="ps-login__campo">
                    <label className="ps-login__rotulo" htmlFor="recuperar-email">
                      E-mail
                    </label>
                    <input
                      id="recuperar-email"
                      className="ps-login__input"
                      type="email"
                      autoComplete="email"
                      placeholder="usuario@empresa.com.br"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </div>
                  <button type="submit" className="ps-login__botao" disabled={recoveryBusy} aria-busy={recoveryBusy ? true : undefined}>
                    {recoveryBusy ? <span className="ps-login__giro" aria-hidden="true" /> : null}
                    <span>{recoveryBusy ? "Enviando…" : "Enviar link"}</span>
                  </button>
                </form>
              )}
            </div>
          ) : (
            <form className="ps-login__form" onSubmit={handleSubmit}>
              <div className="ps-login__campo">
                <label className="ps-login__rotulo" htmlFor="login-email">
                  E-mail
                </label>
                <input
                  id="login-email"
                  className="ps-login__input"
                  type="email"
                  autoComplete="email"
                  placeholder="usuario@empresa.com.br"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div className="ps-login__campo">
                <PasswordInput
                  label="Senha"
                  id="login-password"
                  className="ps-login__input"
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
              <button type="submit" className="ps-login__botao" disabled={loading} aria-busy={loading ? true : undefined}>
                {loading ? <span className="ps-login__giro" aria-hidden="true" /> : null}
                <span>{loading ? "Entrando…" : "Entrar"}</span>
              </button>
            </form>
          )}

          {/* B-FECHA-M11-05R — o mesmo botão abre e fecha a recuperação: sempre visível, `aria-expanded` reflete o
              modo e `aria-controls` aponta para a região que abre. Em "Voltar ao login", ele recolhe. */}
          <div className="ps-login__linha-link">
            <button
              type="button"
              className="ps-login__esqueci"
              aria-expanded={recovering}
              aria-controls="login-esqueci-recuperacao"
              onClick={() => {
                if (recovering) {
                  setRecovering(false);
                  setRecoveryError("");
                  setRecoveryNotice("");
                  setRecoveryDeliveryOff(false);
                } else {
                  openRecovery();
                }
              }}
            >
              {recovering ? "Voltar ao login" : "Esqueci minha senha"}
            </button>
          </div>
          </>
          )}

          <p className="ps-login__rodape">© {PATIOSUL_NOME}</p>
        </div>
      </div>
    </main>
  );
}
