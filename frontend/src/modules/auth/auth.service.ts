import { isMockMode } from "../../config/env";
import { mockSession, mockSessionForEmail } from "../../mocks/auth/context";
import {
  changePasswordWithJwt,
  confirmForcedEnrollment,
  loginWithJwt,
  logoutWithJwt,
  PasswordChangeError,
  postAccountLink,
  refreshWithJwt,
  SESSION_RENEWAL_TIMEOUT_MS,
  SessionRenewalUnavailableError,
  startForcedEnrollment,
  verifySecondFactorWithJwt,
  type PasswordChangeInput,
} from "./auth.adapter";
import {
  clearStoredAuthSession,
  getStoredAuthSession,
  getStoredRefreshToken,
  getStoredToken,
  rememberReplacedCredential,
  setStoredAuthSession,
  storeEntrySession,
  updateStoredAuthTokens,
} from "./auth.storage";
import type { AuthSession, LoginCredentials } from "./types";

let refreshPromise: Promise<AuthSession> | undefined;
let pendingSecondFactorChallenge: import("./types").SecondFactorChallenge | null = null;

export async function login(credentials: LoginCredentials): Promise<AuthSession> {
  if (isMockMode()) {
    await new Promise((resolve) => window.setTimeout(resolve, 450));

    if (!credentials.email || !credentials.password) {
      throw new Error("Credenciais obrigatórias");
    }

    // Perfil (plataforma/gestor/despacho/financeiro/admin/auditor) resolvido pelo e-mail.
    const session = mockSessionForEmail(credentials.email);
    storeEntrySession(session);
    return session;
  }

  const session = await loginWithJwt(credentials);
  storeEntrySession(session);

  return session;
}

export async function verifySecondFactor(challengeToken: string, code: string, trustBrowser = false): Promise<AuthSession> {
  const session = await verifySecondFactorWithJwt(challengeToken, code, trustBrowser);
  storeEntrySession(session);
  return session;
}

export { confirmForcedEnrollment, startForcedEnrollment };

export function storeCompletedSecondFactorSession(session: AuthSession): void {
  storeEntrySession(session);
}

export function holdSecondFactorChallenge(challenge: import("./types").SecondFactorChallenge): void {
  pendingSecondFactorChallenge = challenge;
}

export function takeSecondFactorChallenge(): import("./types").SecondFactorChallenge | null {
  const challenge = pendingSecondFactorChallenge;
  pendingSecondFactorChallenge = null;
  return challenge;
}

export async function refreshSession(): Promise<AuthSession> {
  if (isMockMode()) {
    // Mantém o perfil logado (não reverte para o usuário padrão).
    const current = getStoredAuthSession() ?? mockSession;
    setStoredAuthSession(current);
    return current;
  }

  refreshPromise ??= refreshStoredSession().finally(() => {
    refreshPromise = undefined;
  });

  return refreshPromise;
}

export async function logout(): Promise<void> {
  const refreshToken = getStoredRefreshToken();
  clearStoredAuthSession();

  if (!isMockMode() && refreshToken) {
    try {
      await logoutWithJwt(refreshToken);
    } catch {
      // Local logout must succeed even if the backend session is already gone.
    }
  }
}

/**
 * B-USERS-ACESSO-SEG (T1) — a pessoa troca a própria senha provisória. UMA requisição por tentativa (RQ-6: o adaptador
 * chama `fetch` direto, sem o refresh automático do cliente padrão). No 200 o backend revoga TODAS as sessões do par:
 * a sessão local é apagada aqui e a pessoa entra de novo com a senha nova. `onChanged` roda no MESMO passo, logo antes
 * de apagar, para a tela marcar o aviso no mesmo lote de renderização em que a sessão some. As senhas só passam por
 * memória: nada é gravado no navegador nem em log.
 */
export async function changeOwnPassword(
  input: PasswordChangeInput,
  options: { readonly onChanged?: () => void } = {},
): Promise<void> {
  const accessToken = getStoredToken();

  if (!accessToken) {
    throw new PasswordChangeError("session_expired");
  }

  await changePasswordWithJwt(accessToken, input);
  options.onChanged?.();
  clearStoredAuthSession();
}

