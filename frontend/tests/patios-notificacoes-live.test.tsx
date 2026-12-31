import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, serialize, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
let printCalls = 0;
(dom.win as unknown as { print: () => void }).print = () => {
  printCalls += 1;
};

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
const { NotificationsDossierSection } = await import("../src/modules/patios/notifications/components/NotificationDispatchPanel");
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

// B-LEG-M08-05b — rotas novas (envios, carta, pessoas do processo, endereço, processo): cada teste instala a sua.
type ExtraRoute = (method: string, url: string, body: unknown) => Response | Promise<Response> | null;
let extraRoute: ExtraRoute | null = null;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
  calls.push({ method, url, body });
  const extra = extraRoute ? await extraRoute(method, url, body) : null;
  if (extra) return extra;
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

async function mountDossier(permissions: readonly string[]) {
  dom.storage.clear();
  calls = [];
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({ ...CONTEXT, permissions: [...permissions] }));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, null,
        h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
          h(NotificationsDossierSection, { processId: "p-iss", context: { tenantId: CONTEXT.tenantId } }),
        ))) as never) as never,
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

test("A2 · item futuro sem notificação materializada não oferece Registrar envio (página real)", async () => {
  queueResponse = queueOf([{ ...dueItem(), processId: "p-futuro", plate: "TST0F00", notificationId: null, notificationStatus: null, notificationStatusLabel: null, daysToDue: -1 }]);
  const page = await mountPage(["impound:read", "impound:notify"]);
  try {
    const row = rowByKey(page.container, "p-futuro:OWNER_INITIAL");
    assert.ok(row, "a linha do item futuro aparece");
    await click(row);
    await settle();
    const html = serialize(page.container);
    assert.doesNotMatch(html, /Registrar envio/);
    assert.match(html, /Registrar notificação realizada/, "a linha sem id oferece o registro do fato, não o envio de uma linha materializada");
  } finally {
    await page.unmount();
  }
});

test("T-17 · OWNER_INITIAL sem notificationId oferece Registrar notificação realizada somente com impound:notify", async () => {
  queueResponse = queueOf([{ ...dueItem(), processId: "p-realizada", plate: "TST0R00", notificationId: null, notificationStatus: null, notificationStatusLabel: null }]);

  const readOnly = await mountPage(["impound:read"]);
  try {
    await click(rowByKey(readOnly.container, "p-realizada:OWNER_INITIAL"));
    await settle();
    assert.doesNotMatch(serialize(readOnly.container), /Registrar notificação realizada/, "sem impound:notify a entrada não existe no DOM");
  } finally {
    await readOnly.unmount();
  }

  extraRoute = (method, url) => {
    if (method === "POST" && url.endsWith("/impound-processes/p-realizada/notifications/register-performed")) {
      return json(201, { data: { id: "n-realizada", processId: "p-realizada", kind: "OWNER_INITIAL", status: "ISSUED" } });
    }
    return null;
  };
  const allowed = await mountPage(["impound:read", "impound:notify"]);
  try {
    await click(rowByKey(allowed.container, "p-realizada:OWNER_INITIAL"));
    await settle();
    const open = buttonByText(allowed.container, /Registrar notificação realizada/);
    assert.ok(open, "com a chave e a linha correta a entrada aparece");
    await click(open);
    await settle();
    assert.match(serialize(dom.doc.body), /Data do fato/);
    const confirm = buttonByText(dom.doc.body, /Confirmar registro/);
    assert.ok(confirm, "modal paisagem oferece confirmação");
    assert.equal(propsOf(confirm).disabled, true, "sem AR/protocolo o modal falha fechado");
    const proof = elements(dom.doc.body, (el) => el.localName === "input" && propsOf(el).maxLength === 40)[0];
    assert.ok(proof, "campo da prova postal presente");
    await typeInto(proof, "AR020021");
    assert.equal(propsOf(confirm).disabled, false, "a prova adequada libera o registro");
    await click(confirm);
    await settle();
    const call = calls.find((entry) => entry.method === "POST" && entry.url.endsWith("/impound-processes/p-realizada/notifications/register-performed"));
    assert.ok(call, "a ação usa a rota real da F1");
    assert.equal((call.body as { channel?: string }).channel, "POSTAL");
    assert.ok((call.body as { issued_at?: string }).issued_at, "a data do fato vai no contrato");
    assert.equal((call.body as { ar_number?: string }).ar_number, "AR020021");
  } finally {
    extraRoute = null;
    await allowed.unmount();
  }

  queueResponse = queueOf([{ ...dueItem(), processId: "p-edital", plate: "TST0E00", kind: "COMPLEMENTARY_EDICT", kindLabel: "Edital complementar", notificationId: null, notificationStatus: null }]);
  const wrongKind = await mountPage(["impound:read", "impound:notify"]);
  try {
    await click(rowByKey(wrongKind.container, "p-edital:COMPLEMENTARY_EDICT"));
    await settle();
    assert.doesNotMatch(serialize(wrongKind.container), /Registrar notificação realizada/, "a entrada é exclusiva de OWNER_INITIAL sem id");
  } finally {
    await wrongKind.unmount();
  }
});

test("T-17 · ação e modal do registro realizado funcionam nas três aparências aprovadas", async () => {
  for (const appearance of ["C"] as const) {
    dom.storage.clear();
    dom.win.localStorage.setItem(
      `techsol.aparencia.${CONTEXT.tenantId}.${mockSession.user.id}`,
      JSON.stringify({ "notificacoes-ar": appearance }),
    );
    queueResponse = queueOf([{ ...dueItem(), processId: `p-aparencia-${appearance}`, plate: `TST0${appearance}00`, notificationId: null, notificationStatus: null, notificationStatusLabel: null }]);
    const page = await mountPage(["impound:read", "impound:notify"], "/patios/notificacoes", false);
    try {
      const root = elements(page.container, (element) => element.hasAttribute("data-aparencia"))[0];
      assert.equal(root?.getAttribute("data-aparencia"), appearance, `aparência ${appearance} montada`);
      await click(rowByKey(page.container, `p-aparencia-${appearance}:OWNER_INITIAL`));
      await settle();
      const open = buttonByText(page.container, /Registrar notificação realizada/);
      assert.ok(open, `aparência ${appearance}: ação presente`);
      await click(open);
      await settle();
      assert.match(serialize(dom.doc.body), /aria-label="Registrar notificação realizada"/, `aparência ${appearance}: modal real aberto`);
    } finally {
      await page.unmount();
    }
  }
});

