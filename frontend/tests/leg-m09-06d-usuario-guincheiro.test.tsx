import { fixtureMenuMetadata } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { classifyApiRoute } from "../../src/modules/navigation/route-modules";
import { screensForOperation } from "../../src/modules/navigation/screen-access.registry";
import { USER_AS_TOW_DRIVER_REQUESTS } from "../src/modules/users/user-as-tow-driver-access";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M09-06d — "Usar como guincheiro" na linha aberta do usuário (POST /tow-drivers/from-user). `UsersPage` real, com
// os provedores e hooks reais no DOM mínimo; a rede é o único dublê.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { PermissionGuard } = await import("../src/guards/PermissionGuard");
const { ScreenRefusalBanner } = await import("../src/components/patterns/ScreenRefusalBanner");
const { currentPage } = await import("../src/services/api/screen-refusal");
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

type Scenario = {
  legacy?: boolean;
  permissions?: string[];
  patios?: boolean;
  wholeCompany?: boolean;
  failedOpeningRequest?: "/me" | "/navigation/menu";
  response?: { operation: string; status: number | "rede"; reason?: string };
  waitForEquipment?: Promise<void>;
  refuse?: { status: number; reason: string };
};

async function mount(scenario: Scenario = {}) {
  const permissions = scenario.permissions ?? ["users.read", "tow_drivers:read", "tow_drivers:create", "suppliers:read", "yard:read", "provider_vehicles:read"];
  const posts: unknown[] = [];
  const requests: string[] = [];
  const vehicleRequests: string[] = [];
  let shellMenuRead = false;
  dom.storage.clear();
  setStoredAuthSession({ ...session, tenant: { ...session.tenant, id: ORG }, user: { ...session.user, permissions, backendRoles: scenario.legacy ? ["legacy_operador"] : ["operator"] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: ORG, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["users"], scope: "tenant" }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const operation = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
    requests.push(operation);
    if (url.startsWith("/provider-vehicles")) {
      vehicleRequests.push(url);
      await scenario.waitForEquipment;
    }
    // O menu do shell (PermissionProvider) carrega antes; a falha do caso vale para a leitura feita depois dele.
    const fromShell = operation === "GET /navigation/menu" && !shellMenuRead;
    if (fromShell) shellMenuRead = true;
    const response = fromShell ? undefined : scenario.response;
    if (response?.operation === operation && response.status !== 200) {
      if (init?.method === "POST") posts.push(JSON.parse(String(init.body)));
      if (response.status === "rede") throw new TypeError("Falha de rede");
      return json(response.status, { error: { code: "X", reason: response.reason } });
    }
    if (url === "/tow-drivers/from-user" && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      const refuse = scenario.refuse;
      if (refuse) return json(refuse.status, { error: { code: "X", reason: refuse.reason, message: "recusa do servidor" } });
      return json(response?.operation === operation ? 200 : 201, { data: { id: "td-1", fullName: "Ana Ativa", userId: "u-ana", supplierId: "sup-1", yardId: "yard-1", isActive: true, createdAt: "2026-12-28T00:00:00.000Z" } });
    }
    if (url === scenario.failedOpeningRequest) return json(503, {});
    if (url === "/me") return json(200, { data: { accessScope: { organizationWide: scenario.wholeCompany ?? true } } });
    if (url === "/navigation/menu") {
      const yards = { id: "patios.yards", path: "/patios/patios", label: "Pátios", group: "tenant", status: "implemented", requiredModules: ["patios"], requiredPermissions: ["yard:read"] };
      return json(200, { metadata: fixtureMenuMetadata(), data: scenario.patios !== false && permissions.includes("yard:read") ? [yards] : [] });
    }
    if (/^\/users(\?|$)/.test(url)) return list(USERS);
    if (url.startsWith("/suppliers")) return list([{ id: "sup-1", name: "Prestador Um", isActive: true }, { id: "sup-2", name: "Prestador Dois", isActive: true }]);
    if (url.startsWith("/yards")) return list([{ id: "yard-1", name: "Pátio Central", isActive: true }]);
    if (url.startsWith("/provider-vehicles")) {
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
            h(Route, { path: "/users", element: h(React.Fragment, null, h(ScreenRefusalBanner, { page: currentPage() }), h(UsersPage)) }),
            h(Route, { path: "/cadastros/guincheiros", element: h(PermissionGuard, { permissions: ["tow_drivers:read"], children: h("p", null, "TELA GUINCHEIROS") }) })))))),
    );
  });
  await settle();
  // A leitura do shell não conta: o que os casos observam é a leitura feita pela própria tela.
  if (scenario.response?.operation === "GET /navigation/menu") requests.splice(requests.indexOf("GET /navigation/menu"), 1);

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
    posts, requests, vehicleRequests, button, fire, openRow, field, change, dialog, submit,
    content: () => text(container),
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const ACTION = "Usar como guincheiro";

