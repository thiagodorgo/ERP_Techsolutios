import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-USUARIO-CONVITE-EMAIL F5 — "Convite pendente"/"Convite vencido" na lista de Usuários (D-DONO-2712-CONVITE-VENCIDO-
// NA-LISTA). Tela REAL, provedores e hook reais; a rede é o único dublê.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: MiniDomElement });

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map(String).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { UsersPage } = await import("../src/modules/users/pages/UsersPage");
const { buildUsersAccessModel, joinUserAccess } = await import("../src/modules/users/users.appearance");
const { adaptUsersResponse, computeUserTotals, filterUsers, userSituation } = await import("../src/modules/users/users.adapter");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const base = { roles: ["manager"], manageable: true, createdAt: "2026-01-10T13:00:00.000Z" };
const user = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  ...base,
  id,
  name,
  email: `${id}@exemplo.invalid`,
  status: "active",
  ...extra,
});
const PEOPLE = [
  user("u-ana", "Ana Ativa"),
  user("u-pen", "Pedro Pendente", { invitationPending: true }),
  user("u-ven", "Vera Vencida", { invitationPending: true, invitationExpired: true }),
  user("u-ina", "Igor Inativo", { status: "inactive", invitationPending: true, invitationExpired: true }),
  user("u-mal", "Mara Malformada", { invitationPending: "true", invitationExpired: 1 }),
  user("u-fora", "Fabio Fora", { invitationPending: true, manageable: false }),
];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let people: readonly Record<string, unknown>[] = PEOPLE;
const calls: string[] = [];
let personalStatus: unknown = null;
const patches: { url: string; body: unknown }[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input).replace(/^.*\/api\/v1/, "");
  const method = init?.method ?? "GET";
  calls.push(`${method} ${url}`);
  if (method === "POST" && url === "/auth/users/u-ven/invite") {
    people = people.map((entry) => (entry.id === "u-ven" ? { ...entry, invitationExpired: false } : entry));
    return json(202, {});
  }
  if (url === "/users/personal-data-status" && personalStatus) return json(200, { data: personalStatus });
  if (method === "PATCH" && url.endsWith("/personal-data")) {
    patches.push({ url, body: JSON.parse(String(init!.body)) });
    personalStatus = [];
    return json(200, { data: {} });
  }
  if (/^\/users(\?|$)/.test(url)) return json(200, { data: people });
  return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
}) as typeof fetch;

const TENANT_ID = "org-convites";

