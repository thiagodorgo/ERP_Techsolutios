import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M01-04 (fatia 04b) — T-15: as 3 aparências aprovadas (refs `processos-3opcoes` e `processo-dossie-3opcoes`) nas duas
// telas, escolhidas no menu REAL de aparência. A, B e C mostram o MESMO dado e as MESMAS ações; a escolha é por usuário
// (outro usuário abre na A). Traz também a cobertura reversa do registro (E3/M15): o guard percorre só o que está no
// registro, então a ausência da chave é cobrada aqui.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { APPEARANCE_SCREENS } = await import("../src/modules/appearance");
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
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-aparencias";
const PROCESS_ID = "proc-1";
const PERMISSIONS = ["impound:read", "impound:update", "impound:allocate"];

const ROWS = [
  { id: "proc-1", vehiclePlate: "ABC1D23", status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", sealNumber: "LAC-0042", restrictionAlerts: [{ type: "RENAJUD", typeLabel: "Renajud", reason: "Restrição judicial de transferência" }] },
  { id: "proc-2", vehiclePlate: "XYZ9K87", status: "RECEPTION", statusLabel: "Recepção", sealNumber: null, restrictionAlerts: [] },
].map((row) => ({ vehicleBrand: "Fiat", vehicleModel: "Strada", vehicleColor: "Branca", vehicleUnidentified: false, yardId: null, profileId: "p", enteredAt: "2026-10-01T12:00:00.000Z", originAuthority: "Departamento de Trânsito", custodySeqHead: 3, createdAt: "2026-10-01T12:00:00.000Z", ...row }));

const DETAIL = {
  ...ROWS[0],
  vehicleChassis: "9BWZZZ377VT004251",
  removalDocumentNumber: "RD-1",
  legalRestrictions: [{ id: "lr-1", processId: PROCESS_ID, type: "RENAJUD", typeLabel: "Renajud", reason: "Restrição judicial de transferência", origin: "MANUAL", originLabel: "Registro manual", validFrom: "2026-10-02T12:00:00.000Z", validTo: null, caseNumber: null, createdAt: "2026-10-02T12:00:00.000Z", updatedAt: "2026-10-02T12:00:00.000Z" }],
  operationalProfile: null,
  updatedAt: "2026-10-01T12:00:00.000Z",
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function installFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const parsed = new URL(`http://x${url}`);
    const path = parsed.pathname;
    if (path === "/impound-processes") {
      if (parsed.searchParams.get("limit") === "1") return json(200, { items: [], pagination: { limit: 1, offset: 0, total: 2 } });
      return json(200, { items: ROWS, pagination: { limit: 20, offset: 0, total: ROWS.length } });
    }
    if (path === `/impound-processes/${PROCESS_ID}`) return json(200, { data: DETAIL });
    if (path === `/impound-processes/${PROCESS_ID}/events` || path.endsWith("/custody-history") || path.endsWith("/checklist-runs") || path.endsWith("/charge-comments") || path.endsWith("/received-documents") || path.endsWith("/notifications")) return json(200, { items: [] });
    if (path.endsWith("/manual-fiscal-documents")) return json(200, { data: [] });
    if (path === "/impound-processes/branch-options") return json(200, { data: { sectors: [], uops: [], defaultBranchId: null, defaultUopId: null } });
    if (path === "/yards" || path === "/vehicle-types") return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    if (path === "/patios/dashboard/summary") return json(200, { data: { occupancy: [], processesByPhase: {}, releaseQueueDepth: 0 } });
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

function seed(userId: string, keepStorage = false) {
  if (!keepStorage) dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: userId, permissions: [...PERMISSIONS] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions: PERMISSIONS, enabledModules: ["dashboard", "patios"], scope: "tenant" }),
  );
}

async function mount(page: "lista" | "ficha", userId = "user-a", keepStorage = false) {
  seed(userId, keepStorage);
  installFetch();
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const screen =
    page === "lista"
      ? h(ProcessosPage)
      : h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) }));
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [page === "lista" ? "/patios/processos" : `/patios/processos/${PROCESS_ID}`] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null, h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })), screen)))),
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

const pageRoot = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-aparencia"))[0];
const rowKeys = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && el.hasAttribute("data-row-key")).map((el) => el.getAttribute("data-row-key")).sort();
const tableRow = (container: MiniDomNode, id: string) => elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
const detailActions = (container: MiniDomNode) =>
  elements(container, (el) => el.hasAttribute("data-detalhe-de")).flatMap((detail) => elements(detail, (el) => el.localName === "a" || el.localName === "button").map((el) => text(el).trim()));
