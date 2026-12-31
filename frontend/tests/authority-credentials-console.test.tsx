import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M09-02 (02b), T-02B-01 e T-02B-02 — a tela "Credenciais da autoridade" MONTADA, com um servidor de mentira que
// segue o contrato de /authority-credentials. Dados sintéticos.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
let confirmAnswer = true;
(dom.win as unknown as { confirm: () => boolean }).confirm = () => confirmAnswer;

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthorityCredentialsPage } = await import("../src/modules/registry/authority-credentials/pages/AuthorityCredentialsPage");

type Json = Record<string, unknown>;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const credential = (id: string, name: string, extra: Json = {}): Json => ({
  id, authorityName: "Órgão A", username: name.toLowerCase().replace(/ /g, "."), agentName: name, authorityUnitId: "u-a",
  authorityUnitName: "Delegacia Centro", authorityUnitYard: { name: "Pátio Norte", active: true }, status: "ACTIVE",
  canUploadPhotos: false, agentEmail: "agente@exemplo.test", agentPhone: null, accessStatus: "PASSWORD_SET",
  createdAt: "2026-12-20T15:00:00.000Z", updatedAt: "2026-12-21T15:00:00.000Z", ...extra,
});

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let credentials: Json[] = [];
let reading: "ok" | "offline" | "hold" = "ok";
let gets = 0;
let writes: string[] = [];
let partnerAccess = 403;
let partnerReads = 0;
let partnerRows: Json[] = [];
let partnerWrites: Json[] = [];
const partnerPath = "/external-consultation-credentials";
const fixtureAccess = "credencial-sintetica-de-uso-unico";

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menu = fixtureMenuResponse(input, init?.method);
  if (menu) return menu;
  const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
  if (path === partnerPath || path === partnerPath + "/partner-demo/revoke") {
    if (init?.method !== "POST") {
      partnerReads++;
      if (partnerAccess === 0) return new Promise<Response>(() => undefined);
      return reply(partnerAccess, { data: partnerRows });
    }
    const input = JSON.parse(String(init.body)) as Json;
    partnerWrites.push(input);
    if (path === partnerPath) {
      const row = { ...input, id: "partner-demo", status: "Ativa", createdAt: "2026-12-29T14:30:00Z" };
      partnerRows = [row];
      return reply(201, { data: { ...row, accessKey: fixtureAccess } });
    }
    const row = { ...partnerRows[0], status: "Cancelada", revokeReason: input.reason };
    partnerRows = [row];
    return reply(200, { data: row });
  }
  if (init?.method === "POST") {
    writes.push(path);
    const [, , id, name] = path.split("/");
    const found = credentials.find((item) => item.id === id)!;
    const next = { ...found, ...(name === "suspend" ? { status: "SUSPENDED" } : name === "reactivate" ? { status: "ACTIVE" } : name === "revoke" ? { status: "REVOKED" } : {}) };
    credentials = credentials.map((item) => (item.id === id ? next : item));
    return reply(200, { data: next });
  }
  if (path !== "/authority-credentials") return reply(200, { data: [] });
  gets += 1;
  if (reading === "hold") return new Promise<Response>(() => undefined);
  if (reading === "offline") throw new TypeError("Failed to fetch");
  return reply(200, { data: credentials });
}) as typeof fetch;

const ALL = ["authority_credentials:manage", "screen:registry.authorityCredentials"];
async function mount(scene: { permissions?: string[]; credentials?: Json[]; reading?: typeof reading; partnerAccess?: number; backendRole?: string } = {}) {
  const permissions = scene.permissions ?? ALL;
  credentials = scene.credentials ?? []; reading = scene.reading ?? "ok"; gets = 0; writes = []; confirmAnswer = true;
  partnerAccess = scene.partnerAccess ?? 403; partnerReads = 0; partnerRows = []; partnerWrites = [];
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-a" }, user: { ...mockSession.user, roles: ["tenant_admin"], backendRoles: scene.backendRole ? [scene.backendRole] : undefined, permissions } } as never);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-a", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "", branchName: "", role: "Administração", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as never);
  await act(async () => {
    root.render(<MemoryRouter initialEntries={["/cadastros/credenciais-autoridade"]}><AuthProvider><TenantProvider><PermissionProvider><AuthorityCredentialsPage /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>);
  });
  await settle();
  return async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); };
}

