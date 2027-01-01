import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, serialize, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";
import { pagedList } from "./helpers/paged-list";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { APPROVALS_DTO, LOCATIONS_DTO, PAGE_DTOS, PAGE_TOTAL, SERIES_POINTS, SUMMARY_DTO } from "./helpers/dashboard-aparencias.fixture";

// Dashboard real, com o menu e os provedores reais. A rede é o único dublê.
// A escolha antiga converge para o desenho analítico sem repetir chamadas. Cada assunto tem seu filtro, detalhe e ações.

process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? arg.stack ?? arg.message : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Routes, Route, useLocation } = await import("react-router-dom");
const { DashboardPage } = await import("../src/pages/DashboardPage");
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
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-aparencia-dash";
const PERMISSIONS = ["dashboard:read", "work_orders:read", "work_orders:create", "field_dispatch:read", "field_location:read", "customers:read"];
const DISPATCHES_DTO = [
  { id: "d1", workOrderId: "wo-0415", workOrderCode: "OS-2026-0415", workOrderTitle: "Reboque de caminhão baú", operatorUserId: "u-carlos", status: "on_route", priority: "high", createdAt: SUMMARY_DTO.recentEvents[2].createdAt },
];
const DETAIL = { id: "wo-0418", code: "OS-2026-0418", title: "Remoção de veículo leve", status: "assigned", priority: "urgent", service_address: "Av. Industrial, 1.240", service_city: "Santo André", service_state: "SP", assigned_operator_id: "u-pedro", created_at: SUMMARY_DTO.recentEvents[0].createdAt };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const calls: string[] = [];
const ALL_ORDERS = [
  ...Array.from({ length: PAGE_TOTAL - PAGE_DTOS.length }, (_, index) => ({
    id: `wo-concluida-${index}`, code: `OS-CONCLUIDA-${index}`, title: "OS concluída", status: "completed", priority: "low",
    scheduled_for: null, assigned_operator_id: "u-pedro", created_at: DETAIL.created_at, updated_at: DETAIL.created_at,
  })),
  ...PAGE_DTOS,
];
/** Uma leitura da lista inteira, da primeira à última página. */
const LIST_PAGES = Math.ceil(PAGE_TOTAL / 100);

function installFetch(permissions: readonly string[]) {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (/^\/dashboard\/summary(\?|$)/.test(url)) return json(200, { data: SUMMARY_DTO });
    if (/^\/operations\/work-orders-timeseries/.test(url)) return json(200, { data: { from: SERIES_POINTS[0].date, to: SERIES_POINTS[29].date, points: SERIES_POINTS } });
    if (/^\/operations\/dispatches(\?|$)/.test(url)) {
      return permissions.includes("field_dispatch:read")
        ? json(200, { data: DISPATCHES_DTO })
        : json(403, { error: { reason: "permission_denied" } });
    }
    if (/^\/field-locations\/latest/.test(url)) return json(200, { data: LOCATIONS_DTO });
    if (/^\/approvals\/pending/.test(url)) return json(200, { data: APPROVALS_DTO });
    if (/^\/work-orders\/wo-0418(\?|$)/.test(url)) return json(200, { data: DETAIL });
    // A lista de OS é lida inteira, página a página. As OS que os testes procuram ficam na última.
    if (/^\/work-orders\?/.test(url)) return json(200, pagedList(url, ALL_ORDERS));
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

function seedSessionAndContext(permissions: readonly string[] = PERMISSIONS, roles?: readonly string[]) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: [...permissions], ...(roles ? { roles: [...roles] } : {}) } } as typeof mockSession);
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: roles?.[0] ?? "Gestor Operacional", permissions, enabledModules: ["dashboard", "work-orders", "field_operations"], scope: "tenant" }),
  );
}

const appearanceKey = () => `techsol.aparencia.${TENANT_ID}.${mockSession.user.id}`;
let currentLocation = "";
let currentState: unknown = null;

