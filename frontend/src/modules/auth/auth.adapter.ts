import { readFrontendEnv } from "../../config/env";
import { readPersonalData } from "../personal-data/personal-data";
import { ACCESS_PROFILE_LABELS } from "../users/access-profile-labels";
import type { AuthSession, AuthTenant, AuthTokenUpdate, AuthUser, LoginCredentials, SecondFactorChallenge, SecondFactorEnrollment, UserRole } from "./types";

type LoginApiResponse = {
  readonly data: {
    readonly authenticated: boolean;
    readonly access_token?: string;
    readonly accessToken?: string;
    readonly refresh_token?: string;
    readonly refreshToken?: string;
    readonly token_type?: "Bearer";
    readonly tokenType?: "Bearer";
    readonly expires_in?: number;
    readonly expiresIn?: number;
    readonly refresh_expires_at?: string;
    readonly refreshExpiresAt?: string;
    readonly session_id?: string;
    readonly sessionId?: string;
    readonly user: {
      readonly id: string;
      readonly tenant_id: string;
      readonly email: string;
      readonly name: string;
      readonly status: string;
    };
    readonly tenant: {
      readonly id: string;
      readonly name: string;
    };
    readonly roles: readonly {
      readonly id: string;
      readonly key: string;
      readonly name: string;
    }[];
    // Permissões efetivas resolvidas pelo backend (fonte de verdade do catálogo).
    // Quando presente, o frontend a usa em vez do mapa role→permissão hardcoded.
    readonly permissions?: readonly string[];
    // B-USERS-ACESSO-SEG (F2 do backend) — sempre presente no backend novo: `true` = sessão restrita da senha
    // provisória (papéis e permissões vazios, token que só troca a senha).
    readonly must_change_password?: boolean;
    readonly personalData?: unknown;
  };
};

type RefreshApiResponse = {
  readonly data: {
    readonly access_token?: string;
    readonly accessToken?: string;
    readonly refresh_token?: string;
    readonly refreshToken?: string;
    readonly token_type?: "Bearer";
    readonly tokenType?: "Bearer";
    readonly expires_in?: number;
    readonly expiresIn?: number;
    readonly refresh_expires_at?: string;
    readonly refreshExpiresAt?: string;
    readonly session_id?: string;
    readonly sessionId?: string;
  };
};

export async function loginWithJwt(credentials: LoginCredentials): Promise<AuthSession> {
  const response = await fetch(`${apiBaseUrl()}/auth/login`, {
    method: "POST",
    // O cookie "Confiar neste navegador por 30 dias": só a entrada, a confirmação do código e a troca de organização o usam.
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      tenantId: credentials.tenantId,
      email: credentials.email,
      password: credentials.password,
    }),
  });

  if (!response.ok) {
    // B-O6R-01 — o login sem organização ganhou códigos novos (409 TENANT_SELECTION_REQUIRED,
    // 400 TENANT_ID_REQUIRED, 429 RATE_LIMITED); o corpo de erro carrega o código que distingue
    // os dois 400. Falha na leitura do corpo → mapeamento só por status.
    let errorCode: string | undefined;
    let errorBody: SecondFactorErrorBody | undefined;

    try {
      errorBody = ((await response.json()) as { error?: SecondFactorErrorBody }).error;
      errorCode = errorBody?.code;
    } catch {
      errorCode = undefined;
    }

    const challenge = readSecondFactorChallenge(errorBody);
    if (response.status === 401 && challenge) throw new SecondFactorChallengeError(challenge);
    throw new Error(readLoginErrorMessage(response.status, errorCode, errorBody?.reason));
  }

  const payload = (await response.json()) as LoginApiResponse;

  if (!payload.data.authenticated) {
    throw new Error("Não foi possível autenticar com a API.");
  }

  return mapLoginResponse(payload);
}

type SecondFactorErrorBody = {
  readonly code?: string;
  readonly reason?: string;
  readonly challenge_token?: string;
  readonly challenge_expires_in?: number;
  readonly methods?: readonly ("totp" | "recovery_code")[];
  readonly challenge_origin?: string;
};

export class SecondFactorChallengeError extends Error {
  constructor(readonly challenge: SecondFactorChallenge) {
    super(challenge.purpose === "verify" ? "Confirme o segundo fator para continuar." : "Proteja sua conta para continuar.");
    this.name = "SecondFactorChallengeError";
  }
}

export class SecondFactorVerificationError extends Error {
  constructor(readonly failure: "invalid_code" | "wrong_password" | "temporary_password_expired" | "expired" | "locked" | "rate_limited" | "unavailable") {
    super(secondFactorMessage(failure));
    this.name = "SecondFactorVerificationError";
  }
}

