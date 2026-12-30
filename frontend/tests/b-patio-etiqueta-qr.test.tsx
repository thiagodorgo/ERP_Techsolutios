import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { elements, installMiniDom, propsOf, serialize } from "./helpers/mini-dom";

const browser = installMiniDom();
const { default: React, act, useLayoutEffect } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation, useNavigate, useNavigationType } = await import("react-router-dom");
const { App } = await import("../src/App");
const { fixtureMenuResponse } = await import("./helpers/fixture-menu");

const qrPath = "/patios/processos/qr/etiqueta-opaca";
const nextQrPath = "/patios/processos/qr/outra-etiqueta";
const processId = "b61a9f71-12b1-4109-9e8b-567c897fbe6d";
const contextKey = "erp-techsolutions.active-context";
const readPermission = ["impound:read"];

function json(data: unknown, status = 200) {
  return Response.json(data, { status });
}

async function mountApp(t: TestContext, permissions = readPermission) {
  const oldMocks = process.env.VITE_USE_MOCKS;
  process.env.VITE_USE_MOCKS = "false";
  browser.storage.clear();
  const { authSessionStorageKey } = await import("../src/modules/auth/auth.storage");
  browser.storage.set(authSessionStorageKey, JSON.stringify({
    user: {
      id: "operador", name: "Operador de teste", email: "operador@teste.example",
      roles: ["Operador Logistico"], backendRoles: ["operator"], permissions, status: "active",
    },
    accessToken: "sessao-de-teste",
    tokenType: "Bearer",
    expiresAt: "2999-01-01T00:00:00.000Z",
    provider: "local-jwt",
  }));
  function storageFor(tenantId: string) {
    return JSON.stringify({
      tenantId, tenantName: "Organização de teste", tenantStatus: "active",
      branchId: "filial", branchName: "Filial de teste", role: "Operador Logistico",
      permissions, enabledModules: ["patios"], scope: "tenant",
    });
  }
  browser.storage.set(contextKey, storageFor("org-a"));

  const requests: Array<{
    path: string;
    method: string | undefined;
    headers: Headers;
    signal: AbortSignal | null | undefined;
    respond: (response: Response) => void;
    reject: (error: Error) => void;
  }> = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "https://erp.example").pathname;
    const menu = fixtureMenuResponse(input, init?.method);
    if (menu) return menu;
    if (!path.startsWith("/api/v1/impound-qr/")) return json({ data: [] });
    return new Promise<Response>((respond, reject) => {
      requests.push({ path, method: init?.method, headers: new Headers(init?.headers), signal: init?.signal, respond, reject });
    });
  });

  const container = browser.doc.body.appendChild(browser.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const locations: string[] = [];
  const navigationTypes: string[] = [];
  let navigate: ReturnType<typeof useNavigate>;
  function ObserveLocation() {
    const { pathname } = useLocation();
    const routerNavigate = useNavigate();
    const navigationType = useNavigationType();
    useLayoutEffect(() => {
      navigate = routerNavigate;
      browser.win.location.pathname = pathname;
      locations.push(pathname);
      navigationTypes.push(navigationType);
    }, [navigationType, pathname, routerNavigate]);
    return null;
  }

  t.after(async () => {
    await act(() => root.unmount());
    browser.doc.body.removeChild(container);
    if (oldMocks === undefined) delete process.env.VITE_USE_MOCKS;
    else process.env.VITE_USE_MOCKS = oldMocks;
  });
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={["/patios/processos/qr/etiqueta-opaca"]} useTransitions={false}>
        <ObserveLocation />
        <App />
      </MemoryRouter>,
    );
  });

  return {
    requests, locations, navigationTypes, container,
    changeCode: () => act(() => navigate(nextQrPath)),
    changeContext: () => act(() => {
      const newValue = storageFor("org-b");
      browser.storage.set(contextKey, newValue);
      browser.win.dispatchEvent(Object.assign(new Event("storage"), { key: contextKey, newValue }));
    }),
  };
}

