import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-CADASTROS-COMPLETOS (F4) — T-08 (CA-F4-1): o campo Grupo é obrigatório no YardFormModal (M-08), a janela
// Grupos cria/renomeia, e o lote "Sem grupo" manda UM PATCH por pátio com falha individual sem derrubar o resto.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

type Sent = { method: string; url: string; body: unknown };
const sent: Sent[] = [];
const failPatchYards = new Set<string>();
let nextGroupId = 0;
let responderMe: ((resposta: Response) => void) | undefined;

Object.defineProperty(globalThis, "fetch", {
  configurable: true,
  value: async (input: unknown, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const url = typeof input === "string" ? input : String((input as { url?: string }).url ?? input);
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    if (method !== "GET") sent.push({ method, url, body });

    const res = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });

    if (method === "GET" && url.includes("/cep/")) return res(404, { error: { reason: "cep_not_found" } });
    if (method === "GET" && /\/me(?:\?|$)/.test(url)) {
      return new Promise<Response>((resolve) => { responderMe = resolve; });
    }

    const yardPatch = /\/yards\/([^/?]+)$/.exec(url);
    if (method === "PATCH" && yardPatch && failPatchYards.has(yardPatch[1]!)) {
      return res(422, { error: { reason: "yard_group_not_available" } });
    }
    if (method === "POST" && url.includes("/yard-groups")) {
      nextGroupId += 1;
      return res(200, { data: { id: `g-${nextGroupId}`, name: body?.name, active: true, createdAt: "", updatedAt: "" } });
    }
    if (method === "PATCH" && url.includes("/yard-groups/")) {
      return res(200, { data: { id: url.split("/yard-groups/")[1], name: body?.name, active: true, createdAt: "", updatedAt: "" } });
    }
    if (method === "PATCH" && yardPatch) {
      return res(200, { data: { id: yardPatch[1], name: "Pátio", active: true, createdAt: "", updatedAt: "" } });
    }
    return res(200, { items: [], pagination: { limit: 20, offset: 0, total: 0 } });
  },
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const act = (React as unknown as { act: (fn: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let index = 0; index < 8; index += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

async function mount(element: React.ReactElement) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(element));
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const find = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match)[0]!;
const byId = (root: MiniDomNode, id: string) => find(root, (el) => el.getAttribute("id") === id);
const button = (root: MiniDomNode, label: string) => find(root, (el) => el.localName === "button" && text(el).trim() === label);

async function change(el: MiniDomElement, value: string) {
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
  await settle();
}

async function submit(root: MiniDomNode) {
  const form = find(root, (el) => el.localName === "form");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await settle();
}

const grupo = (id: string, name: string, active = true) => ({ id, name, active, createdAt: "", updatedAt: "" });

test("pátio novo sem grupo não salva e aponta o campo Grupo (M-08)", async () => {
  sent.length = 0;
  const { YardFormModal } = await import("../src/modules/patios/yards/components/YardFormModal");
  const { container, unmount } = await mount(
    <YardFormModal
      yard={null}
      context={{}}
      groups={[grupo("g-1", "Administrativo")]}
      onClose={() => undefined}
      onSaved={() => undefined}
    />,
  );

  await change(byId(container, "yard-field-name"), "Pátio Central");
  await change(byId(container, "yard-field-address"), "Av. das Indústrias, 1000");
  await change(byId(container, "yard-field-branch"), "b-1");
  // B-CADSEM (F16) — os quatro obrigatórios preenchidos: o que falta aqui é só o grupo.
  await change(byId(container, "yard-field-financial-account"), "acc-1");
  await change(byId(container, "yard-field-ibge"), "3550308");
  await change(byId(container, "yard-field-zip"), "01001000");
  await submit(container);

  assert.ok(text(container).includes("Informe o grupo do pátio."), text(container));
  assert.equal(byId(container, "yard-field-group").getAttribute("aria-invalid"), "true");
  assert.deepEqual(sent, [], "sem grupo, nenhuma requisição de gravação sai");

  // Selecionar o grupo libera o envio — prova que o campo é o que trava (e o grupo vai no POST).
  await change(byId(container, "yard-field-group"), "g-1");
  await submit(container);
  const post = sent.find((c) => c.method === "POST");
  assert.ok(post, "com grupo, o POST /yards sai");
  assert.equal((post!.body as Record<string, unknown>).yardGroupId, "g-1");

  await unmount();
});

test("janela Grupos cria (POST) e renomeia (PATCH) pela rota de grupos", async () => {
  sent.length = 0;
  const { YardGroupModal } = await import("../src/modules/patios/yards/components/YardGroupModal");
  const { container, unmount } = await mount(
    <YardGroupModal context={{}} groups={[grupo("g-1", "Norte")]} onClose={() => undefined} onChanged={() => undefined} />,
  );

  await change(byId(container, "yard-group-new-name"), "Sul");
  await submit(container);
  assert.deepEqual(sent.filter((c) => c.method === "POST").map((c) => c.body), [{ name: "Sul" }]);

  await act(async () => (propsOf(button(container, "Renomear")).onClick as () => void)());
  await settle();
  await change(byId(container, "yard-group-rename-g-1"), "Norte II");
  await act(async () => (propsOf(button(container, "Salvar")).onClick as () => void)());
  await settle();

  const patch = sent.find((c) => c.method === "PATCH");
  assert.ok(patch, "renomear envia um PATCH");
  assert.ok(patch!.url.includes("/yard-groups/g-1"), patch!.url);
  assert.deepEqual(patch!.body, { name: "Norte II" });

  await unmount();
});

test("lote Sem grupo: um PATCH por pátio, falha individual não derruba o resto", async () => {
  sent.length = 0;
  failPatchYards.clear();
  failPatchYards.add("y-2");

  const { assignYardGroupToMany } = await import("../src/modules/patios/yards/yards.service");
  const result = await assignYardGroupToMany({}, ["y-1", "y-2", "y-3"], "g-1");

  const patches = sent.filter((c) => c.method === "PATCH");
  assert.equal(patches.length, 3, "um PATCH por pátio");
  assert.deepEqual(patches.map((c) => c.body), [{ yardGroupId: "g-1" }, { yardGroupId: "g-1" }, { yardGroupId: "g-1" }]);
  assert.deepEqual(result.okIds, ["y-1", "y-3"], "os que avançaram saem do lote");
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0]!.yardId, "y-2", "o que falhou fica identificado (seleção não se perde)");
  assert.equal(result.failures[0]!.message, "Este grupo está indisponível. Escolha outro grupo ativo.");
});

