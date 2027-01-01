import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./helpers/fixture-menu";
import { fixtureNavigationMenu as getMockNavigationMenu } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installMiniDom, serialize } from "./helpers/mini-dom";
import { MemoryRouter } from "react-router-dom";

import { buildSidebarNav, canAccessExitQueue, computeHiddenNavPaths, EXIT_QUEUE_ACCESS } from "../src/layouts/appSidebarNav";

// B-LEG-M01-01 (fatia 01c) — T-17, o eixo chave × papel das duas filas de saída (errata E-01C-04 da crítica).
// (a) chave de tela sem a chave operacional: nem menu, nem rota; (b) as duas chaves: a tela abre; (c) a chave de uma fila
// não abre a outra; (d) resposta 403 nunca deixa gesto acionável. A rota é a do App.tsx renderizado inteiro (mutação M-33:
// tirar o gate `impound:read_judicial_removals` da rota de Ordens judiciais tem de deixar este teste vermelho).

const storage = new Map<string, string>();
const originalGlobals = {
  document: Object.getOwnPropertyDescriptor(globalThis, "document"),
  navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
  window: Object.getOwnPropertyDescriptor(globalThis, "window"),
  fetch: Object.getOwnPropertyDescriptor(globalThis, "fetch"),
  mocks: process.env.VITE_USE_MOCKS,
};

function installBrowser(pathname: string, permissions: readonly string[]): void {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { pathname, search: "", hash: "" },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      },
      sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined, clear: () => undefined },
      matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    },
  });
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/api/v1/navigation/menu") {
        return Response.json({ data: getMockNavigationMenu().data, metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, allowedScreenPermissions: permissions.filter((key) => key.startsWith("screen:")) } });
      }
      return Response.json({ data: [] });
    },
  });
}

function restoreGlobals(): void {
  for (const key of ["window", "document", "navigator", "fetch"] as const) {
    const descriptor = originalGlobals[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  if (originalGlobals.mocks === undefined) delete process.env.VITE_USE_MOCKS;
  else process.env.VITE_USE_MOCKS = originalGlobals.mocks;
  storage.clear();
}

test.after(restoreGlobals);

/** Renderiza o App inteiro na rota pedida, com sessão de um ator de organização (papel técnico e permissões dados). */
async function renderAppAt(pathname: string, permissions: readonly string[], backendRoles: readonly string[] = ["operator"]): Promise<string> {
  await seedSession(pathname, permissions, backendRoles);
  const { App } = await import("../src/App");
  // Aguarda os módulos das duas rotas lazy antes de verificar o título.
  await Promise.all([
    import("../src/modules/patios/processes/pages/OtherDestinationsPage"),
    import("../src/modules/patios/processes/pages/JudicialRemovalsPage"),
  ]);
  // A consulta ao menu depende de um efeito que só roda no cliente.
  const browser = window;
  const { doc, win } = installMiniDom();
  Object.assign(win, { localStorage: browser.localStorage, sessionStorage: browser.sessionStorage, matchMedia: browser.matchMedia });
  win.location.pathname = pathname;
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(doc.body.appendChild(doc.createElement("div")) as unknown as Element);
  try {
    await React.act(async () => {
      root.render(<MemoryRouter initialEntries={[pathname]}><App /></MemoryRouter>);
    });
    // Com a máquina ocupada, a rota lazy pode terminar depois do primeiro desenho: espera a tela ou a negativa, até 5 s.
    let html = serialize(doc.body);
    for (let i = 0; i < 100 && !/<h1/.test(html) && !DENIED.test(html); i++) {
      await React.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
      html = serialize(doc.body);
    }
    return html;
  } finally {
    await React.act(async () => root.unmount());
  }
}

async function seedSession(pathname: string, permissions: readonly string[], backendRoles: readonly string[]): Promise<void> {
  installBrowser(pathname, permissions);
  process.env.VITE_USE_MOCKS = "false";
  const { authSessionStorageKey } = await import("../src/modules/auth/auth.storage");
  storage.clear();
  storage.set(
    authSessionStorageKey,
    JSON.stringify({
      user: {
        id: "user-a",
        name: "Pessoa de teste",
        email: "pessoa@teste.example",
        cognitoSubject: "sub-a",
        roles: ["Operador Logistico"],
        backendRoles: [...backendRoles],
        permissions: [...permissions],
        status: "active",
      },
      accessToken: "token-de-teste",
      tokenType: "Bearer",
      expiresAt: "2999-01-01T00:00:00.000Z",
      provider: "local-jwt",
    }),
  );
  storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "tenant-a",
      tenantName: "Organização de teste",
      tenantStatus: "active",
      branchId: "filial-a",
      branchName: "Filial de teste",
      role: "Operador Logistico",
      permissions: [...permissions],
      enabledModules: [],
      scope: "tenant",
    }),
  );
}

const DENIED = /Acesso não autorizado/;
const title = (name: string) => new RegExp(`<h1[^>]*>${name}</h1>`);
const outcome = (html: string) => `negado=${DENIED.test(html)} h1=${JSON.stringify(html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1] ?? null)}`;

const OTHER = EXIT_QUEUE_ACCESS.otherDestinations;
const JUDICIAL = EXIT_QUEUE_ACCESS.judicialRemovals;

function menuShows(path: string, permissions: readonly string[], backendRoles: readonly string[]): boolean {
  const hidden = computeHiddenNavPaths([], [], permissions, backendRoles);
  return buildSidebarNav(["Operador Logistico"], hidden)
    .flatMap((group) => group.items)
    .some((item) => item.path === path);
}