const headerActions = (container: MiniDomNode) =>
  elements(container, (el) => el.getAttribute("data-acoes") === "ficha").flatMap((box) => elements(box, (el) => el.localName === "button").map((el) => text(el).trim()));

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}>`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

function menuItem(container: MiniDomNode, screenKey: string, label: string) {
  return elements(container, (el) => el.getAttribute("role") === "group" && el.getAttribute("aria-labelledby") === `aparencia-${screenKey}`)
    .flatMap((group) => elements(group, (el) => el.getAttribute("role") === "menuitemradio" && text(el).includes(label)))[0];
}

const LISTA = [
  ["A", "A · Lista padrão com indicadores"],
  ["B", "B · Lista com painel analítico"],
  ["C", "C · Fila de trabalho por etapa"],
] as const;
const FICHA = [
  ["A", "A · Página padrão, seções empilhadas"],
  ["B", "B · Indicadores no topo e abas"],
  ["C", "C · Resumo em blocos e seções que abrem"],
] as const;

test("T-15 (cobertura reversa) as duas telas estão no registro com os rótulos das refs aprovadas e um contêiner cada", () => {
  const byKey = new Map(APPEARANCE_SCREENS.map((screen) => [screen.key, screen]));
  const processos = byKey.get("processos");
  const ficha = byKey.get("processo-dossie");
  assert.ok(processos, "a tela Processos está no registro de aparências");
  assert.ok(ficha, "a Ficha do processo está no registro de aparências");
  assert.equal(processos!.label, "Processos");
  assert.equal(ficha!.label, "Ficha do processo");
  assert.deepEqual(processos!.options.map((option) => `${option.value} · ${option.label}`), LISTA.map(([, label]) => label));
  assert.deepEqual(ficha!.options.map((option) => `${option.value} · ${option.label}`), FICHA.map(([, label]) => label));
  assert.notEqual("processos", "patios-processos", "a chave da aparência não é a chave das colunas");
  for (const [file, key] of [["ProcessosPage.tsx", "processos"], ["ProcessoDossiePage.tsx", "processo-dossie"]] as const) {
    const source = readFileSync(new URL(`../src/modules/patios/processes/pages/${file}`, import.meta.url), "utf8");
    assert.match(source, new RegExp(`useScreenAppearance\\("${key}"\\)`), `${file} é o contêiner de "${key}"`);
  }
});

test("T-15 Processos: A, B e C pelo menu real mostram as mesmas linhas e as mesmas ações; a escolha é do usuário", async () => {
  const first = await mount("lista", "user-a");
  try {
    assert.equal(pageRoot(first.container)?.getAttribute("data-aparencia"), "A", "sem escolha guardada abre na A");
    const seen: Record<string, { rows: (string | null)[]; actions: string[] }> = {};
    for (const [letter, label] of LISTA) {
      await press(menuItem(first.container, "processos", label));
      assert.equal(pageRoot(first.container)?.getAttribute("data-aparencia"), letter, `escolhi ${label}`);
      await press(tableRow(first.container, "proc-1"));
      seen[letter] = { rows: rowKeys(first.container), actions: detailActions(first.container) };
      await press(tableRow(first.container, "proc-1"));
    }
    assert.deepEqual(seen.A.rows, ["proc-1", "proc-2"]);
    assert.deepEqual(seen.A.actions, ["Abrir ficha do processo", "Mover vaga", "Corrigir dados", "Imprimir QR Code"]);
    assert.deepEqual(seen.B, seen.A, "B: mesmas linhas e ações da A");
    assert.deepEqual(seen.C, seen.A, "C: mesmas linhas e ações da A");
    // Fica guardada para este usuário: reabrir a tela abre na C (última escolha).
  } finally {
    await first.unmount();
  }
  const again = await mount("lista", "user-a", true);
  try {
    assert.equal(pageRoot(again.container)?.getAttribute("data-aparencia"), "C", "o mesmo usuário reabre na escolha dele");
  } finally {
    await again.unmount();
  }
  const other = await mount("lista", "user-b", true);
  try {
    assert.equal(pageRoot(other.container)?.getAttribute("data-aparencia"), "A", "outro usuário não herda a escolha");
  } finally {
    await other.unmount();
  }
});

test("T-15 Ficha: A, B e C pelo menu real mostram o mesmo processo e as mesmas ações", async () => {
  const { container, unmount } = await mount("ficha", "user-a");
  try {
    assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), "A");
    const seen: Record<string, { actions: string[]; plate: boolean; restriction: boolean }> = {};
    for (const [letter, label] of FICHA) {
      await press(menuItem(container, "processo-dossie", label));
      assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), letter, `escolhi ${label}`);
      const all = text(container);
      seen[letter] = { actions: headerActions(container), plate: all.includes("ABC1D23"), restriction: all.includes("Renajud") };
    }
    // B-LEG-M01-01 (01c): a ficha em custódia ativa passa a oferecer "Registrar saída" a quem tem impound:transition.
    assert.deepEqual(seen.A, { actions: ["Imprimir QR Code", "Corrigir dados", "Alocar vaga", "Registrar saída"], plate: true, restriction: true });
    assert.deepEqual(seen.B, seen.A, "B: mesmo processo e mesmas ações");
    assert.deepEqual(seen.C, seen.A, "C: mesmo processo e mesmas ações");
  } finally {
    await unmount();
  }
});