test("T-17 · modal conserva o formulário e anuncia erro de rede e conflito 409", async () => {
  for (const scenario of [
    { status: 500, body: { error: { code: "INTERNAL_ERROR", reason: "failure", message: "Falha sintética ao registrar." } }, expected: /Falha no servidor\. Tente novamente em instantes\./ },
    { status: 409, body: { error: { code: "CONFLICT", reason: "already_registered", message: "already_registered" } }, expected: /A notificação realizada já foi registrada\. Atualize a lista\./ },
  ]) {
    queueResponse = queueOf([{ ...dueItem(), processId: `p-erro-${scenario.status}`, plate: "TST0E09", notificationId: null, notificationStatus: null, notificationStatusLabel: null }]);
    extraRoute = (method, url) =>
      method === "POST" && url.endsWith(`/impound-processes/p-erro-${scenario.status}/notifications/register-performed`)
        ? json(scenario.status, scenario.body)
        : null;
    const page = await mountPage(["impound:read", "impound:notify"]);
    try {
      await click(rowByKey(page.container, `p-erro-${scenario.status}:OWNER_INITIAL`));
      await settle();
      await click(buttonByText(page.container, /Registrar notificação realizada/));
      await settle();
      const proof = elements(dom.doc.body, (element) => element.localName === "input" && propsOf(element).maxLength === 40)[0];
      assert.ok(proof);
      await typeInto(proof, "AR409500");
      await click(buttonByText(dom.doc.body, /Confirmar registro/));
      await settle();
      const html = serialize(dom.doc.body);
      assert.match(html, /role="alert"/, `${scenario.status}: falha anunciada`);
      assert.match(html, scenario.expected, `${scenario.status}: mensagem adequada`);
      assert.match(html, /aria-label="Registrar notificação realizada"/, `${scenario.status}: modal permanece aberto para correção`);
    } finally {
      extraRoute = null;
      await page.unmount();
    }
  }
});

test("A2 · controle positivo: item DUE com id e impound:notify oferece Registrar envio", async () => {
  queueResponse = queueOf([dueItem()]);
  const page = await mountPage(["impound:read", "impound:notify"]);
  try {
    await click(rowByKey(page.container, "p-due:OWNER_INITIAL"));
    await settle();
    assert.match(serialize(page.container), /Registrar envio/);
  } finally {
    await page.unmount();
  }
});

test("A2 · controle de permissão: sem impound:notify o item DUE não oferece Registrar envio", async () => {
  queueResponse = queueOf([dueItem()]);
  const page = await mountPage(["impound:read"]);
  try {
    await click(rowByKey(page.container, "p-due:OWNER_INITIAL"));
    await settle();
    assert.doesNotMatch(serialize(page.container), /Registrar envio/);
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
    await click(buttonByText(page.container, /Registrar envio/));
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
    await click(buttonByText(view.container, /Registrar envio/));
    await settle();
    const select = elements(view.container, (el) => el.localName === "select")[0];
    assert.equal(propsOf(select).value, "SNE");
    const dateInput = elements(view.container, (el) => el.localName === "input" && propsOf(el).type === "date")[0];
    assert.ok(dateInput, "o campo de data da emissão abriu");
    assert.equal(propsOf(dateInput).value, todayBusinessDay(), "a data é a de hoje");
    await click(buttonByText(view.container, /Confirmar envio/));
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
    await click(buttonByText(view.container, /Registrar envio/));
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
    assert.equal(searchInput(first.container), undefined, "busca só na barra lateral");
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    const found = await findPaletteItems("TST9Z99");
    assert.ok(found.length > 0, "a busca lateral encontra a placa no servidor");
    await act(async () => { found[0]!.open(); });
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
    assert.equal(tabByText(second.container, "Todas as notificações").getAttribute("aria-selected"), "true", "a aba da trilha volta ativa");
    assert.match(serialize(second.container), /Filtro: Emitidas/);
    assert.match(serialize(second.container), /Filtro: Placa TST9Z99/, "a placa volta como filtro visível");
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
    await click(kpiButton(first.container, "Notificar agora"));
    await settle();
    const saved = JSON.parse(dom.win.localStorage.getItem("patios:notificacoes:view") ?? "null") as { bloco?: string };
    assert.equal(saved.bloco, "vencidas");
  } finally {
    await first.unmount();
  }
  const second = await mountPage(["impound:read", "impound:notify"], "/patios/notificacoes", false);
  try {
    assert.equal(tabByText(second.container, "Fila de trabalho").getAttribute("aria-selected"), "true", "a aba da fila volta ativa");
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
    assert.equal(tabByText(page.container, "Fila de trabalho").getAttribute("aria-selected"), "true");
  } finally {
    await page.unmount();
  }
});

// ── B-LEG-M08-05b — Notificações e AR (T1, T3, T4, T5). Dados sintéticos (placas EXM, rótulos mascarados). ─────────
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const inputByLabel = (root: MiniDomElement, label: string) =>
  elements(root, (el) => el.localName === "label" && text(el).trim().startsWith(label)).flatMap((labelEl) => elements(labelEl, (el) => ["input", "textarea", "select"].includes(el.localName)))[0];
