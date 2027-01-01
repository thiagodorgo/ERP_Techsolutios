import { readAllApiPages } from "../../services/api/read-all-api-pages";
// B-CONFIGURACOES-USUARIO (F4) — as rotas da própria pessoa (`/api/v1/me/...`). Nenhuma leva id de pessoa nem de
// organização: o servidor tira os dois da sessão.
import { apiBlobRequest, apiData, apiFormDataRequest, apiRequest, ApiError } from "../../services/api/client";
import type { ThemeColor } from "../appearance/theme.storage";

export type AccountContext = { readonly token?: string; readonly tenantId?: string };

export type AccountData = {
  readonly name: string;
  readonly email: string;
  readonly nickname: string | null;
  readonly access: { readonly organizationWide: boolean; readonly yards: readonly { readonly id: string; readonly name: string }[] };
  readonly hasPhoto: boolean;
};

export type TextSize = "default" | "large";

/** Altura das linhas das listas; `comfortable` é a de fábrica. */
export type ListDensity = "comfortable" | "compact";

export type SidebarStart = "open" | "collapsed";

export type AccountPreferences = {
  readonly nickname?: string;
  readonly colorScheme?: ThemeColor;
  readonly sidebarStart?: SidebarStart;
  readonly startPage?: string;
  readonly pageSize?: PageSize;
  readonly textSize?: TextSize;
  readonly listDensity?: ListDensity;
  /** O servidor só devolve pátio que a pessoa ainda alcança. */
  readonly defaultYard?: string;
  readonly mutedNotifications?: readonly string[];
  readonly listColumns?: Readonly<Record<string, readonly string[]>>;
};

export type PageSize = 20 | 50 | 100;

export type AccountPreferencesPatch = {
  readonly nickname?: string | null;
  readonly colorScheme?: ThemeColor | null;
  readonly sidebarStart?: SidebarStart;
  /** `null`: volta à tela mais indicada para o perfil. */
  readonly startPage?: string | null;
  readonly pageSize?: PageSize;
  readonly textSize?: TextSize | null;
  readonly listDensity?: ListDensity | null;
  /** `null`: as listas voltam a abrir com todos os pátios da pessoa. */
  readonly defaultYard?: string | null;
  readonly mutedNotifications?: readonly string[] | null;
  readonly listColumns?: Readonly<Record<string, readonly string[]>> | null;
};

/** O telefone vem do cadastro de profissional; quem não tem recebe `null`. */
export async function getAccountPhone(context: AccountContext): Promise<{ readonly phone: string | null }> {
  return { phone: (await apiData<{ phone?: string }>("/me/phone", context)).phone?.trim() || null };
}

/** A rota de anexos devolve somente se a assinatura da própria pessoa está cadastrada. */
export function getOwnSignatureStatus(context: AccountContext, userId: string): Promise<{ readonly registered: boolean }> {
  return apiRequest(
    `/attachments?entityType=user_term_identity&entityId=${encodeURIComponent(userId)}&view=signature-status`,
    context,
  );
}

/** A conta mudou nesta aba: a sidebar lê de novo (foto, apelido, menu ao entrar). */
export const ACCOUNT_CHANGED_EVENT = "account:changed";

export function announceAccountChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(ACCOUNT_CHANGED_EVENT));
}

export function getAccount(context: AccountContext): Promise<AccountData> {
  return apiData<AccountData>("/me/account", context);
}

export function getAccountPreferences(context: AccountContext): Promise<AccountPreferences> {
  return apiData<AccountPreferences>("/me/preferences", context);
}

export function patchAccountPreferences(context: AccountContext, patch: AccountPreferencesPatch): Promise<AccountPreferences> {
  return apiData<AccountPreferences>("/me/preferences", { ...context, authScope: context, method: "PATCH", body: patch });
}

/**
 * Grava a cor na conta. `local-only` quando o servidor não aceita aquele esquema: aí a escolha antiga sai da conta (para
 * não voltar por cima na próxima entrada) e a cor nova fica só neste navegador.
 */
