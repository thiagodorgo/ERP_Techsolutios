import type { AuthSession } from "./types";
import type { AuthTokenUpdate } from "./types";

export const authSessionStorageKey = "erp-techsolutions.auth-session";
export const authSessionChangedEvent = "erp-techsolutions.auth-session-changed";
export const tenantContextClearedEvent = "erp-techsolutions.tenant-context-cleared";
/** O servidor recusou o pedido porque o prazo dos dados pessoais passou. */
export const personalDataRestrictedEvent = "session:personal-data-restricted";
const tenantContextStorageKey = "erp-techsolutions.active-context";

type SessionOwner = Pick<AuthSession, "user" | "tenant">;
let previousRefreshCredential: { token: string; owner: SessionOwner } | undefined;

/** Identifica a pessoa e a organização da credencial substituída na última renovação desta aba. */
export function getPreviousRefreshOwner(token: string): SessionOwner | undefined {
  return previousRefreshCredential?.token === token ? previousRefreshCredential.owner : undefined;
}

/** Outra aba renovou: o token que esta aba ainda usa passa a ser reconhecido como o anterior da mesma pessoa. */
export function rememberReplacedCredential({ accessToken, user, tenant }: AuthSession): void {
  previousRefreshCredential = { token: accessToken, owner: { user, tenant } };
}

export function getStoredAuthSession(): AuthSession | null {
  const stored = window.localStorage.getItem(authSessionStorageKey);

  if (!stored) {
    return null;
  }

  try {
    return JSON.parse(stored) as AuthSession;
  } catch {
    clearStoredAuthSession();
    return null;
  }
}

export function setStoredAuthSession(session: AuthSession): void {
  window.localStorage.setItem(authSessionStorageKey, JSON.stringify(session));
  notifyAuthSessionChanged();
}

export function clearStoredAuthSession(): void {
  previousRefreshCredential = undefined;
  window.localStorage.removeItem(authSessionStorageKey);
  window.localStorage.removeItem(tenantContextStorageKey);
  notifyAuthSessionChanged();
  window.dispatchEvent(new Event(tenantContextClearedEvent));
}

/** Apaga só a organização da tela, nesta aba e (pelo evento do navegador) nas outras. */
export function clearStoredTenantContext(): void {
  window.localStorage.removeItem(tenantContextStorageKey);
  window.dispatchEvent(new Event(tenantContextClearedEvent));
}

/**
 * Toda ENTRADA (senha, segundo fator, cadastro do segundo fator): a organização da tela cai ANTES de a sessão nova existir.
 * A ordem importa: a outra aba recebe primeiro "sem organização" e só depois a sessão nova, e nunca vê as duas misturadas.
 * A renovação da sessão continua em `setStoredAuthSession`; a troca de organização também (quem troca grava a nova a seguir).
 */
export function storeEntrySession(session: AuthSession): void {
  previousRefreshCredential = undefined;
  clearStoredTenantContext(); // ENTRADA-NOVA
  setStoredAuthSession(session);
}

export function getStoredToken(): string | null {
  return getStoredAuthSession()?.accessToken ?? null;
}

export function getStoredRefreshToken(): string | null {
  return getStoredAuthSession()?.refreshToken ?? null;
}

export function setStoredToken(token: string): void {
  const session = getStoredAuthSession();

  if (!session) {
    return;
  }

  setStoredAuthSession({
    ...session,
    accessToken: token,
  });
}

export function updateStoredAuthTokens(tokens: AuthTokenUpdate): AuthSession | null {
  const session = getStoredAuthSession();

  if (!session) {
    return null;
  }

  const nextSession: AuthSession = {
    ...session,
    accessToken: tokens.accessToken,
    tokenType: tokens.tokenType,
    expiresAt: tokens.expiresAt,
    refreshToken: tokens.refreshToken ?? session.refreshToken,
    refreshExpiresAt: tokens.refreshExpiresAt ?? session.refreshExpiresAt,
    sessionId: tokens.sessionId ?? session.sessionId,
  };

  rememberReplacedCredential(session);
  setStoredAuthSession(nextSession);

  return nextSession;
}

export function clearStoredToken(): void {
  clearStoredAuthSession();
}

function notifyAuthSessionChanged(): void {
  window.dispatchEvent(new Event(authSessionChangedEvent));
}
