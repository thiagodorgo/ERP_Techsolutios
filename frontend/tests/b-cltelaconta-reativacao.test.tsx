import assert from "node:assert/strict";
import test from "node:test";

import { elements, hasClass, installMiniDom, propsOf, serialize, text, type MiniDomElement } from "./helpers/mini-dom";

// M11-09 — reativação de contas antigas: quem vê, o que a tela manda e o que ela nunca presume.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { LegacyReactivationPage } = await import("../src/modules/legacy-reactivation/LegacyReactivationPage");
const { reactivationPermissionLabel, reactivationRoleLabel } = await import("../src/modules/legacy-reactivation/reactivation.labels");
const { buildSidebarNav, canReactivateLegacyAccounts, REACTIVATION_PATH } = await import("../src/layouts/appSidebarNav");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");
const { LEGACY_ACCESS_ROLE_PERMISSIONS } = await import("../../src/modules/core-saas/permissions/legacy-access.catalog");

const READ = ["legacy_import:read", "legacy_import:read_holds"];
const ALL = [...READ, "legacy_import:hold_resolve"];
const ID = "11111111-1111-4111-8111-111111111111";
const YARD = "22222222-2222-4222-8222-222222222222";

test("toda permissão que o perfil antigo pode sugerir tem nome próprio em português", () => {
  const keys = [...new Set(Object.values(LEGACY_ACCESS_ROLE_PERMISSIONS).flat())];
  const labels = keys.map(reactivationPermissionLabel);
  assert.deepEqual(keys.filter((key, i) => labels[i]!.includes("sem nome") || labels[i]!.includes(key)), []);
  const repeated = keys.filter((_, i) => labels.indexOf(labels[i]!) !== i).map(reactivationPermissionLabel);
  assert.deepEqual(repeated, [], "duas permissões com o mesmo nome não se decidem separadamente");
  assert.deepEqual(Object.keys(LEGACY_ACCESS_ROLE_PERMISSIONS).filter((key) => key !== "legacy_unit_authority_manager" && reactivationRoleLabel(key).includes("sem nome")), []);
});

test("menu e predicado: só o administrador da empresa com as duas chaves de leitura", () => {
  assert.equal(canReactivateLegacyAccounts(READ, ["tenant_admin"]), true);
  assert.equal(canReactivateLegacyAccounts(READ, ["manager"]), false);
  assert.equal(canReactivateLegacyAccounts(READ, undefined), false);
  assert.equal(canReactivateLegacyAccounts(["legacy_import:read"], ["tenant_admin"]), false);
  const paths = (roles: string[], permissions: string[]) =>
    buildSidebarNav(["Administrador"], new Set(), null, [], {
      backendRoles: roles,
      permissions,
      menu: { items: [], governedPaths: [], enabledModules: [] },
    }).flatMap((group) => group.items.map((item) => item.path));
  assert.ok(paths(["tenant_admin"], READ).includes(REACTIVATION_PATH));
  assert.ok(!paths(["manager"], READ).includes(REACTIVATION_PATH));
  assert.ok(!paths(["tenant_admin"], []).includes(REACTIVATION_PATH));
});

type Call = { readonly method: string; readonly url: string; readonly body?: unknown };
const calls: Call[] = [];
let approveReply: () => Response = () => json(200, { data: { invitationStatus: "failed" } });
const sentReply = () => json(200, { data: { invitationStatus: "sent" } });
let resendReply = sentReply;
let version = "a".repeat(64);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (url.endsWith("/approve")) return approveReply();
  if (url.endsWith("/resend-invitation")) return resendReply();
  if (url.endsWith(`/user-reactivations/${ID}`)) {
    return json(200, {
      data: {
        reconciliationId: ID, status: "blocked_historical", reason: "outside_activity_window", legacyProfile: "7", lastActivityAt: null,
        mappingIssue: null, legacyYard: null, legacySector: null, suggestedRoleKeys: ["legacy_consultation"],
        permissions: ["yard:read", "teams:read"], withheldCapabilities: [], yards: [{ id: YARD, name: "Pátio Norte" }],
        version, canApprove: true, name: "Conta Exemplo", approvedAt: null,
      },
    });
  }
  if (url.includes("/user-reactivations")) {
    return json(200, { data: { items: [{ id: ID, name: "Conta Exemplo", legacy_profile_key: "7", last_activity_at: null, reason: "outside_activity_window" }], next: null } });
  }
  throw new Error(`rota não prevista: ${url}`);
}) as typeof fetch;

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

async function mount(permissions: readonly string[] = ALL) {
  dom.storage.clear();
  calls.length = 0;
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Pátio Sul", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Campo",
    role: "Administrador", permissions: [...permissions], enabledModules: ["legacy-import"], scope: "tenant",
  }));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(LegacyReactivationPage)))) as never); });
  await settle();
  return { container, html: () => serialize(container), unmount: () => act(async () => root.unmount()) };
}

