import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-ASS-10b (T5, F9) — T-APAR-1 do plano v2 (§8.1, §6.6): o seletor de aparência chega ao console da plataforma.
//   (a) o menu do shell da organização (`AppShell`, `AppearanceMenu` sem escopo) NÃO lista "Cloud Billing";
//   (b) o do `PlatformLayout`, montado de verdade e aberto pelo gatilho, lista SÓ as telas de plataforma (as 3 opções da
//       referência aprovada);
//   (c) a escolha grava sem organização ativa, na chave `techsol.aparencia.plataforma.<userId>`, e nada na chave de
//       organização; o hook lê dali; uma tela de organização continua na chave da organização.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { PlatformLayout } = await import("../src/layouts/PlatformLayout");
const { APPEARANCE_SCREENS, SingleDesignNotice } = await import("../src/modules/appearance");
const { AppearanceChoices } = await import("./helpers/appearance-choices");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
// B-ASS-10c-OPERACAO: a tela "Cobrança" entra no menu do console, com as 3 aparências aprovadas em 20/11.
const PLATFORM_LABELS = ["A · Fiel à referência", "B · Analítica", "C · Fechamento e grupos", "A · Fiel ao console", "B · Mesa de revisão", "C · Por organização"];
const USER_ID = mockSession.user.id;

function providers(child: unknown, path = "/platform/overview") {
  return h(MemoryRouter, { initialEntries: [path] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, child as never))));
}

async function mount(node: unknown) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(node as never);
  });
  return {
    container: container as MiniDomElement,
    unmount: async () => {
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
}

const radios = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("role") === "menuitemradio");

function seedPlatformSession() {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Super Admin"], permissions: [...mockSession.user.permissions] } });
}

test("T-APAR-1 (a) o menu do shell da organização não lista \"Cloud Billing\"; o AppShell monta o menu sem escopo de plataforma", async () => {
  seedPlatformSession();
  const { container, unmount } = await mount(providers(h("div", { role: "menu" }, h(AppearanceChoices, { onChosen: () => undefined }))));
  try {
    const html = text(container);
    assert.doesNotMatch(html, /Custo da nuvem/);
    const tenantScreens = APPEARANCE_SCREENS.filter((screen) => (screen.scope ?? "tenant") === "tenant");
    assert.doesNotMatch(html, /Cobrança/);
    assert.equal(radios(container).length, 3 * tenantScreens.length, "3 opções por tela de organização, nenhuma de plataforma");
  } finally {
    await unmount();
  }
  for (const layout of ["layouts/AppShell.tsx", "layouts/PlatformLayout.tsx"]) assert.doesNotMatch(readFileSync(resolve(SRC, layout), "utf8"), /AppearanceMenu/, `${layout}: o menu antigo saiu`);
});

test("T-APAR-1 (c) o aviso migra a preferência da plataforma sem organização ativa", async () => {
  seedPlatformSession();
  assert.equal(dom.storage.has("erp-techsolutions.active-context"), false);
  const key = `techsol.aparencia.plataforma.${USER_ID}`;
  dom.storage.set(key, JSON.stringify({ "platform-cloud-billing": "C", "platform-billing": "C" }));
  const { container, unmount } = await mount(providers(h("div", null,
    h(AppearanceChoices, { onChosen: () => undefined, scope: "platform" }),
    h(SingleDesignNotice, { screenKey: "platform-cloud-billing" }),
    h(SingleDesignNotice, { screenKey: "platform-billing" }),
  )));
  try {
    assert.equal(radios(container).length, 0);
    const notices = () => elements(container, (el) => el.hasAttribute("data-aviso-desenho-unico"));
    assert.deepEqual(notices().map((el) => el.getAttribute("data-aviso-desenho-unico")), ["platform-cloud-billing", "platform-billing"]);
    const dismiss = (el: MiniDomElement) => elements(el, (item) => item.localName === "button" && text(item).trim() === "Entendi")[0];
    for (const notice of notices()) {
      const button = dismiss(notice);
      assert.ok(button);
      await act(async () => { (propsOf(button).onClick as () => void)(); });
    }
    assert.equal(notices().length, 0);
    assert.deepEqual(JSON.parse(dom.storage.get(key) ?? "null"), { "platform-cloud-billing": "B", "platform-billing": "A" });
    assert.deepEqual([...dom.storage.keys()].filter((name) => name.startsWith("techsol.aparencia.") && name !== key), []);
  } finally {
    await unmount();
  }
});