export async function saveColorScheme(context: AccountContext, color: ThemeColor): Promise<"account" | "local-only"> {
  try {
    await patchAccountPreferences(context, { colorScheme: color });
    return "account";
  } catch (error) {
    if (!(error instanceof ApiError) || error.reason !== "invalid_preference") throw error;
    await patchAccountPreferences(context, { colorScheme: null });
    return "local-only";
  }
}

export async function getAccountPhoto(context: AccountContext): Promise<Blob> {
  return (await apiBlobRequest("/me/photo", context)).blob;
}

export async function uploadAccountPhoto(context: AccountContext, photo: Blob): Promise<void> {
  const body = new FormData();
  body.append("file", photo, "foto.jpg");
  await apiFormDataRequest("/me/photo", { ...context, method: "POST", body });
}

export async function removeAccountPhoto(context: AccountContext): Promise<void> {
  // 204 sem corpo: a leitura como arquivo aceita a resposta vazia.
  await apiBlobRequest("/me/photo", { ...context, method: "DELETE" });
}

export type AccountSecurity = {
  readonly secondFactorActive: boolean;
  readonly secondFactorRequired: boolean;
  readonly recoveryCodesRemaining: number;
};

export type AccountDevice = {
  readonly id: string;
  readonly deviceLabel: string;
  readonly signedInAt: string;
  readonly lastActivityAt: string;
  readonly current: boolean;
};

export type AccountSessions = {
  readonly devices: readonly AccountDevice[];
  readonly recentAccesses: readonly { readonly deviceLabel: string; readonly signedInAt: string; readonly current: boolean }[];
};

export function getAccountSecurity(context: AccountContext): Promise<AccountSecurity> {
  return apiData<AccountSecurity>("/me/security", context);
}

export function getAccountSessions(context: AccountContext): Promise<AccountSessions> {
  return apiData<AccountSessions>("/me/sessions", context);
}

export async function revokeAccountSession(context: AccountContext, id: string): Promise<void> {
  await apiData(`/me/sessions/${encodeURIComponent(id)}/revoke`, { ...context, method: "POST" });
}

export async function revokeOtherAccountSessions(context: AccountContext): Promise<void> {
  await apiData("/me/sessions/revoke-others", { ...context, method: "POST" });
}

// Ativação do segundo fator: senha ou código errados voltam como 401 e não podem ser repetidos sozinhos (cada repetição
// contaria para o bloqueio). A leitura antes renova a sessão vencida; o pedido usa o token guardado, o mais novo.
export async function startSecondFactor(context: AccountContext, currentPassword: string): Promise<{ readonly secret: string; readonly otpauthUri?: string }> {
  await getAccountSecurity(context);
  const data = await apiData<{ secret: string; otpauth_uri?: string }>("/auth/mfa/enroll", {
    tenantId: context.tenantId,
    method: "POST",
    body: { currentPassword },
    retryOnUnauthorized: false,
  });
  return { secret: data.secret, otpauthUri: data.otpauth_uri };
}

export async function confirmSecondFactor(context: AccountContext, code: string): Promise<readonly string[]> {
  await getAccountSecurity(context);
  const data = await apiData<{ recovery_codes: string[] }>("/auth/mfa/confirm", {
    tenantId: context.tenantId,
    method: "POST",
    body: { code },
    retryOnUnauthorized: false,
  });
  return data.recovery_codes;
}

export async function createSecondFactorRecoveryCodes(context: AccountContext, currentPassword: string, code: string): Promise<readonly string[]> {
  await getAccountSecurity(context);
  const data = await apiData<{ recovery_codes: string[] }>("/auth/mfa/recovery-codes", {
    tenantId: context.tenantId,
    method: "POST",
    body: { currentPassword, code },
    retryOnUnauthorized: false,
  });
  return data.recovery_codes;
}

export type FaqEntry = { readonly id: string; readonly subject: string; readonly answer: string };

export async function listAccountFaq(context: AccountContext): Promise<readonly FaqEntry[]> {
  return (await readAllApiPages<{ items: FaqEntry[] }>("/faq?is_active=true&limit=100", context)).items;
}