test("T-17a Chave de tela sem a chave operacional: nem menu, nem rota", async () => {
  for (const [access, name] of [
    [OTHER, "Outros destinos"],
    [JUDICIAL, "Ordens judiciais"],
  ] as const) {
    const screenOnly = ["impound:read", access.screenPermission];
    for (const roles of [["operator"], ["legacy_operador"]]) {
      assert.equal(canAccessExitQueue(screenOnly, roles, access.permissions, access.screenPermission), false);
      assert.equal(menuShows(access.path, screenOnly, roles), false, `${name}: menu escondido sem a chave operacional (${roles[0]})`);
      const html = await renderAppAt(access.path, screenOnly, roles);
      assert.ok(DENIED.test(html) && !title(name).test(html), `${name}: rota negada sem a chave operacional (${roles[0]}): ${outcome(html)}`);
    }
    // Perfil do sistema velho com a chave operacional e SEM a chave de tela: também fica fora.
    const legacyNoScreen = [...access.permissions];
    assert.equal(menuShows(access.path, legacyNoScreen, ["legacy_operador"]), false);
    const html = await renderAppAt(access.path, legacyNoScreen, ["legacy_operador"]);
    assert.ok(DENIED.test(html), `${name}: perfil do sistema velho sem a chave de tela é negado: ${outcome(html)}`);
  }
});

test("T-17b As duas chaves: menu e rota abrem a tela certa", async () => {
  for (const [access, name] of [
    [OTHER, "Outros destinos"],
    [JUDICIAL, "Ordens judiciais"],
  ] as const) {
    for (const roles of [["operator"], ["legacy_operador"]]) {
      const both = [...access.permissions, access.screenPermission];
      assert.equal(menuShows(access.path, both, roles), true, `${name}: menu visível (${roles[0]})`);
      const html = await renderAppAt(access.path, both, roles);
      assert.ok(title(name).test(html) && !DENIED.test(html), `${name}: a tela abre (${roles[0]}): ${outcome(html)}`);
    }
  }
});

test("T-17c A chave de uma fila não abre a outra", async () => {
  const otherKeys = [...OTHER.permissions, OTHER.screenPermission];
  const judicialKeys = [...JUDICIAL.permissions, JUDICIAL.screenPermission];

  assert.equal(menuShows(JUDICIAL.path, otherKeys, ["operator"]), false, "Outros destinos não mostra Ordens judiciais no menu");
  let html = await renderAppAt(JUDICIAL.path, otherKeys);
  assert.ok(DENIED.test(html) && !title("Ordens judiciais").test(html), `a chave de Outros destinos não abre Ordens judiciais: ${outcome(html)}`);

  assert.equal(menuShows(OTHER.path, judicialKeys, ["operator"]), false, "Ordens judiciais não mostra Outros destinos no menu");
  html = await renderAppAt(OTHER.path, judicialKeys);
  assert.ok(DENIED.test(html) && !title("Outros destinos").test(html), `a chave de Ordens judiciais não abre Outros destinos: ${outcome(html)}`);

  // Na tela aberta, o atalho para a outra fila só vira link para quem pode abri-la.
  html = await renderAppAt(OTHER.path, otherKeys);
  assert.equal(html.includes('href="/patios/ordens-judiciais"'), false, "sem a chave judicial, nenhum link para Ordens judiciais");
  html = await renderAppAt(OTHER.path, [...otherKeys, ...judicialKeys]);
  assert.equal(html.includes('href="/patios/ordens-judiciais"'), true, "com as duas chaves, o atalho aparece");
});

test("T-17d Resposta 403: a tela vira o aviso e nenhum gesto fica acionável", async () => {
  const { ExitQueueViewB } = await import("../src/modules/patios/processes/components/aparencias/ExitQueueViewB");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  await seedSession(OTHER.path, [...OTHER.permissions, ...JUDICIAL.permissions], ["operator"]);
  for (const View of [ExitQueueViewB]) {
    for (const queue of ["other_destinations", "judicial"] as const) {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <AuthProvider>
          <TenantProvider>
          <PermissionProvider>
          <View
            queue={queue}
            headerActions={<button type="button">Buscar</button>}
            filters={<select aria-label="Pátio" />}
            items={[]}
            total={0}
            loading={false}
            error={null}
            denied
            stale={false}
            lastUpdatedAt={null}
            onRetry={() => undefined}
            hasAnyFilter={false}
            columns={[]}
            sort={null}
            onSort={() => undefined}
            expandedKey={null}
            onToggleRow={() => undefined}
            renderDetail={() => null}
            pager={null}
            focus={null}
            onFocus={() => undefined}
            onClearFocus={() => undefined}
            yardId=""
            otherQueueLink={<a href="/patios/ordens-judiciais">Ordens judiciais</a>}
            today={new Date("2026-12-18T12:00:00.000Z")}
          />
          </PermissionProvider>
          </TenantProvider>
          </AuthProvider>
        </MemoryRouter>,
      );
      assert.match(html, /Acesso não permitido/);
      assert.equal(/<button/.test(html), false, `${View.name}/${queue}: nenhum botão com 403`);
      assert.equal(/<select|<input|<a /.test(html), false, `${View.name}/${queue}: nenhum campo nem link com 403`);
      assert.equal(/<tr/.test(html), false, `${View.name}/${queue}: nenhuma linha com 403`);
    }
  }
});
