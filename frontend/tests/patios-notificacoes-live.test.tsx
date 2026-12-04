import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, serialize, text, type MiniDomElement } from "./helpers/mini-dom";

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

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { NotificacoesPage } = await import("../src/modules/patios/notifications/pages/NotificacoesPage");
const { NotificationActions } = await import("../src/modules/patios/notifications/components/NotificationActions");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");
const { todayBusinessDay } = await import("../src/modules/patios/notifications/notifications.adapter");
type TenantContext = import("../src/modules/context/types").TenantContext;
type NotificationsApiContext = import("../src/modules/patios/notifications/notifications.types").NotificationsApiContext;

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let round = 0; round < 8; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Call = { readonly method: string; readonly url: string; readonly body: unknown };
let calls: Call[] = [];
let queueResponse: unknown = { items: [], total: 0, page: 1, pageSize: 25, counts: { overdue: 0, dueSoon: 0, due8To14: 0, due15To21: 0, dueAfter21: 0, all: 0 } };
let trailResponse: unknown = { items: [], total: 0, page: 1, pageSize: 25, counts: { DUE: 0, ISSUED: 0, WAIVED: 0, FAILED: 0 } };

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  calls.push({ method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (url.includes("/impound-notifications/to-notify")) return json(200, queueResponse);
  if (url.includes("/notifications/") && url.endsWith("/issue")) return json(200, {});
  if (url.includes("/notifications/") && url.endsWith("/waive")) return json(200, {});
  if (url.includes("/impound-notifications")) return json(200, trailResponse);
  return json(599, { error: { code: "SEM_ROTA", reason: "sem_rota", message: url } });
}) as typeof fetch;

const click = async (el: MiniDomElement) => {
  await act(async () => {
    (propsOf(el).onClick as (event?: unknown) => void)({ target: el });
  });
};
const typeInto = async (el: MiniDomElement, value: string) => {
  await act(async () => {
    (propsOf(el).onChange as (event: unknown) => void)({ target: { value } });
  });
};
const buttonByText = (root: MiniDomElement, re: RegExp) => elements(root, (el) => el.localName === "button" && re.test(text(el)))[0];
const kpiButton = (root: MiniDomElement, label: string) => elements(root, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? "").startsWith(`${label}:`))[0];
const rowByKey = (root: MiniDomElement, key: string) => elements(root, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === key)[0];
const searchInput = (root: MiniDomElement) => elements(root, (el) => el.localName === "input" && el.getAttribute("placeholder") === "Buscar pela placa")[0];
const tabByText = (root: MiniDomElement, label: string) => elements(root, (el) => el.getAttribute("role") === "tab" && text(el).includes(label))[0];

const CONTEXT: TenantContext = {
  tenantId: "ten-patios-01",
  tenantName: "Pátio Sintético",
  tenantStatus: "active",
  branchId: "fil-01",
  branchName: "Filial Sintética",
  role: "Gestor Operacional",
  permissions: [],
  enabledModules: ["patios"],
  scope: "tenant",
};

async function mountPage(permissions: readonly string[], initialEntry = "/patios/notificacoes", clearStorage = true) {
  if (clearStorage) dom.storage.clear();
  dom.intervals.length = 0;
  calls = [];
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({ ...CONTEXT, permissions: [...permissions] }));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [initialEntry] },
        h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(NotificacoesPage)))) as never) as never,
    );
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const dueItem = (overrides: Record<string, unknown> = {}) => ({
  processId: "p-due",
  plate: "TST0D00",
  processStatus: "ACTIVE_CUSTODY",
  kind: "OWNER_INITIAL",
  kindLabel: "Notificação inicial ao proprietário",
  dueAt: "2026-11-28T13:00:00.000Z",
  overdue: true,
  daysToDue: -2,
  notificationId: "n-due",
  notificationStatus: "DUE",
  notificationStatusLabel: "Devida",
  ...overrides,
});
const queueOf = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 25,
  counts: { overdue: items.length, dueSoon: 0, due8To14: 0, due15To21: 0, dueAfter21: 0, all: items.length },
  ...extra,
});

