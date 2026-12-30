import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-FECHA-BOLETO-TRANSPORTE · F5a, volta do revisor (#1102): G1 erro/carregando da lista filtrada, G2 troca de
// organização e resposta atrasada, G3 estado da renovação preso ao reboque. Página REAL, `fetch` como único dublê, com
// respostas seguráveis (`hold`) para provar a ordem de chegada.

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
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { ReboquesPage } = await import("../src/modules/fleet/reboques/pages/ReboquesPage");
const { addDays, businessToday } = await import("../src/modules/fleet/reboques/reboques.adapter");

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

const TODAY = businessToday();
type Vehicle = { id: string; plate: string; isActive: boolean; authorizedUntil: string | null };
const endOfDay = (day: string) => `${day}T23:59:59.999-03:00`;
function statusOf(until: string | null) {
  if (!until) return "NONE";
  const day = until.slice(0, 10);
  if (day < TODAY) return "EXPIRED";
  return day <= addDays(TODAY, 2) ? "EXPIRING" : "VALID";
}
const dto = (v: Vehicle) => ({ ...v, kind: "RAMPA", supplierId: null, branchId: null, createdAt: "2026-09-03T12:00:00.000Z", authorizationStatus: statusOf(v.authorizedUntil) });
const veh = (id: string, plate: string, until: string | null): Vehicle => ({ id, plate, isActive: true, authorizedUntil: until ? endOfDay(until) : null });

type Req = { method: string; url: string; tenant: string | null };
type Hold = { release: () => void };
type ServerOptions = {
  readonly byTenant: Record<string, Vehicle[]>;
  readonly failFiltered?: () => boolean;
  readonly patch?: (id: string) => Response | Promise<Response>;
  // devolve uma promessa para segurar a resposta daquele pedido
  readonly hold?: (req: Req) => Promise<void> | undefined;
};
let serverTenant = "org-a";
function installServer(options: ServerOptions) {
  const calls: Req[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    // Em produção a organização vai no token, não num cabeçalho: o dublê guarda a organização ativa NO MOMENTO do pedido.
    const tenant = serverTenant;
    const req: Req = { method, url, tenant };
    calls.push(req);
    const wait = options.hold?.(req);
    if (wait) await wait;
    if (url.startsWith("/api/v1/suppliers")) return json({ items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    const rows = options.byTenant[tenant ?? ""] ?? [];
    const one = /^\/api\/v1\/provider-vehicles\/([^/?]+)$/.exec(url);
    if (one) {
      if (method === "PATCH" && options.patch) return options.patch(one[1]);
      const found = rows.find((v) => v.id === one[1]);
      return found ? json(dto(found)) : json({ error: { code: "NOT_FOUND" } }, 404);
    }
    if (url.startsWith("/api/v1/provider-vehicles")) {
      const query = new URL(url, "http://local").searchParams;
      if (query.get("authorization") && query.get("limit") !== "1" && options.failFiltered?.()) return json({ error: { code: "X" } }, 500);
      const list = rows
        .filter((v) => query.get("is_active") === null || String(v.isActive) === query.get("is_active"))
        .filter((v) => query.get("authorization") === null || statusOf(v.authorizedUntil).toLowerCase() === query.get("authorization"))
        .map(dto);
      return json({ items: list.slice(0, Number(query.get("limit") ?? 20)), pagination: { limit: Number(query.get("limit") ?? 20), offset: 0, total: list.length } });
    }
    return json({ error: { code: "NOT_FOUND" } }, 404);
  }) as typeof fetch;
  return { calls, filteredCalls: () => calls.filter((c) => c.method === "GET" && c.url.includes("authorization=") && new URL(c.url, "http://local").searchParams.get("limit") !== "1") };
}

function hold(): Hold & { readonly promise: Promise<void> } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, promise };
}

const ALL = ["provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update"];
const contextOf = (tenantId: string, name: string) => ({ tenantId, tenantName: name, tenantStatus: "active", branchId: "fil-1", branchName: "Unidade", role: "Gestor Operacional", permissions: ALL, enabledModules: ["work-orders"], scope: "branch" });
type Ctx = ReturnType<typeof contextOf>;

let switchTo: ((ctx: Ctx) => void) | null = null;
function Switcher() {
  const { setActiveContext } = useTenantContext();
  switchTo = (ctx) => setActiveContext(ctx as unknown as Parameters<typeof setActiveContext>[0]);
  return null;
}