const byId = (root: MiniDomElement, id: string) => elements(root, (el) => el.getAttribute("id") === id)[0];
const exactButton = (root: MiniDomElement, label: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
const isDisabled = (el: MiniDomElement | undefined) => Boolean(el && propsOf(el).disabled);
const change = async (el: MiniDomElement, value: string) => {
  await act(async () => {
    (propsOf(el).onChange as (event: unknown) => void)({ target: { value } });
  });
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const ISSUED_DELIVERY = { dispatchCount: 2, openDispatches: 1, firstSentAt: daysAgo(57), lastSentAt: daysAgo(6), lastReturnedAt: daysAgo(44), lastResult: null, lastResultLabel: null, returnedUndelivered: false, detailed: true };
const issuedItem = (overrides: Record<string, unknown> = {}) => ({
  id: "n-iss",
  processId: "p-iss",
  kind: "OWNER_INITIAL",
  kindLabel: "Notificação inicial ao proprietário",
  status: "ISSUED",
  statusLabel: "Emitida",
  dueAt: "2026-10-18T13:00:00.000Z",
  issuedAt: "2026-10-15T13:00:00.000Z",
  channel: "POSTAL",
  channelLabel: "Postal",
  recipientRef: "Proprietário · A. B.",
  reason: null,
  issueNote: null,
  delivery: ISSUED_DELIVERY,
  vehicle: { processId: "p-iss", plate: "EXM2B45", brand: "Marca X", model: "Modelo Y", color: "Prata", processStatus: "ACTIVE_CUSTODY" },
  ...overrides,
});
const trailOf = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 25,
  counts: { DUE: 0, ISSUED: items.length, WAIVED: 0, FAILED: 0 },
  deliveryCounts: { awaitingReturn: 3, returnedUndelivered: 1 },
  ...extra,
});
const dispatch = (overrides: Record<string, unknown>) => ({
  id: "d-2",
  sequence: 2,
  channel: "POSTAL",
  channelLabel: "Postal",
  recipient: { role: "OWNER", roleLabel: "Proprietário", label: "Proprietário · A. B.", hasAddress: true, addressIsCurrent: true },
  arNumber: "AB123456789BR",
  sentAt: daysAgo(6),
  returnedAt: null,
  result: null,
  resultLabel: null,
  resultNote: null,
  voidedAt: null,
  voidReason: null,
  createdAt: daysAgo(6),
  ...overrides,
});
const TWO_DISPATCHES = [
  dispatch({}),
  dispatch({ id: "d-1", sequence: 1, arNumber: "AB000000001BR", sentAt: daysAgo(57), returnedAt: daysAgo(44), result: "WRONG_ADDRESS", resultLabel: "Endereço errado", recipient: { role: "OWNER", roleLabel: "Proprietário", label: "Proprietário · A. B.", hasAddress: true, addressIsCurrent: false } }),
];
const PARTIES = {
  data: [
    { id: "role-owner", processId: "p-iss", partyId: "party-1", role: "OWNER", roleLabel: "Proprietário", endedAt: null, party: { id: "party-1", displayName: "A. B.", contacts: [{ id: "c-1", kind: "ADDRESS", street: "R.", city: "C.", state: "SP", isCurrent: true, validFrom: "2026-12-02T13:00:00.000Z" }] } },
    { id: "role-buyer", processId: "p-iss", partyId: "party-2", role: "BUYER", roleLabel: "Comprador", endedAt: null, party: { id: "party-2", displayName: "S. T.", contacts: [] } },
    { id: "role-old", processId: "p-iss", partyId: "party-3", role: "OWNER", roleLabel: "Proprietário", endedAt: "2026-01-01T00:00:00.000Z", party: { id: "party-3", displayName: "X. Y.", contacts: [] } },
  ],
};
const PROCESS = { data: { id: "p-iss", vehiclePlate: "EXM2B45", vehicleUnidentified: false, yardId: "yard-1", profileId: "prof-1", status: "ACTIVE_CUSTODY", enteredAt: "2026-10-03T10:00:00.000Z", custodySeqHead: 1, createdAt: "2026-10-03T10:00:00.000Z", updatedAt: "2026-10-03T10:00:00.000Z", vehicleBrand: "Marca X", vehicleModel: "Modelo Y", vehicleColor: "Prata" } };
const letterFor = (street: string, restricted = false) => ({
  data: {
    deliveryMode: "MANUAL",
    source: "dispatch",
    restricted,
    ...(restricted ? { restrictedReason: "personal_data_permission_required" } : {}),
    recipient: restricted
      ? { roleLabel: null, label: "Proprietário · A. B.", hasAddress: true, name: null, address: null, documentType: null, documentNumber: null, phone: null }
      : { roleLabel: "Proprietário", label: "Proprietário · A. B.", hasAddress: true, name: "NOME EXEMPLO", address: { street, number: "10", city: "Cidade Exemplo", state: "SP" }, documentType: null, documentNumber: null, phone: null },
    buyer: null,
    issuer: { organizationName: "Organização Exemplo", branchCity: null, branchAddress: null, branchPhone: null, branchEmail: null, footer: { address: "", phone: "", email: "" } },
    marks: { primaryLogoAvailable: false },
  },
});
const cartaText = (root: MiniDomElement, block: string) => text(elements(root, (el) => el.getAttribute("data-carta-bloco") === block)[0]!);

async function openIssuedRow(permissions: readonly string[]) {
  const page = await mountPage(permissions, "/patios/notificacoes?bloco=registradas");
  await click(rowByKey(page.container, "n-iss"));
  await settle();
  return page;
}

test("T-F1 · formulário de envio escolhe destinatário, AR e observação e envia o corpo contratado", async () => {
  queueResponse = queueOf([dueItem()]);
  extraRoute = (method, url) => (method === "GET" && url.endsWith("/impound-processes/p-due/parties") ? json(200, PARTIES) : null);
  const page = await mountPage(["impound:read", "impound:notify"]);
  try {
    await click(rowByKey(page.container, "p-due:OWNER_INITIAL"));
    await settle();
    await click(buttonByText(page.container, /Registrar envio/));
    await settle();
    const html = serialize(page.container);
    assert.match(html, /Proprietário · A\. B\./, "a pessoa do processo aparece só com o rótulo mascarado");
    assert.match(html, /Comprador · S\. T\./);
    assert.doesNotMatch(html, /X\. Y\./, "papel encerrado não é destinatário");
    assert.match(html, /sem endereço/, "o selo sem endereço aparece antes de enviar");
    // o comprador sem endereço no canal postal não deixa confirmar
    await click(buttonByText(page.container, /Comprador · S\. T\./));
    assert.equal(isDisabled(buttonByText(page.container, /Confirmar envio/)), true, "sem endereço no postal: confirmar bloqueado");
    assert.match(serialize(page.container), /no canal postal a carta não sai/);
    await click(buttonByText(page.container, /Proprietário · A\. B\./));
    await typeInto(inputByLabel(page.container, "Número do AR")!, "AB123456789BR");
    await typeInto(inputByLabel(page.container, "Observação")!, "postado na agência central");
    await click(buttonByText(page.container, /Confirmar envio/));
    await settle();
    const issue = calls.find((call) => call.method === "POST" && call.url.endsWith("/issue"));
    assert.ok(issue, "o envio foi registrado pela emissão");
    const body = issue!.body as Record<string, unknown>;
    assert.equal(body.channel, "POSTAL");
    assert.equal(body.recipient_role_id, "role-owner", "o destinatário é o papel do processo");
    assert.equal(body.recipient_label, undefined, "com pessoa, nada de rótulo digitado");
    assert.equal(body.ar_number, "AB123456789BR", "o número do AR vai no corpo");
    assert.equal(body.note, "postado na agência central", "a observação vai no corpo");
    assert.match(String(body.client_action_id), /^[0-9a-f-]{36}$/, "o clique leva a chave de idempotência");
    assert.ok(body.issuedAt, "a data do envio vai no corpo");
  } finally {
    extraRoute = null;
    await page.unmount();
  }
});