test("T-06 · resolve pela URL literal com sessão e abre o dossiê após retentar a conexão", async (t) => {
  const { requests, locations, navigationTypes, container } = await mountApp(t);
  assert.deepEqual(requests.map(({ path }) => path), ["/api/v1/impound-qr/etiqueta-opaca"]);
  assert.equal(requests[0].method, "GET");
  assert.equal(requests[0].headers.get("authorization"), "Bearer sessao-de-teste");
  assert.match(container.textContent, /Localizando processo/);
  assert.deepEqual(locations, [qrPath]);

  await act(() => requests[0].reject(new TypeError("conexão perdida: etiqueta-opaca")));
  assert.match(container.textContent, /Confira a conexão/);
  assert.doesNotMatch(serialize(container), /etiqueta-opaca/);
  const [retry] = elements(container, (element) => element.localName === "button" && element.textContent === "Tentar de novo");
  assert.ok(retry);
  await act(() => (propsOf(retry).onClick as () => void)());
  assert.equal(requests.length, 2);
  assert.equal(requests[1].path, requests[0].path);
  assert.match(container.textContent, /Localizando processo/);

  await act(async () => {
    requests[1].respond(json({ data: { processId } }));
    await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
  });
  assert.equal(locations.at(-1), `/patios/processos/${processId}`);
  assert.equal(navigationTypes.at(-1), "REPLACE");
  assert.doesNotMatch(JSON.stringify([...browser.storage]), /etiqueta-opaca/);
});

test("T-06 · sem impound:read, o App recusa antes de consultar a etiqueta", async (t) => {
  const { requests, locations, container } = await mountApp(t, []);
  assert.match(container.textContent, /Acesso não autorizado/);
  assert.deepEqual(locations, [qrPath]);
  assert.equal(requests.length, 0);
});

test("T-06 · etiqueta inválida e processo ausente têm o mesmo estado", async (t) => {
  const { requests, locations, container, changeCode } = await mountApp(t);
  assert.equal(requests.length, 1);
  await act(() => requests[0].respond(json({ error: { code: "IMPOUND_QR_INVALID", message: "etiqueta-opaca" } }, 404)));
  const invalid = container.querySelector('[data-state="empty"]')?.textContent;
  assert.match(invalid ?? "", /Processo não encontrado/);
  assert.doesNotMatch(serialize(container), /etiqueta-opaca/);

  await changeCode();
  await act(() => requests[1].respond(json({ error: { code: "IMPOUND_PROCESS_NOT_FOUND", message: "outra-etiqueta" } }, 404)));
  assert.equal(container.querySelector('[data-state="empty"]')?.textContent, invalid);
  assert.doesNotMatch(serialize(container), /outra-etiqueta/);

  assert.equal(locations.at(-1), nextQrPath);
});

test("T-06 · ignora respostas anteriores após trocar código e organização", async (t) => {
  const { requests, locations, container, changeCode, changeContext } = await mountApp(t);
  assert.equal(requests.length, 1);
  await changeCode();
  assert.equal(requests.length, 2);
  assert.ok(requests[0].signal?.aborted);
  await changeContext();
  assert.equal(requests.length, 3);
  assert.ok(requests[1].signal?.aborted);
  assert.equal(requests[2].headers.get("x-screen-organization"), "org-b");

  await act(() => {
    requests[0].respond(json({ data: { processId: "id-antigo" } }));
    requests[1].respond(json({ error: { message: "contexto anterior" } }, 404));
  });
  assert.equal(locations.at(-1), nextQrPath);
  assert.match(container.textContent, /Localizando processo/);

  await act(() => requests[2].respond(json({ error: { reason: "screen_permission_required" } }, 403)));
  assert.match(container.textContent, /Acesso não autorizado/);
  assert.doesNotMatch(container.textContent, /Parte desta tela não carregou/);
  assert.deepEqual(locations, [qrPath, nextQrPath]);
});
