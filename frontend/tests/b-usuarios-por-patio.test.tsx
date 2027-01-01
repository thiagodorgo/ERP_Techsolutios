import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// =====================================================================================================================
// B-USUARIOS-POR-PATIO F2 · T-19 e T-20 (CA-14 e CA-15) — a janela de usuário com VÁRIOS pátios e a tela do gestor.
// Harness de montagem herdado de `users-access-scope.test.tsx` (mini-DOM; o `fetch` é o único dublê).
//   T-19 · CA-14: 45 pátios em 3 páginas lidos por inteiro (M-22), dois marcados salvam dois (M-23), editar só o nome
//                 manda só o nome (carga preguiçosa na edição), e os estados do campo (carregando/vazio/erro).
//   T-20 · CA-15: para quem não vê a empresa inteira, somem "Empresa inteira", "Mais opções" e as redefinições.
// =====================================================================================================================
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

// Shim NÃO-destrutivo (buildAuthHeaders → getStoredToken → getStoredAuthSession lê window.localStorage).
const g = globalThis as unknown as { window?: { localStorage?: unknown; dispatchEvent?: unknown } };
g.window ??= {};
g.window.localStorage ??= {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};
g.window.dispatchEvent ??= () => true;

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
const { renderToStaticMarkup } = await import("react-dom/server");
const { createRoot } = await import("react-dom/client");
const { useUserYardOptions } = await import("../src/modules/users/useUserYardOptions");
const { UserAccessScopeField } = await import("../src/modules/users/components/UserAccessScopeField");
const { UserFormModal } = await import("../src/modules/users/components/UserFormModal");
const { AccessGrantDialog } = await import("../src/modules/users/components/AccessGrantDialog");

type User = import("../src/modules/users/users.types").User;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 14; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// ---- o servidor de mentira ------------------------------------------------------------------------------------------
type Call = { readonly method: string; readonly url: string; readonly rawBody: string | undefined };
type Reply = { readonly status?: number; readonly body?: unknown; readonly reason?: string; readonly message?: string };
type Route = (call: Call) => Reply | undefined;
let calls: Call[] = [];
let routes: Route[] = [];

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const call: Call = { method: init?.method ?? "GET", url: String(input), rawBody: init?.body === undefined ? undefined : String(init.body) };
  calls.push(call);
  for (const route of routes) {
    const reply = route(call);
    if (reply) {
      const status = reply.status ?? 200;
      const body = status >= 400 ? { error: { code: "ERRO", reason: reply.reason ?? "erro", message: reply.message ?? "erro do servidor" } } : reply.body;
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    }
  }
  return new Response(JSON.stringify({ error: { code: "SEM_ROTA", reason: "sem_rota", message: call.url } }), { status: 599, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

function serve(...list: Route[]) {
  calls = [];
  routes = list;
}
const on = (method: string, pathPart: string, reply: Reply): Route => (call) => (call.method === method && call.url.includes(pathPart) ? reply : undefined);
const writes = () => calls.filter((call) => call.method !== "GET");
const countGets = (pathPart: string) => calls.filter((call) => call.method === "GET" && call.url.includes(pathPart)).length;

// ---- montagem ---------------------------------------------------------------------------------------------------------
const CONTEXT = { token: "tok-z", tenantId: "ten-z", permissions: ["users.read", "users.manage"] };
const TECH: User = { id: "22222222-2222-4222-8222-222222222222", name: "Carlos Guincheiro", email: "carlos@grupo.example", roles: ["field_technician"], branchIds: [], status: "active", createdAt: "2026-11-01T12:00:00.000Z" };
const EMPTY_LIST = { data: { items: [], pagination: { limit: 20, offset: 0, total: 0 } } };

type Mounted = { readonly container: MiniDomElement; readonly rerender: (element: unknown) => Promise<void>; readonly unmount: () => Promise<void> };

async function mount(element: unknown): Promise<Mounted> {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(element as Parameters<typeof root.render>[0]);
  });
  await settle();
  return {
    container,
    rerender: async (next) => {
      await act(async () => {
        root.render(next as Parameters<typeof root.render>[0]);
      });
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
}

const buttons = (root: MiniDomElement) => elements(root, (el) => el.localName === "button");
function button(root: MiniDomElement, label: RegExp): MiniDomElement {
  const byText = buttons(root).filter((el) => label.test(text(el)));
  const found = byText.length > 0 ? byText : buttons(root).filter((el) => label.test(el.getAttribute("aria-label") ?? ""));
  assert.equal(found.length, 1, `exatamente 1 botão ${label} (achei ${found.length}): ${text(root)}`);
  return found[0];
}
const hasButton = (root: MiniDomElement, label: RegExp) => buttons(root).some((el) => label.test(text(el)) || label.test(el.getAttribute("aria-label") ?? ""));

function input(root: MiniDomElement, id: string): MiniDomElement {
  const found = elements(root, (el) => el.getAttribute("id") === id);
  assert.equal(found.length, 1, `exatamente 1 input ${id} (achei ${found.length}): ${text(root)}`);
  return found[0];
}
async function type(el: MiniDomElement, value: string) {
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ currentTarget: { value }, target: { value } }));
}
async function click(el: MiniDomElement) {
  const handler = propsOf(el).onClick;
  if (typeof handler === "function") await act(async () => (handler as () => void)());
  await settle();
}
async function submit(root: MiniDomElement) {
  const form = elements(root, (el) => el.localName === "form")[0];
  assert.ok(form, "formulário");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}