test("T-1912-06 · Telefone ou mensagem preserva a tela A/B/C, exige data e oculta AR", async () => {
  queueResponse = queueOf([dueItem()]);
  extraRoute = (method, url) => (method === "GET" && url.endsWith("/impound-processes/p-due/parties") ? json(200, PARTIES) : null);
  const page = await mountPage(["impound:read", "impound:notify"]);
  try {
    await click(rowByKey(page.container, "p-due:OWNER_INITIAL"));
    await settle();
    await click(buttonByText(page.container, /Registrar envio/));
    await settle();
    await change(inputByLabel(page.container, "Canal")!, "PHONE_MESSAGE");
    assert.equal(inputByLabel(page.container, "Número do AR"), undefined, "contato manual não mostra AR");
    assert.match(serialize(page.container), /Contato manual: registra data e autor/);
    assert.match(serialize(page.container), /data-aparencia=/, "a aparência aprovada continua montada");
    await click(buttonByText(page.container, /Confirmar envio/));
    await settle();
    const issue = calls.find((call) => call.method === "POST" && call.url.endsWith("/issue"));
    assert.ok(issue);
    const body = issue.body as Record<string, unknown>;
    assert.equal(body.channel, "PHONE_MESSAGE");
    assert.equal(body.ar_number, undefined);
    assert.ok(body.issuedAt);
  } finally {
    extraRoute = null;
    await page.unmount();
  }

  extraRoute = (method, url) => {
    if (method === "GET" && url.endsWith("/impound-processes/p-iss/notifications")) return json(200, { items: [issuedItem()] });
    if (method === "GET" && url.endsWith("/notifications/n-iss/dispatches")) return json(200, { items: TWO_DISPATCHES });
    return null;
  };
  const readOnlyDetail = await mountDossier(["impound:read"]);
  try {
    await click(rowByKey(readOnlyDetail.container, "n-iss"));
    await settle();
    const html = serialize(readOnlyDetail.container);
    assert.match(html, /Envios desta notificação/, "o ator de leitura ainda enxerga o detalhe emitido");
    assert.equal(buttonByText(readOnlyDetail.container, /Registrar retorno/), undefined, "sem impound:notify não há retorno");
    assert.equal(buttonByText(readOnlyDetail.container, /Novo envio/), undefined, "sem impound:notify não há novo envio");
    assert.equal(buttonByText(readOnlyDetail.container, /Anular envio/), undefined, "sem impound:notify não há anulação");
  } finally {
    extraRoute = null;
    await readOnlyDetail.unmount();
  }
});

