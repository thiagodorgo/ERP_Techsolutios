import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-REQUISITOS-DE-CRIACAO, emenda J1154-G1 — T-20 (CA-20): a tela "Credenciais da autoridade" MONTADA, com um servidor de
// mentira que segue o contrato: GET /authority-credentials (`authorityUnitYard`), GET /yards e PATCH /authority-units/:id.
// Dados sintéticos.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthorityCredentialsPage } = await import("../src/modules/registry/authority-credentials/pages/AuthorityCredentialsPage");
const { describeYardSaveError } = await import("../src/modules/patios/yards/yards.adapter");

type Json = Record<string, unknown>;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const ALL = ["authority_credentials:manage", "authority_units:read", "authority_units:update", "yard:read"];
const NORTE = "22222222-2222-4222-8222-222222222221";
const credential = (id: string, agentName: string, extra: Json = {}) => ({
  id, authorityName: "Órgão sintético", username: `usuario-${id}`, agentName, status: "ACTIVE", canUploadPhotos: false,
  authorityUnitId: "unidade-1", authorityUnitName: "Unidade 1", authorityUnitYard: { name: "Pátio Norte", active: true },
  agentPhone: "+5511988887777", agentEmail: "agente@exemplo.invalid", accessStatus: "PASSWORD_SET", accessLinkExpiresAt: null,
  createdAt: "2026-12-23T12:00:00.000Z", updatedAt: "2026-12-23T12:00:00.000Z", ...extra,
});
const yard = (index: number) => ({ id: index === 1 ? NORTE : `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`, name: index === 1 ? "Pátio Norte" : `Pátio ${index}`, address: "Rua Sintética", active: true });
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let credentials: Json[] = [];
let yardsTotal = 0;
let yardsFailure: number | null = null;
let patchAnswers: (() => Response)[] = [];
let patches: { path: string; body: Json }[] = [];
let yardReads: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  const path = url.pathname.replace("/api/v1", "");
  if (init?.method === "PATCH") {
    patches.push({ path, body: JSON.parse(String(init.body)) as Json });
    return (patchAnswers.shift() ?? (() => reply(200, { data: { id: path.split("/").pop() } })))();
  }
  if (path === "/authority-credentials") return reply(200, { data: credentials });
  if (path === "/yards") {
    yardReads.push(url.search);
    if (yardsFailure) return reply(yardsFailure, { error: { code: "ERRO", reason: "erro", message: "texto do servidor" } });
    const [limit, offset] = [Number(url.searchParams.get("limit")), Number(url.searchParams.get("offset") ?? 0)];
    const items = Array.from({ length: yardsTotal }, (_, index) => yard(index + 1)).slice(offset, offset + limit);
    return reply(200, { items, pagination: { limit, offset, total: yardsTotal } });
  }
  return reply(200, { data: [] });
}) as typeof fetch;

