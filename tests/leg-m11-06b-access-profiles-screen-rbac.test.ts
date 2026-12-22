import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { createRolesRouter } from "../src/modules/core-saas/routes/roles.routes.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { screensForOperation } from "../src/modules/navigation/screen-access.registry.js";

// B-LEG-M11-06b (T-21 e T-22, Emenda 4) — quem pode abrir a tela Perfis de acesso consegue CARREGAR os perfis por ela.
// O roteador de perfis e o middleware de permissão são os reais, servidos por HTTP numa porta efêmera de 127.0.0.1.
// Só o serviço de dados é de teste (um contador que prova se o handler foi alcançado) e o contexto autenticado é
// injetado com as permissões reais do catálogo. Sem banco. Os papéis vêm do catálogo, nunca de lista fixa.
const SCREEN_PATH = "/controle/usuarios/perfis";
const USERS_PATH = "/users";
const UNCLASSIFIED_PATH = "/controle/usuarios/sessoes";
const ACTION = "roles.manage";
const SCREEN_KEY = "screen:tenant.accessProfiles";
const ROLES = Object.keys(ROLE_PERMISSIONS) as Array<keyof typeof ROLE_PERMISSIONS>;
const permissionsOf = (role: string): readonly string[] => ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS];

type Actor = { readonly roles: readonly string[]; readonly permissions: readonly string[] };
type Answer = { readonly status: number; readonly reason: string; readonly data: unknown; readonly serviceCalls: number };

const ROLE_LIST = [{ key: "sentinela", permissions: [] }];
let serviceCalls = 0;
let currentActor: Actor = { roles: [], permissions: [] };

const app = express();
app.use((request, _response, next) => {
  request.tenantContext = {
    tenantId: "tenant-a",
    userId: "user-a",
    roles: [...currentActor.roles],
    permissions: [...currentActor.permissions],
    explicitPermissions: false,
  } as never;
  next();
});
app.use(
  "/api/v1/roles",
  createRolesRouter({
    listRoles: async () => {
      serviceCalls += 1;
      return ROLE_LIST;
    },
    getRoleDefinition: async () => {
      serviceCalls += 1;
      return ROLE_LIST[0];
    },
  } as never),
);