async function mount(route: string, tenant = "org-a", perms: readonly string[] = ALL) {
  serverTenant = tenant;
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Gestor Operacional"], permissions: [...perms] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ ...contextOf(tenant, tenant), permissions: [...perms] }));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [route] },
        React.createElement(AuthProvider, null, React.createElement(TenantProvider, null, React.createElement(PermissionProvider, null, React.createElement(Switcher), React.createElement(ReboquesPage)))),
      ),
    );
  });
  await settle();
  return {
    container,
    async unmount() {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}
async function changeOrg(tenant: string) {
  assert.ok(switchTo, "Switcher montado");
  serverTenant = tenant;
  await act(async () => {
    switchTo?.(contextOf(tenant, tenant));
  });
  await settle();
}

const buttons = (root: MiniDomElement) => elements(root, (el) => el.localName === "button");
const buttonWith = (root: MiniDomElement, label: RegExp) => buttons(root).find((el) => label.test(text(el)));
const bodyRows = (root: MiniDomElement) => elements(root, (el) => el.localName === "tr" && hasClass(el, "pat-ab-row"));
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento ausente");
  await act(async () => {
    (propsOf(el).onClick as (event?: unknown) => void)({ preventDefault() {} });
  });
  await settle();
}
async function openRow(root: MiniDomElement, plate: string) {
  const row = bodyRows(root).find((el) => text(el).includes(plate));
  assert.ok(row, `linha ${plate} ausente`);
  await act(async () => {
    (propsOf(row).onClick as () => void)();
  });
  await settle();
}
const alerts = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("role") === "alert");

test("G1 · falha da busca filtrada mostra erro (não 'Nenhum reboque') e Tentar de novo relê a filtrada", async () => {
  let failing = true;
  const server = installServer({ byTenant: { "org-a": [veh("a1", "AAA0001", null)] }, failFiltered: () => failing });
  const page = await mount("/cadastros/reboques?autorizacao=sem");
  try {
    const all = text(page.container);
    assert.match(all, /Não foi possível carregar os reboques/, "a falha da lista filtrada aparece");
    assert.doesNotMatch(all, /Nenhum reboque neste filtro/, "falha não vira lista vazia");
    const before = server.filteredCalls().length;
    failing = false;
    await click(buttonWith(page.container, /Tentar novamente/));
    assert.ok(server.filteredCalls().length > before, "Tentar novamente relê a lista filtrada");
    assert.match(text(page.container), /AAA0001/);
  } finally {
    await page.unmount();
  }
});

test("G1 · enquanto a lista filtrada carrega aparece Carregando, não 'Nenhum reboque'", async () => {
  const slow = hold();
  installServer({ byTenant: { "org-a": [veh("a1", "AAA0001", null)] }, hold: (r) => (r.url.includes("authorization=none") && r.url.includes("limit=100") ? slow.promise : undefined) });
  const page = await mount("/cadastros/reboques?autorizacao=sem");
  try {
    assert.match(text(page.container), /Carregando/);
    assert.doesNotMatch(text(page.container), /Nenhum reboque neste filtro/);
    slow.release();
    await settle();
    assert.match(text(page.container), /AAA0001/);
  } finally {
    slow.release();
    await page.unmount();
  }
});

test("G2 · trocar de organização não mostra placas da anterior e resposta atrasada não sobrescreve", async () => {
  const lateA = hold();
  const slowB = hold();
  let phase: "inicial" | "troca" = "inicial";
  installServer({
    byTenant: { "org-a": [veh("a1", "AAA0001", null), veh("a2", "AAA0002", null)], "org-b": [veh("b1", "BBB0001", null), veh("b2", "BBB0002", addDays(TODAY, 30))] },
    hold: (r) => {
      // a lista filtrada E os totais dos blocos da B ficam a caminho
      if (phase === "troca" && r.tenant === "org-b" && r.url.includes("authorization=none")) return slowB.promise;
      return undefined;
    },
  });
  const page = await mount("/cadastros/reboques?autorizacao=sem");
  try {
    assert.match(text(page.container), /AAA0001/, "controle: organização A mostra a placa dela");
    phase = "troca";
    await changeOrg("org-b");
    assert.doesNotMatch(text(page.container), /AAA0001/, "com a lista da B ainda a caminho, a placa da A não pode aparecer");
    await click(buttonWith(page.container, /Autorização de transporte/));
    const blockNow = buttons(page.container).find((b) => hasClass(b, "pat-kpi") && /Sem autorização/.test(text(b)));
    assert.match(text(blockNow as MiniDomElement), /—\s*Sem autorização/, "o total da A (2) não pode aparecer no bloco da B: sem resposta da B é '—'");
    slowB.release();
    await settle();
    assert.match(text(page.container), /BBB0001/);
    assert.doesNotMatch(text(page.container), /AAA0001/);
  } finally {
    lateA.release();
    slowB.release();
    await page.unmount();
  }
});

test("G2 · resposta atrasada da organização anterior não troca a lista nem os blocos da atual", async () => {
  const lateA = hold();
  installServer({
    byTenant: { "org-a": [veh("a1", "AAA0001", null), veh("a2", "AAA0002", null), veh("a3", "AAA0003", null)], "org-b": [veh("b1", "BBB0001", null)] },
    hold: (r) => (r.tenant === "org-a" && r.url.includes("authorization=none") ? lateA.promise : undefined),
  });
  // as leituras da A ficam em voo; troca para a B; só depois a A responde
  const page = await mount("/cadastros/reboques?autorizacao=sem");
  try {
    await changeOrg("org-b");
    assert.match(text(page.container), /BBB0001/);
    lateA.release();
    await settle();
    assert.doesNotMatch(text(page.container), /AAA000/, "a resposta velha da A não pode aparecer na B");
    assert.match(text(page.container), /BBB0001/, "e não apaga a lista da B");
    await click(buttonWith(page.container, /Autorização de transporte/));
    const block = buttons(page.container).find((b) => hasClass(b, "pat-kpi") && /Sem autorização/.test(text(b)));
    assert.match(text(block as MiniDomElement), /1\s*Sem autorização/, "o bloco é o total da B (1), não o da A (3)");
  } finally {
    lateA.release();
    await page.unmount();
  }
});