function LocationProbe() {
  const location = useLocation();
  currentLocation = `${location.pathname}${location.search}`;
  currentState = location.state;
  return null;
}

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}> "${text(el)}"`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

const pageRoot = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-aparencia"))[0];
const row = (container: MiniDomNode, key: string) => elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === key)[0];
const detailRows = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && hasClass(el, "pat-ab-detail-row"));
const buttonText = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
const buttonLabel = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === label)[0];
const menuItem = (container: MiniDomNode, label: string) =>
  elements(container, (el) => el.getAttribute("role") === "group" && el.getAttribute("aria-labelledby") === "aparencia-dashboard")
    .flatMap((group) => elements(group, (el) => el.getAttribute("role") === "menuitemradio" && text(el).includes(label)))[0];
const countCalls = (pattern: RegExp) => calls.filter((call) => pattern.test(call)).length;
const priorityTabFor = (container: MiniDomNode, label: string) => elements(container, (el) => {
  const name = el.getAttribute("aria-label");
  return el.localName === "button" && Boolean(name?.startsWith(`${label}: `) && name.endsWith(" — filtrar a fila"));
})[0];

// Papel padrão: o gestor (nunca o Super Admin do mockSession, que passaria por cima das permissões).
async function mount(entry = "/dashboard", permissions: readonly string[] = PERMISSIONS, roles: readonly string[] = ["Gestor Operacional"], appearance?: "A" | "B" | "C") {
  seedSessionAndContext(permissions, roles);
  // Gravada no armazenamento, a aparência inicial vence a cópia em memória que o teste anterior deixou.
  if (appearance) dom.storage.set(appearanceKey(), JSON.stringify({ dashboard: appearance }));
  installFetch(permissions);
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [entry] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null,
              h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })),
              h(LocationProbe),
              h(Routes, null,
                h(Route, { path: "/dashboard", element: h(DashboardPage) }),
                h(Route, { path: "/work-orders", element: h("p", null, "lista de OS") }),
                h(Route, { path: "/operations/dispatches", element: h("p", null, "despachos") }),
                h(Route, { path: "/work-orders/:id", element: h("p", null, "página do detalhe") })))))),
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

test("[DL1] sem preferência, o Dashboard abre o desenho analítico sem oferecer seletor ou gravar escolha", async () => {
  const { container, unmount } = await mount();
  try {
    assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), "B", serialize(container).slice(0, 300));
    assert.equal(menuItem(container, "A · Padrão fiel"), undefined);
    assert.equal(menuItem(container, "B · Analítica"), undefined);
    assert.equal(menuItem(container, "C · Central de prioridades"), undefined);
    assert.ok(buttonLabel(container, "OS abertas: 18 — ver detalhes"), "os números do agregado na tela");
    assert.equal(dom.storage.has(appearanceKey()), false, "abrir não grava nada");
  } finally {
    await unmount();
  }
});

test("[DL2] as três escolhas arquivadas abrem o mesmo desenho e usam uma leitura por fonte", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const { container, unmount } = await mount("/dashboard", PERMISSIONS, ["Gestor Operacional"], appearance);
    try {
      assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), "B");
      const notice = buttonText(container, "Entendi");
      assert.equal(Boolean(notice), appearance !== "B");
      if (notice) await press(notice);
      assert.equal(buttonText(container, "Entendi"), undefined);
      assert.deepEqual(JSON.parse(dom.storage.get(appearanceKey()) ?? "{}"), { dashboard: "B" });
      assert.ok(buttonLabel(container, "Aberta: 9 OS — filtrar a lista"));
      assert.equal(countCalls(/^GET \/dashboard\/summary/), 1);
      assert.equal(countCalls(/^GET \/operations\/work-orders-timeseries\?days=30/), 1);
      assert.equal(countCalls(/^GET \/approvals\/pending/), 1);
    } finally {
      await unmount();
    }
  }
});

test("[DL3] trocar entre assuntos reaproveita a leitura das aprovações", async () => {
  const { container, unmount } = await mount();
  try {
    assert.equal(countCalls(/^GET \/approvals\/pending/), 1);
    const approvals = priorityTabFor(container, "Aprovações");
    await press(approvals);
    assert.ok(row(container, "fila:approval-ap1"));
    await press(priorityTabFor(container, "Sem sinal"));
    assert.equal(row(container, "fila:approval-ap1"), undefined);
    await press(priorityTabFor(container, "Aprovações"));
    assert.ok(row(container, "fila:approval-ap1"));
    assert.equal(countCalls(/^GET \/approvals\/pending/), 1);
  } finally {
    await unmount();
  }
});

test("[DL4] B: a linha crítica pede GET /work-orders/:id só ao abrir; abrir de novo não repete", async () => {
  const { container, unmount } = await mount();
  try {
    assert.equal(countCalls(/^GET \/work-orders\/wo-0418/), 0, "nada pedido antes de abrir");
    await press(row(container, "crit:OS-2026-0418"));
    assert.equal(detailRows(container).length, 1);
    assert.equal(countCalls(/^GET \/work-orders\/wo-0418/), 1);
    assert.match(text(detailRows(container)[0]), /Av\. Industrial, 1\.240 — Santo André\/SP/);
    await press(row(container, "crit:OS-2026-0418"));
    assert.equal(detailRows(container).length, 0, "fechou");
    await press(row(container, "crit:OS-2026-0418"));
    assert.equal(countCalls(/^GET \/work-orders\/wo-0418/), 1, "reabrir usa o guardado");
    assert.match(currentLocation, /linha=crit%3AOS-2026-0418|linha=crit:OS-2026-0418/, "a linha aberta fica na URL, pelo código");
  } finally {
    await unmount();
  }
});

test("[DL5] o cartão abre o painel (não navega); o botão do painel abre a lista já filtrada; 'Abrir OS' leva à página com a volta", async () => {
  const { container, unmount } = await mount();
  try {
    await press(buttonLabel(container, "Em andamento: 17 — ver detalhes"));
    assert.match(currentLocation, /^\/dashboard\?cartao=in_progress$/, "o cartão fica na página");
    assert.equal(buttonLabel(container, "Em andamento: 17 — ver detalhes")?.getAttribute("aria-pressed"), "true");
    await press(buttonText(container, "Ver ordens de serviço"));
    assert.equal(currentLocation, "/work-orders?aba=em-campo", "o recorte da lista é o mesmo do cartão");
  } finally {
    await unmount();
  }
  const second = await mount("/dashboard?linha=crit:OS-2026-0418");
  try {
    assert.equal(detailRows(second.container).length, 1, "a linha vinda da URL abre");
    await press(buttonText(second.container, "Abrir OS"));
    assert.equal(currentLocation, "/work-orders/wo-0418");
    assert.deepEqual(currentState, { from: "/dashboard?linha=crit:OS-2026-0418" });
  } finally {
    await second.unmount();
  }
});

test("[DL6] Suporte não vê os três assuntos nem aciona série, aprovações ou OS", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const { container, unmount } = await mount("/dashboard", ["dashboard:read"], ["support"], appearance);
    try {
      assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), "B");
      assert.equal(buttonText(container, "Nova OS"), undefined);
      assert.equal(buttonText(container, "Abrir OS"), undefined);
      for (const label of ["Sem sinal", "Aprovações", "Sem técnico"]) {
        assert.equal(buttonText(container, label), undefined, `${appearance}: ${label} fica oculto`);
      }
      assert.equal(countCalls(/^GET \/operations\/work-orders-timeseries/), 0, JSON.stringify(calls));
      assert.equal(countCalls(/^GET \/approvals\/pending/), 0, JSON.stringify(calls));
      assert.equal(countCalls(/^GET \/work-orders/), 0, JSON.stringify(calls));
      assert.equal(countCalls(/^GET \/dashboard\/summary/), 1);
    } finally {
      await unmount();
    }
  }
});

test("[DL7] Sem técnico usa a lista inteira do serviço vivo de OS e informa o universo", async () => {
  // Duas leituras da lista: a da fila e a que enriquece as posições do mapa.
  const permissions = PERMISSIONS.filter((permission) => permission !== "field_dispatch:read");
  const { container, unmount } = await mount("/dashboard", permissions);
  try {
    assert.equal(countCalls(/^GET \/work-orders\?/), 2 * LIST_PAGES, JSON.stringify(calls));
    await press(priorityTabFor(container, "Sem técnico"));
    assert.ok(row(container, "fila:os_sem_operador:OS-2026-0430"));
    assert.equal(row(container, "fila:os_sem_operador:OS-2026-0429"), undefined, "a OS atrasada entra no grupo mais crítico");
    assert.ok(buttonLabel(container, "Sem técnico: 1 — filtrar a fila"));
    assert.ok(text(pageRoot(container)!).includes(`OS sem técnico: entre as ${PAGE_TOTAL} OS carregadas, de ${PAGE_TOTAL}.`));
    await press(priorityTabFor(container, "Aprovações"));
    await press(priorityTabFor(container, "Sem técnico"));
    assert.equal(countCalls(/^GET \/work-orders\?/), 2 * LIST_PAGES, "a troca de abas reaproveita a leitura");
    assert.equal(buttonText(container, "Ver todas"), undefined, "nada ficou de fora da leitura");
  } finally {
    await unmount();
  }
});

test("[DL8] guard estático (Emenda 4): nenhum arquivo do bloco usa o repositório legado `listWorkOrders`; o contêiner lê todas as páginas por `listWorkOrdersFromApi`", () => {
  const SRC = fileURLToPath(new URL("../src/", import.meta.url));
  const files = [join(SRC, "pages", "DashboardPage.tsx")];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name)) files.push(path);
    }
  };
  walk(join(SRC, "modules", "dashboard"));
  assert.ok(files.length >= 10, `arquivos medidos: ${files.length}`);
  for (const file of files) {
    const code = readFileSync(file, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(code, /\blistWorkOrders\b(?!FromApi)/, `${file} usa o legado listWorkOrders`);
    assert.doesNotMatch(code, /work-orders\/repository/, `${file} importa o repositório legado de OS`);
  }
  const container = readFileSync(files[0], "utf8");
  assert.match(container, /listWorkOrdersFromApi\(context, \{\}, \{ allPages: true \}\)/, "a função viva, sem filtro e com a lista inteira");
});

test("CA-14 D2: a visão analítica reúne os três tipos da fila com detalhes e ações", async () => {
  const { container, unmount } = await mount(
    "/dashboard", [...PERMISSIONS, "field_dispatch:create"], ["Gestor Operacional"], "B",
  );
  try {
    const tab = (label: string) => priorityTabFor(container, label);

    await press(tab("Sem sinal"));
    assert.ok(row(container, "fila:stale-l1"));
    assert.equal(row(container, "fila:approval-ap1"), undefined);
    await press(row(container, "fila:stale-l1"));
    assert.match(text(detailRows(container)[0]), /41% na última posição/);
    assert.ok(buttonText(detailRows(container)[0], "Abrir mapa"));

    await press(tab("Aprovações"));
    assert.ok(row(container, "fila:approval-ap1"));
    assert.equal(row(container, "fila:stale-l1"), undefined);
    await press(buttonLabel(container, "Em andamento: 17 — ver detalhes"));
    assert.equal(tab("Aprovações")?.getAttribute("aria-pressed"), "false", "o indicador volta à fila de OS");
    assert.equal(row(container, "fila:approval-ap1"), undefined);

    await press(tab("Sem técnico"));
    assert.ok(row(container, "fila:os_sem_operador:OS-2026-0430"));
    assert.equal(row(container, "fila:approval-ap1"), undefined);
    assert.match(text(pageRoot(container)!), new RegExp(`OS sem técnico: entre as ${PAGE_TOTAL} OS carregadas, de ${PAGE_TOTAL}`));
    await press(row(container, "fila:os_sem_operador:OS-2026-0430"));
    await press(buttonText(container, "Despachar"));
    assert.equal(currentLocation, "/operations/dispatches?workOrderId=wo-0430");
    assert.equal(countCalls(/^GET \/approvals\/pending/), 1);
    assert.equal(countCalls(/^GET \/dashboard\/summary/), 1);
  } finally {
    await unmount();
  }
});

test("CA-14 D2 desenho único: a escolha antiga converge e a fila conserva as OS de todas as páginas", async () => {
  const { container, unmount } = await mount("/dashboard", PERMISSIONS, ["Gestor Operacional"], "C");
  try {
    assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), "B");
    assert.equal(menuItem(container, "C · Central de prioridades"), undefined);
    await press(buttonText(container, "Entendi"));
    assert.equal(buttonText(container, "Entendi"), undefined);
    assert.deepEqual(JSON.parse(dom.storage.get(appearanceKey()) ?? "{}"), { dashboard: "B" });

    await press(buttonText(container, "Atrasadas"));
    assert.ok(row(container, "crit:OS-2026-0418"), "as OS críticas do painel continuam");
    assert.ok(row(container, "crit:OS-2026-0429"), "a OS atrasada da última página, fora do agregado, continua na fila");
    assert.equal(countCalls(/^GET \/dashboard\/summary/), 1);
  } finally {
    await unmount();
  }
});
