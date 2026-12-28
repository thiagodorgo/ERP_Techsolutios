import { validateProfileName } from "../../patios/profiles/profiles.adapter";
import { resolveLocalDefaults } from "../../patios/profiles/profiles.service";
import type { DailyCap, DailyModel, ProfileCreatePayload, ProfileDefaults, ProfileDetail, ProfileScope, ProfileUpdatePayload, ReleaseRequirement } from "../../patios/profiles/profiles.types";
import { normalizeText } from "./authority-units.adapter";

export const DEADLINES = [
  { key: "ownerNotifDays", label: "Notificar o proprietário (dias)" },
  { key: "noticeEdictDay", label: "Edital complementar (dias)" },
  { key: "auctionEligibleDay", label: "Pode ir a leilão (dias)" },
  { key: "auctionEdictBusinessDays", label: "Edital do leilão (dias úteis)" },
] as const;
export type DeadlineKey = (typeof DEADLINES)[number]["key"];
export type DateRule = "none" | "midnight" | "overnight";

export type JurisdictionDraft = Readonly<Record<DeadlineKey, string>> & {
  readonly name: string;
  readonly scope: ProfileScope;
  readonly appliesToAllYards: boolean;
  readonly yardIds: readonly string[];
  readonly dailyModel: DailyModel;
  readonly dateRule: DateRule;
  readonly dailyCap: DailyCap;
  /** Vazio = nada escolhido nem gravado. */
  readonly dailyServiceCatalogId: string;
  readonly entryCompositionRequired: boolean;
  readonly requirements: readonly ReleaseRequirement[];
  readonly notes: string;
};
export type JurisdictionErrors = Partial<Record<"name" | "yards" | DeadlineKey, string>>;

const dateRule = (source: { readonly dailyDateMidnightRule: boolean; readonly dailyDateOvernightRule: boolean }): DateRule =>
  source.dailyDateMidnightRule ? "midnight" : source.dailyDateOvernightRule ? "overnight" : "none";

export function defaultsToDraft(defaults: ProfileDefaults) {
  return {
    ownerNotifDays: String(defaults.ownerNotifDays),
    noticeEdictDay: String(defaults.noticeEdictDay),
    auctionEligibleDay: String(defaults.auctionEligibleDay),
    auctionEdictBusinessDays: String(defaults.auctionEdictBusinessDays),
    dailyModel: defaults.dailyModel,
    dateRule: dateRule(defaults),
    dailyCap: defaults.dailyCap,
  };
}

export function toJurisdictionDraft(profile: ProfileDetail | null): JurisdictionDraft {
  const scope: ProfileScope = profile?.scope ?? "PUBLIC_AGREEMENT";
  return {
    ...defaultsToDraft(profile ?? resolveLocalDefaults(scope)),
    name: profile?.name ?? "",
    scope,
    appliesToAllYards: profile?.appliesToAllYards ?? false,
    yardIds: profile?.yardIds ?? [],
    dailyServiceCatalogId: profile?.dailyServiceCatalogId ?? "",
    entryCompositionRequired: profile?.entryCompositionRequired ?? false,
    requirements: profile?.releaseRequirements ?? [],
    notes: profile?.notes ?? "",
  };
}

export function validateJurisdiction(draft: JurisdictionDraft): JurisdictionErrors {
  const errors: JurisdictionErrors = {};
  const name = validateProfileName(draft.name);
  if (name) errors.name = name;
  if (!draft.appliesToAllYards && draft.yardIds.length === 0) errors.yards = "Marque ao menos um pátio ou “Vale para todos os pátios”.";
  for (const { key } of DEADLINES) if (!/^[1-9]\d{0,3}$/.test(draft[key].trim()) || Number(draft[key]) > 3650) errors[key] = "Use um número de 1 a 3650.";
  return errors;
}

/** O nome interno de uma exigência nova sai do texto dela; a pessoa não precisa inventar um código. */
export function newRequirement(label: string, existing: readonly ReleaseRequirement[]): ReleaseRequirement {
  const base = normalizeText(label).toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "EXIGENCIA";
  const taken = new Set(existing.map((item) => item.code));
  let code = base;
  for (let count = 2; taken.has(code); count += 1) code = `${base}_${count}`;
  return { code, label: label.trim(), required: true };
}

export function toJurisdictionPayload(draft: JurisdictionDraft): ProfileCreatePayload {
  return {
    name: draft.name.trim(),
    scope: draft.scope,
    appliesToAllYards: draft.appliesToAllYards,
    yardIds: draft.appliesToAllYards ? [] : [...draft.yardIds],
    ownerNotifDays: Number(draft.ownerNotifDays),
    noticeEdictDay: Number(draft.noticeEdictDay),
    auctionEligibleDay: Number(draft.auctionEligibleDay),
    auctionEdictBusinessDays: Number(draft.auctionEdictBusinessDays),
    dailyModel: draft.dailyModel,
    dailyDateMidnightRule: draft.dailyModel === "DATE_BASED" && draft.dateRule === "midnight",
    dailyDateOvernightRule: draft.dailyModel === "DATE_BASED" && draft.dateRule === "overnight",
    dailyCap: draft.dailyCap,
    ...(draft.dailyServiceCatalogId ? { dailyServiceCatalogId: draft.dailyServiceCatalogId } : {}),
    entryCompositionRequired: draft.entryCompositionRequired,
    releaseRequirements: [...draft.requirements],
    notes: draft.notes.trim(),
  };
}

/** Na edição o nome não muda e só vai o que a pessoa mudou. A escolha dos pátios vai sempre inteira. */
export function toJurisdictionChanges(profile: ProfileDetail, draft: JurisdictionDraft): ProfileUpdatePayload {
  const { name: _name, appliesToAllYards, yardIds, ...fields } = toJurisdictionPayload(draft);
  const before = toJurisdictionPayload(toJurisdictionDraft(profile));
  const changed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof typeof before])));
  const sameYards = appliesToAllYards === before.appliesToAllYards && [...yardIds].sort().join() === [...before.yardIds].sort().join();
  // As duas regras por data são julgadas em conjunto pelo servidor.
  const rules = "dailyModel" in changed || "dailyDateMidnightRule" in changed || "dailyDateOvernightRule" in changed
    ? { dailyModel: fields.dailyModel, dailyDateMidnightRule: fields.dailyDateMidnightRule, dailyDateOvernightRule: fields.dailyDateOvernightRule }
    : {};
  return { ...changed, ...rules, ...(sameYards ? {} : { appliesToAllYards, yardIds }) };
}