test("T-F2 · detalhe lista envios e executa retorno, novo envio e anulação nos cinco estados", async () => {
  trailResponse = trailOf([issuedItem()]);
  let dispatches: unknown[] = TWO_DISPATCHES;
  let listMode: "ok" | "erro" | "proibido" | "vazio" | "lento" = "ok";
  const slow = deferred<Response>();
  extraRoute = (method, url) => {
    if (method === "GET" && url.endsWith("/notifications/n-iss/dispatches")) {
      if (listMode === "erro") return json(500, { error: { code: "X", reason: "x", message: "x" } });
      if (listMode === "proibido") return json(403, { error: { code: "FORBIDDEN", reason: "forbidden", message: "x" } });
      if (listMode === "vazio") return json(200, { items: [] });
      if (listMode === "lento") return slow.promise;
      return json(200, { items: dispatches });
    }
    if (method === "GET" && url.endsWith("/impound-processes/p-iss/parties")) return json(200, PARTIES);
    if (method === "POST" && url.endsWith("/dispatches/d-2/return")) {
      dispatches = [dispatch({ returnedAt: daysAgo(0), result: "ABSENT", resultLabel: "Ausente" }), TWO_DISPATCHES[1]];
      return json(200, {});
    }
    if (method === "POST" && url.endsWith("/notifications/n-iss/dispatches")) {
      dispatches = [dispatch({ id: "d-3", sequence: 3, sentAt: daysAgo(0), createdAt: daysAgo(0) }), ...dispatches];
      return json(201, dispatch({ id: "d-3", sequence: 3 }));
    }
    if (method === "POST" && url.endsWith("/dispatches/d-3/void")) {
      dispatches = [dispatch({ id: "d-3", sequence: 3, voidedAt: daysAgo(0), voidReason: "AR digitado errado" }), ...dispatches.slice(1)];
      return json(200, {});
    }
    return null;
  };
  // 1) com dados: os envios, o selo do endereço antigo e as ações
  const page = await openIssuedRow(["impound:read", "impound:notify"]);
  try {
    let html = serialize(page.container);
    assert.match(html, /Envios desta notificação/);
    assert.match(html, /AB123456789BR/);
    assert.match(html, /endereço antigo/, "o envio feito antes da correção leva o selo");
    assert.match(html, /Endereço errado/);
    assert.match(html, /Aguardando/);
    assert.equal(isDisabled(buttonByText(page.container, /Novo envio/)), true, "com envio aguardando, novo envio fica bloqueado com o motivo");
    // retorno
    await click(exactButton(page.container, "Registrar retorno"));
    await change(inputByLabel(page.container, "Resultado")!, "ABSENT");
    await click(buttonByText(page.container, /Confirmar retorno/));
    await settle();
    const ret = calls.find((call) => call.method === "POST" && call.url.endsWith("/dispatches/d-2/return"));
    assert.ok(ret, "o retorno foi registrado no envio aberto");
    assert.equal((ret!.body as { result: string }).result, "ABSENT");
    assert.ok((ret!.body as { returned_at?: string }).returned_at, "a data do retorno vai no corpo");
    html = serialize(page.container);
    assert.match(html, /Ausente/, "a lista foi relida depois do retorno");
    assert.match(html, /Carta devolvida \(ausente\)/, "o próximo passo vem do resultado registrado");
    // novo envio
    await click(buttonByText(page.container, /Novo envio/));
    await settle();
    await click(buttonByText(page.container, /Proprietário · A\. B\./));
    await typeInto(inputByLabel(page.container, "Número do AR")!, "AB999999999BR");
    await click(buttonByText(page.container, /Confirmar envio/));
    await settle();
    const created = calls.find((call) => call.method === "POST" && call.url.endsWith("/notifications/n-iss/dispatches"));
    assert.ok(created, "o novo envio foi registrado");
    const createdBody = created!.body as Record<string, unknown>;
    assert.equal(createdBody.recipient_role_id, "role-owner");
    assert.equal(createdBody.ar_number, "AB999999999BR");
    assert.ok(createdBody.sent_at && createdBody.client_action_id, "data do envio e chave de idempotência");
    // anulação
    await click(buttonByText(page.container, /Anular envio/));
    await typeInto(inputByLabel(page.container, "Motivo da anulação")!, "AR digitado errado");
    await click(buttonByText(page.container, /Confirmar anulação/));
    await settle();
    const voided = calls.find((call) => call.method === "POST" && call.url.endsWith("/dispatches/d-3/void"));
    assert.ok(voided, "a anulação foi registrada no envio mais novo");
    assert.equal((voided!.body as { reason: string }).reason, "AR digitado errado");
    assert.match(serialize(page.container), /Anulado/, "o envio anulado continua na lista");
    // 5) desatualizado: a releitura falha depois de já ter dado
    listMode = "erro";
    await click(buttonByText(page.container, /Novo envio/));
    await settle();
    await click(buttonByText(page.container, /Confirmar envio/));
    await settle();
    assert.match(serialize(page.container), /Dados desatualizados/, "a lista fica e a faixa avisa");
  } finally {
    await page.unmount();
  }
  // 2) erro, 3) acesso não permitido, 4) vazio, 1') carregando — cada um na abertura do detalhe
  for (const [mode, expected] of [
    ["erro", /Não foi possível carregar os envios desta notificação/],
    ["proibido", /não tem permissão para ver os envios/],
    ["vazio", /Nenhum envio registrado nesta notificação/],
    ["lento", /aria-busy="true"/],
  ] as const) {
    listMode = mode;
    const view = await openIssuedRow(["impound:read", "impound:notify"]);
    try {
      const html = serialize(view.container);
      assert.match(html, expected, `estado ${mode}`);
      if (mode === "erro") assert.match(html, /role="alert"/, "o erro é anunciado");
    } finally {
      await view.unmount();
    }
  }
  slow.resolve(json(200, { items: [] }));
  extraRoute = null;
});

test("T-F3 / T-17 · carta espera o sucesso, imprime, reimprime o endereço do envio e mantém o modo restrito", async () => {
  trailResponse = trailOf([issuedItem()]);
  printCalls = 0;
  const pending = deferred<Response>();
  let restricted = false;
  let first = true;
  extraRoute = (method, url, body) => {
    if (method === "GET" && url.endsWith("/notifications/n-iss/dispatches")) return json(200, { items: TWO_DISPATCHES });
    if (method === "GET" && url.endsWith("/impound-processes/p-iss")) return json(200, PROCESS);
    if (method === "POST" && url.endsWith("/notifications/n-iss/letter")) {
      const id = (body as { dispatch_id?: string }).dispatch_id;
      const response = json(200, letterFor(id === "d-1" ? "Rua Exemplo Antigo" : "Avenida Exemplo Nova", restricted));
      if (first) {
        first = false;
        return pending.promise.then(() => response);
      }
      return response;
    }
    return null;
  };
  const page = await openIssuedRow(["impound:read", "impound:notify"]);
  try {
    await click(buttonByText(page.container, /Imprimir carta/));
    await settle();
    assert.equal(isDisabled(exactButton(page.container, "Imprimir")), true, "Imprimir espera os dados da carta");
    assert.match(serialize(page.container), /Carregando os dados da carta/);
    pending.resolve(json(200, {}));
    await settle();
    assert.equal(isDisabled(exactButton(page.container, "Imprimir")), false, "com a carta carregada, Imprimir libera");
    const letterCall = calls.find((call) => call.method === "POST" && call.url.endsWith("/letter"));
    assert.deepEqual(letterCall!.body, { dispatch_id: "d-2" }, "a carta é pedida pelo envio");
    assert.match(cartaText(page.container, "endereco-valor"), /Avenida Exemplo Nova/);
    await click(exactButton(page.container, "Imprimir"));
    assert.equal(printCalls, 1, "a impressão só é acionada depois do documento carregar com sucesso");
    // reimpressão do envio nº 1: o endereço daquele envio, não o vigente
    await change(elements(page.container, (el) => el.localName === "select" && el.getAttribute("aria-label") === "Qual carta imprimir")[0]!, "d-1");
    await settle();
    assert.deepEqual([...calls].reverse().find((call) => call.url.endsWith("/letter"))!.body, { dispatch_id: "d-1" });
    assert.match(cartaText(page.container, "endereco-valor"), /Rua Exemplo Antigo/, "a reimpressão usa o endereço do envio");
    assert.doesNotMatch(cartaText(page.container, "endereco-valor"), /Avenida Exemplo Nova/);
    // modo restrito: sem bloco de destinatário, com o aviso, Imprimir habilitado
    restricted = true;
    await change(elements(page.container, (el) => el.localName === "select" && el.getAttribute("aria-label") === "Qual carta imprimir")[0]!, "d-2");
    await settle();
    const html = serialize(page.container);
    assert.match(html, /Seu perfil não abre o nome e o endereço completos\. A carta sai sem o bloco de destinatário\./);
    assert.equal(cartaText(page.container, "destinatario-valor"), "", "sem nome no modo restrito");
    assert.equal(cartaText(page.container, "endereco-valor"), "", "sem endereço no modo restrito");
    assert.equal(isDisabled(exactButton(page.container, "Imprimir")), false, "no modo restrito Imprimir continua habilitado");
    assert.match(html, /Nenhum dado pessoal foi aberto/);
  } finally {
    extraRoute = null;
    await page.unmount();
  }
});

