import { apiRequest } from "../../../services/api/client";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { toAuthorityCredentialItem, toAuthorityCredentialList, toCreateBody } from "./authority-credentials.adapter";
import { describeAuthorityCredentialError } from "./authority-credentials.errors";
import type { AuthorityCredentialApiContext, AuthorityCredentialItem, CreateAuthorityCredentialInput, PhotoToggleOutcome, YardOption } from "./authority-credentials.types";

function dataOf(value: unknown): unknown {
  return value && typeof value === "object" && "data" in value ? (value as { data: unknown }).data : value;
}

export async function listAuthorityCredentials(context: AuthorityCredentialApiContext): Promise<AuthorityCredentialItem[]> {
  return toAuthorityCredentialList(await apiRequest<unknown>("/authority-credentials", context));
}

export type PartnerCredential = {
  readonly id: string;
  readonly partnerName: string;
  readonly partnerCnpj: string;
  readonly status: "Ativa" | "Cancelada";
  readonly createdAt: string | null;
  readonly revokedAt: string | null;
  readonly revokeReason: string | null;
};

const PARTNER_CREDENTIALS = "/external-consultation-credentials";

function partnerCredential(raw: unknown): PartnerCredential {
  if (typeof raw !== "object" || raw === null) throw new Error("Credencial de parceiro inválida.");
  const { id, partnerName, partnerCnpj, status, createdAt, revokedAt, revokeReason } = raw as Record<string, unknown>;
  if (typeof id !== "string" || typeof partnerName !== "string" || typeof partnerCnpj !== "string" ||
      (status !== "Ativa" && status !== "Cancelada")) throw new Error("Credencial de parceiro inválida.");
  return {
    id, partnerName, partnerCnpj, status,
    createdAt: typeof createdAt === "string" ? createdAt : null,
    revokedAt: typeof revokedAt === "string" ? revokedAt : null,
    revokeReason: typeof revokeReason === "string" ? revokeReason : null,
  };
}

export async function listPartnerCredentials(context: AuthorityCredentialApiContext, signal: AbortSignal) {
  const data = dataOf(await apiRequest<unknown>(PARTNER_CREDENTIALS, { ...context, signal }));
  if (!Array.isArray(data)) throw new Error("Lista de credenciais de parceiros inválida.");
  return data.map(partnerCredential);
}

export async function issuePartnerCredential(context: AuthorityCredentialApiContext, partnerName: string, partnerCnpj: string) {
  const data = dataOf(await apiRequest<unknown>(PARTNER_CREDENTIALS, { ...context, method: "POST", body: { partnerName, partnerCnpj } }));
  const credential = partnerCredential(data);
  const { accessKey } = data as Record<string, unknown>;
  if (typeof accessKey !== "string" || !accessKey) throw new Error("Acesso não recebido.");
  return { credential, accessKey };
}

export async function cancelPartnerCredential(context: AuthorityCredentialApiContext, id: string, reason: string) {
  const data = dataOf(await apiRequest<unknown>(`${PARTNER_CREDENTIALS}/${encodeURIComponent(id)}/revoke`, { ...context, method: "POST", body: { reason } }));
  return partnerCredential(data);
}

export async function createAuthorityCredential(context: AuthorityCredentialApiContext, input: CreateAuthorityCredentialInput): Promise<AuthorityCredentialItem> {
  return toAuthorityCredentialItem(dataOf(await apiRequest<unknown>("/authority-credentials", { ...context, method: "POST", body: toCreateBody(input) })));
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

async function action(context: AuthorityCredentialApiContext, id: string, name: string): Promise<AuthorityCredentialItem> {
  return toAuthorityCredentialItem(dataOf(await apiRequest<unknown>(`/authority-credentials/${encodeURIComponent(id)}/${name}`, { ...context, method: "POST" })));
}

/** Manda ao e-mail gravado um link novo para o agente criar a senha; o link anterior deixa de valer. */
export const sendAccessLink = (context: AuthorityCredentialApiContext, id: string) => action(context, id, "access-link");
export const suspend = (context: AuthorityCredentialApiContext, id: string) => action(context, id, "suspend");
export const reactivate = (context: AuthorityCredentialApiContext, id: string) => action(context, id, "reactivate");
export const revoke = (context: AuthorityCredentialApiContext, id: string) => action(context, id, "revoke");

export async function setAuthorityCredentialPhotoUpload(context: AuthorityCredentialApiContext, id: string, next: boolean): Promise<PhotoToggleOutcome> {
  try {
    const raw = dataOf(await apiRequest<unknown>(`/authority-credentials/${encodeURIComponent(id)}/photo-upload`, { ...context, method: "POST", body: { can_upload_photos: next } }));
    return { ok: true, credential: toAuthorityCredentialItem(raw) };
  } catch (cause) {
    return { ok: false, message: describeAuthorityCredentialError(cause, "Não foi possível alterar o envio de foto.") };
  }
}
