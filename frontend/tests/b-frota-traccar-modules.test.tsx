// B-FROTA-TRACCAR-KM (frente P) — T-01 [CA-01]: Frota (vehicles) e Telemetria (telemetry) são
// controles INDEPENDENTES e ficam SEMPRE ocultos/desabilitados quando o perfil não tem
// platform:modules:manage. Página real, provedores reais, dublê só na fronteira HTTP.
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "));
};
after(async () => {
  if (leftover) await leftover();
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { PlatformTenantModulesPage } = await import("../src/modules/platform/pages/PlatformTenantModulesPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const createElement = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let passo = 0; passo < 8; passo++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const ORG_ID = "99111111-1111-4111-8111-111111111111";
const ORG = {
  id: ORG_ID,
  name: "Organização Frota",
  slug: "organizacao-frota",
  status: "active",
  createdAt: "2026-12-01T12:00:00.000Z",
  system: false,
  group: { id: "99222222-2222-4222-8222-222222222222", name: "Grupo Frota" },
  setup: { complete: false, missing: ["plan"] },
};
const detail = (subscription: unknown) => ({
  id: ORG_ID,
  name: ORG.name,
  slug: ORG.slug,
  status: "active",
  createdAt: ORG.createdAt,
  moduleCount: 1,
  modules: [{ key: "dashboard", label: "Dashboard", enabled: true }],
  users: [],
  subscription,
});

type Mod = { key: string; name: string; description: string; category: "MVP" | "Fase 2" | "Enterprise"; status: "enabled" | "disabled" | "blocked_by_plan"; availableInPlan: boolean };
const CATALOG = [
  { key: "dashboard", name: "Dashboard", description: "Indicadores.", category: "MVP" },
  { key: "vehicles", name: "Frota", description: "Veículos.", category: "Fase 2" },
  { key: "telemetry", name: "Telemetria", description: "Traccar.", category: "Fase 2" },
] as const;
const semAssinatura = (ligados: readonly string[]): Mod[] => CATALOG.map((module) => ({ ...module, availableInPlan: true, status: ligados.includes(module.key) ? "enabled" : "disabled" }));

let patchBodies: unknown[] = [];
function installFetch(modules: Mod[], subscription: unknown) {
  patchBodies = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (method === "PATCH" && url.endsWith(`/platform/tenants/${ORG_ID}/modules`)) {
      patchBodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : undefined);
      return json(200, modules);
    }
    if (method === "GET" && url.endsWith(`/platform/tenants/${ORG_ID}/modules`)) return json(200, { data: modules });
    if (method === "GET" && url.endsWith(`/platform/tenants/${ORG_ID}/detail`)) return json(200, { data: detail(subscription) });
    if (method === "GET" && url.endsWith(`/platform/tenants/${ORG_ID}`)) return json(200, { data: ORG });
    return json(599, { error: { code: "sem_fixture" } });
  }) as typeof fetch;
}

let leftover: (() => Promise<void>) | null = null;
async function mount(modules: Mod[], subscription: unknown, { canManage }: { canManage: boolean }) {
  if (leftover) await leftover();
  const permissions = canManage ? ["platform:tenants:read", "platform:modules:manage"] : ["platform:tenants:read"];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Super Admin"], permissions } });
  installFetch(modules, subscription);
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      createElement(MemoryRouter, { initialEntries: [`/platform/tenants/${ORG_ID}/modules`] },
        createElement(AuthProvider, null, createElement(TenantProvider, null, createElement(PermissionProvider, null,
          createElement(Routes, null, createElement(Route, { path: "/platform/tenants/:tenantId/modules", element: createElement(PlatformTenantModulesPage) })))))),
    );
  });
  await settle();
  const card = (name: string) => {
    const article = elements(container, (element) => hasClass(element, "platform-module-card")).find((element) => text(elements(element, (node) => node.localName === "strong")[0] as MiniDomElement) === name);
    assert.ok(article, `cartão ${name}`);
    const input = elements(article, (element) => element.localName === "input")[0] as MiniDomElement;
    return { checked: Boolean(propsOf(input).checked), disabled: Boolean(propsOf(input).disabled), input };
  };
  const toggle = async (name: string) => {
    const { input } = card(name);
    await act(async () => {
      (propsOf(input).onChange as (event: unknown) => void)({ target: input, currentTarget: input });
    });
    await settle();
  };
  const save = async () => {
    const button = elements(container, (element) => element.localName === "button").find((element) => text(element).includes("Salvar alterações"));
    assert.ok(button, "botão Salvar alterações");
    await act(async () => {
      button.click();
    });
    await settle();
  };
  const unmount = async () => {
    leftover = null;
    await act(async () => {
      root.unmount();
    });
    container.parentNode?.removeChild(container);
  };
  leftover = unmount;
  return {
    card,
    toggle,
    save,
    unmount,
    pageText: () => text(container).replace(/\s+/g, " "),
    checkboxCount: () => elements(container, (element) => element.localName === "input").length,
  };
}

test("[CA-01] Frota e Telemetria são controles independentes e ocultos sem permissão", async () => {
  // Com platform:modules:manage os dois switches são independentes.
  const page = await mount(semAssinatura([]), null, { canManage: true });

  await page.toggle("Frota");
  await page.save();
  assert.deepEqual(patchBodies, [{ enabledModules: ["vehicles"] }], "ligar Frota NÃO liga Telemetria");

  await page.toggle("Telemetria");
  await page.save();
  assert.deepEqual(patchBodies[1], { enabledModules: ["telemetry"] }, "ligar Telemetria NÃO liga Frota (independentes)");

  await page.unmount();

  // Sem platform:modules:manage a tela é só consulta e os controles NÃO aparecem.
  const readonly = await mount(semAssinatura(["vehicles", "telemetry"]), null, { canManage: false });

  assert.match(readonly.pageText(), /Somente consulta/);
  assert.equal(readonly.checkboxCount(), 0, "sem permissão nenhum controle de alteração é renderizado");
  const salvar = elements(dom.doc.body as unknown as MiniDomElement, (element) => element.localName === "button" && text(element).includes("Salvar alterações"))[0];
  assert.equal(salvar, undefined, "sem permissão não há botão Salvar alterações");

  await readonly.unmount();
});