async function mount(appearance: "A" | "B" | "C", permissions: string[] = ["users.read", "users.manage"], list: readonly Record<string, unknown>[] = PEOPLE) {
  people = list;
  calls.length = 0;
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Administrador"], permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Administrador", permissions, enabledModules: ["users"], scope: "tenant" }),
  );
  dom.storage.set(`techsol.aparencia.${TENANT_ID}.${mockSession.user.id}`, JSON.stringify({ usuarios: appearance }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/users"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(UsersPage))))));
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

const rows = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && hasClass(el, "pat-ab-row") && el.hasAttribute("aria-expanded"));
const rowOf = (container: MiniDomNode, name: string) => rows(container).find((el) => text(el).includes(name))!;
const buttons = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === label);
const invitesControl = (container: MiniDomNode) =>
  elements(container, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? "").startsWith("Convites a resolver"));

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  await act(async () => {
    (propsOf(el).onClick as (ev: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

const situationOfRow = (container: MiniDomNode, name: string) => (rowOf(container, name).getAttribute("aria-label") ?? "").split(" · ").pop();

test("adapter: ausente ou malformado é falso; vencido vence pendente, que vence ativo; inativo continua inativo", () => {
  const { items } = adaptUsersResponse({ data: PEOPLE });
  assert.deepEqual(items.map(userSituation), ["active", "invited", "expired", "inactive", "active", "invited"]);
  assert.deepEqual([items[4].invitationPending, items[4].invitationExpired], [false, false]);
  assert.deepEqual(items.map((item) => item.status), ["active", "active", "active", "inactive", "active", "active"], "o status gravado não muda");
  assert.deepEqual(filterUsers(items, { search: "", isActive: "active" }).map((item) => item.id), ["u-ana", "u-mal"]);
  const totals = computeUserTotals(items);
  assert.deepEqual([totals.ativos, totals.convidados, totals.inativos], [2, 3, 1]);
  const sources = { accesses: null, sessions: null };
  const now = new Date("2026-12-27T15:00:00.000Z");
  const model = buildUsersAccessModel(joinUserAccess(items, sources, now), sources, now);
  assert.deepEqual([model.active, model.inactive, model.invites, model.invitesExpired], [2, 1, 3, 1]);
  assert.deepEqual([model.profiles[0].count, model.profiles[0].active, model.profiles[0].invites], [6, 2, 3], "convite a resolver não é ativo nem inativo na barra por perfil");
});

test("nas três aparências: rótulos da lista e o filtro Convites a resolver", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const page = await mount(appearance);
    try {
      assert.equal(situationOfRow(page.container, "Ana Ativa"), "Ativo", appearance);
      assert.equal(situationOfRow(page.container, "Pedro Pendente"), "Convite pendente", appearance);
      assert.equal(situationOfRow(page.container, "Vera Vencida"), "Convite vencido", appearance);
      assert.equal(situationOfRow(page.container, "Igor Inativo"), "Inativo", appearance);
      assert.equal(situationOfRow(page.container, "Mara Malformada"), "Ativo", appearance);

      const [control] = invitesControl(page.container);
      assert.ok(control, `${appearance}: falta Convites a resolver`);
      assert.match(control.getAttribute("aria-label") ?? "", /^Convites a resolver: 3 /, appearance);
      await press(control);
      assert.deepEqual(rows(page.container).map((row) => (row.getAttribute("aria-label") ?? "").split(" · ")[0]).sort(), ["Fabio Fora", "Pedro Pendente", "Vera Vencida"], appearance);
    } finally {
      await page.unmount();
    }
  }
});

test("Reenviar convite no detalhe: só pendente ou vencido, de quem pode mexer, com users.manage", async () => {
  const page = await mount("A");
  try {
    const expected: Record<string, number> = { "Ana Ativa": 0, "Pedro Pendente": 1, "Vera Vencida": 1, "Igor Inativo": 0, "Fabio Fora": 0 };
    for (const [name, count] of Object.entries(expected)) {
      await press(rowOf(page.container, name));
      assert.equal(buttons(page.container, "Reenviar convite").length, count, name);
    }
    // O convite pendente não troca o botão de acesso: a situação gravada segue ativa.
    await press(rowOf(page.container, "Pedro Pendente"));
    assert.equal(buttons(page.container, "Desativar acesso").length, 1);
  } finally {
    await page.unmount();
  }
  const reader = await mount("A", ["users.read"]);
  try {
    await press(rowOf(reader.container, "Vera Vencida"));
    assert.equal(buttons(reader.container, "Reenviar convite").length, 0);
  } finally {
    await reader.unmount();
  }
});

test("depois do envio a lista é recarregada e a linha passa de vencido para pendente", async () => {
  const page = await mount("A");
  try {
    await press(rowOf(page.container, "Vera Vencida"));
    await press(buttons(page.container, "Reenviar convite")[0]);
    const listBefore = calls.filter((call) => call.startsWith("GET /users")).length;
    const confirm = buttons(page.container, "Reenviar convite");
    await press(confirm[confirm.length - 1]);
    assert.equal(calls.filter((call) => call === "POST /auth/users/u-ven/invite").length, 1);
    assert.equal(calls.filter((call) => call.startsWith("GET /users")).length, listBefore + 1);
    assert.match(text(page.container), /Convite reenviado para u-ven@exemplo\.invalid/);
    assert.equal(situationOfRow(page.container, "Vera Vencida"), "Convite pendente");
  } finally {
    await page.unmount();
  }
});

test("sem convite a resolver não há cartão nem item, em nenhuma aparência", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const plain = await mount(appearance, ["users.read", "users.manage"], [PEOPLE[0], PEOPLE[3]]);
    try {
      assert.equal(invitesControl(plain.container).length, 0, appearance);
      assert.doesNotMatch(text(plain.container), /Convites a resolver/, appearance);
    } finally {
      await plain.unmount();
    }
  }
});

test("F11 prazo de 48 horas na linha; completar só com editavelSemLogin=true e envia só o que falta", async () => {
  personalStatus = [
    { userId: "u-ana", falta: ["cpf", "phone"], editavelSemLogin: true, prazoEm: null, bloqueado: false },
    { userId: "u-pen", falta: ["cpf"], editavelSemLogin: false, prazoEm: new Date(Date.now() + 10 * 3_600_000).toISOString(), bloqueado: false },
    { userId: "u-ven", falta: ["phone"], editavelSemLogin: false, prazoEm: new Date(Date.now() - 3_600_000).toISOString(), bloqueado: true },
  ];
  const page = await mount("A");
  try {
    assert.match(text(rowOf(page.container, "Pedro Pendente")), /Restam 10 h/);
    assert.match(text(rowOf(page.container, "Vera Vencida")), /Prazo vencido/);
    assert.doesNotMatch(text(rowOf(page.container, "Ana Ativa")), /Restam|Prazo vencido/);
    await press(rowOf(page.container, "Pedro Pendente"));
    assert.equal(buttons(page.container, "Completar dados").length, 0);
    await press(rowOf(page.container, "Ana Ativa"));
    assert.match(text(page.container), /Faltam: CPF, Celular\. O prazo de 48 horas começa no primeiro acesso\./);
    await press(buttons(page.container, "Completar dados")[0]);
    const input = (name: string) => elements(dom.doc.body, (el) => el.localName === "input" && el.getAttribute("id") === `complete-personal-${name}`)[0]!;
    await act(async () => (propsOf(input("phone")).onChange as (ev: unknown) => void)({ target: { value: "11987654321" } }));
    const form = elements(dom.doc.body, (el) => el.localName === "form")[0]!;
    await act(async () => (propsOf(form).onSubmit as (ev: unknown) => void)({ preventDefault() {} }));
    await settle();
    assert.deepEqual(patches, [{ url: "/users/u-ana/personal-data", body: { phone: "11987654321" } }]);
    assert.match(text(page.container), /Dados pessoais salvos\./);
  } finally {
    personalStatus = null;
    await page.unmount();
  }
});