test("G3 · 'Renovando…' e o erro da renovação do reboque A não aparecem no detalhe do B", async () => {
  const slow = hold();
  installServer({
    byTenant: { "org-a": [veh("a1", "AAA0001", addDays(TODAY, 30)), veh("a2", "AAA0002", addDays(TODAY, 30))] },
    patch: async (id) => {
      if (id === "a1") await slow.promise;
      return new Response(JSON.stringify({ error: { code: "X", reason: "renewal_not_due" } }), { status: 422, headers: { "Content-Type": "application/json" } });
    },
  });
  const page = await mount("/cadastros/reboques");
  try {
    await openRow(page.container, "AAA0001");
    await act(async () => {
      void (propsOf(buttonWith(page.container, /Renovar por 7 dias/) as MiniDomElement).onClick as () => void)();
    });
    await settle();
    assert.ok(buttonWith(page.container, /Renovando/), "controle: o A está renovando");
    await openRow(page.container, "AAA0002");
    assert.equal(buttonWith(page.container, /Renovando/), undefined, "o detalhe do B não herda o 'Renovando…' do A");
    assert.ok(buttonWith(page.container, /Renovar por 7 dias/), "o B pode renovar");
    slow.release();
    await settle();
    assert.equal(alerts(page.container).length, 0, "o erro do A não aparece no detalhe do B");
  } finally {
    slow.release();
    await page.unmount();
  }
});

test("Concordância · 1 vigente / 5 vigentes, 1 vencida / 2 vencidas, 'vencendo' não muda", async () => {
  const rows = [
    veh("v1", "VIG0001", addDays(TODAY, 30)), veh("v2", "VIG0002", addDays(TODAY, 31)), veh("v3", "VIG0003", addDays(TODAY, 32)),
    veh("e1", "EXP0001", addDays(TODAY, -2)), veh("e2", "EXP0002", addDays(TODAY, -3)),
    veh("x1", "VEN0001", addDays(TODAY, 1)),
  ];
  installServer({ byTenant: { "org-a": rows, "org-b": [rows[0] as Vehicle, rows[3] as Vehicle] } });
  const page = await mount("/cadastros/reboques");
  try {
    await click(buttonWith(page.container, /Autorização de transporte/));
    const labelOf = (re: RegExp) => text(buttons(page.container).find((b) => hasClass(b, "pat-kpi") && re.test(text(b))) as MiniDomElement);
    assert.match(labelOf(/Vigentes?/), /3\s*Vigentes/);
    assert.match(labelOf(/Vencidas?/), /2\s*Vencidas/);
    assert.match(labelOf(/Vencendo/), /1\s*Vencendo/);
    await changeOrg("org-b");
    assert.match(labelOf(/Vigentes?/), /1\s*Vigente(?!s)/);
    assert.match(labelOf(/Vencidas?/), /1\s*Vencida(?!s)/);
  } finally {
    await page.unmount();
  }
});

test("06f: sem provider_vehicles:update mantém data de vencimento e situação visíveis na linha e no detalhe sem botão Renovar", async () => {
  const vigDay = addDays(TODAY, 30);
  const expDay = addDays(TODAY, -5);
  const rows = [
    veh("v-read", "VIG1234", vigDay),
    veh("e-read", "EXP5678", expDay),
  ];
  installServer({ byTenant: { "org-a": rows } });
  const page = await mount("/cadastros/reboques", "org-a", ["provider_vehicles:read"]);
  try {
    const [y, m, d] = expDay.split("-");
    const formattedExp = `${d}/${m}/${y}`;
    const bodyText = text(page.container);
    assert.match(bodyText, /EXP5678/);
    assert.match(bodyText, new RegExp(formattedExp.replace(/\//g, "\\/")));
    assert.match(bodyText, /Vencida/);
    assert.match(bodyText, /Vigente/);
    assert.equal(buttonWith(page.container, /Renovar/), undefined, "sem provider_vehicles:update botão Renovar fica oculto na raiz");

    await openRow(page.container, "EXP5678");
    const expandedText = text(page.container);
    assert.match(expandedText, new RegExp(`Autorizado até.*${formattedExp.replace(/\//g, "\\/")}|${formattedExp.replace(/\//g, "\\/")}`));
    assert.match(expandedText, /Vencida/);
    assert.equal(buttonWith(page.container, /Renovar/), undefined, "no detalhe também não exibe Renovar sem permissão de atualizar");
    assert.equal(buttonWith(page.container, /Editar/), undefined, "não exibe Editar sem provider_vehicles:update");
  } finally {
    await page.unmount();
  }
});
