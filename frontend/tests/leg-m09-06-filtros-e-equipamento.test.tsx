import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M09-06 (fechamento) — três lacunas de paridade: Setor, Pátio, UOP e Situação no Filtrar de "Entradas e saídas"
// (tela-principal-009), a UOP na lista de Processos, e o equipamento usual com a conta ligada em Guincheiros
// (cadastros-1-016). Páginas reais com os provedores reais; a rede é o único dublê.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const { ProcessMovementsPage } = await import("../src/modules/process-reports/pages/ProcessMovementsPage");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { GuincheirosPage } = await import("../src/modules/fleet/guincheiros/pages/GuincheirosPage");

const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const list = (items: unknown[]) => json({ items, pagination: { limit: 100, offset: 0, total: items.length } });

const uuid = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const YARD = uuid(1);
const YARD_2 = uuid(2);
const SECTOR = uuid(3);
const UOP = uuid(4);
const UOP_2 = uuid(5);
const driver = { id: "td-1", fullName: "Ana Guincheira", userId: "u-1", supplierId: "sup-1", yardId: "yard-1", usualVehicleId: "veh-1", isActive: true, createdAt: "2026-12-24T00:00:00.000Z" };
const SCOPES = {
  organizationWide: true,
  branches: [{ id: SECTOR, label: "Setor Norte", kind: "SETOR" }, { id: UOP, label: "Posto da Serra", kind: "UOP" }],
  yards: [{ id: YARD, label: "Pátio Central", kind: "PATIO" }, { id: YARD_2, label: "Pátio Sul", kind: "PATIO" }],
  authorities: [],
};

type Options = { permissions: readonly string[]; path?: string; detail?: Record<string, unknown>; scopesStatus?: number; patch?: () => Response };

