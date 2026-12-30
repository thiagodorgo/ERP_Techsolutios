import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M08-10b (10b2) — "Buscar na base externa" no cartão Pessoas do processo. O componente é o REAL; o `fetch` é o
// único dublê e responde como as rotas do contrato. A montagem nos dois pontos (página e janela) está no teste A15.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => { consoleErrors.push(args.map(String).join(" ")); };
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ProcessPeopleCard } = await import("../src/modules/patios/processes/components/ProcessPeopleCard");

type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 12; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const ID = "00000000-0000-4000-8000-0000000000a1";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Options = {
  availability?: string;
  hasOwner?: boolean;
  post?: () => Response | Promise<Response>;
  calls?: Record<string, unknown>[];
};

function installServer(options: Options = {}) {
  const log: { method: string; path: string }[] = [];
  const state = { owner: options.hasOwner ?? false, calls: options.calls ?? [] as Record<string, unknown>[] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, "").split("?")[0]!;
    const method = init?.method ?? "GET";
    log.push({ method, path });
    if (path === `/impound-processes/${ID}/parties`) {
      return json({ data: state.owner ? [{ id: "r1", partyId: "p1", role: "OWNER", roleLabel: "Proprietário", effectiveAt: "2026-12-20T12:00:00.000Z", source: "operator", snapshot: { displayName: "Pessoa Exemplo", document: "***.***.**1-**", contacts: [] }, party: { id: "p1", contacts: [] } }] : [] });
    }
    if (path === `/impound-processes/${ID}/parties/insights`) return json({ data: [] });
    if (path === "/parties/external-lookups/me") {
      const availability = options.availability ?? "AVAILABLE";
      return json({ data: { availability, dailyLimit: 10, usedToday: availability === "LIMIT_REACHED" ? 10 : 3, remainingToday: availability === "LIMIT_REACHED" ? 0 : 7, resetsAt: "2026-12-30T03:00:00.000Z" } });
    }
    if (path === `/impound-processes/${ID}/external-owner-lookups`) return json({ data: { items: state.calls, nextCursor: null } });
    if (path === `/impound-processes/${ID}/external-owner-lookup` && method === "POST") {
      if (options.post) return options.post();
      state.owner = true;
      state.calls = [{ id: "c1", occurredAt: "2026-12-29T13:00:00.000Z", status: "FOUND", application: "OWNER_CREATED", contactsAdded: 2, performedBy: { userId: "u", name: "Operador Exemplo" }, unitCost: "9.99" }];
      return json({ data: { id: "c1", status: "FOUND", application: "OWNER_CREATED", contactsAdded: 2, ownerSuggestion: null, remainingToday: 6, unitCost: "9.99" } }, 201);
    }
    return json({ error: { code: "NOT_FOUND" } }, 404);
  }) as typeof fetch;
  return { log, posts: () => log.filter((item) => item.method === "POST"), of: (suffix: string) => log.filter((item) => item.path.endsWith(suffix)) };
}

const KEY = "parties:external_lookup";

