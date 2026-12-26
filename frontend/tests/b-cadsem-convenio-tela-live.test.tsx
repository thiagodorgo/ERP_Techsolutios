import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-CADSEM F20 (CA-F20-1) — a tela do convênio diz a que pátios ele se aplica: nada vem marcado, o registro antigo
// abre com o que está gravado, a edição só manda a aplicação quando ela muda e a recusa aparece em português.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { PerfilFormModal } = await import("../src/modules/patios/profiles/components/PerfilFormModal");
const { adaptProfileDetailResponse, getYardApplicationLabel } = await import("../src/modules/patios/profiles/profiles.adapter");
const h = React.createElement;
const act = React.act;

type Call = { method: string; url: string; body: Record<string, unknown> | undefined };
let calls: Call[] = [];
let refusal: { status: number; reason: string } | null = null;
let yardsFail = false;
const YARDS = [{ id: "y1", name: "Pátio Central" }, { id: "y2", name: "Pátio Norte" }];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const call: Call = { method: (init?.method ?? "GET").toUpperCase(), url: String(input), body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined };
  calls.push(call);
  if (call.method === "GET" && call.url.includes("/yards")) {
    if (yardsFail) return json(503, {});
    return json(200, { data: { items: YARDS, pagination: { limit: 20, offset: 0, total: YARDS.length } } });
  }
  if (refusal) return json(refusal.status, { error: { code: "X", reason: refusal.reason } });
  return json(call.method === "POST" ? 201 : 200, { data: { id: "p1", name: "Convênio", scope: "PUBLIC_AGREEMENT" } });
}) as typeof fetch;

const stored = (appliesToAllYards: boolean, yardIds: string[]) =>
  adaptProfileDetailResponse({ data: { id: "p1", name: "Convênio antigo", scope: "PUBLIC_AGREEMENT", appliesToAllYards, yardIds } })!;

async function mount(profile: ReturnType<typeof stored> | null) {
  calls = [];
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(h(PerfilFormModal, { profile, context: {}, onClose: () => {}, onSaved: () => {} })); });
  const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0)))); };
  await settle();
  const byId = (id: string) => {
    const found = elements(container, (el) => el.getAttribute("id") === id)[0];
    assert.ok(found, `campo ${id} ausente`);
    return found;
  };
  const change = async (el: MiniDomElement, target: Record<string, unknown>) => {
    await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target, currentTarget: target }));
    await settle();
  };
  return {
    container, byId, change,
    check: (id: string, checked = true) => change(byId(id), { checked }),
    isChecked: (id: string) => propsOf(byId(id)).checked === true,
    writes: () => calls.filter((call) => call.method !== "GET"),
    async submit() {
      const form = elements(container, (el) => el.localName === "form")[0]!;
      await act(async () => (propsOf(form).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} }));
      await settle();
    },
    async close() { await act(async () => root.unmount()); dom.doc.body.removeChild(container); refusal = null; yardsFail = false; },
  };
}

test("convênio novo: nada vem marcado e sem pátio nada é enviado", async () => {
  const view = await mount(null);
  try {
    for (const id of ["perfil-field-all-yards", "perfil-field-yard-y1", "perfil-field-yard-y2"]) assert.equal(view.isChecked(id), false, id);
    await view.change(view.byId("perfil-field-name"), { value: "Convênio novo" });
    await view.submit();
    assert.equal(view.writes().length, 0);
    assert.match(text(view.container), /Marque ao menos um pátio ou “Vale para todos os pátios”\./);
  } finally { await view.close(); }
});

test("convênio novo: envia os pátios escolhidos; ou a marcação de todos, sem lista", async () => {
  for (const all of [false, true]) {
    const view = await mount(null);
    try {
      await view.change(view.byId("perfil-field-name"), { value: "Convênio novo" });
      await view.check("perfil-field-yard-y2");
      if (all) await view.check("perfil-field-all-yards");
      await view.submit();
      const [post] = view.writes();
      assert.equal(post!.method, "POST");
      assert.equal(post!.body!.appliesToAllYards, all);
      assert.deepEqual(post!.body!.yardIds, all ? [] : ["y2"]);
    } finally { await view.close(); }
  }
});

test("edição: abre com o gravado, não deixa ficar sem pátio e só manda a aplicação quando muda", async () => {
  const view = await mount(stored(false, ["y1"]));
  try {
    assert.equal(view.isChecked("perfil-field-yard-y1"), true);
    assert.equal(view.isChecked("perfil-field-yard-y2"), false);
    assert.equal(view.isChecked("perfil-field-all-yards"), false);
    await view.submit();
    assert.equal("appliesToAllYards" in view.writes()[0]!.body!, false);
    assert.equal("yardIds" in view.writes()[0]!.body!, false);
    await view.check("perfil-field-yard-y1", false);
    await view.submit();
    assert.equal(view.writes().length, 1, "sem pátio nenhum PATCH sai");
    await view.check("perfil-field-yard-y2");
    await view.submit();
    assert.deepEqual(view.writes()[1]!.body!.yardIds, ["y2"]);
    assert.equal(view.writes()[1]!.body!.appliesToAllYards, false);
  } finally { await view.close(); }
});

test("edição de registro que vale para todos abre marcado", async () => {
  const view = await mount(stored(true, []));
  try {
    assert.equal(view.isChecked("perfil-field-all-yards"), true);
  } finally { await view.close(); }
});

test("recusas do servidor aparecem em português", async () => {
  const cases = [
    { status: 422, reason: "jurisdiction_scope_required", message: /Marque ao menos um pátio ou “Vale para todos os pátios”\./ },
    { status: 422, reason: "invalid_yard_reference", message: /Um pátio escolhido não existe mais/ },
    { status: 403, reason: "org_scope_forbidden", message: /Só quem tem acesso à organização inteira/ },
    { status: 503, reason: "scope_reader_unavailable", message: /Não foi possível conferir o seu acesso agora/ },
  ];
  for (const item of cases) {
    const view = await mount(null);
    try {
      refusal = item;
      await view.change(view.byId("perfil-field-name"), { value: "Convênio novo" });
      await view.check("perfil-field-all-yards");
      await view.submit();
      assert.match(text(view.container), item.message, item.reason);
    } finally { await view.close(); }
  }
});

test("lista de pátios com falha aparece como erro, com nova tentativa", async () => {
  yardsFail = true;
  const view = await mount(null);
  try {
    assert.match(text(view.container), /Não foi possível consultar os Pátios\./);
    assert.equal(elements(view.container, (el) => el.localName === "button" && /Tentar novamente/.test(text(el))).length, 1);
  } finally { await view.close(); }
});

test("rótulo de aplicação na lista", () => {
  const names = new Map(YARDS.map((yard) => [yard.id, yard.name]));
  assert.equal(getYardApplicationLabel({ appliesToAllYards: true, yardIds: [] }, names), "Todos os pátios");
  assert.equal(getYardApplicationLabel({ appliesToAllYards: false, yardIds: ["y1", "y2"] }, names), "Pátio Central, Pátio Norte");
  assert.equal(getYardApplicationLabel({ appliesToAllYards: false, yardIds: ["y9"] }, names), "1 pátio(s)");
  assert.equal(getYardApplicationLabel({ appliesToAllYards: false, yardIds: [] }, names), "—");
});