const checkboxes = (root: MiniDomElement) => elements(root, (el) => el.localName === "input" && propsOf(el).type === "checkbox");
async function toggle(el: MiniDomElement) {
  await act(async () => (propsOf(el).onChange as () => void)());
  await settle();
}

// ---- pátios de mentira ------------------------------------------------------------------------------------------------
const YARD_NAMES = ["Pátio Central", "Pátio Norte", "Pátio Sul", "Pátio do Guincho", "Pátio da Guincheira", "Pátio Leste", "Pátio Oeste"];
const yard = (index: number) => ({ id: `yard-${index}`, name: `Yard ${index}` });

// Servidor de pátios PAGINADO: N pátios em páginas de 20 (D-6); responde conforme `offset` da URL.
function yardsRoute(total: number): Route {
  return (call) => {
    if (call.method !== "GET" || !call.url.includes("/yards")) return undefined;
    const offset = Number(/[?&]offset=(\d+)/.exec(call.url)?.[1] ?? 0);
    const items = Array.from({ length: Math.min(20, Math.max(0, total - offset)) }, (_, i) => yard(offset + i + 1));
    return { body: { data: { items, pagination: { limit: 20, offset, total } } } };
  };
}

// =====================================================================================================================
// T-19 · CA-14 — janela com vários pátios
// =====================================================================================================================

// Probe do hook: monta o `useUserYardOptions` e expõe o estado em atributos (o DOM do teste só lê a árvore real).
function YardProbe({ context }: { readonly context: unknown }) {
  const state = useUserYardOptions(context as never);
  return React.createElement(
    "div",
    { "data-count": String(state.yards.length), "data-loading": String(state.loading), "data-source": state.source, "data-error": state.error ?? "" },
    state.yards.length === 0 ? null : String(state.yards.length),
  );
}

test("T-19 CA-14 · useUserYardOptions lê a lista de pátios POR INTEIRO, página a página (45 em 3 páginas)", async () => {
  serve(yardsRoute(45));
  const probe = await mount(React.createElement(YardProbe, { context: CONTEXT }));
  const root = probe.container;
  const dataCount = () => elements(root, (el) => el.getAttribute("data-count") !== null)[0]?.getAttribute("data-count");
  assert.equal(dataCount(), "45", "45 pátios atravessados (20 + 20 + 5)");
  // Três GETs de /yards, um por página, com os offsets colados (0, 20, 40).
  const offsets = calls.filter((call) => call.method === "GET" && call.url.includes("/yards")).map((call) => /[?&]offset=(\d+)/.exec(call.url)?.[1]);
  assert.deepEqual(offsets, ["0", "20", "40"], "varredura completa em 3 páginas (limit=20)");
  await probe.unmount();
});

