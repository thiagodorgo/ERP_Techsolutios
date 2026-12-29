import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M05-01 — "Perfil fiscal do repasse" do pátio. O `fetch` é o único dublê.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { YardTaxProfilePanel } = await import("../src/modules/patios/yards/components/YardTaxProfilePanel");
const service = await import("../src/modules/patios/yards/yard-tax-profile.service");

const act = React.act;
const YARD = "11111111-1111-4111-8111-111111111111";
const PATH = `/api/v1/payouts/yards/${YARD}/tax-profile`;
const draft = { id: "r1", scopeType: "YARD", taxCode: "ISS", ratePercent: "2.500000", regime: "Simples", source: "Lei 1", incidenceMunicipalityCode: "3550308", status: "DRAFT", effectiveFrom: null, effectiveTo: null, needsCompletion: false };
const inherited = { ...draft, id: "r2", scopeType: "GROUP", taxCode: "PIS", status: "ACTIVE" };

let calls: { method: string; path: string; body: unknown }[] = [];
let items: unknown[] = [];
let status = 200;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  calls.push({ method: init?.method ?? "GET", path: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
  const ok = status < 400;
  return new Response(JSON.stringify(ok ? { items } : { error: { code: "ERRO", message: "falha" } }), { status: ok && init?.method === "POST" ? 201 : status, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;
beforeEach(() => { calls = []; items = [draft, inherited]; status = 200; });

const settle = async () => { for (let step = 0; step < 6; step += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
async function mount(manage = true) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(React.createElement(YardTaxProfilePanel, { yardId: YARD, timezone: "America/Sao_Paulo", context: { token: "t", tenantId: "org" }, canReadRules: true, canManageRules: manage })); });
  await settle();
  return { container, close: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}
const buttons = (root: MiniDomElement) => elements(root, (el) => el.localName === "button").map((el) => text(el).trim());
const click = async (el: MiniDomElement) => { await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} })); await settle(); };
const row = (root: MiniDomElement, id: string) => elements(root, (el) => el.getAttribute("data-row-key") === id)[0]!;

test("lista com origem e situação; sem manage_rules não há ação nenhuma", async () => {
  const view = await mount(false);
  const shown = text(view.container);
  assert.match(shown, /ISS/);
  assert.match(shown, /2,5%/);
  assert.match(shown, /Herdada do grupo/);
  assert.match(shown, /Rascunho/);
  await click(row(view.container, "r1"));
  assert.equal(buttons(view.container).some((label) => /rascunho/i.test(label)), false);
  assert.deepEqual(calls.map((call) => call.method), ["GET"]);
  await view.close();
});

test("revisar rascunho envia o anterior e a alíquota com ponto, sem conta", async () => {
  const view = await mount();
  await click(row(view.container, "r1"));
  const review = elements(view.container, (el) => el.localName === "button" && text(el).trim() === "Revisar rascunho")[0]!;
  await click(review);
  const form = elements(dom.doc.body, (el) => el.hasAttribute("data-rascunho-fiscal"))[0]!;
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
  const post = calls.find((call) => call.method === "POST")!;
  assert.equal(post.path, PATH);
  assert.deepEqual(post.body, { taxCode: "ISS", ratePercent: "2.5", regime: "Simples", source: "Lei 1", incidenceMunicipalityCode: "3550308", supersedesRuleId: "r1" });
  assert.match(text(view.container), /Rascunho gravado/);
  await view.close();
});

test("estados: 403 e erro não viram lista vazia; contrato ilegível é recusado", async () => {
  status = 403;
  let view = await mount();
  assert.match(text(view.container), /Acesso não permitido/);
  await view.close();
  status = 500;
  view = await mount();
  assert.match(text(view.container), /Não foi possível carregar o perfil fiscal/);
  assert.doesNotMatch(text(view.container), /Nenhuma regra fiscal/);
  await view.close();
  assert.throws(() => service.adaptTaxProfile({ items: [{ id: "x", status: "???" }] }));
  assert.throws(() => service.adaptTaxProfile({}));
});
