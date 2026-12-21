import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, serialize, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M08-05b (T2) — a seção "Notificações e AR" no dossiê do processo: logo depois de "Ofícios recebidos", com as
// notificações do processo, os envios de cada uma e as mesmas ações da lista (painel compartilhado), só para quem tem
// impound:notify. Dados sintéticos.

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
const { NotificationsDossierSection } = await import("../src/modules/patios/notifications/components/NotificationDispatchPanel");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = async () => {
  for (let round = 0; round < 8; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

let listResponse: () => Response = () => json(200, { items: [] });
let queueResponse: () => Response = () => json(200, { items: [], total: 0, page: 1, pageSize: 25, counts: {} });
const calls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  calls.push(`${init?.method ?? "GET"} ${url}`);
  if (url.endsWith("/impound-processes/p-dos/notifications")) return listResponse();
  if (url.includes("/impound-notifications/to-notify")) return queueResponse();
  if (url.endsWith("/notifications/n-dos/dispatches"))
    return json(200, {
      items: [
        { id: "d-1", sequence: 1, channel: "POSTAL", channelLabel: "Postal", recipient: { role: "OWNER", roleLabel: "Proprietário", label: "Proprietário · A. B.", hasAddress: true, addressIsCurrent: true }, arNumber: "*********89BR", sentAt: daysAgo(6), returnedAt: null, result: null, resultLabel: null, resultNote: null, voidedAt: null, voidReason: null, createdAt: daysAgo(6) },
      ],
    });
  return json(599, { error: { code: "SEM_ROTA", reason: "sem_rota", message: url } });
}) as typeof fetch;

const ISSUED = {
  id: "n-dos",
  processId: "p-dos",
  kind: "OWNER_INITIAL",
  kindLabel: "Notificação inicial ao proprietário",
  status: "ISSUED",
  statusLabel: "Emitida",
  dueAt: "2026-10-18T13:00:00.000Z",
  issuedAt: "2026-10-15T13:00:00.000Z",
  channel: "POSTAL",
  channelLabel: "Postal",
  delivery: { dispatchCount: 1, openDispatches: 1, lastSentAt: daysAgo(6), lastReturnedAt: null, lastResult: null, lastResultLabel: null, returnedUndelivered: false, detailed: true },
};

async function mountSection(permissions: readonly string[]) {
  dom.storage.clear();
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "ten-dos", tenantName: "Pátio Sintético", tenantStatus: "active", branchId: "fil-01", branchName: "Filial", role: "Operador", permissions: [...permissions], enabledModules: ["patios"], scope: "tenant" }),
  );
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(NotificationsDossierSection, { processId: "p-dos", vehiclePlate: "TST0D05", context: { tenantId: "ten-dos" } }))))) as never);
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

const openRow = async (container: MiniDomElement) => {
  const row = elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === "n-dos")[0];
  assert.ok(row, "a notificação do processo aparece na seção");
  await act(async () => {
    (propsOf(row!).onClick as (event?: unknown) => void)({ target: row });
  });
  await settle();
};
const hasButton = (container: MiniDomElement, label: RegExp) => elements(container, (el) => el.localName === "button" && label.test(text(el))).length > 0;

test("T-F5 · Notificações e AR vem depois de Ofícios recebidos e esconde ações sem impound:notify", async () => {
  // ordem no dossiê: a seção nova logo depois da de ofícios
  const page = readFileSync(new URL("../src/modules/patios/processes/pages/ProcessoDossiePage.tsx", import.meta.url), "utf8");
  const oficios = page.indexOf("<ReceivedDocumentsSection ");
  const notificacoes = page.indexOf("<NotificationsDossierSection ");
  assert.ok(oficios > 0 && notificacoes > oficios, "Notificações e AR vem depois de Ofícios recebidos");
  const between = page.slice(page.indexOf("/>", oficios) + 2, notificacoes).replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
  assert.doesNotMatch(between, /<[A-Za-z]/, "nada entre as duas seções");
  assert.equal((page.match(/<NotificationsDossierSection /g) ?? []).length, 1);

  listResponse = () => json(200, { items: [ISSUED] });
  const withNotify = await mountSection(["impound:read", "impound:notify"]);
  try {
    const html = serialize(withNotify.container);
    assert.match(html, /Notificações e AR/);
    assert.match(html, /1 notificação · 1 carta aguardando retorno/);
    await openRow(withNotify.container);
    assert.match(serialize(withNotify.container), /Envios desta notificação/);
    assert.equal(hasButton(withNotify.container, /Registrar retorno/), true, "com impound:notify, as ações aparecem");
    assert.equal(hasButton(withNotify.container, /Anular envio/), true);
  } finally {
    await withNotify.unmount();
  }
  const readOnly = await mountSection(["impound:read"]);
  try {
    await openRow(readOnly.container);
    assert.match(serialize(readOnly.container), /Envios desta notificação/, "sem a chave, o histórico continua visível");
    for (const label of [/Registrar retorno/, /Novo envio/, /Imprimir carta/, /Anular envio/, /Corrigir endereço/])
      assert.equal(hasButton(readOnly.container, label), false, `sem impound:notify, ${label} não aparece`);
  } finally {
    await readOnly.unmount();
  }
});

test("T-17 · dossiê mostra o registro do fato somente para OWNER_INITIAL sem id e com impound:notify", async () => {
  listResponse = () => json(200, { items: [] });
  queueResponse = () =>
    json(200, {
      items: [{ processId: "p-dos", plate: "TST0D05", kind: "OWNER_INITIAL", kindLabel: "Notificação inicial ao proprietário", dueAt: "2026-12-25T12:00:00.000Z", overdue: false, daysToDue: 5, notificationId: null, notificationStatus: null }],
      total: 1,
      page: 1,
      pageSize: 25,
      counts: {},
    });
  const denied = await mountSection(["impound:read"]);
  try {
    assert.doesNotMatch(serialize(denied.container), /Registrar notificação realizada/, "sem a chave a entrada não existe no DOM");
  } finally {
    await denied.unmount();
  }
  const allowed = await mountSection(["impound:read", "impound:notify"]);
  try {
    assert.match(serialize(allowed.container), /Registrar notificação realizada/, "o dossiê oferece a mesma ação para a linha sem id");
  } finally {
    await allowed.unmount();
  }
});

test("T2 · estados da seção: carregando, vazio, erro, acesso não permitido", async () => {
  for (const [response, expected] of [
    [() => json(200, { items: [] }), /Nenhuma notificação neste processo/],
    [() => json(500, { error: { code: "X", reason: "x", message: "x" } }), /Não foi possível carregar as notificações deste processo/],
    [() => json(403, { error: { code: "FORBIDDEN", reason: "forbidden", message: "x" } }), /não tem permissão para ver as notificações deste processo/],
  ] as const) {
    listResponse = response;
    const view = await mountSection(["impound:read"]);
    try {
      assert.match(serialize(view.container), expected);
    } finally {
      await view.unmount();
    }
  }
  let release!: () => void;
  const pending = new Promise<void>((done) => {
    release = done;
  });
  listResponse = () => {
    throw new Error("não usado");
  };
  globalThis.fetch = (async () => {
    await pending;
    return json(200, { items: [] });
  }) as typeof fetch;
  const loading = await mountSection(["impound:read"]);
  try {
    assert.match(serialize(loading.container), /aria-busy="true"|ui-skeleton|skeleton/i, "carregando");
  } finally {
    release();
    await settle();
    await loading.unmount();
  }
});