// O contrato esperado vem dos handlers e dos catálogos usados pelo servidor.
const serverRequests = [
  { method: "GET", path: "/me", required: true },
  { method: "GET", path: "/navigation/menu", required: true },
  { method: "GET", path: "/suppliers", required: true, permission: "suppliers:read", guard: "SUPPLIER_PERMISSIONS.read", route: "suppliers/supplier" },
  { method: "GET", path: "/yards", required: true, permission: "yard:read", guard: "YARD_PERMISSIONS.read", route: "yard/yard" },
  { method: "GET", path: "/provider-vehicles", required: false, permission: "provider_vehicles:read", guard: "PROVIDER_VEHICLE_PERMISSIONS.read", route: "provider-vehicles/provider-vehicle" },
  { method: "POST", path: "/tow-drivers/from-user", required: true, permission: "tow_drivers:create", guard: "TOW_DRIVER_PERMISSIONS.create", route: "tow-drivers/tow-driver" },
].map((entry) => {
  const fullPath = `/api/v1${entry.path}`;
  const classification = classifyApiRoute(entry.method, fullPath);
  assert.ok(classification.kind === "NUCLEO" || classification.kind === "MODULO", fullPath);
  return {
    ...entry,
    operation: `${entry.method} ${entry.path}`,
    modules: classification.kind === "MODULO" ? classification.modules : [],
    screens: screensForOperation(entry.method, fullPath, { routeTemplate: true }).map((screen) => screen.permission),
  };
});

test("G5 a tabela de requisições acompanha a autorização do servidor", () => {
  const expected = Object.fromEntries(serverRequests.map((entry) => {
    if (entry.route && entry.guard && entry.permission) {
      const file = new URL(`../../src/modules/${entry.route}.routes.ts`, import.meta.url);
      const handler = readFileSync(file, "utf8").replace(/\s+/g, " ");
      const guardMethod = entry.guard.split(".")[1];
      assert.ok(handler.includes(`${guardMethod}: "${entry.permission}"`), entry.operation);
      const opening = `router.${entry.method.toLowerCase()}( "${entry.path}", `;
      // GET /suppliers também atende quem cria pedido de compra; a leitura usada aqui continua entre as aceitas.
      assert.ok(handler.includes(`${opening}requirePermission(${entry.guard}),`)
        || handler.includes(`${opening}requireAnyPermission([${entry.guard},`), entry.operation);
    }
    return [entry.operation, {
      required: entry.required,
      anyOfModules: entry.modules,
      allPermissions: entry.permission ? [entry.permission] : [],
      anyOfLegacyScreens: entry.screens,
    }];
  }));
  assert.deepEqual(USER_AS_TOW_DRIVER_REQUESTS, expected);
});

const equipmentRequest = serverRequests.find((entry) => !entry.required)!;
const requestKeys = serverRequests.flatMap((entry) => entry.permission ? [entry.permission] : []);
const screenKeys = serverRequests.flatMap((entry) => entry.screens);