const body = () => dom.doc.body as unknown as MiniDomElement;
const all = (match: (el: MiniDomElement) => boolean) => elements(body(), match);
const named = (label: string) => (el: MiniDomElement) => el.localName === "button" && (text(el).trim() === label || el.getAttribute("aria-label") === label);
const says = (phrase: string) => assert.ok(text(body()).includes(phrase), `esperava "${phrase}" em: ${text(body())}`);
const press = (el: MiniDomElement) => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
const click = async (label: string) => { const found = all(named(label))[0]; assert.ok(found, `botão ${label}: ${text(body())}`); await act(async () => press(found)); await settle(); };
const rows = () => all((el) => el.localName === "tr" && typeof propsOf(el).onClick === "function");
const openRow = async (name: string) => { const found = rows().find((row) => text(row).includes(name)); assert.ok(found, `linha ${name}`); await act(async () => press(found)); await settle(); };

test("T-02B-01 — carregando, vazio, erro com nova tentativa e paginação", async () => {
  let unmount = await mount({ reading: "hold" });
  says("Carregando");
  await unmount();

  unmount = await mount();
  says("Nenhuma credencial cadastrada");
  await unmount();

  unmount = await mount({ reading: "offline" });
  says("Não foi possível carregar as credenciais");
  reading = "ok";
  credentials = [credential("c-1", "Ana Souza")];
  await click("Tentar novamente");
  says("Ana Souza");
  await unmount();

  unmount = await mount({ credentials: Array.from({ length: 30 }, (_, i) => credential(`c-${i}`, `Agente ${String(i).padStart(2, "0")}`)) });
  assert.ok(rows().length > 0 && rows().length < 30, `página, não a lista inteira: ${rows().length}`);
  says("30 registro(s)");
  await unmount();
});

test("T-02B-01 — suspender, reativar, revogar e enviar nova senha chamam o serviço e atualizam a linha", async () => {
  const unmount = await mount({ credentials: [credential("c-1", "Ana Souza")] });
  await openRow("Ana Souza");

  confirmAnswer = false;
  await click("Suspender");
  assert.deepEqual(writes, [], "sem confirmar, nada é enviado");
  confirmAnswer = true;

  await click("Enviar link de nova senha");
  says("Link enviado");
  await click("Suspender");
  says("Suspensa");
  await click("Reativar");
  says("Ativa");
  await click("Revogar");
  says("Revogada definitivamente");
  assert.deepEqual(writes, ["access-link", "suspend", "reactivate", "revoke"].map((name) => `/authority-credentials/c-1/${name}`));
  assert.equal(all(named("Reativar")).length + all(named("Revogar")).length, 0, "revogada não tem ação");
  await unmount();
});

test("os filtros avançados mantêm quatro indicadores e filtram os registros já carregados", async () => {
  const unmount = await mount({ credentials: [credential("c-1", "Agente com foto", { canUploadPhotos: true }), credential("c-2", "Agente sem foto")] });
  try {
    await click("Filtrar");
    const cards = all((el) => el.getAttribute("class")?.split(" ").includes("pat-kpi") === true);
    assert.equal(cards.length, 4);
    const reads = gets;
    await click("Com envio de foto (1)");
    assert.equal(rows().length, 1);
    assert.match(text(rows()[0]!), /Agente com foto/);
    assert.equal(gets, reads);
  } finally {
    await unmount();
  }
});

test("T-02B-02 — ações e cadastro só existem com a permissão de gerir; sem ela nada é lido", async () => {
  const semGrant = await mount({ permissions: ["screen:registry.authorityCredentials", "authority_units:read", "yard:read"], credentials: [credential("c-1", "Ana Souza")] });
  says("Acesso não permitido");
  assert.equal(gets, 0);
  assert.equal(rows().length, 0);
  for (const label of ["Nova credencial", "Suspender", "Revogar"]) assert.equal(all(named(label)).length, 0, label);
  await semGrant();

  const comGrant = await mount({ credentials: [credential("c-1", "Ana Souza")] });
  assert.equal(all(named("Nova credencial")).length, 1);
  await openRow("Ana Souza");
  assert.equal(all(named("Suspender")).length, 1);
  await comGrant();
});

