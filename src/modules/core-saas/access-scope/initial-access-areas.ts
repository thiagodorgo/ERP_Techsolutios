import { LOCATION_SCREEN_KEYS, PLATFORM_ONLY_SCREEN_KEYS } from "../permissions/fleet-grant-authority.js";
import type { YardArea } from "../../navigation/yard-areas.js";

export type ConferencePerson = { id: string; active: boolean; wholeOrganization: boolean; permissions: readonly string[] | null };
export type ConferenceGrant = { personId: string; permission: string; effect: "allow" | "deny"; fromPlatform: boolean; startsAt: Date; expiresAt: Date | null; revokedAt: Date | null };
export type AreaConferenceInput = {
  people: readonly ConferencePerson[] | null;
  approvedIds: readonly string[] | null;
  areas: readonly YardArea[] | null;
  telemetryEnabled: boolean | null;
  inheritedLocationKeys: readonly string[] | null;
  grants: readonly ConferenceGrant[] | null;
  now: Date;
};
export type AreaFinding = { personId: string; area: string; owner: string | null };
export type AreaConferenceResult = {
  code: 0 | 1 | 2;
  open: AreaFinding[];
  closed: AreaFinding[];
  unlisted: string[];
  telemetryBlocked: boolean;
  stale: { personId: string; permission: string }[];
};

/** Recebe somente dados já lidos na organização; null representa leitura indisponível. */
export function conferInitialAccessAreas(input: AreaConferenceInput): AreaConferenceResult {
  const result: AreaConferenceResult = { code: 2, open: [], closed: [], unlisted: [], telemetryBlocked: false, stale: [] };
  const { people, approvedIds, areas, telemetryEnabled, inheritedLocationKeys, grants, now } = input;
  if (!people || !approvedIds || !areas || telemetryEnabled === null || !inheritedLocationKeys || !grants ||
      !Number.isFinite(now.getTime()) || people.some((person) => person.active && !person.permissions) ||
      grants.some((grant) => !Number.isFinite(grant.startsAt.getTime()) ||
        (grant.expiresAt !== null && !Number.isFinite(grant.expiresAt.getTime())) ||
        (grant.revokedAt !== null && !Number.isFinite(grant.revokedAt.getTime())))) return result;
  const approved = new Set(approvedIds);
  const seen = new Set<string>();
  for (const person of people.filter((item) => item.active)) {
    if (!approved.has(person.id)) result.unlisted.push(person.id);
    if (person.wholeOrganization) continue;
    const permissions = new Set(person.permissions!);
    for (const area of areas) {
      if (area.class !== "ABERTA" && area.class !== "FECHADA") continue;
      const reachesArea = area.reachAlternatives
        ? area.reachAlternatives.some((keys) => keys.every((key) => permissions.has(key)))
        : area.reach.some((key) => key === "*" || permissions.has(key));
      if (!reachesArea) continue;
      const key = JSON.stringify([person.id, area.class, area.area, area.owner]);
      if (seen.has(key)) continue;
      seen.add(key);
      (area.class === "ABERTA" ? result.open : result.closed).push({ personId: person.id, area: area.area, owner: area.owner });
    }
  }
  result.telemetryBlocked = telemetryEnabled && LOCATION_SCREEN_KEYS.some((key) => inheritedLocationKeys.includes(key));
  const platformOnly = new Set(PLATFORM_ONLY_SCREEN_KEYS);
  result.stale = grants.filter((grant) => platformOnly.has(grant.permission.trim()) && !grant.fromPlatform &&
    grant.effect === "allow" && grant.revokedAt === null && grant.startsAt <= now &&
    (grant.expiresAt === null || grant.expiresAt > now)).map((grant) => ({ personId: grant.personId, permission: grant.permission.trim() }));
  result.code = result.open.length || result.unlisted.length || result.telemetryBlocked || result.stale.length ? 1 : 0;
  return result;
}