async function mount(permissions: readonly string[], plate: string | null = "TST1A23") {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const changed = { count: 0 };
  const context = { tenantId: "org-teste", role: "Operador de Pátio", permissions: [...permissions] };
  async function render(vehiclePlate: string | null) {
    await act(async () => root.render(React.createElement(ProcessPeopleCard, { processId: ID, context, canUpdate: true, vehiclePlate, onChanged: () => { changed.count += 1; } })));
    await settle();
  }
  await render(plate);
  return { container, changed, render, async unmount() { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const buttons = (root: MiniDomElement) => elements(root, (el) => el.localName === "button");
const button = (root: MiniDomElement, label: RegExp) => buttons(root).find((el) => label.test(text(el)));
const dialog = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("role") === "dialog")[0];
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento ausente");
  await act(async () => { (propsOf(el).onClick as (event?: unknown) => void)({ preventDefault() {} }); });
  await settle();
}

test("T-09 · sem a chave não há seção nem pedido; com proprietário não há ação nem pedido de saldo", async () => {
  const none = installServer();
  const page = await mount(["impound:update"]);
  assert.ok(!button(page.container, /Buscar na base externa/), "sem botão de consulta");
  assert.doesNotMatch(text(page.container), /Consultas externas/);
  assert.equal(none.of("external-lookups/me").length + none.of("external-owner-lookups").length + none.posts().length, 0, "zero requisição sem a chave");
  await page.unmount();

  const owner = installServer({ hasOwner: true });
  const second = await mount([KEY]);
  assert.ok(!button(second.container, /Buscar na base externa/), "com proprietário o botão some");
  assert.equal(owner.of("external-lookups/me").length, 0);
  assert.equal(owner.posts().length, 0);
  assert.match(text(second.container), /Nenhuma consulta externa neste processo/);
  await second.unmount();
});

test("T-10 · indisponível, sem teto e sem saldo desligam o botão com o motivo e não fazem POST", async () => {
  for (const [availability, reason] of [["PROVIDER_UNAVAILABLE", /ainda não está ligada/], ["NO_DAILY_LIMIT", /não está habilitada/], ["LIMIT_REACHED", /Você usou as 10 consultas/]] as const) {
    const server = installServer({ availability });
    const page = await mount([KEY]);
    const action = button(page.container, /Buscar na base externa/);
    assert.ok(action, "action ausente");
    assert.equal(propsOf(action).disabled, true, availability);
    assert.match(text(page.container), reason);
    assert.equal(server.posts().length, 0);
    await page.unmount();
  }
  const server = installServer();
  const page = await mount([KEY], null);
  assert.equal(propsOf(button(page.container, /Buscar na base externa/)!).disabled, true, "sem placa");
  assert.equal(server.posts().length, 0);
  await page.unmount();
});

test("T-11/T-13 · cancelar não faz POST; confirmar mostra saldo e teto, faz um POST só e relê pessoas, saldo e histórico", async () => {
  let release: (value: Response) => void = () => undefined;
  const server = installServer();
  const page = await mount([KEY]);
  await click(button(page.container, /Buscar na base externa/));
  const modal = dialog(page.container);
  assert.ok(modal, "modal ausente");
  assert.match(text(modal), /consulta paga/);
  assert.match(text(modal), /Restam 7 de 10/);
  assert.match(text(modal), /TST1A23/);
  await click(button(dialog(page.container)!, /^Cancelar$/));
  assert.equal(server.posts().length, 0);

  await click(button(page.container, /Buscar na base externa/));
  const confirm = button(dialog(page.container)!, /Confirmar consulta/);
  await act(async () => {
    (propsOf(confirm!).onClick as () => void)();
    (propsOf(confirm!).onClick as () => void)();
  });
  await settle();
  assert.equal(server.posts().length, 1, "duplo clique = um POST");
  assert.equal(server.of("/parties").length, 2, "pessoas relidas");
  assert.equal(server.of("external-owner-lookups").length, 2, "histórico relido");
  assert.ok(page.changed.count >= 1, "a ficha é relida");
  assert.match(text(page.container), /Proprietário cadastrado e registrado/);
  assert.match(text(page.container), /Operador Exemplo/);
  assert.doesNotMatch(text(page.container), /9\.99|R\$|BRL/, "sem custo nem moeda");
  assert.ok(!button(page.container, /Buscar na base externa/), "com o proprietário registrado o botão some");
  void release;
  await page.unmount();
});

test("T-11 · corrigir a placa invalida a confirmação de consulta paga", async (t) => {
  const server = installServer();
  const page = await mount([KEY]);
  t.after(page.unmount);

  await click(button(page.container, /Buscar na base externa/));
  assert.match(text(dialog(page.container)!), /TST1A23/);

  await page.render("TST4B56");
  assert.equal(dialog(page.container), undefined, "a confirmação da placa anterior deve fechar");
  assert.equal(server.posts().length, 0);

  await page.render("TST1A23");
  assert.equal(dialog(page.container), undefined, "a confirmação anterior não pode reaparecer");
  await page.render("TST4B56");
  await click(button(page.container, /Buscar na base externa/));
  assert.match(text(dialog(page.container)!), /TST4B56/);
  await click(button(dialog(page.container)!, /Confirmar consulta/));
  assert.equal(server.posts().length, 1);
});

test("T-12 · a sugestão aparece só mascarada", async () => {
  installServer({ post: () => json({ data: { id: "c2", status: "FOUND", application: "SUGGESTION_MISMATCH", contactsAdded: 0, remainingToday: 6, ownerSuggestion: { partyId: "p9", reason: "IDENTITY_MISMATCH", externalDocumentType: "CPF", externalDocumentMasked: "***.123.**-**", externalDisplayNameMasked: "F*** S***", externalDocument: "12345678901" } } }, 201) });
  const page = await mount([KEY]);
  await click(button(page.container, /Buscar na base externa/));
  await click(button(dialog(page.container)!, /Confirmar consulta/));
  assert.match(text(page.container), /F\*\*\* S\*\*\*/);
  assert.match(text(page.container), /\*\*\*\.123\.\*\*-\*\*/);
  assert.match(text(page.container), /Outra pessoa na base; nada foi alterado/);
  assert.doesNotMatch(text(page.container), /12345678901/);
  await page.unmount();
});

test("T-14 · falha nunca aparenta aplicação e não repete sozinha", async () => {
  for (const [name, post, expected] of [
    ["provedor", () => json({ error: { code: "X", reason: "provider_unavailable", message: "english" } }, 503), /não respondeu/],
    ["teto", () => json({ error: { code: "X", reason: "daily_limit_reached" } }, 429), /atingiu o teto/],
    ["sem rede", () => Promise.reject(new TypeError("fetch failed")), /Não foi possível confirmar/],
  ] as const) {
    const server = installServer({ post: post as () => Response });
    const page = await mount([KEY]);
    await click(button(page.container, /Buscar na base externa/));
    await click(button(dialog(page.container)!, /Confirmar consulta/));
    assert.equal(server.posts().length, 1, `${name}: um POST só`);
    assert.match(text(page.container), expected, name);
    assert.doesNotMatch(text(page.container), /Proprietário cadastrado/, name);
    assert.doesNotMatch(text(page.container), /english/, name);
    await page.unmount();
  }
});

test("histórico: linha abre o detalhe e 403 mostra acesso não permitido", async () => {
  installServer({ calls: [{ id: "c9", occurredAt: "2026-12-29T13:00:00.000Z", status: "NOT_FOUND", application: null, contactsAdded: 0, performedBy: { userId: "u", name: "Operador Exemplo" } }] });
  const page = await mount([KEY]);
  const row = elements(page.container, (el) => el.localName === "tr" && /Não encontrado/.test(text(el)))[0];
  assert.ok(row, "row ausente");
  await click(row);
  assert.match(text(page.container), /Feita por: Operador Exemplo/);
  await page.unmount();

  const server = installServer();
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes("external-owner-lookups") ? json({ error: { code: "X", reason: "scope_forbidden" } }, 403) : original(input, init)) as typeof fetch;
  const denied = await mount([KEY]);
  assert.match(text(denied.container), /Acesso não permitido/);
  assert.ok(!button(denied.container, /Buscar na base externa/), "sem botão de consulta");
  assert.equal(server.posts().length, 0);
  await denied.unmount();
});