test("A2 · item futuro sem notificação materializada não oferece Registrar emissão (página real)", async () => {
  queueResponse = queueOf([{ ...dueItem(), processId: "p-futuro", plate: "TST0F00", notificationId: null, notificationStatus: null, notificationStatusLabel: null, daysToDue: -1 }]);
  const page = await mountPage(["impound:read", "impound:notify"]);
  try {
    const row = rowByKey(page.container, "p-futuro:OWNER_INITIAL");
    assert.ok(row, "a linha do item futuro aparece");
    await click(row);
    await settle();
    const html = serialize(page.container);
    assert.doesNotMatch(html, /Registrar emissão/);
    assert.match(html, /O prazo venceu\. A notificação entra para registro/);
  } finally {
    await page.unmount();
  }
});

test("A2 · controle positivo: item DUE com id e impound:notify oferece Registrar emissão", async () => {
  queueResponse = queueOf([dueItem()]);
  const page = await mountPage(["impound:read", "impound:notify"]);
  try {
    await click(rowByKey(page.container, "p-due:OWNER_INITIAL"));
    await settle();
    assert.match(serialize(page.container), /Registrar emissão/);
  } finally {
    await page.unmount();
  }
});

test("A2 · controle de permissão: sem impound:notify o item DUE não oferece Registrar emissão", async () => {
  queueResponse = queueOf([dueItem()]);
  const page = await mountPage(["impound:read"]);
  try {
    await click(rowByKey(page.container, "p-due:OWNER_INITIAL"));
    await settle();
    assert.doesNotMatch(serialize(page.container), /Registrar emissão/);
  } finally {
    await page.unmount();
  }
});

test("t2-13 · o canal preferido da organização chega ao formulário de emissão da página", async () => {
  queueResponse = queueOf([dueItem()], { preferredChannel: "EDICT" });
  const page = await mountPage(["impound:read", "impound:notify"]);
  try {
    await click(rowByKey(page.container, "p-due:OWNER_INITIAL"));
    await settle();
    await click(buttonByText(page.container, /Registrar emissão/));
    await settle();
    const select = elements(page.container, (el) => el.localName === "select")[0];
    assert.ok(select, "o formulário de emissão abriu");
    assert.equal(propsOf(select).value, "EDICT", "o canal preferido do servidor vem selecionado");
  } finally {
    await page.unmount();
  }
});

