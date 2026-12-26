// B-CONFIGURACOES-USUARIO (F4) — as rotas da própria pessoa (`/api/v1/me/...`). Nenhuma leva id de pessoa nem de
// organização: o servidor tira os dois da sessão.
import { apiBlobRequest, apiData, apiFormDataRequest, ApiError } from "../../services/api/client";
import type { ThemeColor } from "../appearance/theme.storage";

export type AccountContext = { readonly token?: string; readonly tenantId?: string };

export type AccountData = {
  readonly name: string;
  readonly email: string;
  readonly nickname: string | null;
  readonly access: { readonly organizationWide: boolean; readonly yards: readonly { readonly id: string; readonly name: string }[] };
  readonly hasPhoto: boolean;
};

export type SidebarStart = "open" | "collapsed";

export type AccountPreferences = {
  readonly nickname?: string;
  readonly colorScheme?: ThemeColor;
  readonly sidebarStart?: SidebarStart;
};

export type AccountPreferencesPatch = {
  readonly nickname?: string | null;
  readonly colorScheme?: ThemeColor | null;
  readonly sidebarStart?: SidebarStart;
};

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
  return apiData<AccountPreferences>("/me/preferences", { ...context, method: "PATCH", body: patch });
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
