import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { adaptProfilesResponse } from "../../patios/profiles/profiles.adapter";
import { createProfile, getProfile, updateProfile } from "../../patios/profiles/profiles.service";
import type { ProfileDetail, ProfileItem } from "../../patios/profiles/profiles.types";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { sameName, sameUnit, toAuthorityUnit, toAuthorityUnits, toUnitBody, toUnitChanges, toUnitYards } from "./authority-units.adapter";
import { RegistryConflict } from "./authority-units.errors";
import type { AuthorityUnitDraft, AuthorityUnitItem, RegistryApiContext, UnitYards } from "./authority-units.types";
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

const yardsPath = (unitId: string) => `/authority-units/${encodeURIComponent(unitId)}/yards`;

export async function getUnitYards(context: RegistryApiContext, unitId: string): Promise<UnitYards> {
  if (isMockMode()) return { defaultYardId: null, items: [] };
  return toUnitYards(dataOf(await apiRequest<unknown>(yardsPath(unitId), context)));
}

export async function replaceUnitYards(context: RegistryApiContext, unitId: string, body: { readonly yardIds: readonly string[]; readonly defaultYardId?: string }): Promise<UnitYards> {
  return toUnitYards(dataOf(await apiRequest<unknown>(yardsPath(unitId), { ...context, method: "PUT", body })));
}

export const setAuthorityUnitActive = (context: RegistryApiContext, id: string, isActive: boolean) => patchUnit(context, id, { is_active: isActive });

/**
 * O servidor não reconhece um cadastro repetido e não diz de qual envio ele nasceu. Depois de uma tentativa sem
 * resposta, o novo envio só LÊ: o registro igual, campo a campo, ao que está digitado encerra como gravado; um com o
 * mesmo nome, ou com o de uma tentativa anterior, para e avisa. Nunca altera o que achou.
 */
export async function recoverAuthorityUnit(
  context: RegistryApiContext,
  attempts: readonly AuthorityUnitDraft[],
  ignoredIds: ReadonlySet<string>,
  draft: AuthorityUnitDraft,
): Promise<AuthorityUnitItem | null> {
  const appeared = (await listAuthorityUnits(context)).filter((item) => !ignoredIds.has(item.id));
  const saved = appeared.find((item) => item.isActive && sameUnit(item, draft));
  if (saved) return saved;
  const other = appeared.find((item) => [draft, ...attempts].some(({ name }) => sameName(item.name, name)));
  if (!other) return null;
  throw new RegistryConflict(`Já existe a unidade “${other.name}”, cadastrada enquanto você preenchia. Nada foi gravado agora. Confira na lista ou, se for mesmo outra unidade, use “Cadastrar assim mesmo”.`, other.id, true);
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

/** Mesmo cuidado das unidades: só lê e nunca altera a jurisdição que achou. */
export async function recoverJurisdiction(context: RegistryApiContext, attempts: readonly JurisdictionDraft[], ignoredIds: ReadonlySet<string>, draft: JurisdictionDraft): Promise<ProfileDetail | null> {
  const appeared = (await listJurisdictions(context)).filter((item) => !ignoredIds.has(item.id));
  const twin = appeared.find((item) => item.name === draft.name.trim());
  if (twin) {
    const saved = await readJurisdiction(context, twin.id);
    if (saved.active && saved.name === draft.name.trim() && Object.keys(toJurisdictionChanges(saved, draft)).length === 0) return saved;
    throw new RegistryConflict(`Já existe a jurisdição “${twin.name}”, com dados diferentes dos digitados. Nada foi gravado agora. Confira na lista ou informe outro nome.`, twin.id, false);
  }
  const other = appeared.find((item) => [draft, ...attempts].some(({ name }) => sameName(item.name, name)));
  if (!other) return null;
  throw new RegistryConflict(`Já existe a jurisdição “${other.name}”, cadastrada enquanto você preenchia. Nada foi gravado agora. Confira na lista ou, se for mesmo outra jurisdição, use “Cadastrar assim mesmo”.`, other.id, true);
}