export function readSecondFactorChallenge(error?: SecondFactorErrorBody): SecondFactorChallenge | null {
  if ((error?.code !== "MFA_REQUIRED" && error?.code !== "MFA_ENROLLMENT_REQUIRED") ||
      !error.challenge_token || typeof error.challenge_expires_in !== "number") return null;
  return {
    challengeToken: error.challenge_token,
    purpose: error.code === "MFA_REQUIRED" ? "verify" : "enroll",
    expiresIn: error.challenge_expires_in,
    methods: error.methods ?? [],
    origin: error.challenge_origin === "tenant_switch" ? "tenant_switch" : "login",
  };
}

function secondFactorMessage(failure: SecondFactorVerificationError["failure"]): string {
  if (failure === "invalid_code") return "O código informado não confere.";
  if (failure === "wrong_password") return "A senha não confere.";
  if (failure === "temporary_password_expired") return "Sua senha provisória venceu. Peça uma nova ao administrador da sua organização.";
  if (failure === "expired") return "O tempo para confirmar acabou. Entre de novo.";
  if (failure === "locked") return "Muitas tentativas. Tente de novo em 15 minutos.";
  if (failure === "rate_limited") return "Muitas tentativas. Aguarde alguns minutos e tente novamente.";
  return "Não foi possível confirmar agora. Tente de novo.";
}

