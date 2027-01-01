import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test from "node:test";
import { ROLE_PERMISSIONS } from "../../src/modules/core-saas/permissions/catalog";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M09-06 (fechamento) — três lacunas de paridade: Setor, Pátio, UOP e Situação no Filtrar de "Entradas e saídas"
// (tela-principal-009), a UOP na lista de Processos, e o equipamento usual com a conta ligada em Guincheiros
// (cadastros-1-016). Páginas reais com os provedores reais; a rede é o único dublê.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useLocation } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const { ProcessMovementsPage } = await import("../src/modules/process-reports/pages/ProcessMovementsPage");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { GuincheirosPage } = await import("../src/modules/fleet/guincheiros/pages/GuincheirosPage");
const { ReboquesPage } = await import("../src/modules/fleet/reboques/pages/ReboquesPage");
const { RemovalsPage } = await import("../src/modules/process-reports/pages/RemovalsPage");
const { NovoProcessoModal } = await import("../src/modules/patios/processes/components/NovoProcessoModal");
const { EMPTY_PROCESS_DRAFT, processDraftKey, writeProcessDraft } = await import("../src/modules/patios/processes/processes.draft");
const { EditarProcessoModal } = await import("../src/modules/patios/processes/components/EditarProcessoModal");
const { buildProcessCreateBody } = await import("../src/modules/patios/processes/processes.service");
const { adaptItem, kmText } = await import("../src/modules/patios/requests/requests.adapter");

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

type Options = {
  permissions: readonly string[];
  extra?: (path: string, method: string, url: URL) => Response | Promise<Response> | undefined;
  path?: string;
  detail?: Record<string, unknown>;
  scopesStatus?: number;
  patch?: () => Response;
  appearance?: "A" | "B" | "C";
  processes?: unknown[];
  holdSave?: Promise<void>;
  saveResponse?: () => Response | Promise<Response>;
};