async function mountActions(preferredChannel: "SNE" | "EDICT" | null, onDone: () => void) {
  dom.storage.clear();
  calls = [];
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const context: NotificationsApiContext = { tenantId: "ten-patios-01", token: "token-sintetico" };
  await act(async () => {
    root.render(h(NotificationActions, { context, processId: "p-due", notificationId: "n-due", preferredChannel, onDone }) as never);
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

test("t2-13 · emissão abre com canal preferido SNE, data de hoje e envia a seleção", async () => {
  const done: string[] = [];
  const view = await mountActions("SNE", () => done.push("done"));
  try {
    await click(buttonByText(view.container, /Registrar emissão/));
    await settle();
    const select = elements(view.container, (el) => el.localName === "select")[0];
    assert.equal(propsOf(select).value, "SNE");
    const dateInput = elements(view.container, (el) => el.localName === "input" && propsOf(el).type === "date")[0];
    assert.ok(dateInput, "o campo de data da emissão abriu");
    assert.equal(propsOf(dateInput).value, todayBusinessDay(), "a data é a de hoje");
    await click(buttonByText(view.container, /Confirmar emissão/));
    await settle();
    const issue = calls.find((call) => call.method === "POST" && call.url.endsWith("/issue"));
    assert.ok(issue, "a emissão foi enviada");
    assert.equal((issue!.body as { channel: string }).channel, "SNE", "o payload leva o canal selecionado");
    assert.ok((issue!.body as { issuedAt?: string }).issuedAt, "o payload leva o instante da emissão");
    assert.deepEqual(done, ["done"]);
  } finally {
    await view.unmount();
  }
});

test("t2-13 · sem preferência o canal abre POSTAL", async () => {
  const view = await mountActions(null, () => undefined);
  try {
    await click(buttonByText(view.container, /Registrar emissão/));
    await settle();
    const select = elements(view.container, (el) => el.localName === "select")[0];
    assert.equal(propsOf(select).value, "POSTAL");
  } finally {
    await view.unmount();
  }
});

test("t2-10 · filtros e aba sobrevivem à remontagem (bloco da trilha + placa)", async () => {
  trailResponse = {
    items: [{ id: "n-9", processId: "p-9", kind: "OWNER_INITIAL", kindLabel: "Notificação inicial ao proprietário", status: "ISSUED", statusLabel: "Emitida", dueAt: "2026-10-01T13:00:00.000Z", issuedAt: "2026-10-02T15:00:00.000Z", channel: "EDICT", channelLabel: "Edital", recipientRef: null, reason: null, vehicle: { processId: "p-9", plate: "TST9Z99", processStatus: "ACTIVE_CUSTODY" } }],
    total: 1, page: 1, pageSize: 25, counts: { DUE: 0, ISSUED: 1, WAIVED: 0, FAILED: 0 },
  };
  const first = await mountPage(["impound:read", "impound:notify"]);
  try {
    await click(kpiButton(first.container, "Emitidas"));
    await settle();
    await typeInto(searchInput(first.container), "TST9Z99");
    await settle();
    const saved = JSON.parse(dom.win.localStorage.getItem("patios:notificacoes:view") ?? "null") as { bloco?: string; placa?: string };
    assert.deepEqual(saved, { bloco: "emitidas", placa: "TST9Z99" }, "a preferência foi gravada");
  } finally {
    await first.unmount();
  }
  const second = await mountPage(["impound:read", "impound:notify"], "/patios/notificacoes", false);
  try {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    await settle();
    assert.equal(tabByText(second.container, "Notificações registradas").getAttribute("aria-selected"), "true", "a aba da trilha volta ativa");
    assert.match(serialize(second.container), /Filtro: Emitidas/);
    assert.equal(propsOf(searchInput(second.container)).value, "TST9Z99", "a placa volta no campo");
    const trailCall = [...calls].reverse().find((call) => call.url.includes("/impound-notifications?"));
    assert.ok(trailCall, "a consulta da trilha foi refeita");
    assert.match(trailCall!.url, /status=ISSUED/);
    assert.match(trailCall!.url, /plate=TST9Z99/);
  } finally {
    await second.unmount();
  }
});

test("t2-10 · bloco da fila também persiste e restaura", async () => {
  const first = await mountPage(["impound:read", "impound:notify"]);
  try {
    await click(kpiButton(first.container, "Prazo vencido"));
    await settle();
    const saved = JSON.parse(dom.win.localStorage.getItem("patios:notificacoes:view") ?? "null") as { bloco?: string };
    assert.equal(saved.bloco, "vencidas");
  } finally {
    await first.unmount();
  }
  const second = await mountPage(["impound:read", "impound:notify"], "/patios/notificacoes", false);
  try {
    assert.equal(tabByText(second.container, "Veículos a notificar").getAttribute("aria-selected"), "true", "a aba da fila volta ativa");
    assert.match(serialize(second.container), /Filtro: Prazo vencido/);
    const queueCall = [...calls].reverse().find((call) => call.url.includes("/impound-notifications/to-notify"));
    assert.match(queueCall!.url, /window=overdue/);
  } finally {
    await second.unmount();
  }
});

test("t2-10 · URL explícita prevalece sobre a preferência guardada", async () => {
  dom.storage.clear();
  dom.win.localStorage.setItem("patios:notificacoes:view", JSON.stringify({ bloco: "emitidas", placa: "TST9Z99" }));
  const page = await mountPage(["impound:read"], "/patios/notificacoes?bloco=vencidas", false);
  try {
    const html = serialize(page.container);
    assert.match(html, /Filtro: Prazo vencido/);
    assert.doesNotMatch(html, /Filtro: Emitidas/);
  } finally {
    await page.unmount();
  }
});

test("t2-10 · preferência inválida não bloqueia a tela", async () => {
  dom.storage.clear();
  dom.win.localStorage.setItem("patios:notificacoes:view", "{invalido");
  const page = await mountPage(["impound:read"], "/patios/notificacoes", false);
  try {
    assert.match(serialize(page.container), /Notificações ao proprietário/);
    assert.equal(tabByText(page.container, "Veículos a notificar").getAttribute("aria-selected"), "true");
  } finally {
    await page.unmount();
  }
});