async function secondFactorRequest(
  path: string,
  body: Record<string, string | boolean>,
  credentials?: RequestCredentials,
): Promise<Response> {
  return fetch(`${apiBaseUrl()}${path}`, {
    method: "POST",
    ...(credentials ? { credentials } : {}),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function readSecondFactorFailure(response: Response): Promise<never> {
  const body = await response.json().catch(() => null) as { error?: SecondFactorErrorBody } | null;
  const code = body?.error?.code;
  const reason = body?.error?.reason;
  if (response.status === 423) throw new SecondFactorVerificationError("locked");
  if (response.status === 429) throw new SecondFactorVerificationError("rate_limited");
  if (code === "invalid_or_expired_challenge") throw new SecondFactorVerificationError("expired");
  if (reason === "invalid_credentials") throw new SecondFactorVerificationError("wrong_password");
  if (reason === "temporary_password_expired") throw new SecondFactorVerificationError("temporary_password_expired");
  if (code === "invalid_mfa_code" || reason === "invalid_mfa_code") throw new SecondFactorVerificationError("invalid_code");
  throw new SecondFactorVerificationError("unavailable");
}

export async function verifySecondFactorWithJwt(challengeToken: string, code: string, trustBrowser = false): Promise<AuthSession> {
  const response = await secondFactorRequest(
    "/auth/mfa/verify",
    { challengeToken, code, ...(trustBrowser ? { trustBrowser } : {}) },
    "include",
  );
  if (!response.ok) return readSecondFactorFailure(response);
  return mapLoginResponse((await response.json()) as LoginApiResponse);
}

export async function startForcedEnrollment(challengeToken: string, password?: string): Promise<SecondFactorEnrollment> {
  // B-SEG-2FA-PASSE (F1) — o cadastro vindo da TROCA DE PÁTIO envia a senha atual junto; o caminho do login
  // (senha acabada de provar) segue sem ela.
  const body: Record<string, string> = { challengeToken };
  if (password) body.password = password;
  const response = await secondFactorRequest("/auth/mfa/challenge/enroll", body);
  if (!response.ok) return readSecondFactorFailure(response);
  const payload = await response.json() as { data: { secret: string; otpauth_uri: string } };
  return { secret: payload.data.secret, otpauthUri: payload.data.otpauth_uri };
}

export async function confirmForcedEnrollment(challengeToken: string, code: string): Promise<{ session: AuthSession; recoveryCodes: string[] }> {
  const response = await secondFactorRequest("/auth/mfa/challenge/confirm", { challengeToken, code });
  if (!response.ok) return readSecondFactorFailure(response);
  const body = await response.json() as LoginApiResponse & { data: { recovery_codes?: string[] } };
  return { session: mapLoginResponse(body), recoveryCodes: body.data.recovery_codes ?? [] };
}

/** Prazo da renovação: vencido, ela solta a vez para as outras abas e a sessão fica como está. */
export const SESSION_RENEWAL_TIMEOUT_MS = 30_000;
export const SYSTEM_BUSY_MESSAGE = "O sistema está ocupado. Tente de novo.";

/** A renovação não teve resposta que valha (servidor ocupado, rede ou prazo). Não diz nada sobre a sessão: ela fica. */
export class SessionRenewalUnavailableError extends Error {
  constructor() {
    super(SYSTEM_BUSY_MESSAGE);
    this.name = "SessionRenewalUnavailableError";
  }
}

/** Só 400, 401 e 403 são recusa da sessão; todo o resto é `SessionRenewalUnavailableError`. */
export async function refreshWithJwt(refreshToken: string): Promise<AuthTokenUpdate> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SESSION_RENEWAL_TIMEOUT_MS);

  try {
    const response = await fetch(`${apiBaseUrl()}/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        refreshToken,
      }),
      signal: controller.signal,
    });

    if (response.ok) return mapTokenUpdate((await response.json()) as RefreshApiResponse);
    if (![400, 401, 403].includes(response.status)) throw new SessionRenewalUnavailableError();
  } catch {
    // Rede caída, prazo vencido, servidor ocupado ou resposta ilegível.
    throw new SessionRenewalUnavailableError();
  } finally {
    clearTimeout(timer);
  }

  throw new Error("Sessão expirada. Faça login novamente.");
}

export async function logoutWithJwt(refreshToken: string): Promise<void> {
  await fetch(`${apiBaseUrl()}/auth/logout`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      refreshToken,
    }),
  });
}

// ============================ B-USERS-ACESSO-SEG (T1) — troca da senha provisória ============================
// Contrato: `POST /api/v1/auth/password` com `{currentPassword, newPassword}`; o 200 revoga TODAS as sessões do par.
// RQ-6: `fetch` direto, com o `Authorization` da sessão guardada, na forma de `loginWithJwt` e `refreshWithJwt` — NUNCA
// pelo `apiRequest`, que repete a chamada depois de um refresh no 401 e contaria 2 tentativas erradas da provisória no
// bloqueio. A mensagem do servidor nunca vai à tela (vem em inglês e pode vir crua): o texto sai do mapa fixo de T.1,
// por `status` e `reason`.

export type PasswordChangeInput = {
  readonly currentPassword: string;
  readonly newPassword: string;
};

export type PasswordChangeFailure =
  | "invalid_payload"
  | "invalid_new_password"
  | "invalid_credentials"
  | "session_expired"
  | "user_inactive"
  | "credential_unavailable"
  | "account_locked"
  | "unavailable";

/** Mapa fixo de T.1 (plano do conserto do #527): PT-BR de negócio, sem termo técnico, sem eco do servidor. */
export const PASSWORD_CHANGE_MESSAGES: Readonly<Record<PasswordChangeFailure, string>> = {
  invalid_payload: "Preencha todos os campos.",
  invalid_new_password: "A nova senha precisa ter pelo menos 8 caracteres e ser diferente do seu e-mail e da senha provisória.",
  invalid_credentials: "A senha provisória não confere.",
  session_expired: "Sua sessão expirou. Entre de novo com a senha provisória.",
  user_inactive: "Seu acesso está desativado. Fale com o administrador da sua organização.",
  credential_unavailable: "Não foi possível trocar a senha por aqui. Fale com o administrador da sua organização.",
  account_locked: "Conta bloqueada por tentativas. Fale com o administrador da sua organização.",
  unavailable: "Não foi possível trocar a senha agora. Tente de novo.",
};

/** Validação local da referência aprovada: a confirmação só o cliente confere (o servidor não a recebe). */
export const PASSWORD_CONFIRMATION_MISMATCH_MESSAGE = "A confirmação não é igual à nova senha.";

export const PASSWORD_CHANGE_SESSION_WARNING =
  "Você vai sair dos aparelhos, inclusive deste, nas organizações em que a nova senha passar a valer. Onde você usa outra senha, nada muda.";
export const OWN_PASSWORD_CHANGED_NOTICE =
  "Senha alterada. Você saiu dos aparelhos nas organizações em que a nova senha passou a valer. Onde você usa outra senha, nada mudou. Entre de novo com a nova senha.";
/** Aviso do login depois da recuperação de senha. */
export const PASSWORD_CHANGED_NOTICE = "Senha alterada. Entre com a nova senha.";

/** B-SENHA-CONVITE (F4) — aviso do login depois de criar a senha pelo convite. */
export const PASSWORD_CREATED_NOTICE = "Senha criada. Entre com a sua senha.";

/**
 * A regra do servidor, espelhada (T.1): pelo menos 8 caracteres e diferente do e-mail sem diferenciar maiúsculas
 * (`validateLocalPassword`), e diferente da senha atual por comparação exata. Quem decide é o backend.
 */
export function newPasswordRuleChecks(newPassword: string, currentPassword: string, email: string) {
  const normalizedEmail = email.trim().toLowerCase();

  return {
    longEnough: newPassword.length >= 8,
    differsFromEmail: !normalizedEmail || newPassword.trim().toLowerCase() !== normalizedEmail,
    differsFromCurrent: newPassword !== currentPassword,
  } as const;
}

/** Prazo da troca: "tempo esgotado" do mapa de T.1 vira o texto genérico, nunca um botão girando para sempre. */
export const PASSWORD_CHANGE_TIMEOUT_MS = 30_000;

/** Corpo de erro do backend (`{ error: { code, reason, message } }`). `message` nunca vai à tela. */
export type PasswordChangeErrorBody = {
  readonly code?: string;
  readonly reason?: string;
  readonly message?: string;
};

export class PasswordChangeError extends Error {
  constructor(
    readonly failure: PasswordChangeFailure,
    message: string = PASSWORD_CHANGE_MESSAGES[failure],
  ) {
    super(message);
    this.name = "PasswordChangeError";
  }
}

/**
 * Classifica a resposta da troca. Fora do mapa de T.1: 401 com outro motivo (inclusive o `INVALID_TOKEN`, que só tem
 * `code`) é sessão vencida, porque tentar de novo com o token morto não resolve; 423 vale pelo status; todo o resto
 * (400/403 com outro motivo, 404, 429, 5xx, rede, prazo) é o texto genérico.
 */
export function classifyPasswordChangeFailure(status: number, body?: PasswordChangeErrorBody): PasswordChangeFailure {
  const reason = body?.reason;

  if (status === 400 && reason === "invalid_payload") return "invalid_payload";
  if (status === 400 && reason === "invalid_new_password") return "invalid_new_password";
  if (status === 401) return reason === "invalid_credentials" ? "invalid_credentials" : "session_expired";
  if (status === 403 && reason === "user_inactive") return "user_inactive";
  if (status === 403 && reason === "credential_unavailable") return "credential_unavailable";
  if (status === 423) return "account_locked";

  return "unavailable";
}

/** O texto fixo da resposta (status 0 = sem resposta: rede ou prazo). */
export function readPasswordChangeErrorMessage(status: number, body?: PasswordChangeErrorBody): string {
  return PASSWORD_CHANGE_MESSAGES[classifyPasswordChangeFailure(status, body)];
}

export async function changePasswordWithJwt(
  accessToken: string,
  input: PasswordChangeInput,
  options: { readonly timeoutMs?: number } = {},
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? PASSWORD_CHANGE_TIMEOUT_MS);

  try {
    let response: Response;

    try {
      response = await fetch(`${apiBaseUrl()}/auth/password`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          currentPassword: input.currentPassword,
          newPassword: input.newPassword,
        }),
        signal: controller.signal,
      });
    } catch {
      // Rede caída ou prazo vencido: o texto genérico, nunca o erro cru.
      throw new PasswordChangeError("unavailable", readPasswordChangeErrorMessage(0));
    }

    if (response.ok) return;

    const body = await readPasswordChangeErrorBody(response);
    throw new PasswordChangeError(
      classifyPasswordChangeFailure(response.status, body),
      readPasswordChangeErrorMessage(response.status, body),
    );
  } finally {
    clearTimeout(timer);
  }
}

// B-USUARIO-CONVITE-EMAIL (F4) — as páginas públicas do link do e-mail (`/accept-invitation` e `/reset-password`).
// Sem sessão: a posse do token, que já carrega a organização, é a credencial. A mensagem do servidor nunca vai à tela; o
// texto vem deste mapa fixo, por status e motivo (CA-11, CA-12, CA-13).

export type AccountLinkKind = "invitation" | "recovery" | "email-change";

export type AccountLinkFailure = "invalid_link" | "invalid_password" | "unavailable";

/** Regra do servidor (`consumePassword`): de 8 a 256 caracteres e diferente do e-mail da conta. */
export const ACCOUNT_LINK_PASSWORD_MAX_LENGTH = 256;

export const ACCOUNT_LINK_MESSAGES = {
  invalid_link: {
    invitation: "Link inválido ou vencido. Peça um novo convite ao administrador.",
    recovery: "Link inválido ou vencido. Peça uma nova recuperação ao administrador.",
    "email-change": "Link inválido ou vencido. Peça uma nova alteração ao administrador.",
  },
  invalid_password: "A senha precisa ter pelo menos 8 caracteres e ser diferente do seu e-mail.",
  missing_fields: "Preencha os dois campos.",
  unavailable: "Não foi possível concluir agora. Tente de novo.",
} as const;

export class AccountLinkError extends Error {
  constructor(readonly failure: AccountLinkFailure) {
    super(failure);
    this.name = "AccountLinkError";
  }
}

/** 400 com o motivo do token ou da senha; todo o resto (429, 5xx, rede, prazo, corpo ilegível) é o texto genérico. */
export function classifyAccountLinkFailure(status: number, body?: PasswordChangeErrorBody): AccountLinkFailure {
  if (status === 400 && body?.reason === "invalid_or_expired_token") return "invalid_link";
  if (status === 400 && body?.reason === "invalid_password") return "invalid_password";
  return "unavailable";
}

/**
 * UMA requisição por tentativa, anônima (sem `Authorization` nem organização), com prazo. O token e a senha vão só no
 * corpo; nada é guardado no navegador.
 */
export async function postAccountLink(
  path: string,
  token: string,
  password: string | undefined,
  options: { readonly timeoutMs?: number } = {},
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? PASSWORD_CHANGE_TIMEOUT_MS);

  try {
    let response: Response;

    try {
      response = await fetch(`${apiBaseUrl()}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, ...(password === undefined ? {} : { password }) }),
        signal: controller.signal,
      });
    } catch {
      throw new AccountLinkError("unavailable");
    }

    if (response.ok) return;

    throw new AccountLinkError(classifyAccountLinkFailure(response.status, await readPasswordChangeErrorBody(response)));
  } finally {
    clearTimeout(timer);
  }
}