test("Grupos e Sem grupo aparecem só com alcance da empresa inteira e permissão", async () => {
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { MemoryRouter } = await import("react-router-dom");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { PatiosPage } = await import("../src/modules/patios/yards/pages/PatiosPage");

  for (const { amplo, permissoes, esperado } of [
    { amplo: false, permissoes: ["yard:read", "yard:create", "yard:update"], esperado: false },
    { amplo: true, permissoes: ["yard:read", "yard:create", "yard:update"], esperado: true },
    { amplo: true, permissoes: ["yard:read"], esperado: false },
  ]) {
    dom.win.localStorage.clear();
    setStoredSessionPermissions(mockSessionForEmail("gestor@example.invalid"), permissoes);
    dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
      tenantId: "tenant-sintetico", tenantName: "Empresa", tenantStatus: "active",
      branchId: "filial-sintetica", branchName: "Filial", role: "Gestor Operacional",
      permissions: permissoes, enabledModules: ["patios"], scope: "tenant",
    }));
    responderMe = undefined;
    const container = dom.doc.createElement("div");
    dom.doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => root.render(
      <MemoryRouter><AuthProvider><TenantProvider><PermissionProvider><PatiosPage /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>,
    ));
    const botoes = () => elements(container, (el) => el.localName === "button").map((el) => text(el).trim());
    // Antes da confirmação de alcance, falha fechado.
    assert.equal(botoes().includes("Grupos"), false);
    assert.equal(botoes().some((nome) => nome.startsWith("Sem grupo")), false);
    if (responderMe) {
      await act(async () => responderMe!(new Response(JSON.stringify({ data: { accessScope: { organizationWide: amplo } } }), { status: 200, headers: { "content-type": "application/json" } })));
    }
    assert.equal(botoes().includes("Grupos"), esperado);
    assert.equal(botoes().some((nome) => nome.startsWith("Sem grupo")), esperado);
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});

test("o formulário mostra que a lista de grupos está carregando e o erro dela", async () => {
  const { YardFormModal } = await import("../src/modules/patios/yards/components/YardFormModal");
  const modal = (extra: { groupsLoading?: boolean; groupsError?: string }) => (
    <YardFormModal yard={null} context={{}} groups={[]} onClose={() => undefined} onSaved={() => undefined} {...extra} />
  );

  const carregando = await mount(modal({ groupsLoading: true }));
  assert.ok(text(carregando.container).includes("Carregando grupos…"), text(carregando.container));
  await carregando.unmount();

  const falha = await mount(modal({ groupsError: "Não foi possível carregar os grupos." }));
  assert.ok(text(falha.container).includes("Não foi possível carregar os grupos."), text(falha.container));
  await falha.unmount();
});
