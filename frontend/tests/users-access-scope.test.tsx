import assert from "node:assert/strict";
import test, { after } from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { UserAccessScopeField, normalizeScopeEntry } from "../src/modules/users/components/UserAccessScopeField";
import {
  canPersistUserAccessScope,
  getUserAccessScope,
  interpretAccessScopeSaveError,
  updateUserAccessScope,
} from "../src/modules/users/users.service";
import { ApiError } from "../src/services/api/client";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// Shim NÃO-destrutivo: `buildAuthHeaders` → `getStoredToken` → `getStoredAuthSession` lê `window.localStorage`.
const g = globalThis as unknown as { window?: { localStorage?: unknown; dispatchEvent?: unknown } };
g.window ??= {};
g.window.localStorage ??= {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};
g.window.dispatchEvent ??= () => true;

// =====================================================================================================================
// EMENDA EM-J2-R3 · CA-01′ — a carga do escopo é PREGUIÇOSA. Harness de montagem duplicado de
// `users.reset-second-factor.test.tsx` (mini-DOM; o `fetch` é o único dublê, com método/caminho/corpo).
// =====================================================================================================================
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

const { createRoot } = await import("react-dom/client");
const { UserFormModal } = await import("../src/modules/users/components/UserFormModal");

type User = import("../src/modules/users/users.types").User;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// ---- o servidor de mentira ------------------------------------------------------------------------------------------
type Call = { readonly method: string; readonly url: string; readonly rawBody: string | undefined };
type Reply = { readonly status?: number; readonly body?: unknown; readonly reason?: string; readonly message?: string; readonly hold?: Promise<void> };
type Route = (call: Call) => Reply | undefined;
let calls: Call[] = [];
let routes: Route[] = [];
// Mensagem do servidor que NENHUMA tela pode ecoar (o texto cru poderia citar o outro pátio).
const SERVER_LEAK = "Patio Norte Guinchos (tenant 7f3a)";

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const call: Call = { method: init?.method ?? "GET", url: String(input), rawBody: init?.body === undefined ? undefined : String(init.body) };
  calls.push(call);
  for (const route of routes) {
    const reply = route(call);
    if (reply) {
      if (reply.hold) await reply.hold;
      const status = reply.status ?? 200;
      const body = status >= 400 ? { error: { code: "ERRO", reason: reply.reason ?? "erro", message: reply.message ?? SERVER_LEAK } } : reply.body;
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
const LIST_BODY = { data: { items: [], pagination: { limit: 20, offset: 0, total: 0 } } };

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

async function click(el: MiniDomElement) {
  const handler = propsOf(el).onClick;
  if (typeof handler === "function") await act(async () => (handler as () => void)());
  await settle();
}

test("T-01 leitura de escopo monta a URL com id codificado e desembrulha `scopes`", async () => {
  // Fixture de id que o encodeURIComponent muda: sem a codificação a URL não casa com a esperada.
  const userId = "usr ops/01";
  const encoded = encodeURIComponent(userId);

  let seenUrl = "";
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    seenUrl = typeof input === "string" ? input : String(input.url);
    return new Response(JSON.stringify({ data: { scopes: [{ scopeType: "YARD", resourceId: "yard-1" }] } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const scopes = await getUserAccessScope({}, userId);
    assert.ok(seenUrl.includes(`/users/${encoded}/access-scope`), `URL observada: ${seenUrl}`);
    assert.ok(!seenUrl.includes(`/users/${userId}/access-scope`), `a URL não pode levar o id cru: ${seenUrl}`);
    assert.deepEqual(scopes, [{ scopeType: "YARD", resourceId: "yard-1" }]);
  } finally {
    globalThis.fetch = original;
  }
});

test("T-02 escrita de escopo envia PUT com `scope_type`/`resource_id`", async () => {
  let seenMethod = "";
  let seenBody: string | undefined;
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    seenMethod = init?.method ?? "GET";
    seenBody = typeof init?.body === "string" ? init.body : undefined;
    return new Response(JSON.stringify({ data: { scopes: [{ scopeType: "BRANCH", resourceId: "b-1" }] } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const scopes = await updateUserAccessScope({}, "usr-1", [{ scopeType: "BRANCH", resourceId: "b-1" }], []);
    assert.equal(seenMethod, "PUT");
    assert.deepEqual(JSON.parse(seenBody ?? "{}"), { scopes: [{ scope_type: "BRANCH", resource_id: "b-1" }], expected_scopes: [] });
    assert.deepEqual(scopes, [{ scopeType: "BRANCH", resourceId: "b-1" }]);
  } finally {
    globalThis.fetch = original;
  }
});

test("T-03 ORGANIZATION grava `resourceId` nulo e as demais dimensões guardam o id", () => {
  assert.deepEqual(normalizeScopeEntry("ORGANIZATION", "org-x"), { scopeType: "ORGANIZATION", resourceId: null });
  for (const [type, id] of [
    ["BRANCH", "b-1"],
    ["YARD", "y-1"],
    ["TEAM", "t-1"],
    ["AUTHORITY", "a-1"],
  ] as const) {
    assert.deepEqual(normalizeScopeEntry(type, id), { scopeType: type, resourceId: id });
  }
});

test("T-04 erro 422/403 vira mensagem ancorada no campo", () => {
  assert.deepEqual(interpretAccessScopeSaveError(new ApiError(422, "x")), { field: "scope", message: "Escopo de acesso inválido." });
  assert.deepEqual(interpretAccessScopeSaveError(new ApiError(403, "x")), {
    field: "scope",
    message: "Seu perfil não pode alterar o escopo deste usuário.",
  });
  assert.deepEqual(interpretAccessScopeSaveError(new ApiError(404, "x")), { field: "scope", message: "Usuário não encontrado." });
});

test("T-05 portão desabilita salvar fora de `loaded` e o campo mostra carregando/erro/fallback", () => {
  assert.equal(canPersistUserAccessScope("loading"), false);
  assert.equal(canPersistUserAccessScope("error"), false);
  assert.equal(canPersistUserAccessScope("loaded"), true);

  const loading = renderToStaticMarkup(<UserAccessScopeField id="field-scope" loadState="loading" value={[]} optionLists={{}} onChange={() => {}} />);
  assert.match(loading, /data-state="loading"/);
  // B-USUARIOS-POR-PATIO F2 — a legenda do campo virou "Onde a pessoa trabalha" (alcance, não "escopo de acesso").
  assert.match(loading, /Onde a pessoa trabalha/);
  assert.match(loading, /Carregando alcance/);

  const error = renderToStaticMarkup(<UserAccessScopeField id="field-scope" loadState="error" value={[]} optionLists={{}} onChange={() => {}} />);
  assert.match(error, /data-state="error"/);
  assert.match(error, /Não foi possível carregar o alcance/);

  const loadedFallback = renderToStaticMarkup(
    <UserAccessScopeField
      id="field-scope"
      loadState="loaded"
      value={[]}
      optionLists={{
        BRANCH: { source: "fallback", items: [], fallbackReason: "Não foi possível consultar as Filiais." },
        YARD: { source: "fallback", items: [], fallbackReason: "Não foi possível carregar todos os pátios." },
        TEAM: { source: "mock", items: [] },
        AUTHORITY: { source: "mock", items: [] },
      }}
      onChange={() => {}}
    />,
  );
  assert.match(loadedFallback, /data-state="loaded"/);
  assert.match(loadedFallback, /Não foi possível carregar todos os pátios\./);
  // B-USUARIOS-POR-PATIO F2 — filial/órgão/UOP ficam atrás de "Mais opções" (colapsado no render estático); o aviso
  // deles só aparece depois de abrir. Coberto aqui pelo botão, não pela mensagem.
  assert.match(loadedFallback, /Mais opções \(setor\/filial, órgão, UOP\)/);
  assert.doesNotMatch(loadedFallback, /Não foi possível carregar as opções de Setor\/filial\./);
});

// =====================================================================================================================
// T-06 · CA-01′ (EMENDA EM-J2-R3) — a carga é PREGUIÇOSA: ZERO chamadas ao montar/abrir o modal, 1 GET de
// escopo + 1 GET de cada lista ao abrir o campo, e o salvar bloqueado enquanto o GET não voltou "loaded".
// =====================================================================================================================
test("T-06 CA-01′ carga preguiçosa do escopo: 0 chamadas ao abrir, 1 GET ao abrir o campo, salvar bloqueado fora de `loaded`", async () => {
  const ACCESS = "/access-scope";

  // (a) B-USUARIOS-POR-PATIO F2 — a criação NASCE com o "Onde a pessoa trabalha" aberto: carrega as listas na hora
  // (pátios, filiais, equipes e perfis), sem o GET de escopo (a pessoa ainda não existe). Sem o botão "Ajustar".
  serve();
  const create = await mount(React.createElement(UserFormModal, { user: null, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  assert.equal(countGets("/yards"), 1, "CA-01′(a): a criação lê os pátios na hora");
  assert.equal(countGets("/branches"), 1, "CA-01′(a): a criação lê as filiais na hora");
  assert.equal(countGets("/teams"), 1, "CA-01′(a): a criação lê as equipes na hora");
  assert.equal(countGets("/jurisdiction-profiles"), 1, "CA-01′(a): a criação lê os perfis (órgãos) na hora");
  assert.equal(countGets(ACCESS), 0, "CA-01′(a): sem GET de escopo na criação (a pessoa não existe)");
  assert.doesNotMatch(text(create.container), /Ajustar escopo de acesso/, "CA-01′(a): a criação já mostra o campo, sem botão de abrir");
  await create.unmount();

  // (b) abrir a edição sem abrir o campo = 0 chamadas
  serve();
  const edit = await mount(React.createElement(UserFormModal, { user: TECH, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  assert.match(text(edit.container), /Ajustar escopo de acesso/, "CA-01′(b): o botão de abrir o campo existe na edição");
  assert.equal(calls.length, 0, "CA-01′(b): mostrar o botão não chama o servidor");
  assert.equal(writes().length, 0, "CA-01′(b): nenhuma escrita tampouco");
  await edit.unmount();

  // (c) abrir o campo = exatamente 1 GET de escopo + 1 GET de cada lista de opção; nada de escrita
  serve(
    on("GET", ACCESS, { body: { data: { scopes: [] } } }),
    on("GET", "/branches", { body: LIST_BODY }),
    on("GET", "/yards", { body: LIST_BODY }),
    on("GET", "/teams", { body: LIST_BODY }),
    on("GET", "/jurisdiction-profiles", { body: LIST_BODY }),
  );
  const open = await mount(React.createElement(UserFormModal, { user: TECH, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  await click(button(open.container, /Ajustar escopo de acesso/));
  assert.equal(countGets(ACCESS), 1, "CA-01′(c): abrir o campo faz exatamente 1 GET de escopo");
  assert.equal(countGets("/branches"), 1, "CA-01′(c): 1 GET de filiais");
  assert.equal(countGets("/yards"), 1, "CA-01′(c): 1 GET de pátios");
  assert.equal(countGets("/teams"), 1, "CA-01′(c): 1 GET de equipes");
  assert.equal(countGets("/jurisdiction-profiles"), 1, "CA-01′(c): 1 GET de perfis");
  assert.equal(writes().length, 0, "CA-01′(c): abrir o campo não escreve nada");
  const fieldset = elements(open.container, (el) => el.getAttribute("id") === "user-field-scope")[0];
  assert.ok(fieldset, "CA-01′(c): o campo de escopo aparece");
  assert.equal(fieldset.getAttribute("id"), "user-field-scope", "CA-01′(c): id do campo");
  assert.equal(fieldset.getAttribute("data-state"), "loaded", "CA-01′(c): estado carregado após o GET");
  assert.equal(propsOf(button(open.container, /Salvar alterações/)).disabled, false, "CA-01′(c): carregado → salvar habilitado");
  await open.unmount();

  // (d1) enquanto o GET não voltou, o salvar fica bloqueado; ao voltar, libera
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  serve(
    on("GET", ACCESS, { body: { data: { scopes: [] } }, hold }),
    on("GET", "/branches", { body: LIST_BODY }),
    on("GET", "/yards", { body: LIST_BODY }),
    on("GET", "/teams", { body: LIST_BODY }),
    on("GET", "/jurisdiction-profiles", { body: LIST_BODY }),
  );
  const gate = await mount(React.createElement(UserFormModal, { user: TECH, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  const gateOpen = button(gate.container, /Ajustar escopo de acesso/);
  await act(async () => {
    (propsOf(gateOpen).onClick as () => void)();
  });
  await settle();
  assert.equal(propsOf(button(gate.container, /Salvar alterações/)).disabled, true, "CA-01′(d): GET em voo → salvar bloqueado");
  release();
  await settle();
  assert.equal(propsOf(button(gate.container, /Salvar alterações/)).disabled, false, "CA-01′(d): GET carregado → salvar liberado");
  await gate.unmount();

  // (d2) GET com erro → o campo mostra o erro e o salvar continua bloqueado
  serve(
    on("GET", ACCESS, { status: 500 }),
    on("GET", "/branches", { body: LIST_BODY }),
    on("GET", "/yards", { body: LIST_BODY }),
    on("GET", "/teams", { body: LIST_BODY }),
    on("GET", "/jurisdiction-profiles", { body: LIST_BODY }),
  );
  const broken = await mount(React.createElement(UserFormModal, { user: TECH, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  await click(button(broken.container, /Ajustar escopo de acesso/));
  const brokenFieldset = elements(broken.container, (el) => el.getAttribute("id") === "user-field-scope")[0];
  assert.equal(brokenFieldset.getAttribute("data-state"), "error", "CA-01′(d): estado de erro");
  assert.match(text(broken.container), /Não foi possível carregar o alcance\./, "CA-01′(d): mensagem de erro");
  assert.equal(propsOf(button(broken.container, /Salvar alterações/)).disabled, true, "CA-01′(d): erro → salvar bloqueado");
  await broken.unmount();
});
test("T-07 · marcar e desmarcar filiais preserva os demais vínculos do usuário", async () => {
  const original = [
    { scopeType: "BRANCH", resourceId: "branch-a" },
    { scopeType: "BRANCH", resourceId: "branch-b" },
    { scopeType: "AUTHORITY", resourceId: "authority-a" },
  ] as const;
  let changed: readonly import("../src/modules/users/users.types").UserAccessScopeEntry[] = original;
  const mounted = await mount(React.createElement(UserAccessScopeField, {
    id: "test-scope",
    loadState: "loaded",
    value: original,
    optionLists: {
      BRANCH: { source: "api", items: [
        { id: "branch-a", name: "Filial Norte" },
        { id: "branch-b", name: "Filial Sul" },
        { id: "branch-c", name: "Filial Central" },
      ] },
    },
    onChange: (scopes) => { changed = scopes; },
  }));
  try {
    await click(button(mounted.container, /Mais opções/));
    const inputs = elements(mounted.container, (el) => el.localName === "input");
    const first = inputs.find((el) => el.getAttribute("id") === "test-scope-branch-branch-a");
    const second = inputs.find((el) => el.getAttribute("id") === "test-scope-branch-branch-b");
    const third = inputs.find((el) => el.getAttribute("id") === "test-scope-branch-branch-c");
    assert.ok(first && second && third, "cada filial deve ter sua própria marcação");
    assert.equal(propsOf(first).checked, true);
    assert.equal(propsOf(second).checked, true);
    assert.equal(propsOf(third).checked, false);
    await act(async () => (propsOf(third).onChange as () => void)());
    assert.deepEqual(changed, [...original, { scopeType: "BRANCH", resourceId: "branch-c" }]);
    await act(async () => (propsOf(first).onChange as () => void)());
    assert.deepEqual(changed, original.slice(1));
  } finally {
    await mounted.unmount();
  }
});

test("T-08 · salvar o alcance apenas consultado não grava cadastro nem concessões", async () => {
  serve(
    on("GET", "/access-scope", { body: { data: { scopes: [] } } }),
    on("GET", "/branches", { body: LIST_BODY }),
    on("GET", "/yards", { body: LIST_BODY }),
    on("GET", "/teams", { body: LIST_BODY }),
    on("GET", "/jurisdiction-profiles", { body: LIST_BODY }),
    on("PATCH", "/users/", { body: { data: TECH } }),
    on("PUT", "/access-scope", { body: { data: { scopes: [] } } }),
  );
  const mounted = await mount(React.createElement(UserFormModal, {
    user: TECH, context: CONTEXT, onClose: () => {}, onSaved: () => {},
  }));
  try {
    await click(button(mounted.container, /Ajustar escopo de acesso/));
    const [form] = elements(mounted.container, (el) => el.localName === "form");
    assert.ok(form);
    await act(async () => (propsOf(form).onSubmit as (event: { preventDefault(): void }) => Promise<void>)({
      preventDefault() {},
    }));
    assert.deepEqual(writes(), []);
  } finally {
    await mounted.unmount();
  }
});

test("T-08b · a edição de alcance envia só o PUT do conjunto e relê o alvo", async () => {
  const original = [{ scopeType: "YARD", resourceId: "yard-1" }];
  let written = false;
  serve(
    (call) => call.method === "GET" && call.url.endsWith("/access-scope")
      ? { body: { data: { scopes: written ? [] : original } } } : undefined,
    on("GET", "/branches", { body: LIST_BODY }),
    on("GET", "/yards", { body: { data: { items: [{ id: "yard-1", name: "Pátio A", isActive: true }], pagination: { limit: 20, offset: 0, total: 1 } } } }),
    on("GET", "/teams", { body: LIST_BODY }),
    on("GET", "/jurisdiction-profiles", { body: LIST_BODY }),
    (call) => {
      if (call.method !== "PUT" || !call.url.endsWith("/access-scope")) return undefined;
      written = true;
      return { body: { data: { scopes: [] } } };
    },
    on("PATCH", "/users/", { body: { data: TECH } }),
  );
  const mounted = await mount(React.createElement(UserFormModal, {
    user: TECH, context: CONTEXT, onClose: () => {}, onSaved: () => {},
  }));
  try {
    await click(button(mounted.container, /Ajustar escopo de acesso/));
    const [yard] = elements(mounted.container, (el) => el.getAttribute("id") === "user-field-scope-yard-yard-1");
    assert.ok(yard);
    assert.equal(propsOf(yard).checked, true);
    await act(async () => (propsOf(yard).onChange as () => void)());
    const [form] = elements(mounted.container, (el) => el.localName === "form");
    assert.ok(form);
    await act(async () => (propsOf(form).onSubmit as (event: { preventDefault(): void }) => Promise<void>)({
      preventDefault() {},
    }));
    assert.deepEqual(writes().map(({ method, url, rawBody }) => [method, url.endsWith("/access-scope"), JSON.parse(rawBody ?? "")]), [
      ["PUT", true, { scopes: [], expected_scopes: original }],
    ]);
    assert.equal(countGets("/access-scope"), 2);
  } finally {
    await mounted.unmount();
  }
});

test("T-09 · a edição de alcance que a tela não pode oferecer fica oculta", async () => {
  serve();
  const mounted = await mount(React.createElement(UserFormModal, {
    user: TECH, context: CONTEXT, onClose: () => {}, onSaved: () => {}, canAdjustScope: false,
  }));
  try {
    assert.doesNotMatch(text(mounted.container), /Ajustar escopo de acesso/);
    assert.equal(calls.length, 0);
  } finally {
    await mounted.unmount();
  }
});
test("J1-1 janela mostra a filial incluída, mantém a marcação local e só grava após novo envio", async () => {
  const north = { scopeType: "BRANCH", resourceId: "branch-north" };
  const south = { scopeType: "BRANCH", resourceId: "branch-south" };
  const savedBody = { data: { scopes: [north, south] } };
  let submits = 0;
  serve(
    (call) => call.method === "GET" && call.url.endsWith("/access-scope")
      ? { body: submits === 2 ? savedBody : { data: { scopes: submits === 1 ? [north] : [] } } } : undefined,
    (call) => call.method === "PUT" && call.url.endsWith("/access-scope")
      ? (++submits === 1 ? { status: 409, reason: "user_access_scope_stale" } : { body: savedBody }) : undefined,
    on("GET", "/branches", { body: { data: {
      items: [{ id: north.resourceId, name: "Filial Norte" }, { id: south.resourceId, name: "Filial Sul" }],
      pagination: { limit: 20, offset: 0, total: 2 },
    } } }),
    on("GET", "/yards", { body: LIST_BODY }),
    on("GET", "/teams", { body: LIST_BODY }),
    on("GET", "/jurisdiction-profiles", { body: LIST_BODY }),
  );
  let saved = false;
  const mounted = await mount(React.createElement(UserFormModal, {
    user: TECH, context: CONTEXT, onClose: () => {}, onSaved: () => { saved = true; },
  }));
  try {
    await click(button(mounted.container, /Ajustar escopo de acesso/));
    await click(button(mounted.container, /Mais opções/));
    const checkbox = (id: string) => elements(mounted.container, (el) => el.getAttribute("id") === "user-field-scope-branch-" + id)[0];
    await act(async () => (propsOf(checkbox(south.resourceId)).onChange as () => void)());
    const [form] = elements(mounted.container, (el) => el.localName === "form");
    const submit = () => act(async () => (propsOf(form).onSubmit as (e: { preventDefault(): void }) => Promise<void>)({ preventDefault() {} }));

    await submit();
    assert.match(text(mounted.container), /Incluído: Filial Norte.*Suas marcações foram mantidas/);
    assert.equal(propsOf(checkbox(south.resourceId)).checked, true);
    assert.equal(propsOf(checkbox(north.resourceId)).checked, true);
    assert.equal(submits, 1);
    assert.equal(saved, false);

    await submit();
    assert.deepEqual(writes().map(({ rawBody }) => JSON.parse(rawBody ?? "")), [
      { scopes: [{ scope_type: "BRANCH", resource_id: south.resourceId }], expected_scopes: [] },
      { scopes: [north, south].map((s) => ({ scope_type: s.scopeType, resource_id: s.resourceId })), expected_scopes: [north] },
    ]);
    assert.equal(saved, true);
  } finally {
    await mounted.unmount();
  }
});
test("J1-1 janela de perfis conserva a escolha local e a nova concessão", async () => {
  let submits = 0;
  const current = { ...TECH, roles: ["field_technician", "manager"] };
  serve(
    on("GET", "/users/", { body: { data: current } }),
    (call) => call.method === "PATCH" && call.url.includes("/users/")
      ? (++submits === 1
        ? { status: 409, reason: "user_roles_stale" }
        : { body: { data: { ...current, roles: [...current.roles, "operator"] } } })
      : undefined,
  );
  const mounted = await mount(React.createElement(UserFormModal, {
    user: TECH, context: CONTEXT, assignableRoles: ["field_technician", "manager", "operator"], onClose: () => {}, onSaved: () => {},
  }));
  try {
    const checkbox = (label: string) => {
      const [row] = elements(mounted.container, (el) => el.localName === "label" && text(el) === label);
      const [input] = elements(row, (el) => el.localName === "input");
      return input;
    };
    await act(async () => (propsOf(checkbox("Operador Logístico")).onChange as () => void)());
    const [form] = elements(mounted.container, (el) => el.localName === "form");
    const submit = () => act(async () => (propsOf(form).onSubmit as (event: { preventDefault(): void }) => Promise<void>)({ preventDefault() {} }));

    await submit();
    assert.match(text(mounted.container), /Incluído: Gestor Operacional.*Suas marcações foram mantidas/);
    assert.equal(propsOf(checkbox("Operador Logístico")).checked, true);
    assert.equal(propsOf(checkbox("Gestor Operacional")).checked, true);
    assert.equal(submits, 1);

    await submit();
    assert.deepEqual(writes().map(({ rawBody }) => JSON.parse(rawBody ?? "")), [
      { roles: ["field_technician", "operator"], expected_roles: TECH.roles },
      { roles: ["field_technician", "manager", "operator"], expected_roles: current.roles },
    ]);
  } finally {
    await mounted.unmount();
  }
});