// B-FECHA-M11-05R (F2) — "esqueci a senha" só com o e-mail. UMA requisição anônima por envio. A rota responde
// sempre 202 (anti-enumeração) e devolve o estado da entrega, para a tela dizer a verdade quando o envio está
// desligado em vez de mandar esperar um e-mail que não vem.
export const PASSWORD_RECOVERY_SENT_NOTICE =
  "Se este e-mail estiver cadastrado, você vai receber em alguns minutos um link para criar uma senha nova. O link vale por 30 minutos. Se não chegar, peça ao administrador da sua organização.";
export const PASSWORD_RECOVERY_DELIVERY_OFF_NOTICE =
  "O envio do link por e-mail ainda não está disponível. Peça ao administrador da sua organização para redefinir o seu acesso.";
export const PASSWORD_RECOVERY_REQUEST_ERROR_MESSAGE = "Não foi possível enviar agora. Tente novamente.";

export type PasswordRecoveryRequestInput = {
  readonly email: string;
  readonly tenantId?: string;
};

export type PasswordRecoveryRequestResult = {
  readonly deliveryEnabled: boolean;
};

export async function requestPasswordRecovery(
  input: PasswordRecoveryRequestInput,
): Promise<PasswordRecoveryRequestResult> {
  const response = await fetch(`${apiBaseUrl()}/auth/password-recovery/request`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: input.email,
      ...(input.tenantId ? { tenantId: input.tenantId } : {}),
    }),
  });

  if (!response.ok) {
    throw new Error(PASSWORD_RECOVERY_REQUEST_ERROR_MESSAGE);
  }

  const payload = (await response.json()) as { data?: { delivery_enabled?: boolean } };
  return { deliveryEnabled: payload.data?.delivery_enabled === true };
}