const find = (root: MiniDomElement, match: (el: MiniDomElement) => boolean) => {
  const found = elements(root, match);
  assert.ok(found.length > 0, "elemento não encontrado");
  return found;
};
const event = (target: MiniDomElement, value = "") => ({ preventDefault() {}, stopPropagation() {}, currentTarget: target, target: { ...target, value } });
async function fire(target: MiniDomElement, prop: "onClick" | "onChange" | "onSubmit", value = "") {
  const handler = propsOf(target)[prop] as ((e: unknown) => void) | undefined;
  assert.ok(typeof handler === "function", `sem ${prop}`);
  await act(async () => { handler!(event(target, value)); });
  await settle();
}
const openRow = async (page: { container: MiniDomElement }) =>
  fire(find(page.container, (el) => el.localName === "tr" && text(el).includes("Sem uso recente"))[0]!, "onClick");
const radios = (page: { container: MiniDomElement }) => find(page.container, (el) => el.localName === "input" && propsOf(el).type === "radio");
const submitButton = (page: { container: MiniDomElement }) =>
  find(page.container, (el) => el.localName === "button" && text(el).includes("Aprovar e enviar convite"))[0]!;
const form = (page: { container: MiniDomElement }) => find(page.container, (el) => el.localName === "form")[0]!;

async function fill(page: { container: MiniDomElement }, decideAll: boolean) {
  await openRow(page);
  const inputs = radios(page);
  assert.ok(inputs.every((el) => propsOf(el).checked === false), "nada nasce marcado");
  await fire(inputs[0]!, "onChange"); // 1ª permissão: permitir
  if (decideAll) await fire(radios(page)[3]!, "onChange"); // 2ª: negar
  await fire(find(page.container, (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0]!, "onChange");
  await fire(find(page.container, (el) => el.localName === "textarea")[0]!, "onChange", "Voltou a trabalhar no pátio");
}

test("linha sem botão abre a ficha; aprovar exige todas as decisões e manda exatamente o escolhido", async () => {
  const page = await mount();
  try {
    assert.equal(elements(page.container, (el) => el.localName === "tr").flatMap((row) => elements(row, (el) => el.localName === "button")).length, 0);
    assert.match(text(find(page.container, (el) => el.localName === "tr" && text(el).includes("Sem uso recente"))[0]!), /^Conta Exemplo/, "o nome vem na primeira coluna");
    await fill(page, false);
    assert.match(page.html(), /Falta decidir 1 permissão\./);
    assert.equal(propsOf(submitButton(page)).disabled, true, "falta decidir uma permissão");
    await fire(form(page), "onSubmit");
    assert.equal(calls.filter((call) => call.method === "POST").length, 0);
    await fire(radios(page)[3]!, "onChange");
    assert.equal(propsOf(submitButton(page)).disabled, false);
    await fire(form(page), "onSubmit");
    const post = calls.find((call) => call.url.endsWith("/approve"));
    assert.deepEqual(post?.body, {
      version, reason: "Voltou a trabalhar no pátio", yardIds: [YARD],
      permissions: [{ key: "yard:read", decision: "approved" }, { key: "teams:read", decision: "denied" }],
    });
    assert.match(page.html(), /o convite não saiu/);
    const resendButton = () =>
      find(page.container, (el) => el.localName === "button" && text(el).includes("Enviar o convite de novo"))[0]!;
    resendReply = () => json(500, { error: { code: "ERR", message: "erro de teste" } });
    await fire(resendButton(), "onClick");
    const inviteNotice = find(page.container, (el) => hasClass(el, "ui-alert") && text(el).includes("o convite não saiu"))[0]!;
    assert.ok(find(inviteNotice, (el) => el.getAttribute("role") === "alert"));
    const invalidChildren = elements(inviteNotice, (el) => el.localName === "p")
      .flatMap((paragraph) => elements(paragraph, (el) => el.localName === "div" || el.localName === "p"));
    assert.deepEqual(invalidChildren.map((el) => el.localName), [], "o aviso de convite tem HTML válido");
    resendReply = sentReply;
    await fire(resendButton(), "onClick");
    assert.match(page.html(), /Convite enviado por e-mail/);
  } finally {
    resendReply = sentReply;
    await page.unmount();
  }
});

test("ficha mudou no servidor: recusa em português, ficha relida e escolhas apagadas", async () => {
  approveReply = () => json(409, { error: { code: "CONFLICT", reason: "legacy_user_sheet_changed", message: "x" } });
  const page = await mount();
  try {
    await fill(page, true);
    const before = calls.filter((call) => call.url.endsWith(`/user-reactivations/${ID}`)).length;
    version = "b".repeat(64);
    await fire(form(page), "onSubmit");
    assert.equal(calls.filter((call) => call.url.endsWith(`/user-reactivations/${ID}`)).length, before + 1);
    assert.ok(radios(page).every((el) => propsOf(el).checked === false), "escolhas da versão velha não sobrevivem");
    assert.equal(propsOf(submitButton(page)).disabled, true);
  } finally {
    await page.unmount();
  }
});

test("sem a chave de decisão: a ficha é só leitura e nenhum POST sai", async () => {
  const page = await mount(READ);
  try {
    await openRow(page);
    assert.match(page.html(), /Somente leitura/);
    assert.equal(elements(page.container, (el) => el.localName === "input" && propsOf(el).type === "radio").length, 0);
    assert.equal(calls.filter((call) => call.method === "POST").length, 0);
  } finally {
    await page.unmount();
  }
});
