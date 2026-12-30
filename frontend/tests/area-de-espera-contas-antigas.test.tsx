import assert from "node:assert/strict";
import test from "node:test";
import { elements, hasClass, installMiniDom, MiniDomElement, propsOf, text } from "./helpers/mini-dom";

// M11-09b (fila e ficha da conta antiga) e M05-05 F4 (marca Teste e recusa da decisão). Moldes das respostas do servidor.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: MiniDomElement });
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { LegacyHoldsPage } = await import("../src/modules/legacy-archive/pages/LegacyHoldsPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const perms = ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve", "payouts:reconcile", "audit.read"];
const ID = "0a000000-0000-4000-8000-000000000001";
const YARD = "0b000000-0000-4000-8000-000000000001";
const sheet = {
  reconciliationId: ID, status: "blocked_historical", reason: "permission_mapping_unresolved", legacyProfile: "7", lastActivityAt: "2025-03-02T10:00:00.000Z",
  mappingVersion: "v1", mappingIssue: null, legacyYard: null, legacySector: null, suggestedRoleKeys: ["legacy_yard_operator"],
  permissions: ["impound:read", "screen:patios.processes"], withheldCapabilities: ["F10"], yards: [{ id: YARD, name: "Pátio Exemplo" }],
  version: "a".repeat(64), canApprove: true, name: "Pessoa Exemplo", approvedAt: null,
};

async function mount(options: { role?: string; approveStatus?: number; approveReason?: string } = {}) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-teste" }, user: { ...mockSession.user, permissions: perms, backendRoles: [options.role ?? "tenant_admin"] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-teste", tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
    role: "Administrador", permissions: perms, enabledModules: ["patios"], scope: "tenant",
  }));
  const posts: { url: string; body: unknown }[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    if (init?.method === "POST") {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      if (url.includes("/issues/")) return json({ error: { reason: "test_recipient_archive_proof_required", message: "x" } }, 409);
      if (url.endsWith("/approve")) {
        return options.approveStatus ? json({ error: { reason: options.approveReason, message: "x" } }, options.approveStatus)
          : json({ data: { userId: "u", approvalId: "a", status: "active", invitationStatus: "failed" } });
      }
      return json({ data: { invitationStatus: "sent" } });
    }
    if (url === "/legacy-import/user-reactivations") return json({ data: { items: [{ id: ID, legacy_profile_key: "7", last_activity_at: sheet.lastActivityAt, reason: sheet.reason }], next: null } });
    if (url === `/legacy-import/user-reactivations/${ID}`) return json({ data: sheet });
    if (url.endsWith("/screen-access")) return json({ data: { target: { state: "active" }, screens: [{ screenId: "patios.processes", label: "Liberações", moduleLabel: "Pátios", adjustable: true, default: "open", result: "open", adjustment: "none", adjustmentId: null, adjustmentExpiresAt: null, blockedByAction: false }] } });
    if (url.startsWith("/legacy-import/issues")) return json({ data: [{ id: "iss-1", importBatchId: "l", sourceTable: "patio_split", issueCode: "M05_E02", severity: "blocking", state: "open", reason: "recebedor", resolutionNote: null, resolvedBy: null, resolvedAt: null, createdAt: "2026-06-01T12:00:00.000Z", archiveRecordId: null }] });
    return json({ items: [] });
  };
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const settle = async () => { for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); }); };
  await act(async () => {
    root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(LegacyHoldsPage))))));
  });
  await settle();
  const all = () => elements(container, () => true);
  const buttons = (name: string) => all().filter((el) => el.localName === "button" && (el.getAttribute("aria-label") ?? text(el).trim()) === name);
  const click = async (name: string) => { const [button] = buttons(name); assert.ok(button, `botão ${name}`); await act(async () => button.click()); await settle(); };
  const rowClick = async (match: (label: string) => boolean) => {
    const [row] = all().filter((el) => hasClass(el, "pat-ab-row") && match(el.getAttribute("aria-label") ?? text(el)));
    assert.ok(row);
    await act(async () => row.click());
    await settle();
  };
  const typeIn = async (formClass: string, value: string) => {
    const [form] = all().filter((el) => hasClass(el, formClass));
    const [input] = elements(form, (el) => el.localName === "input" && (propsOf(el).type ?? "text") === "text");
    await act(async () => (propsOf(input).onChange as (e: { target: { value: string } }) => void)({ target: { value } }));
  };
  const checkYard = async () => {
    const [box] = all().filter((el) => el.localName === "input" && propsOf(el).type === "checkbox");
    await act(async () => (propsOf(box).onChange as (e: { target: { checked: boolean } }) => void)({ target: { checked: true } }));
  };
  const submit = async () => {
    const [form] = all().filter((el) => hasClass(el, "contas-antigas__decisao"));
    await act(async () => (propsOf(form).onSubmit as (e: { preventDefault(): void }) => void)({ preventDefault() {} }));
    await settle();
  };
  return {
    buttons, click, rowClick, typeIn, checkYard, submit, posts, settle, all, content: () => text(container),
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); },
  };
}