const contextFor = (tenantId: string, permissions: string[]) => ({
  tenantId, tenantName: "Organização Sintética", tenantStatus: "active", branchId: "", branchName: "", role: "Administração", permissions, enabledModules: [], scope: "tenant",
});
let switchTo: ((tenantId: string) => Promise<void>) | null = null;
function Probe({ permissions }: { permissions: string[] }) {
  const { setActiveContext } = useTenantContext();
  switchTo = async (tenantId) => {
    await act(async () => setActiveContext(contextFor(tenantId, permissions) as never));
    await settle();
  };
  return null;
}
type Mounted = { readonly container: MiniDomElement; unmount(): Promise<void> };
async function mount(permissions = ALL): Promise<Mounted> {
  patches = [];
  yardReads = [];
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["tenant_admin"], permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify(contextFor("org-a", permissions)));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AuthProvider><TenantProvider><PermissionProvider><Probe permissions={permissions} /><AuthorityCredentialsPage /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const find = (match: (el: MiniDomElement) => boolean) => elements(dom.doc.body as MiniDomElement, match)[0];
const one = (match: (el: MiniDomElement) => boolean, what: string) => {
  const found = find(match);
  assert.ok(found, `${what} na tela: ${text(dom.doc.body as MiniDomElement)}`);
  return found;
};
const isButton = (label: string) => (el: MiniDomElement) => el.localName === "button" && text(el).trim() === label;
/** O atalho "Sem pátio" fica nos filtros avançados, com a contagem entre parênteses. */
const withoutYard = () => one((el) => el.localName === "button" && text(el).trim().startsWith("Sem pátio ("), 'botão "Sem pátio"');
const says = (phrase: string) => assert.ok(text(dom.doc.body as MiniDomElement).includes(phrase), `esperava "${phrase}" em: ${text(dom.doc.body as MiniDomElement)}`);
const silent = (phrase: string) => assert.ok(!text(dom.doc.body as MiniDomElement).includes(phrase), `"${phrase}" não devia aparecer`);
const click = async (el: MiniDomElement) => {
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el }));
  await settle();
};
const openRow = (agent: string) => click(one((el) => el.localName === "tr" && typeof propsOf(el).onClick === "function" && text(el).includes(agent), `linha de ${agent}`));
const select = () => find((el) => el.getAttribute("id") === "unit-yard");
const choose = async (value: string) => {
  await act(async () => (propsOf(select()!).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
};
const submit = async () => {
  const form = one((el) => el.localName === "form" && elements(el, (child) => child === select()).length > 0, "formulário do pátio");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
};

const WITHOUT_YARD = [
  credential("c1", "Com pátio"),
  credential("c2", "Pátio desativado", { authorityUnitId: "unidade-2", authorityUnitName: "Unidade 2", authorityUnitYard: { name: "Pátio Antigo", active: false } }),
  credential("c3", "Unidade vazia", { authorityUnitId: "unidade-3", authorityUnitName: "Unidade 3", authorityUnitYard: null }),
  credential("c4", "Sem unidade", { authorityUnitId: null, authorityUnitName: null, authorityUnitYard: null }),
  credential("c5", "Suspensa vazia", { status: "SUSPENDED", authorityUnitId: "unidade-3", authorityUnitName: "Unidade 3", authorityUnitYard: null }),
];

test("T-20 Credenciais mostra quem está sem pátio e deixa definir", async () => {
  credentials = WITHOUT_YARD;
  yardsTotal = 130;
  const m = await mount();
  await click(one(isButton("Filtrar"), "botão Filtrar"));
  assert.match(text(withoutYard()).trim(), /^Sem pátio \(3\)$/, "três credenciais ativas sem pátio ativo");
  await click(withoutYard());
  assert.equal(withoutYard().getAttribute("aria-pressed"), "true");
  says("3 registro(s)");
  for (const agent of ["Pátio desativado", "Unidade vazia", "Sem unidade"]) says(agent);
  for (const agent of ["Com pátio", "Suspensa vazia"]) silent(agent);

  await openRow("Sem unidade");
  says("Cadastre uma nova credencial com a unidade certa e revogue esta");
  assert.equal(find(isButton("Definir pátio")), undefined, "sem unidade não há o que definir");
  await openRow("Pátio desativado");
  says("Desativado: Pátio Antigo");
  await click(one(isButton("Definir pátio"), "botão Definir pátio"));
  says("Vale para todas as credenciais desta unidade.");
  assert.equal(elements(select()!, (el) => el.localName === "option").length, 131, "os 130 pátios, de 100 em 100, e a instrução");
  assert.deepEqual(yardReads, ["?active=true&limit=100&offset=0", "?active=true&limit=100&offset=100"]);
  await submit();
  assert.equal(patches.length, 0, "sem escolha, nada sai da tela");
  says("Escolha um pátio.");

  patchAnswers = [() => reply(422, { error: { code: "X", reason: "yard_not_available", message: "texto do servidor" } })];
  await choose(NORTE);
  await submit();
  says("Este pátio não está mais disponível.");
  silent("texto do servidor");
  credentials = WITHOUT_YARD.map((item) => (item.authorityUnitId === "unidade-2" ? { ...item, authorityUnitYard: { name: "Pátio Norte", active: true } } : item));
  await choose(NORTE);
  await submit();
  assert.deepEqual(patches, Array(2).fill({ path: "/authority-units/unidade-2", body: { default_yard_id: NORTE } }));
  assert.equal(select(), undefined, "gravou: a janela fecha");
  assert.match(text(withoutYard()).trim(), /^Sem pátio \(2\)$/, "a lista foi relida");
  await m.unmount();
});

test("T-20 Credenciais: falha, vazio, sem permissão e troca de organização no seletor de pátio", async () => {
  credentials = WITHOUT_YARD;
  yardsTotal = 2;
  yardsFailure = 500;
  let m = await mount();
  await openRow("Unidade vazia");
  says("Pátio da unidade");
  await click(one(isButton("Definir pátio"), "botão Definir pátio"));
  says("Não foi possível carregar os pátios.");
  silent("Nenhum pátio ativo");
  yardsFailure = null;
  await click(one(isButton("Tentar de novo"), "botão Tentar de novo"));
  assert.equal(elements(select()!, (el) => el.localName === "option").length, 3);
  await switchTo!("org-b");
  assert.equal(select(), undefined, "trocar de organização fecha o seletor");
  await m.unmount();

  for (const [total, permissions, phrase] of [[0, ALL, "Nenhum pátio ativo"], [2, ALL.filter((key) => key !== "yard:read"), "Seu perfil não pode consultar os pátios."]] as const) {
    yardsTotal = total;
    m = await mount(permissions);
    await openRow("Unidade vazia");
    await click(one(isButton("Definir pátio"), "botão Definir pátio"));
    says(phrase);
    assert.equal(propsOf(one(isButton("Salvar pátio"), "botão Salvar pátio")).disabled, true);
    await m.unmount();
  }

  m = await mount(["authority_credentials:manage", "authority_units:read"]);
  await openRow("Unidade vazia");
  says("Sem pátio");
  assert.equal(find(isButton("Definir pátio")), undefined, "sem a permissão, não há botão");
  await m.unmount();
});

test("T-20 a tela de Pátios diz por que não desativa", () => {
  assert.equal(
    describeYardSaveError(409, "yard_serves_authority_units"),
    "Este pátio atende unidades de órgãos com acesso ativo. Troque o pátio delas ou suspenda as credenciais em Credenciais da autoridade antes de desativar.",
  );
});