async function readPasswordChangeErrorBody(response: Response): Promise<PasswordChangeErrorBody> {
  try {
    const parsed: unknown = await response.json();
    const error = parsed && typeof parsed === "object" ? (parsed as { error?: unknown }).error : undefined;

    if (!error || typeof error !== "object") return {};

    const field = (key: "code" | "reason" | "message"): string | undefined => {
      const value = (error as Record<string, unknown>)[key];
      return typeof value === "string" ? value : undefined;
    };

    return { code: field("code"), reason: field("reason"), message: field("message") };
  } catch {
    // Corpo vazio, não-JSON ou cortado pelo prazo: classifica só pelo status.
    return {};
  }
}

function apiBaseUrl(): string {
  return readFrontendEnv("VITE_API_BASE_URL", "/api/v1");
}

function mapLoginResponse(payload: LoginApiResponse): AuthSession {
  const tokens = mapTokenUpdate(payload);
  const backendRoles = payload.data.roles.map((role) => role.key);
  // Prefere as permissões REAIS do backend (catálogo); só cai no mapa por papel
  // quando o backend não as envia (retrocompatível com respostas antigas/mock).
  const backendPermissions = payload.data.permissions ?? [];
  const permissions = backendPermissions.length > 0
    ? resolveFrontendPermissionsFromBackend(backendPermissions)
    : resolveFrontendPermissions(backendRoles);
  const roles = resolveFrontendRoles(backendRoles);
  const tenant: AuthTenant = {
    id: payload.data.tenant.id,
    name: payload.data.tenant.name,
  };
  const user: AuthUser = {
    id: payload.data.user.id,
    name: payload.data.user.name,
    email: payload.data.user.email,
    cognitoSubject: `local:${payload.data.user.id}`,
    roles,
    backendRoles,
    permissions,
    status: payload.data.user.status === "inactive" ? "inactive" : "active",
  };

  return {
    provider: "local-jwt",
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    tokenType: tokens.tokenType,
    expiresAt: tokens.expiresAt,
    refreshExpiresAt: tokens.refreshExpiresAt,
    sessionId: tokens.sessionId,
    tenant,
    user,
    // RQ-1 — a falha fechada mora SÓ aqui, sobre a resposta do login: campo ausente ou diferente de `false` vira sessão
    // restrita. O portão do backend é a trava (P-SESSAO-RESTRITA); a web só leva a pessoa à troca de senha.
    mustChangePassword: payload.data.must_change_password !== false,
    personalData: readPersonalData(payload.data.personalData),
  };
}

