import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { screensForOperation } from "../../src/modules/navigation/screen-access.registry";

import { elements, installMiniDom, propsOf, text, MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M09-06d — "Usar como guincheiro" na linha aberta do usuário (POST /tow-drivers/from-user). `UsersPage` real, com
// os provedores e hooks reais no DOM mínimo; a rede é o único dublê.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();
Object.assign(globalThis, { HTMLElement: MiniDomElement });

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { PermissionGuard } = await import("../src/guards/PermissionGuard");
const { UsersPage } = await import("../src/modules/users/pages/UsersPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const session = mockSessionForEmail("gestor.web@techsolutions.example");

const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const ORG = "org-usuario-guincheiro";
const USERS = [
  { id: "u-ana", name: "Ana Ativa", email: "ana@exemplo.invalid", roles: ["field_technician"], status: "active", createdAt: "2026-01-10T13:00:00.000Z" },
  { id: "u-ivo", name: "Ivo Inativo", email: "ivo@exemplo.invalid", roles: ["field_technician"], status: "inactive", createdAt: "2026-01-11T13:00:00.000Z" },
];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const list = (items: unknown[]) => json(200, { items, pagination: { limit: 100, offset: 0, total: items.length } });

type Scenario = { legacy?: boolean; catalog403?: boolean; permissions?: string[]; patios?: boolean; wholeCompany?: boolean; refuse?: { status: number; reason: string } };

async function mount(scenario: Scenario = {}) {
  const permissions = scenario.permissions ?? ["users.read", "tow_drivers:read", "tow_drivers:create", "suppliers:read", "yard:read", "provider_vehicles:read"];
  const posts: unknown[] = [];
  const vehicleRequests: string[] = [];
  dom.storage.clear();
  setStoredAuthSession({ ...session, user: { ...session.user, permissions, backendRoles: scenario.legacy ? ["legacy_operador"] : ["operator"] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: ORG, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["users"], scope: "tenant" }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    if (url === "/tow-drivers/from-user" && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      const refuse = scenario.refuse;
      if (refuse) return json(refuse.status, { error: { code: "X", reason: refuse.reason, message: "recusa do servidor" } });
      return json(201, { data: { id: "td-1", fullName: "Ana Ativa", userId: "u-ana", supplierId: "sup-1", yardId: "yard-1", isActive: true, createdAt: "2026-12-28T00:00:00.000Z" } });
    }
    if (url === "/me") return json(200, { data: { accessScope: { organizationWide: scenario.wholeCompany ?? true } } });
    if (url === "/navigation/menu") {
      const yards = { id: "patios.yards", path: "/patios/patios", label: "Pátios", group: "tenant", status: "implemented", requiredModules: ["patios"], requiredPermissions: ["yard:read"] };
      return json(200, { data: scenario.patios !== false && permissions.includes("yard:read") ? [yards] : [] });
    }
    if (/^\/users(\?|$)/.test(url)) return list(USERS);
    if (scenario.catalog403 && (url.startsWith("/suppliers") || url.startsWith("/yards"))) return json(403, { error: { code: "FORBIDDEN", reason: "permission_denied", message: "Recusado" } });
    if (url.startsWith("/suppliers")) return list([{ id: "sup-1", name: "Prestador Um", isActive: true }, { id: "sup-2", name: "Prestador Dois", isActive: true }]);
    if (url.startsWith("/yards")) return list([{ id: "yard-1", name: "Pátio Central", isActive: true }]);
    if (url.startsWith("/provider-vehicles")) {
      vehicleRequests.push(url);
      return list([{ id: "veh-1", plate: "AAA1A11", kind: "RAMPA", supplierId: "sup-1", isActive: true }, { id: "veh-2", plate: "BBB2B22", kind: "MUNK", supplierId: "sup-2", isActive: true }]);
    }
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;

  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: ["/users"] },
        h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
          h(Routes, null,
            h(Route, { path: "/users", element: h(UsersPage) }),
            h(Route, { path: "/cadastros/guincheiros", element: h(PermissionGuard, { permissions: ["tow_drivers:read"], children: h("p", null, "TELA GUINCHEIROS") }) })))))),
    );
  });
  await settle();

  const all = (name: string) => elements(container, (el) => el.localName === name);
  const button = (label: string) => all("button").find((el) => text(el).trim() === label);
  const fire = async (el: MiniDomNode | undefined, handler: string, event: Record<string, unknown> = {}) => {
    assert.ok(el, `elemento de ${handler} não encontrado`);
    const fn = propsOf(el as MiniDomElement)[handler] as ((ev: unknown) => void) | undefined;
    assert.equal(typeof fn, "function", `${handler} ausente`);
    await act(async () => { fn!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el, ...event }); });
    await settle();
  };
  const openRow = (name: string) => fire(all("tr").find((el) => el.hasAttribute("aria-expanded") && text(el).includes(name)), "onClick");
  const field = (id: string) => elements(container, (el) => el.getAttribute("id") === id)[0];
  const change = (id: string, value: string) => fire(field(id), "onChange", { target: { value } });
  const dialog = () => elements(container, (el) => el.getAttribute("role") === "dialog")[0];
  const submit = () => fire(all("form")[0], "onSubmit");
  return {
    posts, vehicleRequests, button, fire, openRow, field, change, dialog, submit,
    content: () => text(container),
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const ACTION = "Usar como guincheiro";

// A tabela toma as telas do mesmo catálogo consultado pelo middleware do servidor.
const postScreens = screensForOperation("POST", "/api/v1/tow-drivers/from-user", { routeTemplate: true }).map((screen) => screen.permission);
const getScreens = screensForOperation("GET", "/api/v1/provider-vehicles", { routeTemplate: true }).map((screen) => screen.permission);
const serverRoute = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const postRoute = serverRoute("../../src/modules/tow-drivers/tow-driver.routes.ts");
const getRoute = serverRoute("../../src/modules/provider-vehicles/provider-vehicle.routes.ts");
const routeModules = serverRoute("../../src/modules/navigation/route-modules.ts");
assert.match(routeModules, /"provider-vehicles": \["patios"\]/);
assert.match(routeModules, /"tow-drivers": \["patios"\]/);
assert.match(postRoute, /create: "tow_drivers:create"/);
assert.match(postRoute, /"\/tow-drivers\/from-user",\s*requirePermission\(TOW_DRIVER_PERMISSIONS.create\)/);
assert.match(getRoute, /read: "provider_vehicles:read"/);
assert.match(getRoute, /"\/provider-vehicles",\s*requirePermission\(PROVIDER_VEHICLE_PERMISSIONS.read\)/);
assert.deepEqual(postScreens, ["screen:registry.guincheiros"]);
assert.deepEqual([...getScreens].sort(), ["screen:registry.providerVehicles", "screen:patios.yardDetail", "screen:patios.processDetail"].sort());
const basePermissions = ["users.read", "tow_drivers:create", "suppliers:read", "yard:read", "provider_vehicles:read"];

for (const legacy of [false, true]) {
  const cases = [
    { name: "todos", patios: true, operation: true, screens: postScreens, expected: true },
    { name: "sem módulo", patios: false, operation: true, screens: postScreens, expected: false },
    { name: "sem operação", patios: true, operation: false, screens: postScreens, expected: false },
    { name: "sem tela", patios: true, operation: true, screens: [], expected: !legacy },
  ];
  test(`G3 tabela POST perfil ${legacy ? "legado" : "comum"}`, async () => {
    for (const row of cases) {
      const permissions = [...basePermissions.filter((key) => row.operation || key !== "tow_drivers:create"), ...row.screens];
      const page = await mount({ legacy, patios: row.patios, permissions });
      try { await page.openRow("Ana Ativa"); assert.equal(Boolean(page.button(ACTION)), row.expected, row.name); }
      finally { await page.unmount(); }
    }
  });
  test(`G4 tabela GET perfil ${legacy ? "legado" : "comum"}`, async () => {
    const withoutModule = await mount({ legacy, patios: false, permissions: [...basePermissions, ...postScreens, ...getScreens] });
    try {
      await withoutModule.openRow("Ana Ativa");
      assert.equal(Boolean(withoutModule.button(ACTION)), false, "sem módulo não abre o diálogo");
      assert.equal(withoutModule.vehicleRequests.length, 0, "sem módulo não consulta equipamentos");
    } finally { await withoutModule.unmount(); }
    const rows = [
      { name: "sem operação", operation: false, screens: getScreens, expected: false },
      { name: "sem tela", operation: true, screens: [], expected: !legacy },
      ...getScreens.map((screen) => ({ name: screen, operation: true, screens: [screen], expected: true })),
    ];
    for (const row of rows) {
      const permissions = [...basePermissions.filter((key) => row.operation || key !== "provider_vehicles:read"), ...postScreens, ...row.screens];
      const page = await mount({ legacy, permissions });
      try {
        await page.openRow("Ana Ativa");
        await page.fire(page.button(ACTION), "onClick");
        assert.deepEqual([Boolean(page.field("tow-user-vehicle")), page.vehicleRequests.length > 0], [row.expected, row.expected], row.name);
      } finally { await page.unmount(); }
    }
  });
}


test("G1: sem o módulo Pátios a ação fica oculta mesmo com as permissões", async () => {
  const page = await mount({ patios: false });
  try {
    await page.openRow("Ana Ativa");
    assert.equal(Boolean(page.button(ACTION)), false);
  } finally { await page.unmount(); }
});

test("G2: sem leitura de equipamentos o campo fica oculto, não consulta e permite registrar", async () => {
  const page = await mount({ permissions: ["users.read", "tow_drivers:read", "tow_drivers:create", "suppliers:read", "yard:read"] });
  try {
    await page.openRow("Ana Ativa");
    await page.fire(page.button(ACTION), "onClick");
    await page.change("tow-user-supplier", "sup-1");
    assert.deepEqual({ campoVisivel: Boolean(page.field("tow-user-vehicle")), consultas: page.vehicleRequests.length }, { campoVisivel: false, consultas: 0 });
    await page.change("tow-user-yard", "yard-1");
    await page.submit();
    assert.deepEqual(page.posts, [{ userId: "u-ana", fullName: "Ana Ativa", supplierId: "sup-1", yardId: "yard-1" }]);
  } finally { await page.unmount(); }
});

test("aceite 5: com os dois catálogos liberados, só aparece com permissão de criar", async () => {
  const catalogPermissions = ["users.read", "tow_drivers:read", "suppliers:read", "yard:read"];
  for (const mayCreate of [true, false]) {
    const permissions = mayCreate ? [...catalogPermissions, "tow_drivers:create"] : catalogPermissions;
    const page = await mount({ permissions });
    try {
      await page.openRow("Ana Ativa");
      assert.equal(Boolean(page.button(ACTION)), mayCreate);
    } finally { await page.unmount(); }
  }
});

test("a ação segue a permissão de criar guincheiro e o alcance da empresa inteira", async () => {
  for (const [scenario, expected] of [
    [{}, true],
    [{ permissions: ["users.read", "tow_drivers:read"] }, false],
    [{ wholeCompany: false }, false],
    [{ permissions: ["users.read", "tow_drivers:create", "yard:read"] }, false],
    [{ permissions: ["users.read", "tow_drivers:create", "suppliers:read"] }, false],
    [{ permissions: ["users.read", "tow_drivers:create", "tow_drivers:read"] }, false],
  ] as const) {
    const page = await mount(scenario as Scenario);
    try {
      await page.openRow("Ana Ativa");
      assert.equal(Boolean(page.button(ACTION)), expected, JSON.stringify(scenario));
    } finally { await page.unmount(); }
  }
});

test("usuário inativo: ação desabilitada e o motivo à vista", async () => {
  const page = await mount();
  try {
    await page.openRow("Ivo Inativo");
    assert.equal(propsOf(page.button(ACTION)!).disabled, true);
    assert.match(page.content(), /Só um usuário ativo pode ser guincheiro/);
  } finally { await page.unmount(); }
});

test("a janela exige nome, prestador e pátio, filtra o equipamento pelo prestador, grava e leva a Guincheiros", async () => {
  const page = await mount();
  try {
    await page.openRow("Ana Ativa");
    await page.fire(page.button(ACTION), "onClick");
    assert.ok(page.dialog(), "a janela abre");
    assert.equal(propsOf(page.field("tow-user-name")!).value, "Ana Ativa");
    assert.equal(dom.doc.activeElement.getAttribute("id"), "tow-user-name", "foco entra no nome");
    assert.equal(propsOf(page.field("tow-user-supplier")!).value, "", "nada é inferido");
    assert.equal(propsOf(page.field("tow-user-yard")!).value, "");

    await page.submit();
    assert.match(page.content(), /Preencha o nome completo, o prestador e o pátio/);
    assert.equal(page.posts.length, 0);

    await page.change("tow-user-supplier", "sup-1");
    const options = () => text(page.field("tow-user-vehicle")!);
    assert.match(options(), /AAA1A11/);
    assert.doesNotMatch(options(), /BBB2B22/);
    await page.change("tow-user-vehicle", "veh-1");
    await page.change("tow-user-supplier", "sup-2");
    assert.equal(propsOf(page.field("tow-user-vehicle")!).value, "", "trocar de prestador limpa o equipamento");
    await page.change("tow-user-supplier", "sup-1");
    await page.change("tow-user-vehicle", "veh-1");
    await page.change("tow-user-yard", "yard-1");
    await page.submit();

    assert.deepEqual(page.posts, [{ userId: "u-ana", fullName: "Ana Ativa", supplierId: "sup-1", yardId: "yard-1", usualVehicleId: "veh-1" }]);
    assert.match(page.content(), /TELA GUINCHEIROS/);
  } finally { await page.unmount(); }
});

test("fechar devolve o foco ao botão que abriu", async () => {
  const page = await mount();
  try {
    await page.openRow("Ana Ativa");
    const trigger = page.button(ACTION)!;
    trigger.focus();
    await page.fire(trigger, "onClick");
    await page.fire(page.button("Cancelar"), "onClick");
    assert.equal(page.dialog(), undefined);
    assert.equal(dom.doc.activeElement, trigger);
  } finally { await page.unmount(); }
});

test("cada recusa do servidor tem mensagem própria e a janela fica aberta", async () => {
  const cases: ReadonlyArray<readonly [number, string, RegExp]> = [
    [400, "user_inactive", /O acesso deste usuário está inativo/],
    [409, "user_already_linked", /já está ligado a um guincheiro de outro prestador/],
    [404, "yard_not_found", /pátio escolhido não existe/],
    [400, "supplier_mismatch", /equipamento escolhido é de outro prestador/],
    [404, "user_not_found", /usuário não foi encontrado nesta organização/],
    [403, "branch_scope_forbidden", /Só quem vê a empresa inteira/],
  ];
  for (const [status, reason, message] of cases) {
    const page = await mount({ refuse: { status, reason } });
    try {
      await page.openRow("Ana Ativa");
      await page.fire(page.button(ACTION), "onClick");
      await page.change("tow-user-supplier", "sup-1");
      await page.change("tow-user-yard", "yard-1");
      await page.submit();
      assert.match(page.content(), message, reason);
      assert.ok(page.dialog(), reason);
      assert.doesNotMatch(page.content(), /TELA GUINCHEIROS/);
    } finally { await page.unmount(); }
  }
});


test("catálogo recusado depois de abrir informa falta de acesso", async () => {
  const page = await mount({ catalog403: true });
  try {
    await page.openRow("Ana Ativa");
    await page.fire(page.button(ACTION), "onClick");
    assert.match(page.content(), /Falta acesso ao catálogo de prestadores/i);
    assert.match(page.content(), /Falta acesso ao catálogo de pátios/i);
    assert.equal(page.posts.length, 0);
  } finally { await page.unmount(); }
});

test("sem leitura de guincheiros confirma e permanece em Usuários", async () => {
  const page = await mount({ permissions: ["users.read", "tow_drivers:create", "suppliers:read", "yard:read"] });
  try {
    await page.openRow("Ana Ativa");
    await page.fire(page.button(ACTION), "onClick");
    await page.change("tow-user-supplier", "sup-1");
    await page.change("tow-user-yard", "yard-1");
    await page.submit();
    assert.equal(page.posts.length, 1);
    assert.match(page.content(), /guincheiro.*registrado/i);
    assert.doesNotMatch(page.content(), /Acesso não autorizado|TELA GUINCHEIROS/);
  } finally { await page.unmount(); }
});