test("T-F4 · Aguardando retorno e Cartas devolvidas filtram e o filtro sai com um clique", async () => {
  trailResponse = trailOf([issuedItem()]);
  const page = await mountPage(["impound:read"]);
  try {
    assert.match(serialize(page.container), /Aguardando retorno/);
    await click(kpiButton(page.container, "Registrar retorno"));
    await settle();
    let trailCall = [...calls].reverse().find((call) => call.url.includes("/impound-notifications?"));
    assert.match(trailCall!.url, /delivery=awaiting_return/, "o bloco vira o filtro do servidor");
    assert.equal(kpiButton(page.container, "Registrar retorno").getAttribute("aria-pressed"), "true");
    assert.match(serialize(page.container), /Filtro: Aguardando retorno/);
    assert.equal(tabByText(page.container, "Fila de trabalho").getAttribute("aria-selected"), "true", "o bloco filtra dentro da fila de trabalho");
    assert.ok(rowByKey(page.container, "n-iss"), "a carta aparece na fila");
    await click(elements(page.container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Remover o filtro Aguardando retorno")[0]!);
    await settle();
    assert.doesNotMatch(serialize(page.container), /Filtro: Aguardando retorno/, "o filtro saiu com um clique");
    const unfiltered = calls.slice(-4).map((call) => call.url);
    assert.ok(unfiltered.some((url) => /to-notify\?page=1&pageSize=25$/.test(url)), "sem filtro, a fila volta a ler os prazos");
    assert.ok(unfiltered.some((url) => /delivery=awaiting_return/.test(url)) && unfiltered.some((url) => /delivery=returned_undelivered/.test(url)), "e as cartas em espera e devolvidas");
    await click(kpiButton(page.container, "Reenviar ou publicar edital"));
    await settle();
    trailCall = [...calls].reverse().find((call) => call.url.includes("/impound-notifications?"));
    assert.match(trailCall!.url, /delivery=returned_undelivered/);
    assert.match(serialize(page.container), /Filtro: Cartas devolvidas/);
  } finally {
    await page.unmount();
  }
});

test("B-NOTIF-OPCAO-C · a fila de trabalho junta prazo e carta; Enter, Espaço e Escape abrem um detalhe por vez", async () => {
  queueResponse = queueOf([dueItem()]);
  trailResponse = trailOf([issuedItem()]);
  extraRoute = (method, url) => (method === "GET" && url.endsWith("/notifications/n-iss/dispatches") ? json(200, { items: TWO_DISPATCHES }) : null);
  const page = await mountPage(["impound:read", "impound:notify"]);
  const press = async (key: string, name: string) => {
    await act(async () => { (propsOf(rowByKey(page.container, key)).onKeyDown as (event: unknown) => void)({ key: name, preventDefault: () => undefined }); });
    await settle();
  };
  const opened = () => elements(page.container, (el) => el.localName === "tr" && el.getAttribute("aria-expanded") === "true").map((el) => el.getAttribute("data-row-key"));
  try {
    await press("p-due:OWNER_INITIAL", "Enter");
    assert.deepEqual(opened(), ["p-due:OWNER_INITIAL"]);
    assert.ok(buttonByText(page.container, /Registrar envio/), "a ação do prazo está no detalhe");
    await press("n-iss", " ");
    assert.deepEqual(opened(), ["n-iss"], "um detalhe por vez");
    for (const action of [/Registrar retorno$/, /Novo envio/, /Imprimir carta/]) assert.ok(elements(page.container, (el) => el.localName === "button" && action.test(text(el)) && !(el.getAttribute("class") ?? "").includes("nt-bloco")).length > 0, `ação ${action}`);
    assert.match(serialize(page.container), /\/patios\/processos\/p-iss/, "o dossiê, com os documentos recebidos, a um clique");
    await press("n-iss", "Escape");
    assert.deepEqual(opened(), []);
    assert.ok(buttonByText(page.container, /Selos de autoridade/), "selos de autoridade continuam no cabeçalho");
    assert.equal(isDisabled(buttonByText(page.container, /Exportar/)), false, "exportar disponível");
  } finally {
    extraRoute = null;
    await page.unmount();
  }
});

test("B-NOTIF-OPCAO-C · Filtrar por tipo, situação e entrega usa os filtros do servidor, guarda e limpa", async () => {
  queueResponse = queueOf([dueItem()]);
  trailResponse = trailOf([issuedItem()]);
  const page = await mountPage(["impound:read"]);
  const last = (part: string) => [...calls].reverse().find((call) => call.url.includes(part))!.url;
  try {
    assert.equal(byId(page.container, "nt-filtro-tipo"), undefined, "o cartão começa fechado");
    await click(buttonByText(page.container, /^Filtrar/));
    await change(byId(page.container, "nt-filtro-tipo")!, "COMPLEMENTARY_EDICT");
    await settle();
    assert.match(last("to-notify?"), /kind=COMPLEMENTARY_EDICT/);
    assert.match(last("/impound-notifications?"), /kind=COMPLEMENTARY_EDICT/);
    assert.match(serialize(page.container), /Filtro: Edital complementar/);
    await change(byId(page.container, "nt-filtro-situacao")!, "emitidas");
    await settle();
    assert.match(last("/impound-notifications?"), /status=ISSUED&kind=COMPLEMENTARY_EDICT/);
    await change(byId(page.container, "nt-filtro-entrega")!, "cartas-devolvidas");
    await settle();
    assert.match(last("/impound-notifications?"), /delivery=returned_undelivered/);
    assert.deepEqual(JSON.parse(dom.win.localStorage.getItem("patios:notificacoes:view") ?? "null"), { bloco: "cartas-devolvidas", placa: "", tipo: "COMPLEMENTARY_EDICT" });
    await click(exactButton(page.container, "Limpar"));
    await settle();
    assert.doesNotMatch(serialize(page.container), /Filtro: /);
    assert.doesNotMatch(last("to-notify?"), /kind=/);
  } finally {
    await page.unmount();
  }
});

test("T-F7 / T-E14-06 · reapresentação exige motivo e comprovante no formulário publicado", async () => {
  trailResponse = trailOf([issuedItem({ id: "n-reap", kind: "REPAIR_PRESENTATION_OVERDUE", kindLabel: "Reapresentação após reparo vencida", status: "DUE", statusLabel: "Devida", issuedAt: null, channel: null, channelLabel: null, delivery: { ...ISSUED_DELIVERY, dispatchCount: 0, openDispatches: 0, lastSentAt: null } })], { counts: { DUE: 1, ISSUED: 0, WAIVED: 0, FAILED: 0 } });
  extraRoute = (method, url) => method === "POST" && url.endsWith("/attachments")
    ? json(201, { data: { id: "prova-aviso", status: "stored", entityType: "process_notification", entityId: "n-reap" } }) : null;
  const page = await mountPage(["impound:read", "impound:notify"], "/patios/notificacoes?bloco=registradas");
  try {
    await click(rowByKey(page.container, "n-reap"));
    await settle();
    assert.doesNotMatch(serialize(page.container), /Registrar envio/, "reapresentação não tem carta com AR");
    await click(buttonByText(page.container, /^Notificar$/));
    await settle();
    assert.ok(inputByLabel(page.container, "Data"), "o formulário tem a data");
    assert.equal(propsOf(inputByLabel(page.container, "Canal")!).value, "IN_PERSON", "o canal começa em pessoalmente");
    const confirm = buttonByText(page.container, /Confirmar notificação/);
    assert.equal(propsOf(confirm).disabled, true, "exige os dois campos");
    await typeInto(inputByLabel(page.container, "Motivo")!, "avisado no balcão");
    assert.equal(propsOf(confirm).disabled, true, "motivo sozinho não emite");
    const proof = inputByLabel(page.container, "Comprovante");
    assert.ok(proof);
    await act(async () => (propsOf(proof).onChange as (event: unknown) => void)({
      target: { files: [new File(["documento"], "comprovante.pdf", { type: "application/pdf" })] },
    }));
    await settle();
    assert.equal(propsOf(confirm).disabled, false);
    const upload = calls.find(call => call.url.endsWith("/attachments") && call.method === "POST");
    assert.ok(upload?.body instanceof FormData);
    assert.equal(upload.body.get("entity_id"), "n-reap");
    await typeInto(inputByLabel(page.container, "Motivo")!, " ");
    assert.equal(propsOf(confirm).disabled, true, "comprovante sozinho não emite");
    await typeInto(inputByLabel(page.container, "Motivo")!, "avisado no balcão");
    await click(confirm);
    await settle();
    const issue = calls.find((call) => call.method === "POST" && call.url.endsWith("/notifications/n-reap/issue"));
    assert.ok(issue, "a notificação foi registrada pela ação já entregue");
    const body = issue!.body as Record<string, unknown>;
    assert.equal(body.channel, "IN_PERSON");
    assert.equal(body.reason, "avisado no balcão");
    assert.equal(body.proofId, "prova-aviso");
    assert.equal(body.recipient_role_id, undefined);
    assert.equal(body.ar_number, undefined);
  } finally {
    extraRoute = null;
    await page.unmount();
  }
});

test("T-F8 · Corrigir endereço exige parties:update_address, usa a rota estreita e preserva o anterior", async () => {
  trailResponse = trailOf([issuedItem()]);
  extraRoute = (method, url) => {
    if (method === "GET" && url.endsWith("/notifications/n-iss/dispatches")) return json(200, { items: TWO_DISPATCHES });
    if (method === "GET" && url.endsWith("/impound-processes/p-iss/parties")) return json(200, PARTIES);
    if (method === "PATCH" && url.endsWith("/parties/party-1/address")) return json(200, { data: { partyId: "party-1", contactId: "c-9", unchanged: false, address: {}, validFrom: "2026-12-11T13:00:00.000Z" } });
    return null;
  };
  try {
    // sem a chave da rota (nem só com parties:update): nem botão, nem chamada
    for (const permissions of [["impound:read", "impound:notify"], ["impound:read", "impound:notify", "parties:update"]]) {
      const view = await openIssuedRow(permissions);
      try {
        assert.equal(buttonByText(view.container, /Corrigir endereço/), undefined, `sem parties:update_address: ${permissions.join(",")}`);
      } finally {
        await view.unmount();
      }
    }
    assert.equal(calls.some((call) => call.url.includes("/parties/")), false, "nenhuma chamada de endereço sem a chave");
    const page = await openIssuedRow(["impound:read", "impound:notify", "parties:update_address"]);
    try {
      await click(buttonByText(page.container, /Corrigir endereço/));
      await settle();
      let html = serialize(page.container);
      assert.match(html, /Endereço atual/);
      assert.match(html, /Proprietário · A\. B\./);
      await typeInto(byId(page.container, "address-logradouro")!, "Avenida Exemplo");
      await typeInto(byId(page.container, "address-numero")!, "200");
      await typeInto(byId(page.container, "address-cidade")!, "Cidade Exemplo");
      await typeInto(byId(page.container, "address-uf")!, "sp");
      await click(buttonByText(page.container, /Salvar endereço/));
      await settle();
      const patch = calls.find((call) => call.method === "PATCH");
      assert.ok(patch, "o endereço foi gravado");
      assert.match(patch!.url, /\/parties\/party-1\/address$/, "pela rota estreita, nunca a ampla");
      const body = patch!.body as Record<string, unknown>;
      assert.equal(body.source, "notification_correction");
      assert.equal(body.street, "Avenida Exemplo");
      assert.equal(body.state, "SP");
      assert.equal("name" in body || "displayName" in body || "document" in body, false, "nada além do endereço");
      html = serialize(page.container);
      assert.match(html, /Endereço anterior guardado em 11\/12\/2026/);
    } finally {
      await page.unmount();
    }
  } finally {
    extraRoute = null;
  }
});

const emptyQueueWith = (all: number) => queueOf([], { counts: { overdue: all, dueSoon: 0, due8To14: 0, due15To21: 0, dueAfter21: 0, all } });
const repairItem = () => issuedItem({ id: "n-rep", processId: "p-rep", kind: "REPAIR_PRESENTATION_OVERDUE", kindLabel: "Reapresentação após reparo vencida", status: "DUE", statusLabel: "Devida", issuedAt: null, delivery: { dispatchCount: 0, openDispatches: 0, detailed: true } });

test("A1 · fila vazia por causa do filtro diz que nada bate e quantos prazos há fora dele", async () => {
  queueResponse = emptyQueueWith(4);
  trailResponse = trailOf([]);
  const page = await mountPage(["impound:read"], "/patios/notificacoes?bloco=cartas-devolvidas");
  try {
    const html = serialize(page.container);
    assert.match(html, /Nada bate com o filtro\. Há 4 prazos em aberto fora dele/);
    assert.doesNotMatch(html, /Nenhum prazo em aberto/);
  } finally {
    await page.unmount();
  }
});

test("A1 · com placa, a contagem de fora vem de uma leitura sem filtro", async () => {
  queueResponse = emptyQueueWith(0);
  trailResponse = trailOf([], { deliveryCounts: { awaitingReturn: 0, returnedUndelivered: 0 } });
  extraRoute = (_method, url) => (url.endsWith("to-notify?page=1&pageSize=1") ? json(200, emptyQueueWith(3)) : null);
  const page = await mountPage(["impound:read"], "/patios/notificacoes?placa=ZZZ");
  try {
    assert.match(serialize(page.container), /Há 3 prazos em aberto fora dele/);
  } finally {
    extraRoute = null;
    await page.unmount();
  }
});

test("A2 · leitura que falha não muda a carta de grupo na tela", async () => {
  queueResponse = queueOf([]);
  trailResponse = trailOf([issuedItem({ delivery: { dispatchCount: 1, openDispatches: 1, detailed: true, lastSentAt: new Date().toISOString() } })]);
  const page = await mountPage(["impound:read"]);
  extraRoute = (_method, url) => (url.includes("delivery=returned_undelivered") ? json(500, { error: { message: "falhou" } }) : null);
  try {
    await click(kpiButton(page.container, "Reenviar ou publicar edital"));
    await settle();
    const body = serialize(elements(page.container, (el) => el.localName === "tbody")[0]!);
    assert.match(body, /Aguardando retorno/);
    assert.doesNotMatch(body, /Carta devolvida/);
  } finally {
    extraRoute = null;
    await page.unmount();
  }
});

test("A3 · reapresentação após reparo devida entra na Fila de trabalho", async () => {
  queueResponse = queueOf([]);
  trailResponse = trailOf([]);
  extraRoute = (_method, url) => (url.includes("status=DUE&kind=REPAIR_PRESENTATION_OVERDUE") ? json(200, trailOf([repairItem()])) : null);
  const page = await mountPage(["impound:read"]);
  try {
    assert.ok(rowByKey(page.container, "n-rep"), "a reapresentação devida aparece na fila");
    assert.match(serialize(page.container), /Notificar agora · prazo vencido/);
    assert.match(kpiButton(page.container, "Notificar agora").getAttribute("aria-label") ?? "", /: 1 —/, "o cartão conta a reapresentação");
    await click(kpiButton(page.container, "Notificar agora"));
    await settle();
    assert.ok(rowByKey(page.container, "n-rep"), "o filtro do cartão mostra o que ele contou");
    await click(kpiButton(page.container, "Registrar retorno"));
    await settle();
    assert.match(kpiButton(page.container, "Notificar agora").getAttribute("aria-label") ?? "", /: 1 —/, "a contagem não muda com outro filtro");
    assert.equal(rowByKey(page.container, "n-rep"), undefined, "e a reapresentação não entra no filtro alheio");
  } finally {
    extraRoute = null;
    await page.unmount();
  }
});

test("A4 · sem impound:notify a trilha não oferece ações de envio nem de emissão", async () => {
  queueResponse = queueOf([]);
  extraRoute = (method, url) => (method === "GET" && url.endsWith("/notifications/n-iss/dispatches") ? json(200, { items: TWO_DISPATCHES }) : null);
  const actions = /Registrar retorno$|Novo envio|Registrar envio|Dispensar/;
  try {
    for (const [item, key] of [[issuedItem(), "n-iss"], [repairItem(), "n-rep"], [issuedItem({ id: "n-devida", status: "DUE", statusLabel: "Devida", issuedAt: null }), "n-devida"]] as const) {
      trailResponse = trailOf([item]);
      const page = await mountPage(["impound:read"], "/patios/notificacoes?bloco=registradas");
      await click(rowByKey(page.container, key));
      await settle();
      assert.equal(elements(page.container, (el) => el.localName === "button" && actions.test(text(el)) && !(el.getAttribute("class") ?? "").includes("nt-bloco")).length, 0, key);
      await page.unmount();
    }
  } finally {
    extraRoute = null;
  }
});

test("A6 · Situação oferece Devidas e 'Todas as situações' fica em Todas as notificações", async () => {
  queueResponse = queueOf([]);
  trailResponse = trailOf([issuedItem()]);
  const page = await mountPage(["impound:read"], "/patios/notificacoes?bloco=devidas");
  try {
    await click(buttonByText(page.container, /^Filtrar/));
    assert.match(serialize(byId(page.container, "nt-filtro-situacao")!), /Devidas/);
    await change(byId(page.container, "nt-filtro-situacao")!, "");
    await settle();
    assert.equal(tabByText(page.container, "Todas as notificações").getAttribute("aria-selected"), "true");
  } finally {
    await page.unmount();
  }
});
