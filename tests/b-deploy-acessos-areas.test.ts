import assert from "node:assert/strict";
import test from "node:test";
import { conferInitialAccessAreas, type AreaConferenceInput, type ConferenceGrant } from "../src/modules/core-saas/access-scope/initial-access-areas.js";
import { LOCATION_SCREEN_KEYS, PLATFORM_ONLY_SCREEN_KEYS } from "../src/modules/core-saas/permissions/fleet-grant-authority.js";
import type { YardArea } from "../src/modules/navigation/yard-areas.js";

const now = new Date("2026-12-27T12:00:00Z");
const area = (kind: YardArea["class"], reach: string[], name: string): YardArea => ({ method: "GET", pattern: "/", area: name, class: kind, owner: "bloco", reach, evidence: null });
const base = (): AreaConferenceInput => ({ people: [{ id: "p1", active: true, wholeOrganization: false, permissions: ["read"] }], approvedIds: ["p1"], areas: [], telemetryEnabled: false, inheritedLocationKeys: [], grants: [], now });
const grant = (permission: string): ConferenceGrant => ({ personId: "p1", permission, effect: "allow", fromPlatform: false, startsAt: now, expiresAt: null, revokedAt: null });

test("T-29 áreas abertas barram, fechadas avisam e alcance integral não acusa", () => {
  const input = base();
  input.areas = [area("ABERTA", ["other", "read"], "aberta"), area("ABERTA", ["other", "read"], "aberta"), area("FECHADA", ["*"], "fechada"), area("ABERTA", ["other"], "inacessível")];
  const result = conferInitialAccessAreas(input);
  assert.equal(result.code, 1);
  assert.deepEqual(result.open, [{ personId: "p1", area: "aberta", owner: "bloco" }]);
  assert.deepEqual(result.closed, [{ personId: "p1", area: "fechada", owner: "bloco" }]);
  input.areas = [area("FECHADA", ["*"], "fechada")];
  assert.equal(conferInitialAccessAreas(input).code, 0);
  input.people = [{ id: "p1", active: true, wholeOrganization: true, permissions: ["read"] }];
  input.areas = [area("ABERTA", ["*"], "aberta")];
  assert.deepEqual(conferInitialAccessAreas(input).open, []);
});

test("T-30 pessoa ativa fora da lista barra", () => {
  const input = base(); input.approvedIds = [];
  assert.deepEqual(conferInitialAccessAreas(input).unlisted, ["p1"]);
  assert.equal(conferInitialAccessAreas(input).code, 1);
  input.people = [{ id: "p1", active: false, wholeOrganization: false, permissions: null }];
  assert.equal(conferInitialAccessAreas(input).code, 0);
});

test("T-31 telemetria ligada sem a trava da localização barra a subida", () => {
  for (const enabled of [false, true]) for (const keys of [[], [LOCATION_SCREEN_KEYS[0]], [LOCATION_SCREEN_KEYS[1]], [...LOCATION_SCREEN_KEYS]]) {
    const input = base(); input.telemetryEnabled = enabled; input.inheritedLocationKeys = keys;
    assert.equal(conferInitialAccessAreas(input).code, enabled && keys.length ? 1 : 0);
  }
});

test("T-32 liberação organizacional vigente das onze telas barra", () => {
  assert.equal(PLATFORM_ONLY_SCREEN_KEYS.length, 11);
  for (const key of PLATFORM_ONLY_SCREEN_KEYS) {
    const input = base(); input.grants = [grant(key)];
    assert.deepEqual(conferInitialAccessAreas(input).stale, [{ personId: "p1", permission: key }]);
    assert.equal(conferInitialAccessAreas(input).code, 1);
    for (const change of [{ effect: "deny" as const }, { fromPlatform: true }, { revokedAt: now }, { expiresAt: now }, { startsAt: new Date(now.getTime() + 1) }]) {
      input.grants = [{ ...grant(key), ...change }]; assert.equal(conferInitialAccessAreas(input).code, 0);
    }
  }
});

test("leitura indisponível prevalece com código 2", () => {
  for (const change of [{ approvedIds: null }, { people: null }, { areas: null }, { telemetryEnabled: null }, { inheritedLocationKeys: null }, { grants: null }, { people: [{ id: "p1", active: true, wholeOrganization: false, permissions: null }] }]) {
    assert.equal(conferInitialAccessAreas({ ...base(), ...change }).code, 2);
  }
});
