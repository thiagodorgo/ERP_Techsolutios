import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { adaptProfilesResponse } from "../../patios/profiles/profiles.adapter";
import { createProfile, getProfile, updateProfile } from "../../patios/profiles/profiles.service";
import type { ProfileDetail, ProfileItem } from "../../patios/profiles/profiles.types";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { sameUnit, toAuthorityUnit, toAuthorityUnits, toUnitBody, toUnitChanges } from "./authority-units.adapter";
import { RegistryNotice } from "./authority-units.errors";
import type { AuthorityUnitDraft, AuthorityUnitItem, RegistryApiContext } from "./authority-units.types";
import { toJurisdictionChanges, toJurisdictionPayload, type JurisdictionDraft } from "./jurisdiction-form";

const PAGE = 100;

const dataOf = (value: unknown): unknown => (value && typeof value === "object" && "data" in value ? (value as { data: unknown }).data : value);

export async function listAuthorityUnits(context: RegistryApiContext): Promise<AuthorityUnitItem[]> {
  if (isMockMode()) return [];
  return toAuthorityUnits(await apiRequest<unknown>("/authority-units", context));
}

/** Todas as jurisdições, até o fim. Falha é erro, nunca lista vazia. */
export async function listJurisdictions(context: RegistryApiContext): Promise<ProfileItem[]> {
  if (isMockMode()) return [];
  const found = new Map<string, ProfileItem>();
  for (let offset = 0; ; offset += PAGE) {
    const { items, pagination } = adaptProfilesResponse(await apiRequest<unknown>(`/jurisdiction-profiles?limit=${PAGE}&offset=${offset}`, context));
    for (const item of items) found.set(item.id, item);
    if (items.length === 0 || offset + PAGE >= pagination.total) break;
  }
  return [...found.values()];
}

/** O nome dos pátios que a pessoa pode ver, ativos ou não. */
export async function listYardNames(context: RegistryApiContext): Promise<ReadonlyMap<string, string>> {
  const names = new Map<string, string>();
  for (let offset = 0; ; offset += PAGE) {
    const { items, pagination, source, fallbackReason } = await listYardsFromApi(context, { isActive: "all", limit: PAGE, offset });
    if (source === "fallback") throw new Error(fallbackReason);
    for (const { id, name } of items) names.set(id, name);
    if (items.length === 0 || offset + PAGE >= pagination.total) break;
  }
  return names;
}

export async function createAuthorityUnit(context: RegistryApiContext, draft: AuthorityUnitDraft): Promise<AuthorityUnitItem> {
  return toAuthorityUnit(dataOf(await apiRequest<unknown>("/authority-units", { ...context, method: "POST", body: toUnitBody(draft) })));
}

async function patchUnit(context: RegistryApiContext, id: string, body: object): Promise<AuthorityUnitItem> {
  return toAuthorityUnit(dataOf(await apiRequest<unknown>(`/authority-units/${encodeURIComponent(id)}`, { ...context, method: "PATCH", body })));
}

export async function updateAuthorityUnit(context: RegistryApiContext, current: AuthorityUnitItem, draft: AuthorityUnitDraft): Promise<AuthorityUnitItem> {
  return sameUnit(current, draft) ? current : patchUnit(context, current.id, toUnitChanges(current, draft));
}

export const setAuthorityUnitActive = (context: RegistryApiContext, id: string, isActive: boolean) => patchUnit(context, id, { is_active: isActive });

/**
 * O servidor não reconhece um cadastro repetido. Depois de uma tentativa sem resposta, o novo envio relê a lista antes
 * de criar: a unidade da tentativa anterior, se foi gravada, é aproveitada em vez de nascer outra igual.
 */
export async function recoverAuthorityUnit(
  context: RegistryApiContext,
  attempt: AuthorityUnitDraft,
  knownIds: ReadonlySet<string>,
  draft: AuthorityUnitDraft,
): Promise<AuthorityUnitItem | null> {
  const saved = (await listAuthorityUnits(context)).find((item) => !knownIds.has(item.id) && sameUnit(item, attempt));
  return saved ? updateAuthorityUnit(context, saved, draft) : null;
}

const savedProfile = (profile: ProfileDetail | null): ProfileDetail => {
  if (!profile) throw new Error("Resposta inesperada do cadastro de jurisdições.");
  return profile;
};

export const readJurisdiction = async (context: RegistryApiContext, id: string) => savedProfile(await getProfile(context, id));
export const setJurisdictionActive = async (context: RegistryApiContext, id: string, active: boolean) => savedProfile(await updateProfile(context, id, { active }));

export async function updateJurisdiction(context: RegistryApiContext, current: ProfileDetail, draft: JurisdictionDraft): Promise<ProfileDetail> {
  const changes = toJurisdictionChanges(current, draft);
  return Object.keys(changes).length ? savedProfile(await updateProfile(context, current.id, changes)) : current;
}

export const createJurisdiction = async (context: RegistryApiContext, draft: JurisdictionDraft) => savedProfile(await createProfile(context, toJurisdictionPayload(draft)));

/** Mesmo cuidado das unidades: o nome é único, então a tentativa que ficou sem resposta se acha por ele. */
export async function recoverJurisdiction(context: RegistryApiContext, attemptName: string, knownIds: ReadonlySet<string>, draft: JurisdictionDraft): Promise<ProfileDetail | null> {
  const saved = (await listJurisdictions(context)).find((item) => !knownIds.has(item.id) && item.name === attemptName.trim());
  if (!saved) return null;
  // O nome gravado não muda: com outro nome, seguir em frente deixaria duas jurisdições no lugar de uma.
  if (saved.name !== draft.name.trim()) throw new RegistryNotice(`A jurisdição “${saved.name}” já foi gravada na tentativa anterior. Volte a este nome ou feche a janela e confira a lista.`);
  return updateJurisdiction(context, await readJurisdiction(context, saved.id), draft);
}
