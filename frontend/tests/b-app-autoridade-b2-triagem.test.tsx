import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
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

// Guarda quais bytes cada endereço local carrega, para conferir o que foi ABERTO.
const opened = new Map<string, Blob>();
const revoked: string[] = [];
let sequence = 0;
URL.createObjectURL = ((blob: Blob) => {
  const url = `blob:foto-${(sequence += 1)}`;
  opened.set(url, blob);
  return url;
}) as typeof URL.createObjectURL;
URL.revokeObjectURL = ((url: string) => {
  revoked.push(url);
}) as typeof URL.revokeObjectURL;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { PedidosAutoridadePage } = await import("../src/modules/patios/requests/pages/PedidosAutoridadePage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = async () => {
  for (let round = 0; round < 10; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const CALL = "00000000-0000-4000-8000-000000000001";
const PHOTO_A = "00000000-0000-4000-8000-0000000000f1";
const PHOTO_B = "00000000-0000-4000-8000-0000000000f2";
const ITEM = {
  id: CALL, plate: "ABC1D23", ownerName: null, vehicleModel: "Sedan", vehicleColor: null, status: "OPEN",
  pendingFields: [], hasNewInfo: false, joinedCount: 1, requestedAt: "2026-12-20T12:00:00.000Z", receivedAt: null,
  updatedAt: "2026-12-20T12:00:00.000Z", authorityName: "Polícia Rodoviária", authorityUnitName: "Posto 3",
  workOrderId: null, yardId: null, yardName: null,
};
const DETAIL = {
  ...ITEM,
  requester: { authorityName: "Polícia Rodoviária", agentName: "Agente Sintético", registrationNumber: "123" },
  original: { fields: { plate: "abc-1d23" }, truncatedFields: [] },
  joined: [], joinedHiddenCount: 0, serviceCatalogId: null, latitude: null, longitude: null,
};

const calls: string[] = [];
let refs: string[] = [PHOTO_A, PHOTO_B];
let listStatus = 200;
let networkDown = false;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  calls.push(url);
  const photo = url.match(/\/authority-removals\/[^/]+\/photos\/([^/?]+)$/);
  if (photo) return new Response(`bytes-da-${photo[1]}`, { status: 200, headers: { "content-type": "image/jpeg" } });
  if (url.endsWith(`/authority-removals/${CALL}/photos`)) {
    if (networkDown) throw new TypeError("fetch failed");
    if (listStatus !== 200) return json(listStatus, { error: { code: "FORBIDDEN", reason: "permission_required", message: "x" } });
    return json(200, { data: refs.map((photo_ref) => ({ photo_ref, content_type: "image/jpeg" })) });
  }
  if (url.includes(`/authority-removals/${CALL}/options`)) return json(200, { data: { yards: [], services: [] } });
  if (url.includes(`/authority-removals/${CALL}`)) return json(200, { data: DETAIL });
  if (url.includes("/authority-removals?")) return json(200, { data: [ITEM], pagination: { total: 1, limit: 200, offset: 0 } });
  return json(599, { error: { code: "SEM_ROTA", reason: "sem_rota", message: url } });
}) as typeof fetch;

async function openRequest(permissions: string[]) {
  dom.storage.clear();
  dom.intervals.length = 0;
  calls.length = 0;
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-pedidos", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "fil-01", branchName: "Matriz", role: "Gestor", permissions, enabledModules: ["patios"], scope: "tenant" }),
  );
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/patios/pedidos"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(PedidosAutoridadePage)))) as never) as never);
  });
  await settle();
  await fire(elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") !== null)[0]!);
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const button = (root: MiniDomElement, name: RegExp) => elements(root, (el) => el.localName === "button" && name.test(el.getAttribute("aria-label") ?? text(el).trim()))[0];
const images = (root: MiniDomElement) => elements(root, (el) => el.localName === "img");
const fire = async (el: MiniDomElement) => {
  assert.ok(el, "elemento ausente");
  await act(async () => {
    (propsOf(el).onClick as (event: unknown) => void)({ target: {}, stopPropagation: () => undefined, preventDefault: () => undefined });
  });
  await settle();
};
const photoCalls = () => calls.filter((url) => url.includes("/photos"));

const TRIAGE = ["authority_removals:read", "authority_removals:receive"];

test("T-B2-04 (triagem): quem recebe o pedido vê as fotos e abre a foto certa", async () => {
  const { container, unmount } = await openRequest(TRIAGE);
  assert.equal(images(container).length, 2);
  const second = button(container, /^Abrir foto 2$/)!;
  await fire(second);
  const big = images(dom.doc.body as unknown as MiniDomElement).find((img) => /ampliada/.test(String(propsOf(img).alt)));
  assert.ok(big, "a foto abre ampliada");
  assert.equal(await opened.get(String(propsOf(big!).src))!.text(), `bytes-da-${PHOTO_B}`);
  const before = revoked.length;
  await unmount();
  assert.equal(revoked.length - before, 2, "nada de foto fica na memória depois de sair");
});

test("T-B2-04 (triagem): quem só lê a fila não vê o bloco nem pede foto", async () => {
  const { container, unmount } = await openRequest(["authority_removals:read"]);
  assert.match(text(container), /Falta|Posto 3/);
  assert.doesNotMatch(text(container), /Fotos do pedido/);
  assert.deepEqual(photoCalls(), []);
  await unmount();
});

test("fotos: pedido sem foto, acesso negado e sem internet dizem coisas diferentes; tentar novamente recupera", async () => {
  refs = [];
  let view = await openRequest(TRIAGE);
  assert.match(text(view.container), /O pedido chegou sem fotos\./);
  await view.unmount();
  refs = [PHOTO_A];

  listStatus = 403;
  view = await openRequest(TRIAGE);
  assert.match(text(view.container), /Acesso não permitido às fotos deste pedido\./);
  assert.equal(images(view.container).length, 0);
  await view.unmount();
  listStatus = 200;

  networkDown = true;
  view = await openRequest(TRIAGE);
  assert.match(text(view.container), /Não foi possível carregar as fotos\./);
  assert.doesNotMatch(text(view.container), /O pedido chegou sem fotos/);
  networkDown = false;
  await fire(button(view.container, /^Tentar novamente$/)!);
  assert.equal(images(view.container).length, 1);
  await view.unmount();
});