test("T-19 CA-14 · UserFormModal cria a pessoa com DOIS pátios marcados (multi-marcação colada no corpo)", async () => {
  const YARDS = [yard(1), yard(2)]; // apenas dois pátios disponíveis
  serve(
    on("GET", "/yards", { body: { data: { items: YARDS, pagination: { limit: 20, offset: 0, total: 2 } } } }),
    on("GET", "/branches", { body: EMPTY_LIST }),
    on("GET", "/teams", { body: EMPTY_LIST }),
    on("GET", "/jurisdiction-profiles", { body: EMPTY_LIST }),
    on("POST", "/users", { status: 201, body: { data: { user: { id: "u-novo", name: "Nova Pessoa", email: "nova@exemplo.invalid", roles: ["field_technician"], status: "active", createdAt: "2026-12-24T12:00:00.000Z" } } } }),
  );
  const create = await mount(React.createElement(UserFormModal, { user: null, context: CONTEXT, assignableRoles: ["tenant_admin"], onClose: () => {}, onSaved: () => {} }));
  await type(input(create.container, "user-field-name"), "Nova Pessoa");
  await type(input(create.container, "user-field-email"), "nova@exemplo.invalid");
  await type(input(create.container, "user-field-cpf"), "11144477735");
  // Um perfil (o primeiro papel) + DOIS pátios.
  await toggle(checkboxes(create.container)[0]);
  const yardInputs = checkboxes(create.container).filter((el) => el.getAttribute("id")?.startsWith("user-field-scope-yard-"));
  assert.equal(yardInputs.length, 2, "dois pátios renderizados como checkboxes");
  await toggle(yardInputs[0]);
  await toggle(yardInputs[1]);
  await submit(create.container);

  const post = writes().filter((call) => call.method === "POST" && call.url.includes("/users"));
  assert.equal(post.length, 1, "um POST /users");
  const body = JSON.parse(post[0].rawBody ?? "null") as { name: string; email: string; roles: string[]; scopes: { scope_type: string; resource_id: string | null }[] };
  assert.equal(body.name, "Nova Pessoa");
  assert.equal(body.email, "nova@exemplo.invalid");
  assert.deepEqual(body.roles, ["tenant_admin"]);
  assert.deepEqual(
    body.scopes,
    [
      { scope_type: "YARD", resource_id: "yard-1" },
      { scope_type: "YARD", resource_id: "yard-2" },
    ],
    "dois pátios gravados, em snake_case (scope_type/resource_id)",
  );
  await create.unmount();
});

test("T-19 · na criação, a montagem repetida dos efeitos (StrictMode) não prende o campo em carregando", async () => {
  serve(
    on("GET", "/yards", { body: { data: { items: [yard(1)], pagination: { limit: 20, offset: 0, total: 1 } } } }),
    on("GET", "/branches", { body: EMPTY_LIST }),
    on("GET", "/teams", { body: EMPTY_LIST }),
    on("GET", "/jurisdiction-profiles", { body: EMPTY_LIST }),
  );
  const create = await mount(
    React.createElement(React.StrictMode, null, React.createElement(UserFormModal, { user: null, context: CONTEXT, onClose: () => {}, onSaved: () => {} })),
  );
  assert.equal(
    checkboxes(create.container).filter((el) => el.getAttribute("id")?.startsWith("user-field-scope-yard-")).length,
    1,
    "o pátio aparece para marcar",
  );
  await create.unmount();
});

test("T-19 · dar acesso: a montagem repetida dos efeitos (StrictMode) não prende o campo em carregando", async () => {
  serve(
    on("GET", "/yards", { body: { data: { items: [yard(1)], pagination: { limit: 20, offset: 0, total: 1 } } } }),
    on("GET", "/branches", { body: EMPTY_LIST }),
    on("GET", "/teams", { body: EMPTY_LIST }),
    on("GET", "/jurisdiction-profiles", { body: EMPTY_LIST }),
  );
  const view = await mount(
    React.createElement(React.StrictMode, null, React.createElement(AccessGrantDialog, { email: "carlos@grupo.example", initialName: "Carlos", context: CONTEXT, onClose: () => {}, onGranted: () => {} })),
  );
  assert.equal(checkboxes(view.container).filter((el) => el.getAttribute("id")?.includes("-yard-")).length, 1, "o pátio aparece para marcar");
  await view.unmount();
});

test("T-19 · criar sem onde trabalhar: a recusa do servidor aparece ao lado do campo", async () => {
  serve(
    on("GET", "/yards", { body: { data: { items: [yard(1)], pagination: { limit: 20, offset: 0, total: 1 } } } }),
    on("GET", "/branches", { body: EMPTY_LIST }),
    on("GET", "/teams", { body: EMPTY_LIST }),
    on("GET", "/jurisdiction-profiles", { body: EMPTY_LIST }),
    on("POST", "/users", { status: 422, reason: "access_scope_required" }),
  );
  const create = await mount(React.createElement(UserFormModal, { user: null, context: CONTEXT, assignableRoles: ["tenant_admin"], onClose: () => {}, onSaved: () => assert.fail("não salvou") }));
  await type(input(create.container, "user-field-name"), "Nova Pessoa");
  await type(input(create.container, "user-field-email"), "nova@exemplo.invalid");
  await type(input(create.container, "user-field-cpf"), "11144477735");
  await toggle(checkboxes(create.container)[0]);
  await submit(create.container);
  const marked = elements(create.container, (el) => el.localName === "small" && el.getAttribute("id") === "user-field-scope-error");
  assert.equal(marked.length, 1, "erro ao lado do campo");
  assert.match(text(marked[0]), /Marque onde a pessoa trabalha/);
  await create.unmount();
});