/** A sessão nova que o servidor devolve a quem completou os dados: troca o token e o acesso sem sair do sistema. */
export function applyIssuedSession(
  current: AuthSession,
  issued: { readonly accessToken: string; readonly expiresIn: number; readonly roles: readonly string[]; readonly permissions: readonly string[]; readonly must_change_password: boolean },
): AuthSession {
  const backendRoles = [...issued.roles];
  const permissions = issued.permissions.length > 0
    ? resolveFrontendPermissionsFromBackend(issued.permissions)
    : resolveFrontendPermissions(backendRoles);
  return {
    ...current,
    accessToken: issued.accessToken,
    expiresAt: new Date(Date.now() + issued.expiresIn * 1000).toISOString(),
    user: { ...current.user, backendRoles, roles: resolveFrontendRoles(backendRoles), permissions },
    mustChangePassword: issued.must_change_password === true,
  };
}

function mapTokenUpdate(payload: LoginApiResponse | RefreshApiResponse): AuthTokenUpdate {
  const accessToken = payload.data.accessToken ?? payload.data.access_token;
  const refreshToken = payload.data.refreshToken ?? payload.data.refresh_token;
  const tokenType = payload.data.tokenType ?? payload.data.token_type;
  const expiresIn = payload.data.expiresIn ?? payload.data.expires_in;
  const refreshExpiresAt = payload.data.refreshExpiresAt ?? payload.data.refresh_expires_at;
  const sessionId = payload.data.sessionId ?? payload.data.session_id;

  if (!accessToken || tokenType !== "Bearer" || typeof expiresIn !== "number") {
    throw new Error("Resposta de autenticação inválida.");
  }

  return {
    accessToken,
    refreshToken,
    tokenType,
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    refreshExpiresAt,
    sessionId,
  };
}

export const LOGIN_ORG_SUSPENDED_MESSAGE = "O acesso da sua organização está suspenso. Fale com o administrador da sua organização.";

export function readLoginErrorMessage(status: number, errorCode?: string, errorReason?: string): string {
  if (status === 403 && errorReason === "user_inactive") return PASSWORD_CHANGE_MESSAGES.user_inactive;
  if (status === 403 && errorReason === "tenant_suspended") return LOGIN_ORG_SUSPENDED_MESSAGE;

  // B-O6R-01 — códigos do login sem organização (§6.2): a UI fala "organização", nunca termo
  // técnico (§3 do CLAUDE.md). B-AUTH-LOGIN-PLATAFORMA (§4 do plano) estende a regra aos dois
  // mapeamentos antigos que ainda diziam "tenant" na tela: o 400 genérico e o 401 — este mantém a
  // substring "e-mail ou senha inválidos", contratada pelo E2E critical-flows.spec.ts:102.
  if (status === 400 && errorCode === "TENANT_ID_REQUIRED") {
    return "Este e-mail existe em mais de uma organização. Selecione a organização para entrar.";
  }

  if (status === 409) {
    return "Sua senha vale em mais de uma organização. Selecione a organização para entrar.";
  }

  if (status === 429) {
    return "Muitas tentativas. Aguarde alguns minutos e tente novamente.";
  }

  if (status === 400) {
    return "Revise organização, e-mail e senha.";
  }

  if (status === 401) {
    return "Organização, e-mail ou senha inválidos.";
  }

  if (status === 423) {
    return "Conta bloqueada. Solicite suporte ao administrador.";
  }

  return "Não foi possível autenticar agora.";
}