for (const legacy of [false, true]) {
  const profile = legacy ? "legado" : "comum";
  const permissions = ["users.read", ...requestKeys, ...screenKeys];

  test(`G5 ${profile} usa somente as rotas da tabela, da abertura ao envio`, async () => {
    const page = await mount({ legacy, permissions: legacy ? permissions : ["users.read", ...requestKeys] });
    try {
      await page.openRow("Ana Ativa");
      await page.fire(page.button(ACTION), "onClick");
      await page.change("tow-user-supplier", "sup-1");
      await page.change("tow-user-yard", "yard-1");
      await page.change("tow-user-vehicle", "veh-1");
      await page.submit();
      assert.equal(page.posts.length, 1);
      // GET /users e o status de dados pessoais abastecem a tela hospedeira antes da abertura do detalhe.
      const flowRequests = page.requests.filter((request) => request !== "GET /users" && request !== "GET /users/personal-data-status");
      assert.deepEqual([...new Set(flowRequests)].sort(), Object.keys(USER_AS_TOW_DRIVER_REQUESTS).sort());
    } finally { await page.unmount(); }
  });

  for (const path of ["/me", "/navigation/menu"] as const) {
    test(`G5 ${profile} oculta a ação sem resposta de GET ${path}`, async () => {
      const page = await mount({ legacy, permissions, failedOpeningRequest: path });
      try {
        await page.openRow("Ana Ativa");
        assert.ok(page.requests.includes(`GET ${path}`));
        assert.equal(page.button(ACTION), undefined);
      } finally { await page.unmount(); }
    });
  }

  for (const request of serverRequests.filter((entry) => entry.required)) {
    const missing: { name: string; keys: readonly string[]; visible: boolean; patios?: boolean }[] = [
      ...(request.permission ? [{ name: request.permission, keys: [request.permission], visible: false }] : []),
      ...(request.screens.length ? [{ name: "todas as telas aceitas", keys: request.screens, visible: !legacy }] : []),
      ...request.modules.map((name) => ({ name, keys: [], visible: false, patios: false })),
    ];
    for (const requirement of missing) {
      test(`G5 ${profile} ${request.operation} sem ${requirement.name}`, async () => {
        const page = await mount({ legacy, patios: requirement.patios, permissions: permissions.filter((key) => !requirement.keys.includes(key)) });
        try {
          await page.openRow("Ana Ativa");
          assert.equal(Boolean(page.button(ACTION)), requirement.visible);
          assert.equal(page.vehicleRequests.length, 0);
        } finally { await page.unmount(); }
      });
    }
  }

  const equipmentCases = [
    { name: "sem permissão de operação", keys: equipmentRequest.screens, permitted: false, visible: false },
    { name: "sem tela de equipamento", keys: [], permitted: true, visible: !legacy },
    ...equipmentRequest.screens.map((key) => ({ name: key, keys: [key], permitted: true, visible: true })),
  ];
  for (const row of equipmentCases) {
    test(`G5 equipamento ${profile} ${row.name}`, async () => {
      const otherKeys = permissions.filter((key) => !equipmentRequest.screens.includes(key) && (row.permitted || key !== equipmentRequest.permission));
      const page = await mount({ legacy, permissions: [...otherKeys, ...row.keys] });
      try {
        await page.openRow("Ana Ativa");
        await page.fire(page.button(ACTION), "onClick");
        assert.ok(page.field("tow-user-supplier"));
        assert.ok(page.field("tow-user-yard"));
        assert.equal(Boolean(page.field("tow-user-vehicle")), row.visible);
        assert.equal(page.vehicleRequests.length > 0, row.visible);
        if (!row.visible) {
          await page.change("tow-user-supplier", "sup-1");
          await page.change("tow-user-yard", "yard-1");
          await page.submit();
          assert.deepEqual(page.posts, [{ userId: "u-ana", fullName: "Ana Ativa", supplierId: "sup-1", yardId: "yard-1" }]);
        }
      } finally { await page.unmount(); }
    });
  }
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


const responses = [
  { status: 200, name: "200" },
  { status: 403, name: "403 permissão", reason: "permission_denied" },
  { status: 403, name: "403 tela nominal", reason: "screen_permission_required" },
  { status: 403, name: "403 módulo", reason: "module_not_enabled" },
  { status: 500, name: "500" },
  { status: "rede", name: "rede" },
] as const;

test("G6 Equipamento usual aguarda a resposta do servidor", async () => {
  let releaseEquipment!: () => void;
  const waitForEquipment = new Promise<void>((resolve) => { releaseEquipment = resolve; });
  const page = await mount({ waitForEquipment });
  try {
    await page.openRow("Ana Ativa");
    await page.fire(page.button(ACTION), "onClick");
    assert.equal(page.vehicleRequests.length, 1);
    assert.equal(page.field("tow-user-vehicle"), undefined);
    await act(async () => { releaseEquipment(); });
    await settle();
    assert.ok(page.field("tow-user-vehicle"));
  } finally {
    releaseEquipment();
    await page.unmount();
  }
});

for (const request of serverRequests) {
  for (const result of responses) {
    test(`G6 ${request.operation} × ${result.name}`, async () => {
      // Legado com Detalhe do Pátio: o navegador admite Reboques por essa tela,
      // mesmo quando o servidor devolve uma negação nominal.
      const permissions = ["users.read", "tow_drivers:read", ...requestKeys,
        ...screenKeys.filter((key) => key !== "screen:registry.providerVehicles")];
      const response: NonNullable<Scenario["response"]> = { ...result, operation: request.operation };
      const page = await mount({ legacy: true, permissions, response });
      const equipment = request.path === "/provider-vehicles";
      const preflight = request.path === "/me" || request.path === "/navigation/menu";
      const failedRead = result.status === 500 || result.status === "rede";
      const assertSilent = () => {
        assert.doesNotMatch(page.content(), /parte desta tela não carregou|falta acesso|peça ao administrador/i);
        assert.equal(page.button("Tentar de novo"), undefined);
      };
      try {
        await page.openRow("Ana Ativa");
        if (preflight && result.status !== 200) {
          assert.ok(page.requests.includes(request.operation));
          assert.equal(page.button(ACTION), undefined);
          if (!failedRead) {
            assertSilent();
            return;
          }
          response.status = 200;
          await page.fire(page.button("Tentar de novo"), "onClick");
          assert.ok(page.button(ACTION));
          return;
        }

        assert.equal(page.requests.includes("GET /provider-vehicles"), false);
        await page.fire(page.button(ACTION), "onClick");
        if (request.method === "POST") {
          await page.change("tow-user-supplier", "sup-1");
          await page.change("tow-user-yard", "yard-1");
          await page.submit();
          assert.ok(page.requests.includes(request.operation));
          if (result.status === 200) {
            assert.match(page.content(), /TELA GUINCHEIROS/);
          } else {
            assert.ok(page.dialog());
            assert.match(page.content(), result.status === 403 ? /seu acesso não permite cadastrar/ : /Confira a conexão e tente novamente/);
          }
          return;
        }

        assert.ok(page.requests.includes(request.operation));
        if (result.status === 403) {
          if (equipment) {
            assert.equal(page.field("tow-user-vehicle"), undefined, "403 deve ocultar Equipamento usual");
            assertSilent();
            await page.change("tow-user-supplier", "sup-1");
            await page.change("tow-user-yard", "yard-1");
            await page.submit();
            assert.deepEqual(page.posts, [{ userId: "u-ana", fullName: "Ana Ativa", supplierId: "sup-1", yardId: "yard-1" }]);
          } else {
            assert.equal(page.dialog(), undefined);
            assert.equal(page.button(ACTION), undefined);
            assertSilent();
          }
          return;
        }

        assert.ok(page.dialog());
        if (failedRead) {
          const fieldId = equipment ? "tow-user-vehicle" : request.path === "/suppliers" ? "tow-user-supplier" : "tow-user-yard";
          assert.equal(propsOf(page.field(fieldId)!).disabled, true);
          assert.match(text(page.field(fieldId)!), /indisponível/i);
          assert.equal(propsOf(page.button("Registrar guincheiro")!).disabled, !equipment);
          const previousRequests = page.requests.filter((operation) => operation === request.operation).length;
          response.status = 200;
          await page.fire(page.button("Tentar de novo"), "onClick");
          assert.equal(page.requests.filter((operation) => operation === request.operation).length, previousRequests + 1);
          assert.equal(page.button("Tentar de novo"), undefined);
        }
        await page.change("tow-user-supplier", "sup-1");
        assert.match(text(page.field("tow-user-vehicle")!), /AAA1A11/);
      } finally { await page.unmount(); }
    });
  }
}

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

test("06d: Usuários tem um desenho só, qualquer que seja a escolha antiga; abre janela em paisagem e navega para Guincheiros após gravar", async () => {
  const { appearanceStorageKey } = await import("../src/modules/appearance/appearance.storage");
  const key = appearanceStorageKey(ORG, session.user.id)!;
  assert.ok(key, "chave de aparência por tenant e usuário");

  for (const app of ["A", "B", "C"] as const) {
    // Reusa mount ajustando preferência pessoal antes da montagem
    dom.storage.set(key, JSON.stringify({ usuarios: app }));
    const originalClear = dom.storage.clear.bind(dom.storage);
    dom.storage.clear = () => {
      originalClear();
      dom.storage.set(key, JSON.stringify({ usuarios: app }));
    };
    const page = await mount();
    dom.storage.clear = originalClear;
    try {
      const rootEl = elements(dom.doc.body, (el) => el.getAttribute("data-aparencia") === "B")[0];
      assert.ok(rootEl, `escolha antiga ${app}: Usuários monta o desenho único`);
      await page.openRow("Ana Ativa");
      const btn = page.button(ACTION);
      assert.ok(btn, `${app}: ação Usar como guincheiro visível`);
      await page.fire(btn, "onClick");
      const dlg = page.dialog();
      assert.ok(dlg, `${app}: modal aberto`);
      assert.match(dlg!.getAttribute("class") ?? "", /ui-modal--lg/, `${app}: modal Usar como guincheiro em paisagem (size=lg)`);
      await page.change("tow-user-supplier", "sup-1");
      await page.change("tow-user-yard", "yard-1");
      await page.submit();
      assert.equal(page.posts.length, 1, `${app}: 1 POST /tow-drivers/from-user`);
      assert.match(page.content(), /TELA GUINCHEIROS/, `${app}: redireciona para tela de destino após gravar`);
    } finally {
      await page.unmount();
    }
  }
});
