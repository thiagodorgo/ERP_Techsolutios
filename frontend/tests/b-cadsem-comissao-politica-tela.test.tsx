// F18 — "Nova política de comissão": só para quem administra políticas, nasce completa e a recusa aparece no campo.
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { RemuneracoesPage } = await import("../src/modules/finance/commissions/pages/RemuneracoesPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;

async function settle() {
  for (let i = 0; i < 8; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

async function mount(permissions: string[], refusal?: { status: number; reason: string }) {
  dom.storage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-1", tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard"], scope: "tenant",
  }));
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if ((init?.method ?? "GET") !== "GET") {
      sent.push({ path: String(input), body: JSON.parse(String(init?.body)) });
      return refusal ? json({ error: { code: "X", reason: refusal.reason, message: "refused" } }, refusal.status) : json({ data: {} }, 201);
    }
    if (String(input).includes("/yards")) return json({ data: [{ id: "patio-1", name: "Pátio Central" }] });
    return json({ data: [] });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const panel = h(RemuneracoesPage);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, panel))))));
  await settle();
  return { container: container as unknown as MiniDomNode, sent, unmount: () => act(async () => root.unmount()) };
}

const all = (container: MiniDomNode, tag: string) => elements(container, (el) => el.localName === tag);
async function open(container: MiniDomNode, label: string) {
  const target = all(container, "button").find((el) => text(el).trim() === label)!;
  await act(async () => (propsOf(target).onClick as () => void)());
  await settle();
}
async function fill(container: MiniDomNode, label: string, value: string) {
  const field = all(container, "label").find((el) => text(el).trim().startsWith(label));
  assert.ok(field, `campo ${label}`);
  const control = elements(field, (el) => el.localName === "input" || el.localName === "select")[0]!;
  await act(async () => (propsOf(control).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
}
async function save(form: MiniDomNode) {
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}


async function scope(container: MiniDomNode, value: "tenant" | "yard") {
  const radio = elements(container, (el) => el.localName === "input" && propsOf(el).type === "radio" && propsOf(el).value === value)[0]!;
  await act(async () => (propsOf(radio).onChange as () => void)());
  await settle();
}
const buttons = (container: MiniDomNode) => all(container, "button").map((el) => text(el).trim());

test("quem não administra políticas não vê o botão", async () => {
  const screen = await mount(["commissions:read"]);
  assert.ok(!buttons(screen.container).includes("Nova política de comissão"));
  await screen.unmount();
});

test("política incompleta não é enviada; completa de um pátio é enviada como rascunho", async () => {
  const screen = await mount(["commissions:read", "commissions:manage_policy"]);
  await open(screen.container, "Nova política de comissão");
  const form = () => all(screen.container, "form").find((el) => text(el).includes("Criar política"))!;
  await save(form());
  assert.equal(screen.sent.length, 0);
  for (const message of [/Informe o nome da política/, /vale para a empresa ou para um pátio/, /Informe a área de atuação/, /Informe o início da vigência/]) {
    assert.match(text(screen.container), message);
  }
  await fill(screen.container, "Nome", "Guincho noturno");
  await scope(screen.container, "yard");
  await fill(screen.container, "Pátio", "patio-1");
  await fill(screen.container, "Área de atuação", "field_services");
  await fill(screen.container, "Início da vigência", "2026-12-28");
  await save(form());
  assert.deepEqual(screen.sent[0]?.body, { name: "Guincho noturno", scope: "yard", yardId: "patio-1", vertical: "field_services", effectiveFrom: "2026-12-28" });
  assert.match(text(screen.container), /foi salva como rascunho/);
  await screen.unmount();
});

test("nome repetido aparece no campo, sem código interno", async () => {
  const screen = await mount(["commissions:read", "commissions:manage_policy"], { status: 409, reason: "policy_name_exists" });
  await open(screen.container, "Nova política de comissão");
  await fill(screen.container, "Nome", "Guincho");
  await scope(screen.container, "tenant");
  await fill(screen.container, "Área de atuação", "field_services");
  await fill(screen.container, "Início da vigência", "2026-12-28");
  await save(all(screen.container, "form").find((el) => text(el).includes("Criar política"))!);
  assert.match(text(screen.container), /Já existe uma política com este nome/);
  assert.doesNotMatch(text(screen.container), /policy_|refused/);
  await screen.unmount();
});