export function resolveFrontendRoles(backendRoles: readonly string[]): UserRole[] {
  const roles = backendRoles.map(mapBackendRole).filter((role): role is UserRole => Boolean(role));

  return [...new Set(roles)];
}

function mapBackendRole(role: string): UserRole | null {
  const normalized = role.trim().toLowerCase();

  if (normalized === "super_admin" || normalized === "platform_admin") return "Super Admin";
  if (normalized === "tenant_admin") return "Administrador";
  if (normalized === "manager") return "Gestor Operacional";
  if (normalized === "technician" || normalized === "operator" || normalized === "field_technician") return "Operador Logistico";
  if (normalized === "finance" || normalized === "legacy_finance") return "Financeiro";
  if (normalized === "inventory") return "Estoque";
  if (normalized === "auditor" || normalized === "viewer") return "Auditor";
  if (normalized === "support") return "Supervisor";
  if (normalized === "field_dispatcher") return "Operação de Campo";

  return null;
}

export function resolveFrontendPermissions(backendRoles: readonly string[]): string[] {
  const backendPermissions = backendRoles.flatMap((role) => rolePermissions[role.trim().toLowerCase()] ?? []);

  return [...new Set(backendPermissions.flatMap(mapBackendPermission))];
}

// Recebe as permissões REAIS do backend (catálogo) e expande os aliases de UI
// (ex.: dashboard:read -> dashboard:view, work_orders:read -> work-orders:view), para
// que os guards que usam vocabulário mock e os que usam o real funcionem.
export function resolveFrontendPermissionsFromBackend(backendPermissions: readonly string[]): string[] {
  return [...new Set(backendPermissions.flatMap(mapBackendPermission))];
}

function mapBackendPermission(permission: string): string[] {
  const mapped = frontendPermissionAliases[permission] ?? [];

  return [permission, ...mapped];
}

const rolePermissions: Record<string, string[]> = {
  super_admin: [
    "platform:tenants:read",
    "platform:tenants:create",
    "platform:tenants:update",
    "platform:modules:manage",
    "platform:cloud-usage:read",
    "platform:cloud-costs:read",
    "platform:cloud-costs:import",
    "platform:cloud-cost-allocation:read",
    "platform:cloud-cost-allocation:run",
    "platform:billing:read",
    "platform:billing:manage",
  ],
  platform_admin: [
    "platform:tenants:read",
    "platform:tenants:create",
    "platform:tenants:update",
    "platform:modules:manage",
    "platform:cloud-usage:read",
    "platform:cloud-costs:read",
    "platform:cloud-costs:import",
    "platform:cloud-cost-allocation:read",
    "platform:cloud-cost-allocation:run",
    "platform:billing:read",
    "platform:billing:manage",
  ],
  tenant_admin: [
    "tenant.manage",
    "users.manage",
    "users.read",
    "roles.manage",
    "audit.read",
    "os.manage",
    "os.read",
    "inventory.manage",
    "inventory.read",
    "finance.manage",
    "finance.read",
    "tenant_checklists:read",
    "tenant_checklists:create",
    "tenant_checklists:update",
    "tenant_checklists:publish",
    "checklist_runs:read",
    "checklist_runs:create",
    "checklist_runs:update",
    "checklist_runs:complete",
    "checklist_runs:acknowledge",
    "notifications:read",
    "notifications:update",
  ],
  manager: [
    "users.read",
    "audit.read",
    "os.manage",
    "os.read",
    "inventory.read",
    "finance.read",
    "tenant_checklists:read",
    "checklist_runs:read",
    "checklist_runs:create",
    "checklist_runs:update",
    "checklist_runs:complete",
    "checklist_runs:acknowledge",
    "notifications:read",
    "notifications:update",
  ],
  technician: ["os.read", "inventory.read", "checklist_runs:read", "checklist_runs:create", "checklist_runs:update", "checklist_runs:complete", "notifications:read", "notifications:update"],
  operator: ["os.manage", "os.read", "inventory.read", "checklist_runs:read", "checklist_runs:create", "checklist_runs:update", "checklist_runs:complete", "notifications:read", "notifications:update"],
  viewer: ["users.read", "os.read", "inventory.read", "finance.read", "tenant_checklists:read", "checklist_runs:read", "notifications:read"],
  finance: ["finance.manage", "finance.read", "os.read", "notifications:read", "notifications:update"],
  inventory: ["inventory.manage", "inventory.read", "os.read", "notifications:read", "notifications:update"],
  field_technician: ["os.read", "inventory.read", "notifications:read", "notifications:update"],
  auditor: ["users.read", "audit.read", "os.read", "inventory.read", "finance.read", "tenant_checklists:read", "checklist_runs:read", "notifications:read"],
  support: ["users.read", "audit.read", "os.read", "tenant_checklists:read", "checklist_runs:read", "notifications:read"],
  field_dispatcher: [
    "os.read",
    "work_orders:read",
    "work_orders:create",
    "work_orders:assign",
    "work_orders:status",
    "field_dispatch:read",
    "field_dispatch:create",
    "field_dispatch:update",
    "field_dispatch:cancel",
    "field_dispatch:reassign",
    "field_operator:read",
    "field_location:read",
    "field_location:history",
    "notifications:read",
    "notifications:update",
    "logistics:dispatch",
  ],
};