test("Contas antigas · só o administrador da empresa vê o botão", async () => {
  for (const [role, count] of [["tenant_admin", 1], ["manager", 0]] as const) {
    const page = await mount({ role });
    try { assert.equal(page.buttons("Contas antigas").length, count, role); }
    finally { await page.unmount(); }
  }
});

test("Contas antigas · ficha com retenções; aprovar exige decidir tudo, pátio, motivo e confirmação", async () => {
  const page = await mount();
  try {
    await page.click("Contas antigas");
    await page.rowClick((label) => label.startsWith("Conta 1"));
    assert.match(page.content(), /Pessoa Exemplo/);
    assert.match(page.content(), /Consulta de documentos fiscais retida/);
    assert.match(page.content(), /Ainda não aprovada/);
    assert.match(page.content(), /Abrir a tela Liberações/);
    await page.submit();
    assert.match(page.content(), /faltam 2/);
    await page.click("Aprovar todas");
    await page.submit();
    assert.match(page.content(), /ao menos um pátio/);
    await page.checkYard();
    await page.submit();
    assert.match(page.content(), /Informe o motivo/);
    await page.click("Negar: Abrir a tela Liberações");
    await page.typeIn("contas-antigas__decisao", " Volta ao quadro ");
    await page.submit();
    assert.deepEqual(page.posts, [], "nada vai antes de confirmar");
    await page.click("Confirmar");
    assert.deepEqual(page.posts[0].body, {
      version: "a".repeat(64), reason: "Volta ao quadro", yardIds: [YARD],
      permissions: [{ key: "impound:read", decision: "approved" }, { key: "screen:patios.processes", decision: "denied" }],
    });
    assert.match(page.content(), /o convite não saiu/);
    await page.click("Reenviar convite");
    assert.match(page.content(), /Convite enviado/);
    assert.equal(typeof (page.posts[1].body as { requestId: string }).requestId, "string");
  } finally { await page.unmount(); }
});

test("Contas antigas · a recusa do servidor vira mensagem em português", async () => {
  const page = await mount({ approveStatus: 409, approveReason: "legacy_user_self_reactivation" });
  try {
    await page.click("Contas antigas");
    await page.rowClick((label) => label.startsWith("Conta 1"));
    await page.click("Aprovar todas");
    await page.checkYard();
    await page.typeIn("contas-antigas__decisao", "Teste");
    await page.submit();
    await page.click("Confirmar");
    assert.match(page.content(), /não pode reativar a própria conta/);
  } finally { await page.unmount(); }
});

test("Área de espera · marca Teste e recusa sem prova do acervo", async () => {
  const page = await mount();
  try {
    assert.match(page.content(), /Teste/);
    await page.rowClick((label) => label.includes("Recebedor de teste"));
    assert.match(page.content(), /preservado e fora dos totais/);
    await page.click("Resolver");
    const [area] = page.all().filter((el) => el.localName === "textarea");
    await act(async () => (propsOf(area).onChange as (e: { target: { value: string } }) => void)({ target: { value: "Conferido" } }));
    await page.click("Registrar decisão");
    assert.match(page.content(), /O acervo não comprova/);
  } finally { await page.unmount(); }
});
