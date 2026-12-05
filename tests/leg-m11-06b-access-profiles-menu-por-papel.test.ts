import assert from "node:assert/strict";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { getGovernedNavigationPaths, getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";

// B-LEG-M11-06b (T-9) — a régua do MENU da tela Perfis de acesso é a régua da rota e do backend: gerenciar perfis.
// Os papéis vêm do catálogo (`Object.keys(ROLE_PERMISSIONS)`), nunca de lista fixa: papel novo entra na prova sozinho.
const SCREEN_PATH = "/controle/usuarios/perfis";
const ACTION = "roles.manage";
const SCREEN_KEY = "screen:tenant.accessProfiles";
const ROLES = Object.keys(ROLE_PERMISSIONS) as Array<keyof typeof ROLE_PERMISSIONS>;

function menuPaths(role: keyof typeof ROLE_PERMISSIONS): Set<string> {
  // Sem módulo contratado (`enabledModules: []`): a entrada é do núcleo e não depende de plano.
  const menu = getMenuForCurrentUser({
    userId: "user-a",
    tenantId: "tenant-a",
    roles: [role],
    permissions: [...ROLE_PERMISSIONS[role]],
    enabledModules: [],
  });
  const paths = new Set<string>();
  const walk = (items: typeof menu): void => {
    for (const item of items) {
      paths.add(item.path);
      if (item.children?.length) walk(item.children as typeof menu);
    }
  };
  walk(menu);
  return paths;
}

test("T-9: Perfis de acesso aparece no menu se e somente se o papel gerencia perfis — todos os papéis do catálogo", (t) => {
  assert.ok(ROLES.length > 0, "catálogo sem papéis");
  assert.ok(getGovernedNavigationPaths().includes(SCREEN_PATH), "a tela não está no registro de navegação");

  const withAction: string[] = [];
  const inMenu: string[] = [];
  for (const role of ROLES) {
    const hasAction = (ROLE_PERMISSIONS[role] as readonly string[]).includes(ACTION);
    const visible = menuPaths(role).has(SCREEN_PATH);
    if (hasAction) withAction.push(role);
    if (visible) inMenu.push(role);
    assert.equal(visible, hasAction, `${role}: menu=${visible} × ${ACTION}=${hasAction}`);
  }
  assert.deepEqual(inMenu, withAction);
  assert.ok(withAction.length > 0, "nenhum papel do catálogo gerencia perfis: a prova ficaria vazia");
  assert.ok(withAction.length < ROLES.length, "todo papel gerencia perfis: a prova não distinguiria nada");
  t.diagnostic(`papéis=${ROLES.length} · com ${ACTION}=${withAction.length} · no menu=${inMenu.length} (${inMenu.join(", ")})`);
});

test("T-9: a chave da tela sozinha não põe a tela no menu de ninguém", () => {
  const keyOnly = ROLES.filter((role) => {
    const permissions = ROLE_PERMISSIONS[role] as readonly string[];
    return permissions.includes(SCREEN_KEY) && !permissions.includes(ACTION);
  });
  assert.ok(keyOnly.length > 0, "nenhum papel tem a chave sem a ação: o caso não seria exercitado");
  for (const role of keyOnly) {
    assert.equal(menuPaths(role).has(SCREEN_PATH), false, `${role} tem só a chave da tela e não pode vê-la no menu`);
  }
});