// B-USERS-ACESSO-POR-MODULO (V4) — extrai os módulos concedidos dos backendRoles do login.
// Cada papel `module_<m>_view` ou `module_<m>_edit` vira uma entrada {module, level}.
// A sessão guarda a lista e a sidebar a consome (via buildSidebarNav grantedModules).
export type ModuleAccess = { readonly module: string; readonly level: "view" | "edit" };

const VALID_MODULE_KEYS = new Set([
  "painel",
  "os",
  "despacho",
  "orcamentos",
  "vistorias",
  "frota",
  "cadastros",
  "estoque",
  "financeiro",
  "remuneracoes",
  "patios",
  "telemetria",
]);

function parseModuleAccessRole(role: string): ModuleAccess | null {
  const PREFIX = "module_";
  if (!role.startsWith(PREFIX)) return null;

  const rest = role.slice(PREFIX.length);
  let module: string;
  let level: ModuleAccess["level"];
  if (rest.endsWith("_view")) {
    module = rest.slice(0, -5);
    level = "view";
  } else if (rest.endsWith("_edit")) {
    module = rest.slice(0, -5);
    level = "edit";
  } else {
    return null;
  }

  return VALID_MODULE_KEYS.has(module) ? { module, level } : null;
}

export function extractModuleAccess(backendRoles: readonly string[]): ModuleAccess[] {
  const result: ModuleAccess[] = [];
  for (const role of backendRoles) {
    const access = parseModuleAccessRole(role);
    if (access) result.push(access);
  }
  return result;
}

export function grantedModuleKeys(backendRoles: readonly string[]): string[] {
  const modules = new Set<string>();
  for (const role of backendRoles) {
    const access = parseModuleAccessRole(role);
    if (access) modules.add(access.module);
  }
  return [...modules];
}

const frontendPermissionAliases: Record<string, string[]> = {
  "tenant.manage": ["tenant:manage"],
  "users.manage": ["users:read"],
  "users.read": ["users:read"],
  "audit.read": ["audit:view"],
  "os.manage": [
    "work_orders:read",
    "work_orders:create",
    "work_orders:update",
    "work_orders:assign",
    "work_orders:status",
    "work_orders:cancel",
    "work-orders:view",
    "work-orders:create",
    "work-orders:update",
    "logistics:dispatch",
  ],
  "os.read": ["work-orders:view"],
};

// Quem tem mais de um perfil aparece com o principal, na mesma precedência do menu (`roleKindFor`); depois os perfis de
// pátio, do maior para o menor. Complementos e acessos por módulo só somam permissões: nunca dão nome à pessoa.
const MAIN_PROFILES = [
  "finance", "legacy_finance", "inventory", "support", "field_dispatcher", "operator", "field_technician", "technician",
  "super_admin", "platform_admin", "manager", "tenant_admin", "auditor", "viewer",
  "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_yard_supervisor", "legacy_release_operator",
  "legacy_yard_operator", "legacy_management_consultation", "legacy_consultation",
] as const;

/** O nome do perfil principal, como no cadastro de usuários. `undefined` quando nenhum perfil conhecido veio. */
export function accessProfileName(backendRoles: readonly string[]): string | undefined {
  const keys = new Set(backendRoles.map((role) => role.trim().toLowerCase()));
  const main = MAIN_PROFILES.find((key) => keys.has(key));
  return main && ACCESS_PROFILE_LABELS[main];
}
