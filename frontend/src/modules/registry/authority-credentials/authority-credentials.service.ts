import { apiRequest } from "../../../services/api/client";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { toAuthorityCredentialItem, toAuthorityCredentialList, toAuthorityUnitList, toCreateBody } from "./authority-credentials.adapter";
import { describeAuthorityCredentialError } from "./authority-credentials.errors";
import type { AuthorityCredentialApiContext, AuthorityCredentialItem, AuthorityUnitOption, CreateAuthorityCredentialInput, PhotoToggleOutcome, ProvisionedAuthorityCredential, YardOption } from "./authority-credentials.types";

function dataOf(value: unknown): unknown {
  return value && typeof value === "object" && "data" in value ? (value as { data: unknown }).data : value;
}

export async function listAuthorityCredentials(context: AuthorityCredentialApiContext): Promise<AuthorityCredentialItem[]> {
  return toAuthorityCredentialList(await apiRequest<unknown>("/authority-credentials", context));
}

export async function listAuthorityUnits(context: AuthorityCredentialApiContext): Promise<AuthorityUnitOption[]> {
  return toAuthorityUnitList(await apiRequest<unknown>("/authority-units?is_active=true", context));
}

export async function createAuthorityCredential(context: AuthorityCredentialApiContext, input: CreateAuthorityCredentialInput): Promise<ProvisionedAuthorityCredential> {
  const raw = dataOf(await apiRequest<unknown>("/authority-credentials", { ...context, method: "POST", body: toCreateBody(input) }));
  const payload = raw as Record<string, unknown>;
  return { credential: toAuthorityCredentialItem(payload), generatedPassword: typeof payload.generatedPassword === "string" ? payload.generatedPassword : null };
}

const YARDS_PAGE = 100;

/** Os pátios ativos da organização, até o fim. Falha é erro, nunca lista vazia. */
export async function listActiveYards(context: AuthorityCredentialApiContext): Promise<YardOption[]> {
  const found = new Map<string, YardOption>();
  for (let offset = 0; ; offset += YARDS_PAGE) {
    const { items, pagination, source, fallbackReason } = await listYardsFromApi(context, { isActive: "active", limit: YARDS_PAGE, offset });
    if (source === "fallback") throw new Error(fallbackReason);
    for (const { id, name } of items) found.set(id, { id, name });
    if (items.length === 0 || offset + YARDS_PAGE >= pagination.total) break;
  }
  return [...found.values()].sort((left, right) => left.name.localeCompare(right.name, "pt-BR"));
}

export async function setAuthorityUnitYard(context: AuthorityCredentialApiContext, unitId: string, yardId: string): Promise<void> {
  await apiRequest<unknown>(`/authority-units/${encodeURIComponent(unitId)}`, { ...context, method: "PATCH", body: { default_yard_id: yardId } });
}

async function action(context: AuthorityCredentialApiContext, id: string, name: string, body?: Record<string, unknown>): Promise<ProvisionedAuthorityCredential> {
  const raw = dataOf(await apiRequest<unknown>(`/authority-credentials/${encodeURIComponent(id)}/${name}`, { ...context, method: "POST", ...(body ? { body } : {}) }));
  const payload = raw as Record<string, unknown>;
  return { credential: toAuthorityCredentialItem(payload), generatedPassword: typeof payload.generatedPassword === "string" ? payload.generatedPassword : null };
}

export const rotatePassword = (context: AuthorityCredentialApiContext, id: string) => action(context, id, "rotate-password");
export const suspend = async (context: AuthorityCredentialApiContext, id: string) => (await action(context, id, "suspend")).credential;
export const reactivate = async (context: AuthorityCredentialApiContext, id: string) => (await action(context, id, "reactivate")).credential;
export const revoke = async (context: AuthorityCredentialApiContext, id: string) => (await action(context, id, "revoke")).credential;

export async function setAuthorityCredentialPhotoUpload(context: AuthorityCredentialApiContext, id: string, next: boolean): Promise<PhotoToggleOutcome> {
  try {
    const raw = dataOf(await apiRequest<unknown>(`/authority-credentials/${encodeURIComponent(id)}/photo-upload`, { ...context, method: "POST", body: { can_upload_photos: next } }));
    return { ok: true, credential: toAuthorityCredentialItem(raw) };
  } catch (cause) {
    return { ok: false, message: describeAuthorityCredentialError(cause, "Não foi possível alterar o envio de foto.") };
  }
}