async function mount(Page: () => React.ReactElement, { permissions, path = "/", detail = {}, scopesStatus = 200, patch }: Options) {
  const calls: { method: string; url: URL; body?: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const url = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`);
    const method = init?.method ?? "GET";
    calls.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) });
    if (url.pathname === "/me") return json({ data: { accessScope: { organizationWide: true } } });
    if (url.pathname === "/reports/scopes") return scopesStatus === 200 ? json({ data: SCOPES }) : json({ error: { code: "X" } }, scopesStatus);
    if (url.pathname === "/reports/process-movements") return json({ data: { items: [{ id: "p-1", plate: "ABC1D23", status: "Em pátio", enteredAt: "2026-12-01" }], pagination: { limit: 50, offset: 0, total: 1 }, groups: { entered: 1, exited: 0, still_in_yard: 1, auction_exit: 0 }, byVehicleType: [], totalVehicles: 1 } });
    if (url.pathname === "/impound-processes/branch-options") {
      const uops = url.searchParams.get("yard_id") === YARD ? [{ id: UOP, name: "Posto da Serra" }] : url.searchParams.get("yard_id") === YARD_2 ? [{ id: UOP_2, name: "Posto do Vale" }] : [];
      return json({ data: { sectors: [{ id: SECTOR, name: "Setor Norte" }], uops } });
    }
    if (url.pathname === "/yards") return list([{ id: YARD, name: "Pátio Central", isActive: true }, { id: YARD_2, name: "Pátio Sul", isActive: true }, { id: "yard-1", name: "Pátio Um", isActive: true }]);
    if (url.pathname === "/suppliers") return list([{ id: "sup-1", name: "Prestador Um", isActive: true }, { id: "sup-2", name: "Prestador Dois", isActive: true }]);
    if (url.pathname === "/provider-vehicles") return list([{ id: "veh-1", plate: "AAA1A11", kind: "RAMPA", supplierId: "sup-1", isActive: true }, { id: "veh-2", plate: "BBB2B22", kind: "MUNK", supplierId: "sup-2", isActive: true }, { id: "veh-3", plate: "CCC3C33", kind: "RAMPA", supplierId: "sup-1", isActive: true }]);
    if (url.pathname === "/tow-drivers/td-1") return method === "PATCH" && patch ? patch() : json({ data: { ...driver, ...detail } });
    if (url.pathname === "/tow-drivers") return method === "POST" ? json({ data: driver }, 201) : list([{ ...driver, usualVehicleId: undefined, yardId: undefined }]);
    if (url.pathname === "/impound-processes") return list([]);
    return json({ error: { code: "NOT_FOUND" } }, 404);
  }) as typeof fetch;

  dom.storage.clear();
  const session = mockSessionForEmail("gestor.web@techsolutions.example");
  setStoredAuthSession({ ...session, tenant: { ...session.tenant!, id: "org-1" }, user: { ...session.user, permissions: [...permissions], backendRoles: ["operator"] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["patios"], scope: "tenant" }));
  let search = "";
  const Probe = () => { search = useLocation().search; return null; };
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [path] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Probe), h(Page)))))); });
  await settle();

  const all = (name: string) => elements(container, (el) => el.localName === name);
  const fire = async (el: MiniDomNode | undefined, handler: string, event: Record<string, unknown> = {}) => {
    assert.ok(el, `elemento de ${handler} não encontrado`);
    const fn = propsOf(el as MiniDomElement)[handler] as ((ev: unknown) => void) | undefined;
    assert.equal(typeof fn, "function", `${handler} ausente`);
    await act(async () => { fn!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el, ...event }); });
    await settle();
  };
  const click = (label: string) => fire(all("button").find((el) => text(el).trim() === label), "onClick");
  /** O campo pelo rótulo visível: `label` com `for`, ou o `label` que envolve o campo. */
  const select = (label: string) => {
    const tag = all("label").find((el) => text(el).startsWith(label) && elements(el, (child) => child.localName === "select").length > 0) ?? all("label").find((el) => text(el).trim() === label);
    if (!tag) return undefined;
    return elements(tag, (child) => child.localName === "select")[0] ?? elements(container, (el) => el.localName === "select" && el.getAttribute("id") === tag.getAttribute("for"))[0];
  };
  const options = (label: string) => elements(select(label)!, (el) => el.localName === "option").map((el) => text(el));
  const choose = (label: string, value: string) => fire(select(label), "onChange", { target: { value } });
  const last = (path: string) => calls.filter((call) => call.url.pathname === path).at(-1)!.url.searchParams;
  return {
    calls, all, click, fire, select, options, choose, last,
    search: () => new URLSearchParams(search),
    content: () => text(container),
    openRow: (name: string) => fire(all("tr").find((el) => el.hasAttribute("aria-expanded") && text(el).includes(name)), "onClick"),
    submit: () => fire(all("form")[0], "onSubmit"),
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); },
  };
}

test("M09-06 Entradas e saídas: Setor, Pátio, UOP e Situação vão ao servidor e saem com um clique", async () => {
  const page = await mount(ProcessMovementsPage, { permissions: ["reports:read", "reports:export"] });
  try {
    await page.click("Filtrar");
    assert.deepEqual(page.options("Setor"), ["Todos os setores", "Setor Norte"], "a UOP não entra na lista de setores");
    assert.deepEqual(page.options("UOP"), ["Todas as UOPs", "Posto da Serra"]);
    await page.choose("Setor", SECTOR);
    assert.equal(page.last("/reports/process-movements").get("branch_id"), SECTOR);
    await page.choose("UOP", UOP);
    await page.choose("Situação", "IN_YARD");
    // O servidor recusa setor e pátio juntos (scope_filter_conflict): escolher o pátio tira o setor e a UOP.
    await page.choose("Pátio", YARD);
    const query = page.last("/reports/process-movements");
    assert.equal(query.get("yard_id"), YARD);
    assert.equal(query.get("branch_id"), null);
    assert.equal(query.get("uop_id"), null);
    assert.equal(query.get("status"), "IN_YARD");
    assert.match(page.content(), /Pátio: Pátio Central/);
    assert.match(page.content(), /Situação: Em pátio/);
    await page.click("Limpar filtros");
    const cleared = page.last("/reports/process-movements");
    for (const key of ["yard_id", "branch_id", "uop_id", "status"]) assert.equal(cleared.get(key), null, key);
  } finally { await page.unmount(); }
});

test("M09-06 Entradas e saídas: sem a lista de setores e pátios a tela segue e diz o que falta", async () => {
  const page = await mount(ProcessMovementsPage, { permissions: ["reports:read"], scopesStatus: 503 });
  try {
    await page.click("Filtrar");
    assert.match(page.content(), /ABC1D23/);
    assert.match(page.content(), /Setores, pátios e UOPs não carregaram/);
    assert.equal(page.select("Pátio"), undefined);
    assert.ok(page.select("Situação"));
  } finally { await page.unmount(); }
});

test("M09-06 Processos: a UOP segue o pátio, vai ao servidor, fica no endereço e cai quando o pátio muda", async () => {
  const page = await mount(ProcessosPage, { permissions: ["impound:read", "yard:read"] });
  try {
    assert.ok("disabled" in propsOf(page.select("UOP") as MiniDomElement) && propsOf(page.select("UOP") as MiniDomElement).disabled, "sem pátio não há UOP para escolher");
    await page.choose("Pátio", YARD);
    assert.deepEqual(page.options("UOP"), ["Todas as UOPs", "Posto da Serra"]);
    await page.choose("UOP", UOP);
    assert.equal(page.search().get("uop"), UOP);
    const listCall = () => page.calls.filter((call) => call.url.pathname === "/impound-processes" && call.url.searchParams.get("limit") !== "1").at(-1)!.url.searchParams;
    assert.equal(listCall().get("uop_id"), UOP);
    await page.choose("Pátio", YARD_2);
    assert.equal(listCall().get("yard_id"), YARD_2);
    assert.equal(listCall().get("uop_id"), null);
    assert.equal(page.search().get("uop"), null);
    assert.deepEqual(page.options("UOP"), ["Todas as UOPs", "Posto do Vale"]);
  } finally { await page.unmount(); }
});

test("M09-06 Processos: a UOP do endereço volta ligada", async () => {
  const page = await mount(ProcessosPage, { permissions: ["impound:read", "yard:read"], path: `/?patio=${YARD}&uop=${UOP}` });
  try {
    assert.equal(propsOf(page.select("UOP") as MiniDomElement).value, UOP);
    assert.ok(page.calls.some((call) => call.url.pathname === "/impound-processes" && call.url.searchParams.get("uop_id") === UOP));
  } finally { await page.unmount(); }
});

test("M09-06 Processos: Imprimir ou exportar leva os filtros da lista para Entradas e saídas, só com a permissão", async () => {
  const path = `/?patio=${YARD}&setor=${SECTOR}&uop=${UOP}&situacao=ACTIVE_CUSTODY&periodo_de=2026-12-01&periodo_ate=2026-12-10`;
  const denied = await mount(ProcessosPage, { permissions: ["impound:read", "yard:read"], path });
  try { assert.doesNotMatch(denied.content(), /Imprimir ou exportar/); } finally { await denied.unmount(); }
  const page = await mount(ProcessosPage, { permissions: ["impound:read", "yard:read", "reports:read", "screen:reports.processMovements"], path });
  let target = "";
  try {
    target = page.all("a").find((el) => text(el).trim() === "Imprimir ou exportar")?.getAttribute("href") ?? "";
    assert.match(target, /^\/relatorios\/entradas-saidas\?/);
  } finally { await page.unmount(); }
  const report = await mount(ProcessMovementsPage, { permissions: ["reports:read"], path: target });
  try {
    const query = report.last("/reports/process-movements");
    assert.deepEqual(["yard_id", "branch_id", "uop_id", "status", "from", "to"].map((key) => query.get(key)), [YARD, null, UOP, "ACTIVE_CUSTODY", "2026-12-01", "2026-12-10"]);
  } finally { await report.unmount(); }
});

test("M09-06 Guincheiros: mudar só o nome não reenvia o equipamento", async () => {
  const page = await mount(GuincheirosPage, { permissions: TOW });
  try {
    await page.openRow("Ana Guincheira");
    await page.click("Editar");
    await page.fire(page.all("input").find((el) => el.getAttribute("id") === "guincheiro-full-name"), "onChange", { target: { value: "Ana Nova" } });
    await page.submit();
    assert.deepEqual(page.calls.find((call) => call.method === "PATCH")?.body, { fullName: "Ana Nova" });
  } finally { await page.unmount(); }
});

const TOW = ["tow_drivers:read", "tow_drivers:create", "tow_drivers:update", "suppliers:read", "yard:read", "provider_vehicles:read"];

test("M09-06 Guincheiros: o detalhe mostra o equipamento usual e a conta de acesso", async () => {
  const page = await mount(GuincheirosPage, { permissions: TOW });
  try {
    await page.openRow("Ana Guincheira");
    assert.match(page.content(), /Equipamento usualAAA1A11 · /);
    assert.match(page.content(), /Conta de acessoLigada a um usuário/);
    assert.doesNotMatch(page.content(), /veh-1|u-1/);
  } finally { await page.unmount(); }
});

test("M09-06 Guincheiros: editar troca só o equipamento, com os do fornecedor escolhido", async () => {
  const page = await mount(GuincheirosPage, { permissions: TOW });
  try {
    await page.openRow("Ana Guincheira");
    await page.click("Editar");
    const offered = page.options("Equipamento usual").join("|");
    assert.match(offered, /AAA1A11/);
    assert.match(offered, /CCC3C33/);
    assert.doesNotMatch(offered, /BBB2B22/, "equipamento de outro fornecedor");
    await page.choose("Equipamento usual", "veh-3");
    await page.submit();
    assert.deepEqual(page.calls.find((call) => call.method === "PATCH")?.body, { usualVehicleId: "veh-3" });
  } finally { await page.unmount(); }
});

test("M09-06 Guincheiros: trocar o fornecedor solta o equipamento e a tela avisa o que continua gravado", async () => {
  const page = await mount(GuincheirosPage, { permissions: TOW });
  try {
    await page.openRow("Ana Guincheira");
    await page.click("Editar");
    await page.choose("Fornecedor *", "sup-2");
    assert.equal(propsOf(page.select("Equipamento usual") as MiniDomElement).value, "");
    assert.equal(page.options("Equipamento usual")[0], "Escolha o equipamento");
    assert.match(page.content(), /O equipamento gravado é de outro fornecedor/);
    await page.choose("Equipamento usual", "veh-2");
    assert.doesNotMatch(page.content(), /O equipamento gravado é de outro fornecedor/);
    await page.submit();
    assert.deepEqual(page.calls.find((call) => call.method === "PATCH")?.body, { supplierId: "sup-2", usualVehicleId: "veh-2" });
  } finally { await page.unmount(); }
});

test("M09-06 Guincheiros: sem provider_vehicles:read a consulta não sai e a edição segue", async () => {
  const page = await mount(GuincheirosPage, { permissions: TOW.filter((key) => key !== "provider_vehicles:read") });
  try {
    await page.openRow("Ana Guincheira");
    assert.match(page.content(), /Equipamento usualSeu perfil não consulta equipamentos/);
    await page.click("Editar");
    assert.equal(page.select("Equipamento usual"), undefined);
    await page.choose("Fornecedor *", "sup-2");
    await page.submit();
    assert.deepEqual(page.calls.find((call) => call.method === "PATCH")?.body, { supplierId: "sup-2" });
    assert.equal(page.calls.some((call) => call.url.pathname === "/provider-vehicles"), false);
  } finally { await page.unmount(); }
});

test("M09-06 Guincheiros: a recusa do servidor sobre o equipamento vira texto claro e mantém a janela", async () => {
  const page = await mount(GuincheirosPage, { permissions: TOW, patch: () => json({ error: { code: "X", reason: "vehicle_not_found", message: "Provider vehicle was not found." } }, 404) });
  try {
    await page.openRow("Ana Guincheira");
    await page.click("Editar");
    await page.choose("Equipamento usual", "veh-3");
    await page.submit();
    assert.match(page.content(), /O equipamento escolhido não foi encontrado/);
    assert.equal(propsOf(page.select("Equipamento usual") as MiniDomElement).value, "veh-3");
  } finally { await page.unmount(); }
});