test("T-E02 — a matrícula, a unidade e a situação vêm da credencial selecionada na barra lateral", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const unmount = await mount({ credentials: [
    { ...credential("cred-a", "Pessoa Cadastro"), username: "cadastro", registrationNumber: "M-2701", authorityUnitName: "Delegacia Norte", status: "SUSPENDED" },
    { ...credential("cred-b", "Pessoa Outra"), username: "cadastro-aux", registrationNumber: "M-2702", authorityUnitName: "Delegacia Sul" },
  ] });
  try {
    const results = await findPaletteItems("Pessoa Cadastro");
    assert.deepEqual(results.map(({ id }) => id), ["cred-a"]);
    await act(async () => results[0]!.open());
    await settle();
    assert.equal(rows().length, 1);
    says("MatrículaM-2701");
    says("UnidadeDelegacia Norte");
    says("Suspensa");
    assert.doesNotMatch(text(body()), /M-2702|Matrículacred-a/);
  } finally {
    await unmount();
  }
});

test("T-06E-04: administrador autorizado emite, vê o acesso uma vez e cancela credencial de parceiro", async () => {
  const unmount = await mount({ backendRole: "tenant_admin", partnerAccess: 200 });
  const change = async (name: string, value: string) => {
    const field = all((el) => el.localName === "input" && propsOf(el).name === name)[0];
    assert.ok(field, name);
    await act(async () => (propsOf(field).onChange as (event: unknown) => void)({ target: { value } }));
  };
  const submit = async () => {
    const form = all((el) => el.localName === "form")[0];
    assert.ok(form);
    await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    await settle();
  };

  try {
    assert.ok(!all(named("Nova credencial de parceiro")).length);
    await click("Parceiros");
    await click("Nova credencial de parceiro");
    await change("partnerName", "Parceiro sintético");
    await change("partnerCnpj", "11222333000181");
    await submit();
    assert.deepEqual(partnerWrites, [{ partnerName: "Parceiro sintético", partnerCnpj: "11222333000181" }]);
    assert.ok(text(body()).includes(fixtureAccess));
    await click("Fechar");
    assert.ok(!text(body()).includes(fixtureAccess));

    says("11.222.333/0001-81");
    await openRow("Parceiro sintético");
    says("Criada em");
    says("29/12/2026");
    await click("Cancelar credencial");
    await change("reason", "Fim do credenciamento");
    await submit();
    assert.deepEqual(partnerWrites[1], { reason: "Fim do credenciamento" });
    says("Cancelada");
    assert.ok(!all(named("Cancelar credencial")).length);
  } finally {
    await unmount();
  }
});

test("T-06E-04: gestor e administrador com alcance recusado não recebem ações de parceiro", async () => {
  for (const scene of [{ backendRole: "manager", partnerAccess: 200 }, { backendRole: "tenant_admin", partnerAccess: 403 }]) {
    const unmount = await mount(scene);
    try {
      assert.equal(partnerReads, scene.backendRole === "tenant_admin" ? 1 : 0);
      assert.ok(!all(named("Parceiros")).length);
      assert.ok(!all(named("Nova credencial de parceiro")).length);
      assert.deepEqual(partnerWrites, []);
    } finally {
      await unmount();
    }
  }
});

test("T-06E-04: Parceiros só aparece após confirmação do alcance", async () => {
  const visible = [];
  for (const partnerAccess of [0, 403, 500, 200]) {
    const unmount = await mount({ backendRole: "tenant_admin", partnerAccess });
    try {
      assert.equal(partnerReads, 1);
      visible.push(all(named("Parceiros")).length);
    } finally {
      await unmount();
    }
  }
  assert.deepEqual(visible, [0, 0, 0, 1]);
});