let baseUrl = "";
const server = app.listen(0, "127.0.0.1");
test.before(async () => {
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function getRoles(actor: Actor, screenPath: string | null): Promise<Answer> {
  currentActor = actor;
  const before = serviceCalls;
  const response = await fetch(`${baseUrl}/api/v1/roles`, {
    headers: screenPath === null ? {} : { "X-Screen-Path": screenPath },
  });
  const body = (await response.json()) as { data?: unknown; error?: { reason?: string } };
  return { status: response.status, reason: body.error?.reason ?? "", data: body.data, serviceCalls: serviceCalls - before };
}

const actorOf = (...roles: string[]): Actor => ({
  roles,
  permissions: [...new Set(roles.flatMap((role) => permissionsOf(role)))],
});

function inMenu(actor: Actor): boolean {
  const menu = getMenuForCurrentUser({
    userId: "user-a",
    tenantId: "tenant-a",
    roles: actor.roles,
    permissions: actor.permissions,
    enabledModules: [],
  });
  const paths: string[] = [];
  const walk = (items: typeof menu): void => {
    for (const item of items) {
      paths.push(item.path);
      if (item.children?.length) walk(item.children as typeof menu);
    }
  };
  walk(menu);
  return paths.includes(SCREEN_PATH);
}

// Requisito DECLARADO da rota web: o primeiro <PermissionGuard permissions={[...]}> depois do `path` da tela.
function routeGuardPermissions(): string[] {
  const appText = readFileSync(new URL("../frontend/src/App.tsx", import.meta.url), "utf8");
  const match = appText.match(
    /path="\/controle\/usuarios\/perfis"([\s\S]{0,400}?)<PermissionGuard permissions=\{\[([^\]]*)\]\}/,
  );
  assert.ok(match, "App.tsx sem guard de permissão na rota da tela");
  assert.ok(!match[1].includes("<Route"), "o guard encontrado pertence a outra rota");
  return [...match[2].matchAll(/"([^"]+)"/g)].map((found) => found[1]);
}

// Os gestores do sistema antigo: papel `legacy_*` do catálogo que gerencia perfis. Gerado, não escrito à mão.
const LEGACY_MANAGERS = ROLES.filter((role) => role.startsWith("legacy_") && permissionsOf(role).includes(ACTION));

test("T-21: há gestores do sistema antigo no catálogo (a prova não fica vazia)", () => {
  assert.ok(LEGACY_MANAGERS.length >= 2, `gestores legados com ${ACTION}: ${LEGACY_MANAGERS.join(", ")}`);
});

for (const role of LEGACY_MANAGERS) {
  test(`T-21: ${role} carrega os perfis pela tela Perfis de acesso (200 e a lista)`, async () => {
    const answer = await getRoles(actorOf(role), SCREEN_PATH);
    assert.equal(answer.status, 200, `${role} na tela nova: HTTP ${answer.status} ${answer.reason}`);
    assert.deepEqual(answer.data, ROLE_LIST);
    assert.equal(answer.serviceCalls, 1, "o handler tem de ser alcançado uma vez");
  });

  test(`T-21: ${role} continua carregando os perfis pela tela Usuários (200)`, async () => {
    const answer = await getRoles(actorOf(role), USERS_PATH);
    assert.equal(answer.status, 200, `${role} em /users: HTTP ${answer.status} ${answer.reason}`);
    assert.equal(answer.serviceCalls, 1);
  });
}

test("T-22: ação = menu = rota web = backend, como conjuntos, para todo papel do catálogo", async (t) => {
  const guard = routeGuardPermissions();
  assert.deepEqual(guard, [ACTION], "a rota web da tela exige gerenciar perfis");

  const sets = { action: [] as string[], menu: [] as string[], web: [] as string[], backend: [] as string[] };
  for (const role of ROLES) {
    const actor = actorOf(role);
    const action = actor.permissions.includes(ACTION);
    const menu = inMenu(actor);
    const web = guard.some((permission) => actor.permissions.includes(permission));
    const answer = await getRoles(actor, SCREEN_PATH);
    if (action) sets.action.push(role);
    if (menu) sets.menu.push(role);
    if (web) sets.web.push(role);
    if (answer.status === 200) sets.backend.push(role);
    t.diagnostic(
      `${role} · ação=${action} · menu=${menu} · web=${web} · backend=${answer.status}${answer.reason ? ` ${answer.reason}` : ""}`,
    );
  }
  assert.ok(sets.action.length > 0 && sets.action.length < ROLES.length, "a ação tem de separar os papéis");
  assert.deepEqual(sets.menu, sets.action, "menu × ação");
  assert.deepEqual(sets.web, sets.action, "rota web × ação");
  assert.deepEqual(sets.backend, sets.action, "backend × ação");
  t.diagnostic(`universo=${ROLES.length} · ação=${sets.action.length} (${sets.action.join(", ")})`);
});

test("T-22: quem não gerencia perfis recebe 403 permission_required e o serviço não é chamado — inclusive quem tem só a chave da tela", async () => {
  const withoutAction = ROLES.filter((role) => !permissionsOf(role).includes(ACTION));
  const keyOnly = withoutAction.filter((role) => permissionsOf(role).includes(SCREEN_KEY));
  assert.ok(withoutAction.length > 0, "todo papel gerencia perfis: nada a negar");
  assert.ok(keyOnly.length > 0, "nenhum papel tem a chave sem a ação: o caso não seria exercitado");
  for (const role of withoutAction) {
    const answer = await getRoles(actorOf(role), SCREEN_PATH);
    assert.equal(answer.status, 403, `${role}: HTTP ${answer.status}`);
    assert.equal(answer.reason, "permission_required", role);
    assert.equal(answer.serviceCalls, 0, `${role}: o serviço não pode ser chamado`);
  }
});

for (const role of LEGACY_MANAGERS) {
  test(`T-22: ${role} sem nenhuma das telas ligadas → 403 screen_permission_required, com qualquer página; com uma delas → 200`, async () => {
    const actor = actorOf(role);
    // B-GRV-TELA-OPERACAO-PATIO: a operação está ligada a Usuários e a Perfis de acesso; basta uma das chaves.
    const linkedKeys = screensForOperation("GET", "/api/v1/roles").map((screen) => screen.permission as string);
    const noKeys = { roles: actor.roles, permissions: actor.permissions.filter((permission) => !linkedKeys.includes(permission)) };
    const cases: Array<[string, Actor, string | null]> = [
      ["sem chave e sem o cabeçalho da tela", noKeys, null],
      ["sem chave, em tela que não classifica a operação", noKeys, UNCLASSIFIED_PATH],
      ["sem chave, na própria tela", noKeys, SCREEN_PATH],
    ];
    for (const path of [null, UNCLASSIFIED_PATH]) {
      const answer = await getRoles(actor, path);
      assert.equal(answer.status, 200, `${role}, com a chave e página ${path}: HTTP ${answer.status} ${answer.reason}`);
    }
    assert.ok(actor.permissions.includes(SCREEN_KEY), `${role} tem de ter a chave da tela no catálogo`);
    for (const [label, caseActor, screenPath] of cases) {
      const answer = await getRoles(caseActor, screenPath);
      assert.equal(answer.status, 403, `${role}, ${label}: HTTP ${answer.status}`);
      assert.equal(answer.reason, "screen_permission_required", `${role}, ${label}`);
      assert.equal(answer.serviceCalls, 0, `${role}, ${label}: o serviço não pode ser chamado`);
    }
  });
}

test("T-22: a operação de listar perfis fica classificada nas duas telas — Usuários preservada, Perfis de acesso nova", () => {
  const screens = screensForOperation("GET", "/api/v1/roles/");
  assert.deepEqual(screens.map((screen) => screen.path).sort(), [SCREEN_PATH, USERS_PATH].sort());
  const added = screens.find((screen) => screen.path === SCREEN_PATH);
  assert.equal(added?.permission, SCREEN_KEY);
  assert.deepEqual(added?.actionPermissions, [ACTION]);
  // O detalhe de um perfil não é consumido pela tela e não ganha classificação nova.
  assert.deepEqual(screensForOperation("GET", "/api/v1/roles/algum-perfil"), []);
});

test("T-22 (pares de papéis): com dois papéis somados, backend e menu seguem a ação — todos os pares do catálogo", async (t) => {
  let pairs = 0;
  let allowed = 0;
  for (let first = 0; first < ROLES.length; first += 1) {
    for (let second = first + 1; second < ROLES.length; second += 1) {
      const actor = actorOf(ROLES[first], ROLES[second]);
      const action = actor.permissions.includes(ACTION);
      const answer = await getRoles(actor, SCREEN_PATH);
      const label = `${ROLES[first]} + ${ROLES[second]}`;
      assert.equal(answer.status, action ? 200 : 403, `${label}: HTTP ${answer.status} ${answer.reason}`);
      if (!action) assert.equal(answer.reason, "permission_required", label);
      assert.equal(answer.serviceCalls, action ? 1 : 0, label);
      assert.equal(inMenu(actor), action, `${label}: menu × ação`);
      pairs += 1;
      if (action) allowed += 1;
    }
  }
  assert.equal(pairs, (ROLES.length * (ROLES.length - 1)) / 2);
  assert.ok(allowed > 0 && allowed < pairs);
  t.diagnostic(`pares=${pairs} · com acesso=${allowed}`);
});