export function getCurrentAuthState(): AuthSession | null {
  return getStoredAuthSession();
}

const SESSION_RENEWAL_LOCK = "renovacao-da-sessao";
// Maior que o prazo de uma renovação: se a aba da vez ficar sem resposta, ela solta a vez e a próxima ainda tenta.
const SESSION_RENEWAL_WAIT_MS = SESSION_RENEWAL_TIMEOUT_MS + 5_000;

/** A sessão é uma só para todas as abas, e a renovação também: uma aba por vez fala com o servidor. */
async function refreshStoredSession(): Promise<AuthSession> {
  const requested = getStoredAuthSession();
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;

  // Navegador sem esse recurso: cada aba renova a sua, como antes.
  if (!requested || !locks) return renewSession(requested);

  const waiting = new AbortController();
  const timer = setTimeout(() => waiting.abort(), SESSION_RENEWAL_WAIT_MS);

  try {
    return await locks.request(SESSION_RENEWAL_LOCK, { signal: waiting.signal }, () => {
      clearTimeout(timer);
      return renewSession(requested);
    });
  } catch (error) {
    // Com a vez, o cronômetro já foi desligado: só chega aqui abortado quem cansou de esperar.
    throw waiting.signal.aborted ? new SessionRenewalUnavailableError() : error;
  } finally {
    clearTimeout(timer);
  }
}

function isSameLogin(session: AuthSession | null, requested: AuthSession): session is AuthSession {
  return session !== null &&
    session.user.id === requested.user.id &&
    session.tenant?.id === requested.tenant?.id &&
    session.sessionId === requested.sessionId;
}

/** `requested` é a sessão de quando a renovação foi pedida; a guardada agora pode ser outra, ou nenhuma. */
async function renewSession(requested: AuthSession | null): Promise<AuthSession> {
  const current = getStoredAuthSession();

  // Saiu, entrou de novo ou trocou de organização durante a espera: não usa nem apaga a sessão que está lá.
  if (requested && !isSameLogin(current, requested)) {
    throw new Error("Resposta de renovação obsoleta.");
  }

  const refreshToken = current?.refreshToken;

  if (!current || !refreshToken) {
    clearStoredAuthSession();
    throw new Error("Sessão expirada. Faça login novamente.");
  }

  // Outra aba renovou durante a espera: aproveita, sem chamar o servidor.
  if (requested && refreshToken !== requested.refreshToken) {
    rememberReplacedCredential(requested);
    return current;
  }

  const result = await refreshWithJwt(refreshToken).then(
    (tokens) => ({ tokens }),
    (error: unknown) => ({ error }),
  );
  const stored = getStoredAuthSession();
  if (stored?.refreshToken !== refreshToken || !isSameLogin(stored, current)) {
    throw new Error("Resposta de renovação obsoleta.");
  }

  try {
    if ("error" in result) {
      throw result.error;
    }
    const session = updateStoredAuthTokens(result.tokens);

    if (!session) {
      throw new Error("Sessão local ausente.");
    }

    return session;
  } catch (error) {
    // Só a recusa do servidor encerra a sessão; ocupado, rede ou prazo não dizem nada sobre ela.
    if (!(error instanceof SessionRenewalUnavailableError)) clearStoredAuthSession();
    throw error;
  }
}

export { clearStoredAuthSession, getStoredAuthSession, getStoredToken, setStoredAuthSession };

// B-USUARIO-CONVITE-EMAIL (F4) — as duas portas públicas do link do e-mail. Cada página chama a SUA rota: o convite cria a
// senha (`/accept-invitation`), a recuperação troca a senha (`/reset-password`). Nenhuma sessão é criada aqui.
export function acceptInvitation(token: string, password: string): Promise<void> {
  return postAccountLink("/auth/invitations/accept", token, password);
}

export function completePasswordRecovery(token: string, password: string): Promise<void> {
  return postAccountLink("/auth/password-recovery/complete", token, password);
}

export function confirmEmailChange(token: string): Promise<void> {
  return postAccountLink("/auth/email-change/confirm", token, undefined);
}
