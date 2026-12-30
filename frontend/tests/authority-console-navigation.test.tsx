import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { tenantNavigation } from "../src/navigation/tenantNavigation";
import { buildCommandDestinations } from "../src/components/command-palette/logic";
import { buildSidebarNav, canAccessAuthorityUnits, computeHiddenNavPaths, MODULE_NAV } from "../src/layouts/appSidebarNav";

// B-LEG-M09-02 (02b), T-02B-05 — o item do menu, a busca de telas e a rota usam o mesmo predicado: a chave da tela e ao menos
// uma das duas leituras.
const PATH = "/cadastros/orgaos-unidades";
const SCREEN = "screen:registry.authorityUnits";
const CASES: readonly (readonly [string, readonly string[], boolean])[] = [
  ["só unidades", ["authority_units:read", SCREEN], true],
  ["só jurisdições", ["jurisdiction:read", SCREEN], true],
  ["as duas", ["authority_units:read", "jurisdiction:read", SCREEN], true],
  ["sem a chave da tela", ["authority_units:read", "jurisdiction:read"], false],
  ["sem leitura nenhuma", [SCREEN], false],
  ["sem nada", [], false],
];

test("T-02B-05 — o menu mostra o item só para quem a rota aceita", () => {
  for (const [who, permissions, enters] of CASES) {
    assert.equal(canAccessAuthorityUnits(permissions), enters, who);
    const hidden = computeHiddenNavPaths([{ path: PATH, status: "implemented" }], [PATH], permissions);
    assert.equal(hidden.has(PATH), !enters, `menu: ${who}`);
    for (const role of ["Administrador", "Gestor Operacional", "Operador Logistico"]) {
      const shown = buildSidebarNav([role], hidden).some((group) => group.items.some((item) => item.path === PATH));
      assert.equal(shown, enters, `${role}: ${who}`);
    }
  }
  assert.ok(MODULE_NAV.patios!.some((item) => item.path === PATH && item.label === "Órgãos e unidades"));
});

test("T-02B-05 — a rota tem as duas travas e a busca de telas não mostra o item sem a chave", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const route = app.slice(app.indexOf(`path="${PATH}"`), app.indexOf("<AuthorityUnitsPage />"));
  assert.match(route, /permissions=\{\["authority_units:read", "jurisdiction:read"\]\}/);
  assert.match(route, /permissions=\{\["screen:registry\.authorityUnits"\]\}/);
  const finds = (permissions: readonly string[]) => buildCommandDestinations(["Gestor Operacional"], (key) => permissions.includes(key)).some((destination) => destination.path === PATH);
  assert.equal(finds(["authority_units:read", "jurisdiction:read"]), false);
  assert.equal(finds([SCREEN]), false); // G1: só a chave da tela não abre a rota
});

test("Órgãos e unidades: o atalho exige a chave da tela e uma das duas leituras, como a rota", () => {
  const finds = (permissions: readonly string[]) =>
    buildCommandDestinations(["Gestor Operacional"], (key) => permissions.includes(key)).some((item) => item.path === "/cadastros/orgaos-unidades");
  const screen = "screen:registry.authorityUnits";
  assert.equal(finds([screen]), false);
  assert.equal(finds(["authority_units:read", "jurisdiction:read"]), false);
  assert.equal(finds([screen, "authority_units:read"]), true);
  assert.equal(finds([screen, "jurisdiction:read"]), true);
});

test("T-02B-05 / M-02B-01 — Credenciais da autoridade alinha menu, registro, atalho e rota com a chave da tela e o ato de gerir", () => {
  const credPath = "/cadastros/credenciais-autoridade";
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const route = app.slice(app.indexOf(`path="${credPath}"`), app.indexOf("<AuthorityCredentialsPage />"));
  assert.match(route, /permissions=\{\["authority_credentials:manage"\]\}/);
  assert.match(route, /permissions=\{\["screen:registry\.authorityCredentials"\]\}/);

  const entry = tenantNavigation.find((item) => item.path === credPath);
  assert.ok(entry);
  assert.deepEqual(entry.requiredPermissions, ["authority_credentials:manage"]);
  assert.deepEqual(entry.requiredAllPermissions, ["screen:registry.authorityCredentials"]);

  const navWithout = buildSidebarNav(["Administrador"], new Set([credPath])).some((g) => g.items.some((i) => i.path === credPath));
  const navWith = buildSidebarNav(["Administrador"], new Set()).some((g) => g.items.some((i) => i.path === credPath));
  assert.equal(navWithout, false);
  assert.equal(navWith, true);

  const finds = (permissions: readonly string[]) =>
    buildCommandDestinations(["Administrador"], (key) => permissions.includes(key)).some((item) => item.path === credPath);
  assert.equal(finds([]), false, "sem authority_credentials:manage o atalho não oferece Credenciais da autoridade");
  assert.equal(finds(["yard:read"]), false);
  const manage = "authority_credentials:manage";
  const screen = "screen:registry.authorityCredentials";
  assert.equal(finds([manage]), false);
  assert.equal(finds([screen]), false);
  assert.equal(finds([manage, screen]), true);
  const menu = [{ path: credPath, status: "implemented" }];
  assert.equal(computeHiddenNavPaths(menu, [credPath], [manage]).has(credPath), true);
  assert.equal(computeHiddenNavPaths(menu, [credPath], [screen]).has(credPath), true);
  assert.equal(computeHiddenNavPaths(menu, [credPath], [manage, screen]).has(credPath), false);
});

test("G0 — as escritas de credenciais exigem o ato e a chave da tela na rota do servidor", () => {
  const router = readFileSync(new URL("../../src/modules/authority/authority-credential.routes.ts", import.meta.url), "utf8");
  const operations = [...router.matchAll(/router\.post\(\s*"([^"]+)",([\s\S]*?)handleAsyncRoute/g)];
  assert.equal(operations.length, 7);
  for (const [, path, guards] of operations) {
    assert.match(guards, /requirePermission\(AUTHORITY_CREDENTIAL_PERMISSIONS\.manage\)/, path);
    assert.match(guards, /requireGrantedScreen\(AUTHORITY_CREDENTIAL_SCREEN\)/, path);
  }
  assert.match(router, /AUTHORITY_CREDENTIAL_SCREEN\s*=\s*"screen:registry\.authorityCredentials"/);
});

test("G0 — cadastrar reboque exige a chave de Reboques e o ato de criar", () => {
  const router = readFileSync(new URL("../../src/modules/provider-vehicles/provider-vehicle.routes.ts", import.meta.url), "utf8");
  const operation = router.match(/router\.post\(\s*"\/provider-vehicles",([\s\S]*?)handleAsyncRoute/)?.[1] ?? "";
  assert.match(operation, /requirePermission\(PROVIDER_VEHICLE_PERMISSIONS\.create\)/);
  assert.match(operation, /requireGrantedScreen\("screen:registry\.providerVehicles"\)/);
});
