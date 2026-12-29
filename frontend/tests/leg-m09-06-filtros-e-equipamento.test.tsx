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
const { EditarProcessoModal } = await import("../src/modules/patios/processes/components/EditarProcessoModal");
const { NovoProcessoModal } = await import("../src/modules/patios/processes/components/NovoProcessoModal");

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
  path?: string;
  detail?: Record<string, unknown>;
  scopesStatus?: number;
  patch?: () => Response;
  appearance?: "A" | "B" | "C";
  processes?: unknown[];
  holdSave?: Promise<void>;
  saveResponse?: () => Response | Promise<Response>;
};

async function mount(Page: () => React.ReactElement, { permissions, path = "/", detail = {}, scopesStatus = 200, patch, appearance, processes = [], holdSave, saveResponse }: Options) {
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
  const input = (label: string) => {
    const tag = all("label").find((el) => text(el).startsWith(label) && elements(el, (c) => c.localName === "input").length > 0) ?? all("label").find((el) => text(el).trim() === label);
    if (!tag) return undefined;
    return elements(tag, (c) => c.localName === "input")[0] ?? elements(container, (el) => el.localName === "input" && el.getAttribute("id") === tag.getAttribute("for"))[0];
  };
  const type = (label: string, value: string) => fire(input(label), "onChange", { target: { value } });
  return {
    container, calls, all, click, fire, select, options, choose, last, input, type,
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