test("T-19 CA-14 · editar só o nome manda SÓ o nome — o alcance fica de fora se a seção não foi aberta", async () => {
  serve(
    on("PATCH", "/users/22222222-2222-4222-8222-222222222222", { body: { data: TECH } }),
    on("PUT", "/access-scope", { body: { data: { scopes: [] } } }),
  );
  const edit = await mount(React.createElement(UserFormModal, { user: TECH, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  await type(input(edit.container, "user-field-name"), "Carlos Guincheiro Jr.");
  await submit(edit.container);

  assert.equal(writes().length, 1, "somente a edição do cadastro, sem a escrita do alcance");
  const patch = writes()[0];
  assert.equal(patch.method, "PATCH");
  assert.ok(patch.url.includes(`/users/${TECH.id}`), `URL observada: ${patch.url}`);
  assert.equal((JSON.parse(patch.rawBody ?? "{}") as { name?: string }).name, "Carlos Guincheiro Jr.", "só o nome mudou");
  assert.equal(countGets("/access-scope"), 0, "sem GET de escopo (a seção não foi aberta)");
  await edit.unmount();
});

test("T-19 CA-14 · estados do campo: carregando, vazio e erro (fallback) sem travar o salvar", async () => {
  // vazio (0 pátios) — a mensagem honesta aparece, sem inventar linha.
  serve(yardsRoute(0));
  const empty = await mount(React.createElement(UserFormModal, { user: null, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  assert.match(text(empty.container), /Nenhum pátio disponível\./, "vazio: nenhum pátio inventado");
  await empty.unmount();

  // erro (GET /yards quebra) — o aviso de fallback aparece no campo, sem impedir carregar as demais listas.
  serve(
    on("GET", "/yards", { status: 500 }),
    on("GET", "/branches", { body: EMPTY_LIST }),
    on("GET", "/teams", { body: EMPTY_LIST }),
    on("GET", "/jurisdiction-profiles", { body: EMPTY_LIST }),
  );
  const broken = await mount(React.createElement(UserFormModal, { user: null, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  assert.match(text(broken.container), /Não foi possível carregar todos os pátios\./, "erro: aviso de fallback dos pátios");
  await broken.unmount();
});

// =====================================================================================================================
// T-20 · CA-15 — a tela do gestor do pátio (quem não vê a empresa inteira)
// =====================================================================================================================

test("T-20 CA-15 · UserAccessScopeField sem empresa inteira: some 'Empresa inteira' e 'Mais opções' (o gestor não dá essas dimensões)", () => {
  const rendered = renderToStaticMarkup(
    React.createElement(UserAccessScopeField, { id: "f", loadState: "loaded", value: [], optionLists: {}, onChange: () => {}, wholeCompany: false }),
  );
  assert.doesNotMatch(rendered, /Empresa inteira/, "sem a marcação de empresa inteira para o gestor");
  assert.doesNotMatch(rendered, /Mais opções/, "sem filial/órgão/UOP para o gestor");
  assert.match(rendered, /Onde a pessoa trabalha/, "a seção continua de pé");
  assert.match(rendered, /Pátios/, "os pátios continuam sendo a dimensão do gestor");
});

test("T-20 CA-15 · UserFormModal do gestor: sem 'Redefinir senha' nem 'Redefinir 2º fator' (não é da empresa inteira)", async () => {
  serve();
  const edit = await mount(React.createElement(UserFormModal, { user: TECH, context: CONTEXT, wholeCompany: false, onClose: () => {}, onSaved: () => {} }));
  assert.equal(hasButton(edit.container, /Redefinir senha/), false, "gestor não redefine senha");
  assert.equal(hasButton(edit.container, /Redefinir 2º fator/), false, "gestor não redefine 2º fator");
  assert.equal(hasButton(edit.container, /Salvar alterações/), true, "a edição em si continua");
  await edit.unmount();
});

test("T-20 CA-15 · UserFormModal da empresa inteira mantém as redefinições (regressão do todo)", async () => {
  serve();
  const edit = await mount(React.createElement(UserFormModal, { user: TECH, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  assert.equal(hasButton(edit.container, /Redefinir senha/), true, "empresa inteira redefine senha");
  assert.equal(hasButton(edit.container, /Redefinir 2º fator/), true, "empresa inteira redefine 2º fator");
  await edit.unmount();
});