async function mount(Page: () => React.ReactElement, { permissions, path = "/", detail = {}, scopesStatus = 200, patch, appearance, processes = [], holdSave, saveResponse, extra }: Options) {
  const calls: { method: string; url: URL; body?: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const url = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`);
    const method = init?.method ?? "GET";
    calls.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) });
    const own = await extra?.(url.pathname, method, url);
    if (own) return own;
    if (url.pathname === "/me") return json({ data: { accessScope: { organizationWide: true } } });
    if (url.pathname === "/reports/scopes") return scopesStatus === 200 ? json({ data: SCOPES }) : json({ error: { code: "X" } }, scopesStatus);
    if (url.pathname === "/reports/process-movements") return json({ data: { items: [{ id: "p-1", plate: "ABC1D23", status: "Em pátio", enteredAt: "2026-12-01" }], pagination: { limit: 50, offset: 0, total: 1 }, groups: { entered: 1, exited: 0, still_in_yard: 1, auction_exit: 0 }, byVehicleType: [], totalVehicles: 1 } });
    if (url.pathname === "/impound-processes/branch-options") {
      const uops = url.searchParams.get("yard_id") === YARD ? [{ id: UOP, name: "Posto da Serra" }] : url.searchParams.get("yard_id") === YARD_2 ? [{ id: UOP_2, name: "Posto do Vale" }] : [];
      return json({ data: { sectors: [{ id: SECTOR, name: "Setor Norte" }], uops, defaultBranchId: SECTOR, defaultUopId: uops[0]?.id ?? null } });
    }
    if (url.pathname === "/impound-processes/entry-options") {
      return json({
        data: {
          yards: [{ id: YARD, name: "Pátio Central" }, { id: YARD_2, name: "Pátio Sul" }],
          profiles: [{ id: "prof-1", name: "Convênio Padrão", scope: "PUBLIC_AGREEMENT" }],
          vehicleTypes: [{ id: "vt-1", name: "Automóvel" }],
        },
      });
    }
    if (url.pathname === "/charges/entry-preview") return json({ data: { items: [], warnings: [], daily: null, currency: "BRL" } });
    if (url.pathname === "/vehicle-types") return list([{ id: "vt-1", name: "Automóvel", isActive: true }]);
    if (url.pathname === "/yards") return list([{ id: YARD, name: "Pátio Central", isActive: true }, { id: YARD_2, name: "Pátio Sul", isActive: true }, { id: "yard-1", name: "Pátio Um", isActive: true }]);
    if (url.pathname === "/suppliers") return list([{ id: "sup-1", name: "Prestador Um", isActive: true }, { id: "sup-2", name: "Prestador Dois", isActive: true }]);
    if (url.pathname === "/provider-vehicles/veh-1") return json({ data: { id: "veh-1", plate: "AAA1A11", kind: "RAMPA", supplierId: "sup-1", isActive: true } });
    if (url.pathname === "/provider-vehicles") return list([{ id: "veh-1", plate: "AAA1A11", kind: "RAMPA", supplierId: "sup-1", isActive: true }, { id: "veh-2", plate: "BBB2B22", kind: "MUNK", supplierId: "sup-2", isActive: true }, { id: "veh-3", plate: "CCC3C33", kind: "RAMPA", supplierId: "sup-1", isActive: true }]);
    if (url.pathname === "/tow-drivers/td-1") return method === "PATCH" && patch ? patch() : json({ data: { ...driver, ...detail } });
    if (url.pathname === "/tow-drivers") return method === "POST" ? json({ data: driver }, 201) : list([{ ...driver, usualVehicleId: undefined, yardId: undefined }]);
    if (url.pathname === "/impound-processes/proc-edit") {
      if (method === "PATCH") {
        if (holdSave) await holdSave;
        return saveResponse ? saveResponse() : json({ data: { id: "proc-edit", ...detail } });
      }
      return json({
        data: {
          id: "proc-edit", vehiclePlate: "OLD1A11", vehicleChassis: "9BW00000000000001", vehicleRenavam: null,
          vehicleBrand: "Fiat", vehicleModel: "Uno", vehicleColor: "Prata", vehicleYear: 2021, vehicleTypeId: "vt-1",
          removalDocumentNumber: "RD-OLD", driverName: "Carlos Antigo", ownerName: "Dono Antigo",
          ownerAddress: {}, yardId: YARD, profileId: "prof-1", branchId: SECTOR, branchName: "Setor Norte",
          uopId: UOP, uopName: "Posto da Serra", status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa",
          enteredAt: "2026-12-01T12:00:00.000Z", frozenAt: null, originAuthority: "Órgão Alfa",
          originAgentName: null, authorityCaseNumber: null, incidentReportNumber: null, legalBasis: null,
          serviceOrderId: null, custodySeqHead: 1, custodyHashHead: null, financialInstitutionId: null,
          financialInstitutionName: null, createdAt: "2026-12-01T12:00:00.000Z", updatedAt: "2026-12-01T12:00:00.000Z",
          legalRestrictions: [], operationalProfile: null,
        },
      });
    }
    if (url.pathname === "/impound-processes") {
      if (method === "POST") {
        if (holdSave) await holdSave;
        return saveResponse ? saveResponse() : json({ data: { process: { id: "proc-created" }, warnings: [] } }, 201);
      }
      return list(processes);
    }
    return json({ error: { code: "NOT_FOUND" } }, 404);
  }) as typeof fetch;

  dom.storage.clear();
  const session = mockSessionForEmail("gestor.web@techsolutions.example");
  setStoredAuthSession({ ...session, tenant: { ...session.tenant!, id: "org-1" }, user: { ...session.user, permissions: [...permissions], backendRoles: ["operator"] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["patios"], scope: "tenant" }));
  if (appearance) {
    dom.storage.set(`techsol.aparencia.org-1.${session.user.id}`, JSON.stringify({ processos: appearance }));
  }
  let location: ReturnType<typeof useLocation>;
  const Probe = () => { location = useLocation(); return null; };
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
  const input = (label: string) => {
    const tag = all("label").find((el) => text(el).startsWith(label) && elements(el, (c) => c.localName === "input").length > 0) ?? all("label").find((el) => text(el).trim() === label);
    if (!tag) return undefined;
    return elements(tag, (c) => c.localName === "input")[0] ?? elements(container, (el) => el.localName === "input" && el.getAttribute("id") === tag.getAttribute("for"))[0];
  };
  const type = (label: string, value: string) => fire(input(label), "onChange", { target: { value } });
  return {
    container, calls, all, click, fire, select, options, choose, last, input, type,
    search: () => new URLSearchParams(location.search),
    location: () => location,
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
    // O painel fica montado e fechado (o botão aponta para ele por aria-controls); fechado é `hidden`.
    const panel = () => elements(page.container, (el) => el.getAttribute("id") === "processos-filtros")[0]!;
    assert.equal(elements(panel(), (el) => el === page.select("UOP")).length, 1, "a UOP mora no painel de filtros");
    assert.equal(propsOf(panel()).hidden, true, "os filtros avançados começam fechados");
    await page.click("Filtrar");
    assert.equal(propsOf(panel()).hidden, false, "Filtrar abre o painel");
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
    await page.click("Filtrar");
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

test("M09-06 Guincheiros: trocar o fornecedor solta o equipamento, e a tela avisa antes de salvar", async () => {
  const page = await mount(GuincheirosPage, { permissions: TOW });
  try {
    await page.openRow("Ana Guincheira");
    await page.click("Editar");
    await page.choose("Fornecedor *", "sup-2");
    assert.equal(propsOf(page.select("Equipamento usual") as MiniDomElement).value, "");
    assert.equal(page.options("Equipamento usual")[0], "Sem equipamento usual");
    assert.match(page.content(), /O equipamento gravado \(AAA1A11\) é de outro fornecedor e sai deste guincheiro ao salvar/);
    await page.choose("Equipamento usual", "veh-2");
    assert.doesNotMatch(page.content(), /é de outro fornecedor/);
    await page.submit();
    assert.deepEqual(page.calls.find((call) => call.method === "PATCH")?.body, { supplierId: "sup-2", usualVehicleId: "veh-2" });
  } finally { await page.unmount(); }
});

test("M09-06 Guincheiros: escolher Sem equipamento usual retira o gravado", async () => {
  const page = await mount(GuincheirosPage, { permissions: TOW });
  try {
    await page.openRow("Ana Guincheira");
    await page.click("Editar");
    await page.choose("Equipamento usual", "");
    await page.submit();
    assert.deepEqual(page.calls.find((call) => call.method === "PATCH")?.body, { usualVehicleId: null });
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

test("06a: Processos tem um desenho só (B), com qualquer preferência antiga gravada, e mantém indicadores, detalhe da linha e filtros em Imprimir ou exportar", async () => {
  const proc = {
    id: "proc-1",
    vehiclePlate: "ABC1D23",
    vehicleChassis: "9BWZZZ377VT004251",
    vehicleBrand: "Fiat",
    vehicleModel: "Uno",
    vehicleColor: "Prata",
    vehicleTypeId: "vt-1",
    removalDocumentNumber: "RD-100",
    status: "ACTIVE_CUSTODY",
    statusLabel: "Custódia ativa",
    yardId: YARD,
    branchName: "Setor Norte",
    uopName: "Posto da Serra",
    enteredAt: "2026-12-01T12:00:00.000Z",
    originAuthority: "Órgão Alfa",
    sealNumber: "LAC-1",
    restrictionAlerts: [],
    vehicleUnidentified: false,
    financialInstitutionName: null,
    custodySeqHead: 1,
  };
  const path = `/?patio=${YARD}&uop=${UOP}&situacao=ACTIVE_CUSTODY&periodo_de=2026-12-01&periodo_ate=2026-12-10`;
  for (const appearance of ["A", "B", "C"] as const) {
    const page = await mount(ProcessosPage, {
      permissions: ["impound:read", "yard:read", "reports:read", "screen:reports.processMovements"],
      path,
      appearance,
      processes: [proc],
    });
    try {
      assert.deepEqual(elements(page.container, (el) => el.getAttribute("data-aparencia") !== null).map((el) => el.getAttribute("data-aparencia")), ["B"], `${appearance}: só o desenho único`);
      const root = elements(page.container, (el) => el.getAttribute("data-aparencia") === "B")[0];
      assert.ok(root, `Processos montada com a preferência ${appearance}`);
      assert.match(text(root!), /1 registro\(s\)/, `${appearance}: total da lista visível`);
      const kpis = elements(root!, (el) => (el.getAttribute("class") ?? "").includes("pat-kpi"));
      assert.ok(kpis.length >= 5, `${appearance}: indicadores renderizados`);
      assert.ok(kpis.some((k) => /\b1\b/.test(text(k))), `${appearance}: indicador reflete contagem do servidor`);

      await page.openRow("ABC1D23");
      const detail = elements(page.container, (el) => el.getAttribute("data-detalhe-de") === "proc-1")[0];
      assert.ok(detail, `${appearance}: detalhe da linha expande`);
      const detailText = text(detail!);
      assert.match(detailText, /9BWZZZ377VT004251/);
      assert.match(detailText, /Setor Norte · Posto da Serra/);
      assert.match(detailText, /RD-100/);

      const printHref = page.all("a").find((el) => text(el).trim() === "Imprimir ou exportar")?.getAttribute("href") ?? "";
      assert.match(printHref, /^\/relatorios\/entradas-saidas\?/);
      const sp = new URLSearchParams(printHref.split("?")[1] ?? "");
      assert.equal(sp.get("patio"), YARD);
      assert.equal(sp.get("uop"), UOP);
      assert.equal(sp.get("situacao"), "ACTIVE_CUSTODY");
      assert.equal(sp.get("periodo_de"), "2026-12-01");
      assert.equal(sp.get("periodo_ate"), "2026-12-10");
    } finally {
      await page.unmount();
    }
  }
});

test("06b: EditarProcessoModal e NovoProcessoModal em paisagem, cascata pátio->UOP e recusa preservando campos", async () => {
  // 1) EditarProcessoModal: paisagem, salvamento em voo bloqueia botão (envio único) e recusa 409 mantém janela + valores digitados
  let releaseEdit!: () => void;
  const holdEdit = new Promise<void>((r) => { releaseEdit = r; });
  let closed = false;
  const EditHost = () => h(EditarProcessoModal, {
    process: {
      id: "proc-edit", vehiclePlate: "OLD1A11", vehicleChassis: "9BW00000000000001", vehicleRenavam: null,
      vehicleBrand: "Fiat", vehicleModel: "Uno", vehicleColor: "Prata", vehicleYear: 2021, vehicleTypeId: "vt-1",
      removalDocumentNumber: "RD-OLD", sealNumber: null, restrictionAlerts: [], vehicleUnidentified: false,
      unidentifiedReason: null, yardId: YARD, profileId: "prof-1", branchId: SECTOR, branchName: "Setor Norte",
      uopId: UOP, uopName: "Posto da Serra", status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa",
      enteredAt: "2026-12-01T12:00:00.000Z", frozenAt: null, originAuthority: "Órgão Alfa",
      originAgentName: null, authorityCaseNumber: null, incidentReportNumber: null, legalBasis: null,
      serviceOrderId: null, custodySeqHead: 1, custodyHashHead: null, financialInstitutionId: null,
      financialInstitutionName: null, createdAt: "2026-12-01T12:00:00.000Z", updatedAt: "2026-12-01T12:00:00.000Z",
    },
    context: { token: "tok", tenantId: "org-1", role: "Gestor", permissions: ["impound:update"] },
    onClose: () => { closed = true; },
    onSaved: () => { closed = true; },
  });
  const editPage = await mount(EditHost, {
    permissions: ["impound:read", "impound:update"],
    holdSave: holdEdit,
    saveResponse: () => json({ error: { code: "CONFLICT", reason: "must_be_confirmed", message: "confirme" } }, 409),
  });
  try {
    const dlg = elements(editPage.container, (el) => el.getAttribute("role") === "dialog")[0]!;
    assert.match(dlg.getAttribute("class") ?? "", /ui-modal--lg/, "EditarProcessoModal em paisagem (size=lg)");
    assert.ok(elements(dlg, (el) => (el.getAttribute("class") ?? "").includes("work-order-form-grid")).length >= 1);

    await editPage.type("Placa", "NEW9Z99");
    await editPage.type("Motorista", "Maria Mantida");
    await act(async () => {
      void (propsOf(editPage.all("form")[0]!).onSubmit as (ev: unknown) => void)({ preventDefault() {} });
    });
    await settle();
    const saveBtn = editPage.all("button").find((el) => /Salvando/.test(text(el)))!;
    assert.ok(saveBtn, "botão mostra Salvando enquanto aguarda servidor");
    assert.equal(propsOf(saveBtn).disabled, true, "botão fica desabilitado durante o envio (envio único)");

    releaseEdit();
    await settle();
    assert.equal(closed, false, "recusa não fecha EditarProcessoModal");
    assert.equal(editPage.calls.filter((c) => c.method === "PATCH").length, 1, "exatamente 1 PATCH");
    assert.match(editPage.content(), /precisa estar confirmado antes da correção/);
    assert.equal(propsOf(editPage.input("Placa")!).value, "NEW9Z99", "placa editada preservada");
    assert.equal(propsOf(editPage.input("Motorista")!).value, "Maria Mantida", "motorista editado preservado");
  } finally {
    releaseEdit();
    await editPage.unmount();
  }

  // 2) NovoProcessoModal: paisagem (size=lg), cascata Pátio -> UOP e recusa preservando janela e rascunho
  const CreateHost = () => h(NovoProcessoModal, {
    context: { token: "tok", tenantId: "org-1", role: "Gestor", permissions: ["impound:create"] },
    userId: "u-novo",
    onClose: () => undefined,
    onCreated: () => undefined,
  });
  const createPage = await mount(CreateHost, {
    permissions: ["impound:create"],
    saveResponse: () => json({ error: { code: "X", reason: "invalid_state", message: "erro" } }, 422),
  });
  try {
    const dlg = elements(createPage.container, (el) => el.getAttribute("role") === "dialog")[0]!;
    assert.match(dlg.getAttribute("class") ?? "", /ui-modal--lg/, "NovoProcessoModal em paisagem");
    await createPage.type("Placa *", "ABC1D23");
    await createPage.choose("Tipo de veículo *", "vt-1");
    await createPage.type("Fabricante *", "Fiat");
    await createPage.type("Modelo *", "Strada");
    await createPage.type("Cor *", "Branca");
    await createPage.type("Nome do proprietário *", "Pessoa Proprietária");
    await createPage.submit();

    // Passo 2: cascata Pátio -> UOP (trocar de pátio limpa UOP do anterior)
    await createPage.choose("Perfil normativo *", "prof-1");
    await createPage.type("Autoridade solicitante *", "Órgão Estadual");
    await createPage.type("Documento de remoção *", "RD-999");
    await createPage.choose("Pátio *", YARD);
    assert.deepEqual(createPage.options("UOP"), ["Sem UOP", "Posto da Serra"]);
    await createPage.choose("UOP", UOP);
    assert.equal(propsOf(createPage.select("UOP")!).value, UOP);
    await createPage.choose("Pátio *", YARD_2);
    assert.deepEqual(createPage.options("UOP"), ["Sem UOP", "Posto do Vale"]);
    assert.equal(propsOf(createPage.select("UOP")!).value, UOP_2);

    // Passo 3 + envio único com recusa preservando janela aberta e valores
    await createPage.submit();
    await createPage.submit();
    assert.equal(createPage.calls.filter((c) => c.method === "POST" && c.url.pathname === "/impound-processes").length, 1);
    assert.ok(elements(createPage.container, (el) => el.getAttribute("role") === "dialog")[0], "modal continua aberto após recusa");
  } finally {
    await createPage.unmount();
  }
});

// Fechamento do servidor: quem fez a remoção (prestador, guincheiro e credencial) nas telas de processo e no relatório.
const [SUP, SUP_2, DRV, DRV_2, CRED] = [uuid(11), uuid(12), uuid(13), uuid(14), uuid(15)];
const parties = (path: string, method: string): Response | undefined => {
  if (method !== "GET") return undefined;
  if (path === "/suppliers") return list([{ id: SUP, name: "Prestador Um", isActive: true }, { id: SUP_2, name: "Prestador Dois", isActive: false }]);
  if (path === "/tow-drivers") return list([{ ...driver, id: DRV, fullName: "Ana", supplierId: SUP }, { ...driver, id: DRV_2, fullName: "Bento", supplierId: SUP_2 }]);
  if (path === "/authority-credentials") return json({ data: [{ id: CRED, authorityName: "Órgão de Teste", username: "orgao", status: "ACTIVE", accessStatus: "PASSWORD_SET" }] });
  return undefined;
};
const PARTY = ["suppliers:read", "tow_drivers:read"];

test("T-G1P-UI Gerar Excel usa o último pedido da lista e o perfil de 14 colunas", async () => {
  const page = await mount(ProcessosPage, {
    permissions: ["impound:read", "yard:read", "reports:read", "reports:export", "screen:reports.processMovements", ...PARTY],
    path: `/?patio=${YARD}&setor=${SECTOR}&uop=${UOP}&prestador=${SUP}&guincheiro=${DRV}`,
    extra: (path, method) => path === "/reports/process-movements/export"
      ? new Response("arquivo sintético", { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } })
      : parties(path, method),
  });
  try {
    const selection = page.calls.filter(({ url }) => url.pathname === "/impound-processes" && url.searchParams.get("limit") !== "1").at(-1)!.url;
    await page.click("Gerar Excel");
    const download = page.calls.find(({ url }) => url.pathname === "/reports/process-movements/export");
    assert.ok(download, "o arquivo vem do servidor");
    const expected = new URLSearchParams(selection.search);
    expected.delete("limit"); expected.delete("offset");
    expected.set("profile", "process_sheet"); expected.set("format", "xlsx");
    assert.deepEqual([...download.url.searchParams].sort(), [...expected].sort(), "mesma seleção, sem o período padrão do relatório");
  } finally { await page.unmount(); }
});

test("T-G1P-UI sem leitura da lista a entrada Gerar Excel fica oculta", async () => {
  const page = await mount(ProcessosPage, { permissions: ["reports:read", "reports:export", "screen:reports.processMovements"] });
  try {
    assert.equal(page.all("button").some((button) => text(button).trim() === "Gerar Excel"), false);
    assert.equal(page.calls.some(({ url }) => url.pathname.endsWith("/export")), false);
  } finally { await page.unmount(); }
});

test("T-PERM-UI todos os papéis veem Gerar Excel somente com a concessão completa", async () => {
  const allowed = ["super_admin", "tenant_admin", "manager", "platform_admin", "legacy_consultation",
    "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor",
    "legacy_unit_manager", "legacy_unit_authority_manager"].sort();
  const actual: string[] = [];
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    const page = await mount(ProcessosPage, { permissions });
    try {
      const visible = page.all("button").some((button) => text(button).trim() === "Gerar Excel");
      assert.equal(visible, allowed.includes(role), role);
      if (visible) actual.push(role);
    } finally { await page.unmount(); }
  }
  assert.deepEqual(actual.sort(), allowed);
});

test("T-PERM-UI-chave cada chave obrigatória controla a presença do botão", async () => {
  for (const permissions of [
    ["impound:read", "screen:reports.processMovements", "reports:read", "reports:export"],
    ["impound:read", "screen:reports.processMovements", "reports:yard_in_out"],
  ]) {
    for (const revoked of permissions) {
      const page = await mount(ProcessosPage, { permissions: permissions.filter((key) => key !== revoked) });
      try { assert.equal(page.all("button").some((button) => text(button).trim() === "Gerar Excel"), false, revoked); }
      finally { await page.unmount(); }
    }
  }
});

test("M09-06 Processos: prestador e guincheiro filtram, ficam no endereço e seguem para Entradas e saídas", async () => {
  const page = await mount(ProcessosPage, { permissions: ["impound:read", "yard:read", "reports:read", "screen:reports.processMovements", ...PARTY], extra: parties });
  const query = () => page.calls.filter((call) => call.url.pathname === "/impound-processes" && call.url.searchParams.get("limit") !== "1").at(-1)!.url.searchParams;
  let target = "";
  try {
    await page.click("Filtrar");
    assert.deepEqual(page.options("Prestador"), ["Todos os prestadores", "Prestador Dois (inativo)", "Prestador Um"]);
    await page.choose("Prestador", SUP);
    assert.deepEqual(page.options("Guincheiro"), ["Todos os guincheiros", "Ana"], "só os do prestador");
    await page.choose("Guincheiro", DRV);
    assert.deepEqual([query().get("supplier_id"), query().get("tow_driver_id")], [SUP, DRV]);
    assert.deepEqual([page.search().get("prestador"), page.search().get("guincheiro")], [SUP, DRV]);
    target = page.all("a").find((el) => text(el).trim() === "Imprimir ou exportar")?.getAttribute("href") ?? "";
    await page.choose("Prestador", SUP_2);
    assert.deepEqual([query().get("supplier_id"), query().get("tow_driver_id")], [SUP_2, null], "o guincheiro do outro prestador sai");
  } finally { await page.unmount(); }
  const report = await mount(ProcessMovementsPage, { permissions: ["reports:read", ...PARTY], path: target, extra: parties });
  try {
    assert.deepEqual(["supplier_id", "tow_driver_id"].map((key) => report.last("/reports/process-movements").get(key)), [SUP, DRV]);
    assert.match(report.content(), /Prestador: Prestador Um/);
    assert.match(report.content(), /Guincheiro: Ana/);
  } finally { await report.unmount(); }
});

test("M09-06 Processos: sem ler prestadores os filtros não aparecem e nada é pedido", async () => {
  const page = await mount(ProcessosPage, { permissions: ["impound:read", "yard:read"], extra: parties });
  try {
    await page.click("Filtrar");
    assert.equal(page.select("Prestador"), undefined);
    assert.equal(page.select("Guincheiro"), undefined);
    assert.equal(page.calls.some((call) => ["/suppliers", "/tow-drivers", "/authority-credentials"].includes(call.url.pathname)), false);
  } finally { await page.unmount(); }
});

const editing = (permissions: readonly string[]) => () => h(EditarProcessoModal, {
  context: { tenantId: "org-1", permissions }, onClose: () => {}, onSaved: () => {},
  process: { id: "p1", status: "ACTIVE_CUSTODY", ownerName: "Nome", supplierId: SUP, towDriverId: DRV, authorityCredentialId: null } as never,
});

test("M09-06 Corrigir processo: vai só o que mudou, e o motivo do servidor aparece no campo", async () => {
  const permissions = ["impound:update", ...PARTY, "authority_credentials:manage"];
  const refuse = (path: string, method: string) => (path === "/impound-processes/p1" && method === "PATCH"
    ? json({ error: { code: "IMPOUND_INVALID", reason: "tow_driver_supplier_mismatch", field: "towDriverId", message: "x" } }, 422) : parties(path, method));
  const page = await mount(editing(permissions), { permissions, extra: refuse });
  try {
    assert.deepEqual(page.options("Guincheiro"), ["Sem guincheiro", "Ana"]);
    assert.deepEqual(page.options("Credencial da autoridade"), ["Sem credencial", "Órgão de Teste · orgao"]);
    await page.choose("Credencial da autoridade", CRED);
    await page.submit();
    assert.deepEqual(page.calls.find((call) => call.method === "PATCH")?.body, { authority_credential_id: CRED });
    assert.match(page.content(), /O guincheiro não é deste prestador\. Escolha um guincheiro do prestador\./);
    await page.choose("Prestador", "");
    assert.equal(propsOf(page.select("Guincheiro") as MiniDomElement).value, "", "sem o prestador, o guincheiro dele sai junto");
    await page.submit();
    assert.deepEqual(page.calls.filter((call) => call.method === "PATCH").at(-1)?.body, { supplier_id: null, tow_driver_id: null, authority_credential_id: CRED });
  } finally { await page.unmount(); }
});

test("M09-06 Novo processo: os três ids vão no corpo da abertura, e sem escolha não vão", () => {
  const input = { profileId: uuid(20), yardId: YARD, originAuthority: "Autoridade", vehiclePlate: "ABC1D23" };
  const ids = (extra: object) => { const body = JSON.parse(JSON.stringify(buildProcessCreateBody({ ...input, ...extra } as never))) as Record<string, unknown>; return [body.supplier_id, body.tow_driver_id, body.authority_credential_id]; };
  assert.deepEqual(ids({ supplierId: SUP, towDriverId: DRV, authorityCredentialId: CRED }), [SUP, DRV, CRED]);
  assert.deepEqual(ids({}), [undefined, undefined, undefined]);
});

test("M09-06 Equipamentos: o detalhe mostra marca, modelo, as duas placas e o proprietário; editar manda só o que mudou", async () => {
  const item = { id: "veh-1", plate: "AAA1A11", kind: "RAMPA", supplierId: "sup-1", yardId: "yard-1", isActive: true, brand: "Marca Um", model: "Modelo Um", trailerPlate: "BBB2B22", transporterPartyId: "pes-1", authorizedUntil: null, authorizationStatus: "NONE" };
  const extra = (path: string): Response | undefined => (path === "/provider-vehicles" ? list([item]) : path === "/provider-vehicles/veh-1" ? json({ data: item }) : path === "/parties/pes-1" ? json({ data: { displayName: "J*** S***" } }) : undefined);
  const permissions = ["provider_vehicles:read", "provider_vehicles:update", "suppliers:read", "yard:read", "parties:read"];
  const page = await mount(ReboquesPage, { permissions, extra });
  try {
    await page.openRow("AAA1A11");
    assert.match(page.content(), /Placa do reboqueBBB2B22/);
    assert.match(page.content(), /Marca Um/);
    assert.match(page.content(), /Modelo Um/);
    assert.match(page.content(), /J\*\*\* S\*\*\*/);
    await page.click("Editar");
    await page.fire(page.all("input").find((el) => el.getAttribute("id") === "reboque-trailer-plate"), "onChange", { target: { value: "" } });
    await page.fire(page.all("input").find((el) => el.getAttribute("id") === "reboque-brand"), "onChange", { target: { value: "Marca Dois" } });
    await page.submit();
    assert.deepEqual(page.calls.find((call) => call.method === "PATCH")?.body, { brand: "Marca Dois", trailerPlate: null });
  } finally { await page.unmount(); }
});

test("M09-06 Chamados: a distância gravada aparece em km, e sem valor vira travessão", () => {
  const item = { id: "r1", status: "OPEN", requestedAt: "2026-12-01T10:00:00.000Z", receivedAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" };
  assert.equal(kmText(adaptItem({ ...item, towKmToDelivery: "12.5" })?.towKmToDelivery ?? null), "12,5 km");
  assert.equal(kmText(adaptItem({ ...item, towKmToDelivery: null })?.towKmToDelivery ?? null), "—");
});

/** Resposta que só chega quando o teste manda. */
function held() {
  let release!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { release = resolve; });
  return { response, release: async (value: Response) => { release(value); await settle(); } };
}
const patches = (page: { calls: readonly { method: string; url: URL; body?: Record<string, unknown> }[] }) =>
  page.calls.filter((call) => call.method === "PATCH").map((call) => [call.url.pathname, call.body]);

test("M09-06 Corrigir processo: o guincheiro que o perfil não vê só muda com a decisão da pessoa", async () => {
  const permissions = ["impound:update", "suppliers:read"];
  const extra = (path: string, method: string) => (path === "/suppliers" ? list([{ id: SUP, name: "Prestador Um", isActive: true }, { id: SUP_2, name: "Prestador Dois", isActive: true }])
    : method === "PATCH" ? json({ data: { id: "p1" } }) : undefined);
  const page = await mount(editing(permissions), { permissions, extra });
  try {
    assert.equal(page.select("Guincheiro"), undefined, "sem a permissão, o campo não aparece");
    await page.choose("Prestador", SUP_2);
    assert.deepEqual(page.options("Guincheiro"), ["Sem guincheiro", "Guincheiro gravado"]);
    assert.equal(propsOf(page.select("Guincheiro") as MiniDomElement).value, DRV, "o gravado segue até a pessoa decidir");
    assert.match(page.content(), /O guincheiro gravado é do prestador anterior/);
    await page.submit();
    assert.deepEqual(patches(page), [], "nada é gravado sem a decisão");
    assert.match(page.content(), /Decida o que fazer com o guincheiro gravado antes de salvar/);
    await page.choose("Prestador", SUP);
    assert.equal(page.select("Guincheiro"), undefined, "de volta ao prestador gravado, nada muda");
    await page.choose("Prestador", SUP_2);
    await page.choose("Guincheiro", "");
    assert.match(page.content(), /sai deste processo ao salvar/);
    await page.submit();
    assert.deepEqual(patches(page), [["/impound-processes/p1", { supplier_id: SUP_2, tow_driver_id: null }]]);
  } finally { await page.unmount(); }
});

test("M09-06 Corrigir processo: com a lista à vista, a troca do prestador avisa que o guincheiro gravado sai", async () => {
  const permissions = ["impound:update", ...PARTY];
  const page = await mount(editing(permissions), { permissions, extra: parties });
  try {
    assert.doesNotMatch(page.content(), /sai deste processo/);
    await page.choose("Prestador", "");
    assert.match(page.content(), /O guincheiro gravado é do prestador anterior e sai deste processo ao salvar/);
  } finally { await page.unmount(); }
});

const PROFILE = uuid(20);
const TYPE = uuid(21);
const [DRV_BOTH, SUP_3, DRV_3] = [uuid(16), uuid(17), uuid(18)];
const entryServer = (path: string, method: string) => {
  if (path === "/impound-processes/entry-options") return json({ data: { yards: [{ id: YARD, name: "Pátio Central" }, { id: YARD_2, name: "Pátio Sul" }], profiles: [{ id: PROFILE, name: "Convênio" }], vehicleTypes: [{ id: TYPE, name: "Automóvel" }] } });
  if (path === "/impound-processes/entry-charge-suggestion") return json({ data: { items: [] } });
  if (path === "/impound-processes" && method === "POST") return json({ data: { id: uuid(30), status: "IN_REMOVAL", warnings: [] } }, 201);
  // Prestador Um: um guincheiro em cada pátio. Prestador Três: só no Pátio Central.
  if (path === "/suppliers") return list([{ id: SUP, name: "Prestador Um", isActive: true }, { id: SUP_3, name: "Prestador Três", isActive: true }]);
  if (path === "/tow-drivers") return list([
    { ...driver, id: DRV, fullName: "Ana", supplierId: SUP, yardId: YARD }, { ...driver, id: DRV_BOTH, fullName: "Caio", supplierId: SUP, yardId: YARD_2 },
    { ...driver, id: DRV_3, fullName: "Davi", supplierId: SUP_3, yardId: YARD },
  ]);
  return undefined;
};
async function opening(draft: Record<string, unknown>, extra?: Options["extra"]) {
  const permissions = ["impound:create", ...PARTY, ...(extra ? ["authority_credentials:manage"] : [])];
  // O rascunho entra antes de a janela montar; `mount` limpa o armazenamento.
  let written = false;
  const Page = () => {
    if (!written) {
      written = true;
      writeProcessDraft(processDraftKey("org-1", "u"), { ...EMPTY_PROCESS_DRAFT, step: 1, plate: "ABC1D23", brand: "Fabricante", model: "Modelo", color: "Cor", ownerName: "Nome", vehicleTypeId: TYPE, profileId: PROFILE, yardId: YARD, originAuthority: "Autoridade", removalDocumentNumber: "REM-1", ...draft } as never);
    }
    const [context] = React.useState({ tenantId: "org-1", permissions });
    return h(NovoProcessoModal, { context, userId: "u", onClose: () => {}, onCreated: () => {} } as never);
  };
  const page = await mount(Page, { permissions, extra: (path, method, url) => extra?.(path, method, url) ?? entryServer(path, method) });
  const send = async () => {
    await page.submit();
    await page.submit();
    const body = page.calls.find((call) => call.method === "POST")?.body;
    assert.ok(body, page.content());
    return [body.yard_id, body.supplier_id, body.tow_driver_id];
  };
  return { ...page, send };
}

test("M09-06 Novo processo: trocar o pátio solta o guincheiro de outro pátio e preserva o prestador escolhido", async () => {
  const page = await opening({ supplierId: SUP, towDriverId: DRV });
  try {
    assert.deepEqual(page.options("Guincheiro"), ["Sem guincheiro", "Ana"], "só os que atendem no pátio");
    await page.choose("Pátio *", YARD_2);
    assert.match(page.content(), /O guincheiro não atende neste pátio e saiu/);
    assert.equal(propsOf(page.select("Prestador") as MiniDomElement).value, SUP, "o prestador atende nos dois");
    assert.deepEqual(page.options("Guincheiro"), ["Sem guincheiro", "Caio"]);
    assert.deepEqual(await page.send(), [YARD_2, SUP, undefined]);
  } finally { await page.unmount(); }
  const other = await opening({ supplierId: SUP_3, towDriverId: DRV_3 });
  try {
    await other.choose("Pátio *", YARD_2);
    assert.match(other.content(), /O guincheiro não atende neste pátio e saiu/);
    assert.deepEqual(await other.send(), [YARD_2, SUP_3, undefined]);
  } finally { await other.unmount(); }
});

test("M09-06 Novo processo: rascunho com guincheiro de outro pátio não o envia; com o do pátio, envia", async () => {
  const wrong = await opening({ yardId: YARD_2, supplierId: SUP, towDriverId: DRV });
  try { assert.deepEqual(await wrong.send(), [YARD_2, SUP, undefined]); } finally { await wrong.unmount(); }
  const right = await opening({ supplierId: SUP, towDriverId: DRV });
  try { assert.deepEqual(await right.send(), [YARD, SUP, DRV]); } finally { await right.unmount(); }
});

test("T-B01 — o submit de Novo processo envia uma vez os nove campos e preserva a chave ao repetir", async () => {
  const credential = uuid(29);
  const actionId = "m09-06-entrada-123456";
  let count = 0;
  const page = await opening({
    actionId,
    supplierId: SUP,
    towDriverId: DRV,
    uopId: UOP,
    authorityCredentialId: credential,
    removalCalledTime: "08:25",
    removalArrivalTime: "08:52",
    removalDistanceKm: "14,5",
    removalOriginCity: "São Paulo",
    removalDestinationCity: "Osasco",
  }, (path, method) => {
    if (path === "/authority-credentials") return json({ data: [{ id: credential, authorityName: "Órgão", authorityUnitName: "Unidade", username: "agente", status: "ACTIVE", accessStatus: "PASSWORD_SET" }] });
    if (path === "/impound-processes" && method === "POST" && ++count === 1) return json({ error: { code: "unavailable" } }, 503);
    return undefined;
  });
  const expected = {
    supplier_id: SUP,
    tow_driver_id: DRV,
    uop_id: UOP,
    authority_credential_id: credential,
    removal_called_time: "08:25",
    removal_arrival_time: "08:52",
    removal_distance_km: "14.5",
    removal_origin_city: "São Paulo",
    removal_destination_city: "Osasco",
    client_action_id: actionId,
  };
  const posted = () => page.calls.filter(({ method, url }) => method === "POST" && url.pathname === "/impound-processes");
  const relevant = (body: Record<string, unknown> | undefined) => Object.fromEntries(
    Object.keys(expected).map((key) => [key, body?.[key]]),
  );
  try {
    await page.send();
    assert.equal(posted().length, 1);
    assert.deepEqual(relevant(posted()[0]?.body), expected);
    await page.submit();
    assert.equal(posted().length, 2);
    assert.deepEqual(relevant(posted()[1]?.body), expected);
  } finally {
    await page.unmount();
  }
});

const vehicleRow = (id: string, plate: string) => ({ id, plate, kind: "RAMPA", supplierId: "sup-1", yardId: "yard-1", isActive: true, brand: `Marca ${plate}`, model: "Modelo", trailerPlate: null, transporterPartyId: null, authorizedUntil: null, authorizationStatus: "NONE" });
const TOWED = ["provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update", "suppliers:read", "yard:read"];
const fieldValue = (page: { all: (name: string) => MiniDomElement[] }, id: string) => propsOf(page.all("input").find((el) => el.getAttribute("id") === id)!).value;

test("M09-06 Equipamentos: a leitura atrasada de outro equipamento não troca o que está sendo editado", async () => {
  const slow = held();
  const extra = (path: string, method: string) => (path === "/provider-vehicles" ? list([vehicleRow("veh-a", "AAA1A11"), vehicleRow("veh-b", "BBB2B22")])
    : path === "/provider-vehicles/veh-a" ? slow.response.then((response) => response.clone())
      : path === "/provider-vehicles/veh-b" ? json({ data: vehicleRow("veh-b", "BBB2B22") }) : method === "PATCH" ? json({ data: vehicleRow("veh-b", "BBB2B22") }) : undefined);
  const page = await mount(ReboquesPage, { permissions: TOWED, extra });
  try {
    await page.openRow("AAA1A11");
    await page.click("Editar");
    await page.openRow("BBB2B22");
    await page.click("Editar");
    assert.equal(fieldValue(page, "reboque-brand"), "Marca BBB2B22");
    await page.fire(page.all("input").find((el) => el.getAttribute("id") === "reboque-brand"), "onChange", { target: { value: "Marca Nova" } });
    await slow.release(json({ data: vehicleRow("veh-a", "AAA1A11") }));
    assert.equal(fieldValue(page, "reboque-plate"), "BBB2B22");
    await page.submit();
    assert.deepEqual(patches(page), [["/provider-vehicles/veh-b", { brand: "Marca Nova" }]]);
  } finally { await page.unmount(); }
});

test("M09-06 Equipamentos e Guincheiros: a leitura atrasada não transforma um cadastro novo em edição", async () => {
  const cases = [
    { Page: ReboquesPage, permissions: TOWED, row: "AAA1A11", path: "/provider-vehicles/veh-a", listPath: "/provider-vehicles", rows: [vehicleRow("veh-a", "AAA1A11")], detail: vehicleRow("veh-a", "AAA1A11"), create: "Novo reboque", field: "reboque-plate" },
    { Page: GuincheirosPage, permissions: TOW, row: "Ana Guincheira", path: "/tow-drivers/td-1", listPath: "/tow-drivers", rows: [driver], detail: driver, create: "Novo guincheiro", field: "guincheiro-full-name" },
  ];
  for (const item of cases) {
    const slow = held();
    const page = await mount(item.Page, { permissions: item.permissions, extra: (path) => (path === item.path ? slow.response.then((response) => response.clone()) : path === item.listPath ? list(item.rows) : undefined) });
    try {
      await page.openRow(item.row);
      await page.click("Editar");
      await page.click(item.create);
      await page.fire(page.all("input").find((el) => el.getAttribute("id") === item.field), "onChange", { target: { value: "Digitado" } });
      await slow.release(json({ data: item.detail }));
      assert.equal(fieldValue(page, item.field), "Digitado", item.create);
      assert.doesNotMatch(page.content(), /Editar (reboque|guincheiro)/, item.create);
    } finally { await page.unmount(); }
  }
});

test("M09-06 Equipamentos: edição relê a linha aberta e recarrega o detalhe gravado", async () => {
  const listed = vehicleRow("veh-a", "AAA1A11");
  let current = listed;
  const extra = (path: string, method: string) => {
    if (path === "/provider-vehicles") return list([listed]);
    if (path !== "/provider-vehicles/veh-a") return undefined;
    if (method === "PATCH") {
      current = { ...current, brand: "Marca gravada" };
      return json({ data: current });
    }
    return json({ data: current });
  };
  const page = await mount(ReboquesPage, { permissions: TOWED, extra });
  try {
    await page.openRow(listed.plate);
    current = { ...current, brand: "Marca atual" };
    await page.click("Editar");
    assert.equal(fieldValue(page, "reboque-brand"), "Marca atual");
    await page.fire(page.all("input").find((el) => el.getAttribute("id") === "reboque-brand"), "onChange", { target: { value: "Marca gravada" } });
    await page.submit();
    assert.deepEqual(page.calls.filter((call) => call.url.pathname === "/provider-vehicles/veh-a").map((call) => call.method), ["GET", "GET", "PATCH", "GET"]);
    assert.match(page.content(), /Marca gravada/);
  } finally { await page.unmount(); }
});

const movement = (id: string, plate: string) => ({ id, plate, status: "Em pátio", enteredAt: "2026-12-01" });
const report = (rows: unknown[], total: number, types: unknown[] = []) => json({ data: { items: rows, pagination: { limit: 50, offset: 0, total }, groups: { entered: total, exited: 0, still_in_yard: total, auction_exit: 0 }, byVehicleType: types, totalVehicles: total } });
const button = (page: { all: (name: string) => MiniDomElement[] }, label: string) => propsOf(page.all("button").find((el) => text(el).trim().startsWith(label))!);
const sheet = () => elements(dom.doc.body, (el) => el.getAttribute("data-print") === "process-report").map((el) => text(el)).join("");
// O documento de impressão mexe na classe do corpo da página e chama a impressão do navegador no quadro seguinte.
Object.assign(dom.doc.body, { classList: { add() {}, remove() {} } });
Object.assign(window, { requestAnimationFrame: () => 1, cancelAnimationFrame() {}, print() {} });

for (const [name, Page, path] of [["Entradas e saídas", ProcessMovementsPage, "/reports/process-movements"], ["Remoções e guarda", RemovalsPage, "/reports/removals"]] as const) {
  test(`M09-06 ${name}: o impresso é um retrato só, e Imprimir espera a leitura nova e não sai de lista que falhou`, async () => {
    let answer: (url: URL) => Response | Promise<Response> = () => report([movement("p-1", "ABC1D23")], 1, [{ vehicleTypeId: "t1", name: "Automóvel", quantity: 1, percent: 100 }]);
    const page = await mount(Page, { permissions: ["reports:read", "reports:export"], extra: (called, _method, url) => (called === path ? answer(url) : undefined) });
    try {
      assert.equal(button(page, "Imprimir").disabled, false);
      // A impressão lê de novo: chegou mais um veículo desde a lista. Linhas e totais têm de ser os dessa leitura.
      const printing = held();
      answer = (url) => (url.searchParams.get("limit") === "200" ? printing.response : report([movement("p-1", "ABC1D23")], 1));
      await page.click("Imprimir");
      await printing.release(report([movement("p-1", "ABC1D23"), movement("p-2", "DEF4G56")], 2, [{ vehicleTypeId: "t2", name: "Motocicleta", quantity: 2, percent: 100 }]));
      const paper = sheet();
      assert.match(paper, /DEF4G56/);
      assert.match(paper, /Total de Veículos: 2/);
      if (Page === ProcessMovementsPage) { assert.match(paper, /Motocicleta/); assert.doesNotMatch(paper, /Automóvel/); }

      // Outro período: enquanto a leitura nova não chega, a lista é a do anterior e não se imprime nem exporta.
      const reading = held();
      answer = () => reading.response;
      const period = page.all("select").find((el) => el.getAttribute("aria-label") === "Período");
      await page.fire(period, "onChange", { target: { value: "7d" } });
      assert.equal(sheet(), "", "a folha do recorte anterior sai");
      assert.deepEqual([button(page, "Imprimir").disabled, button(page, "Exportar").disabled], [true, true], "durante a leitura");
      await reading.release(json({ error: { code: "X" } }, 503));
      assert.deepEqual([button(page, "Imprimir").disabled, button(page, "Exportar").disabled], [true, true], "depois da falha");
    } finally { await page.unmount(); }
  });

  test(`M09-06 ${name}: filtro trocado durante a preparação descarta o impresso e avisa`, async () => {
    const printing = held();
    const page = await mount(Page, { permissions: ["reports:read", "reports:export"], extra: (called, _method, url) => (called === path ? (url.searchParams.get("limit") === "200" ? printing.response : report([movement("p-1", "ABC1D23")], 1)) : undefined) });
    try {
      await page.click("Imprimir");
      await page.fire(page.all("select").find((el) => el.getAttribute("aria-label") === "Período"), "onChange", { target: { value: "7d" } });
      await printing.release(report([movement("p-1", "ABC1D23")], 1));
      assert.equal(sheet(), "");
      assert.match(page.content(), /Os filtros mudaram enquanto a impressão era preparada\. Imprima de novo\./);
    } finally { await page.unmount(); }
  });
}

test("M09-06 Entradas e saídas: mostra o prestador da última página quando há mais de 2.000", async () => {
  const total = 2001;
  const page = await mount(ProcessMovementsPage, {
    permissions: ["reports:read", "suppliers:read"],
    extra: (path, _method, url) => {
      if (path !== "/suppliers") return undefined;
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      const items = Array.from({ length: Math.max(0, Math.min(total - offset, limit)) }, (_, index) => ({
        id: uuid(offset + index + 1),
        name: "Prestador " + String(offset + index + 1).padStart(4, "0"),
        isActive: true,
      }));
      return json({ items, pagination: { offset, limit, total } });
    },
  });
  try {
    await page.click("Filtrar");
    const options = page.options("Prestador");
    assert.equal(options.length, total + 1);
    assert.equal(options.at(-1), "Prestador 2001");
    assert.equal(page.calls.filter((call) => call.url.pathname === "/suppliers").at(-1)?.url.searchParams.get("offset"), "2000");
  } finally {
    await page.unmount();
  }
});

test("M09-06 Entradas e saídas: o cabeçalho do impresso espera o nome do prestador escolhido", async () => {
  const names = held();
  const page = await mount(ProcessMovementsPage, { permissions: ["reports:read", "reports:export", "suppliers:read"], path: `/?prestador=${SUP}`, extra: (path) => (path === "/suppliers" ? names.response : undefined) });
  try {
    assert.equal(button(page, "Imprimir").disabled, true);
    await names.release(list([{ id: SUP, name: "Prestador Um", isActive: true }]));
    assert.equal(button(page, "Imprimir").disabled, false);
    await page.click("Imprimir");
    assert.match(sheet(), /Prestador: Prestador Um/);
  } finally { await page.unmount(); }
});

test("M09-06 busca lateral encontra registros e abre os detalhes sem uma segunda busca", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const cases = [
    { Page: ProcessMovementsPage, permissions: ["reports:read", "screen:reports.processMovements", "impound:read"], term: "ABC1D23", detail: /Abrir o dossiê do processo/ },
    { Page: ReboquesPage, permissions: ["provider_vehicles:read", "screen:registry.providerVehicles", "suppliers:read", "yard:read"], term: "AAA1A11", detail: /Placa do reboque/ },
    { Page: GuincheirosPage, permissions: ["tow_drivers:read", "suppliers:read", "yard:read"], term: "Ana Guincheira", detail: /Equipamento usual/ },
  ];
  for (const { Page, permissions, term, detail } of cases) {
    const page = await mount(Page, { permissions });
    try {
      const found = await findPaletteItems(term);
      assert.equal(found.length, 1, term);
      assert.match(found[0]!.label, new RegExp(term));
      await act(async () => found[0]!.open());
      await settle();
      assert.match(page.content(), detail);
      assert.equal(page.all("input").some((input) => input.getAttribute("type") === "search"), false);
    } finally {
      await page.unmount();
    }
  }
});

test("M09-06 busca lateral no relatório encontra pela placa fora da página atual", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const page = await mount(ProcessMovementsPage, {
    permissions: ["reports:read", "screen:reports.processMovements", "impound:read"],
    extra: (path, method, url) => {
      if (path !== "/reports/process-movements" || method !== "GET") return undefined;
      const searched = url.searchParams.get("plate") === "DEF4G56";
      return report([movement(searched ? "p-2" : "p-1", searched ? "DEF4G56" : "ABC1D23")], 1, []);
    },
  });
  try {
    assert.doesNotMatch(page.content(), /DEF4G56/);
    const found = await findPaletteItems("def-4g56");
    assert.equal(found.length, 1);
    assert.equal(page.last("/reports/process-movements").get("limit"), "8");
    await act(async () => found[0]!.open());
    await settle();
    assert.equal(page.last("/reports/process-movements").get("plate"), "DEF4G56");
    assert.match(page.content(), /Placa: DEF4G56/);
    assert.match(page.content(), /Abrir o dossiê do processo/);
  } finally {
    await page.unmount();
  }
});

test("M09-06 busca lateral de Processos consulta o recorte da lista e leva seu filtro ao dossiê", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const search = `?patio=${YARD}&situacao=ACTIVE_CUSTODY`;
  const Screen = () => (
    <Routes>
      <Route path="/patios/processos" element={<ProcessosPage />} />
      <Route path="*" element={null} />
    </Routes>
  );
  const page = await mount(Screen, {
    permissions: ["impound:read", "yard:read"],
    path: `/patios/processos${search}`,
    extra: (path, method, url) => path === "/impound-processes" && method === "GET" && url.searchParams.get("search") === "ABC1D23"
      ? list([{ id: "proc-1", vehiclePlate: "ABC1D23", vehicleBrand: "Fiat", vehicleModel: "Uno" }])
      : undefined,
  });
  try {
    const found = await findPaletteItems("ABC1D23");
    assert.equal(found.length, 1);
    assert.match(found[0]!.label, /ABC1D23 · Fiat · Uno/);
    const query = page.last("/impound-processes");
    assert.equal(query.get("yard_id"), YARD);
    assert.equal(query.get("status"), "ACTIVE_CUSTODY");
    assert.equal(query.get("limit"), "8");
    await act(async () => found[0]!.open());
    assert.equal(page.location().pathname, "/patios/processos/proc-1");
    const back = new URLSearchParams(page.location().state.lista);
    assert.equal(back.get("patio"), YARD);
    assert.equal(back.get("situacao"), "ACTIVE_CUSTODY");
  } finally {
    await page.unmount();
  }
});

test("M09-06 busca lateral fica sem fonte para telas que a navegação não concedeu", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const cases = [
    { Page: ReboquesPage, permissions: ["provider_vehicles:read"], term: "AAA1A11" },
    { Page: ProcessMovementsPage, permissions: ["reports:read"], term: "ABC1D23" },
  ];
  for (const { Page, permissions, term } of cases) {
    const page = await mount(Page, { permissions });
    try {
      const requestCount = page.calls.length;
      assert.deepEqual(await findPaletteItems(term), []);
      assert.equal(page.calls.length, requestCount);
    } finally {
      await page.unmount();
    }
  }
});

test("M09-06 Entradas e saídas: a Planilha de Processos sai com os mesmos filtros, só para quem lê Processos", async () => {
  const extra = (path: string) => path === "/reports/process-movements/export"
    ? new Response("Placa;Lacre", { status: 200, headers: { "content-type": "text/csv; charset=utf-8" } }) : undefined;
  const openMenu = async (page: Awaited<ReturnType<typeof mount>>) => page.fire(page.all("button").find((el) => text(el).includes("Exportar ·")), "onClick");
  const without = await mount(ProcessMovementsPage, { permissions: ["reports:read", "reports:export"], extra });
  try {
    await openMenu(without);
    assert.match(without.content(), /Planilha em CSV/);
    assert.doesNotMatch(without.content(), /Planilha de Processos/);
  } finally { await without.unmount(); }

  const page = await mount(ProcessMovementsPage, { permissions: ["reports:read", "reports:export", "impound:read"], extra });
  const pick = async (label: string) => {
    await openMenu(page);
    await page.fire(page.all("button").find((el) => text(el).startsWith(label)), "onClick");
    return page.last("/reports/process-movements/export");
  };
  try {
    await page.click("Filtrar");
    await page.choose("Pátio", YARD);
    const list = page.last("/reports/process-movements");
    const sheet = await pick("Planilha de Processos (XLSX)");
    assert.equal(sheet.get("layout"), "processes");
    assert.equal(sheet.get("format"), "xlsx");
    for (const key of ["yard_id", "from", "to", "date_type"]) assert.equal(sheet.get(key), list.get(key), key);
    assert.equal((await pick("Planilha de Processos (CSV)")).get("format"), "csv");
    // A exportação de sempre continua sem o parâmetro novo.
    assert.equal((await pick("Planilha em CSV")).get("layout"), null);
  } finally { await page.unmount(); }
});
