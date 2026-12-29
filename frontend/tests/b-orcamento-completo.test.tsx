import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-ORCAMENTO-COMPLETO (fatia T) — criar, completar, aprovar e recusar, com as telas MONTADAS e um servidor de mentira que
// segue o contrato do servidor real (o corpo é conferido no serviço de verdade por `tests/b-orcamento-completo-corpo-web.test.ts`).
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
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { OrcamentosPage } = await import("../src/modules/registry/service-quotes/pages/OrcamentosPage");
const { QuoteTab } = await import("../src/modules/work-orders/components/tabs/QuoteTab");
const { ServiceQuoteFormModal } = await import("../src/modules/registry/service-quotes/components/ServiceQuoteFormModal");

type Json = Record<string, unknown>;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const ORG = "org-a";
const NORTE = { id: "22222222-2222-4222-8222-222222222221", name: "Pátio Norte" };
const SUL = { id: "22222222-2222-4222-8222-222222222222", name: "Pátio Sul" };
const LESTE = { id: "22222222-2222-4222-8222-222222222223", name: "Pátio Leste" };
const SERVICE = "33333333-3333-4333-8333-333333333331";
const CUSTOMER = "44444444-4444-4444-8444-444444444441";
const OS1 = "55555555-5555-4555-8555-555555555551";
const OS2 = "55555555-5555-4555-8555-555555555552";
const READ = ["service_quotes:read"];
const EDIT = [...READ, "service_quotes:create", "service_quotes:update"];
const ALL = [...EDIT, "service_quotes:approve"];
const DECIDE = [...READ, "service_quotes:approve"];

const COMPLETE: Json = {
  id: "orc-1", number: "ORC-7", workOrderId: null, customerId: null, serviceCatalogId: SERVICE, frozenUnitPrice: 125, frozenCurrency: "BRL",
  quantity: 2, frozenTotal: 250, priceSource: "manual", status: "draft", isActive: true, frozenAt: "2026-12-26T12:00:00.000Z", createdAt: "2026-12-26T12:00:00.000Z",
  notes: "Portão azul", vehiclePlate: "ABC1D23", vehicleModel: "Modelo Sintético", vehicleColor: "Branca", ownerName: "Pessoa Sintética", yardId: SUL.id,
  serviceAddress: "Rua da Coleta, 10", serviceCity: "Cidade Sintética", serviceState: "SP", destinationAddress: "Rua da Entrega, 20",
  activationMode: "Telefone", version: 3, missingFields: [], createdWorkOrderId: null, rejectionReason: null, rejectedAt: null,
};
const INCOMPLETE: Json = { ...COMPLETE, vehiclePlate: null, yardId: null, serviceAddress: null, serviceCity: null, serviceState: null, missingFields: ["vehicle_plate", "yard_id", "origin", "campo_novo"] };

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => reply(status, { error: { code: "SERVICE_QUOTE_UNPROCESSABLE", reason, message: "texto do servidor" } });

type Answer = () => Response | Promise<Response>;
type Call = { readonly method: string; readonly path: string; readonly body: Json };
let quote: Json = COMPLETE;
let catalogDeclares: boolean | null = true;
let sent: Call[] = [];
let detailReads = 0;
let yardReads = 0;
let writes: Answer[] = [];
let yardOptions = [NORTE, SUL];
let orderYard: Record<string, Answer> = {};
let orderDetail: Record<string, Answer> = {};
let orderReads: string[] = [];

function serve(options: { quote?: Json; writes?: Answer[]; yards?: { id: string; name: string }[]; orderYard?: Record<string, Answer> } = {}) {
  quote = options.quote ?? COMPLETE;
  catalogDeclares = true;
  writes = [...(options.writes ?? [])];
  yardOptions = options.yards ?? [NORTE, SUL];
  orderYard = options.orderYard ?? {};
  sent = [];
  detailReads = 0;
  yardReads = 0;
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  const path = url.pathname.replace("/api/v1", "");
  const method = init?.method ?? "GET";
  if (method !== "GET") {
    sent.push({ method, path, body: JSON.parse(String(init!.body)) as Json });
    const next = writes.shift();
    if (next) return next();
    return reply(200, { data: { ...quote, workOrderId: "os-9" } });
  }
  if (path === "/work-orders/options/yards") {
    yardReads += 1;
    return reply(200, { data: { yards: yardOptions } });
  }
  if (path.startsWith("/work-orders/") && orderDetail[path.slice(13)]) {
    orderReads.push(path.slice(13));
    return orderDetail[path.slice(13)]!();
  }
  if (path === "/service-quotes/options/work-order-yard") return orderYard[url.searchParams.get("work_order_id") ?? ""]!();
  if (path === "/service-quotes/orc-1") {
    detailReads += 1;
    return reply(200, { data: quote });
  }
  if (path === "/service-quotes/orc-1/items") return reply(200, { data: { items: [], totalAmount: 0, currency: "BRL" } });
  if (path === "/service-quotes") {
    const { notes: _notes, ...listed } = quote;
    return reply(200, { data: { items: [listed], pagination: { limit: 20, offset: 0, total: 1 } } });
  }
  if (path === `/service-catalog/${SERVICE}`) return reply(200, { data: { id: SERVICE, name: "Remoção leve", isActive: true, ...(catalogDeclares === null ? {} : { isVehicleService: catalogDeclares }) } });
  if (path === "/service-catalog") return reply(200, { data: { items: [{ id: SERVICE, name: "Remoção leve", isActive: true }], pagination: { limit: 20, offset: 0, total: 1 } } });
  return reply(200, { data: [], items: [], pagination: { limit: 20, offset: 0, total: 0 } });
}) as typeof fetch;

type Mounted = { readonly container: MiniDomElement; unmount(): Promise<void> };
async function mount(node: React.ReactNode, permissions: readonly string[] = ALL): Promise<Mounted> {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Operador Logistico"], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: ORG, tenantName: "Organização Sintética", tenantStatus: "active", branchId: "", branchName: "", role: "Operação", permissions, enabledModules: ["work-orders"], scope: "tenant",
  }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      <MemoryRouter><AuthProvider><TenantProvider><PermissionProvider>{node}</PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>,
    );
  });
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const one = (m: Mounted, match: (el: MiniDomElement) => boolean, what: string) => {
  const found = elements(m.container, match)[0];
  assert.ok(found, `${what} na tela: ${text(m.container)}`);
  return found;
};
const byId = (m: Mounted, id: string) => one(m, (el) => el.getAttribute("id") === id, `campo ${id}`);
const dialog = (m: Mounted) => elements(m.container, (el) => el.getAttribute("role") === "dialog")[0];
const buttons = (scope: MiniDomElement) => elements(scope, (el) => el.localName === "button").map((el) => text(el).trim());
const has = (m: Mounted, label: string) => buttons(m.container).includes(label);
const button = (m: Mounted, label: string) => one(m, (el) => el.localName === "button" && text(el).trim() === label, `botão "${label}"`);
const footer = (m: Mounted) => {
  const el = elements(dialog(m)!, (node) => node.localName === "footer")[0];
  return el ? buttons(el) : [];
};
const disabled = (el: MiniDomElement) => Boolean(propsOf(el).disabled);
const value = (el: MiniDomElement) => propsOf(el).value;
const says = (m: Mounted, phrase: string) => assert.ok(text(m.container).includes(phrase), `esperava "${phrase}" em: ${text(m.container)}`);
const silent = (m: Mounted, phrase: string) => assert.ok(!text(m.container).includes(phrase), `não esperava "${phrase}" em: ${text(m.container)}`);
const change = async (el: MiniDomElement, next: string) => {
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value: next }, currentTarget: { value: next } }));
};
const fire = async (el: MiniDomElement) => {
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el }));
};
const click = async (el: MiniDomElement) => {
  await fire(el);
  await settle();
};
const submit = async (m: Mounted) => {
  const form = one(m, (el) => el.localName === "form", "formulário");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
};
const TECHNICAL = /yard|quote|version|work_order|vehicle_|campo_novo|undefined|null|\b(409|422|403|500)\b/;
const plain = (m: Mounted) => assert.doesNotMatch(text(m.container), TECHNICAL, "nenhum termo técnico na tela");

const tab = (permissions: readonly string[]) => <QuoteTab workOrderId={OS1} context={{ tenantId: ORG }} permissions={permissions} />;
/** As duas portas da aprovação: a lista (a ação mora no detalhe da linha) e a aba da OS (a ação mora no cartão). */
const DOORS = [
  { name: "lista", open: async (permissions: readonly string[] = ALL) => {
    const m = await mount(<OrcamentosPage />, permissions);
    await click(one(m, (el) => el.localName === "tr" && el.getAttribute("aria-expanded") !== null, "linha do orçamento"));
    return m;
  } },
  { name: "aba da OS", open: (permissions: readonly string[] = ALL) => mount(tab(permissions), permissions) },
] as const;

const saved: unknown[] = [];
const form = () => (
  <ServiceQuoteFormModal
    context={{ tenantId: ORG }}
    services={[{ id: SERVICE, label: "Remoção leve" }]}
    customers={[{ id: CUSTOMER, label: "Cliente Sintético" }]}
    workOrders={[{ id: OS1, label: "OS-000001" }, { id: OS2, label: "OS-000002" }]}
    onClose={() => undefined}
    onSaved={(row) => void saved.push(row)}
  />
);
const FILL: Record<string, string> = {
  "quote-field-service": SERVICE, "quote-field-price-source": "manual", "quote-field-unit-price": "1.250,50", "quote-field-quantity": "2",
  "quote-field-vehicle-plate": "abc1d23", "quote-field-vehicle-model": "Modelo Sintético", "quote-field-vehicle-color": "Branca", "quote-field-owner-name": "Pessoa Sintética",
  "quote-field-yard": SUL.id, "quote-field-service-address": "Rua da Coleta, 10", "quote-field-destination-address": "Rua da Entrega, 20",
};
const fill = async (m: Mounted, except: readonly string[] = []) => {
  for (const [id, next] of Object.entries(FILL)) if (!except.includes(id)) await change(byId(m, id), next);
};

test("[CA-12] novo orçamento pede todos os dados e não envia incompleto", async () => {
  serve();
  const m = await mount(form());
  await submit(m);
  for (const phrase of [
    "Informe a placa do veículo.", "Informe o modelo do veículo.", "Informe a cor do veículo.", "Informe o nome do proprietário.",
    "Escolha o pátio responsável.", "Informe a origem: endereço ou ponto no mapa.", "Informe o destino: endereço ou ponto no mapa.",
  ]) says(m, phrase);
  assert.equal(sent.length, 0, "nada sai da tela");

  for (const [id, phrase] of [
    ["quote-field-vehicle-plate", "Informe a placa do veículo."],
    ["quote-field-vehicle-model", "Informe o modelo do veículo."],
    ["quote-field-destination-address", "Informe o destino: endereço ou ponto no mapa."],
  ] as const) {
    await fill(m);
    await change(byId(m, id), "   ");
    await submit(m);
    says(m, phrase);
    assert.equal(sent.length, 0, `falta só ${id}: não envia`);
  }

  await fill(m);
  writes = [() => refusal(500, "erro"), () => refusal(500, "erro"), () => reply(201, { data: COMPLETE })];
  await submit(m);
  says(m, "Não foi possível confirmar. Feche e confira a situação do orçamento antes de tentar de novo.");
  await submit(m);
  await change(byId(m, "quote-field-vehicle-color"), "Preta");
  await submit(m);
  assert.deepEqual(sent.map((call) => [call.method, call.path]), Array(3).fill(["POST", "/service-quotes"]));
  const { client_action_id: key, ...body } = sent[0]!.body;
  assert.deepEqual(body, {
    service_catalog_id: SERVICE, price_source: "manual", unit_price: 1250.5, quantity: 2, vehicle_plate: "ABC1D23", vehicle_model: "Modelo Sintético", vehicle_color: "Branca",
    owner_name: "Pessoa Sintética", yard_id: SUL.id, service_address: "Rua da Coleta, 10", destination_address: "Rua da Entrega, 20",
  });
  assert.ok(typeof key === "string" && key.length >= 8);
  assert.equal(sent[1]!.body.client_action_id, key, "o reenvio dos mesmos dados leva a mesma chave");
  assert.notEqual(sent[2]!.body.client_action_id, key, "dados mudados levam chave nova");
  assert.equal(saved.length, 1);
  await m.unmount();
});

test("[CA-12] com cliente, o proprietário é copiado do cadastro e não vai no pedido", async () => {
  serve({ writes: [() => reply(201, { data: COMPLETE })] });
  const m = await mount(form());
  await fill(m, ["quote-field-owner-name"]);
  await change(byId(m, "quote-field-customer"), CUSTOMER);
  const owner = byId(m, "quote-field-owner-name");
  assert.deepEqual([value(owner), propsOf(owner).readOnly], ["Cliente Sintético", true]);
  says(m, "Copiado do cadastro do cliente.");
  await submit(m);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.body.customer_id, CUSTOMER);
  assert.ok(!("owner_name" in sent[0]!.body));
  assert.ok(!("activation_mode" in sent[0]!.body), "acionamento em branco não vai no pedido");
  await m.unmount();
});

test("[CA-12] acionamento preenchido vai no pedido", async () => {
  serve({ writes: [() => reply(201, { data: COMPLETE })] });
  const m = await mount(form());
  await fill(m);
  await change(byId(m, "quote-field-activation-mode"), " Telefone ");
  await submit(m);
  assert.equal(sent[0]!.body.activation_mode, "Telefone");
  await m.unmount();
});

// A tela só mostra o ato com a permissão EXATA da rota; a permissão de plataforma não vale por ela.
test("[CA-14/CA-15] cada ato só aparece com a permissão da rota", async (t) => {
  const PLATFORM = [...READ, "platform:tenants:read"];
  const acts = [
    { label: "Novo orçamento", permission: "service_quotes:create", quote: COMPLETE, open: "" },
    { label: "Analisar", permission: "service_quotes:approve", quote: COMPLETE, open: "row" },
    { label: "Aprovar", permission: "service_quotes:approve", quote: COMPLETE, open: "decision" },
    { label: "Recusar", permission: "service_quotes:approve", quote: COMPLETE, open: "decision" },
    { label: "Completar dados", permission: "service_quotes:update", quote: INCOMPLETE, open: "row" },
    { label: "Compartilhar", permission: "service_quotes:update", quote: COMPLETE, open: "row" },
    { label: "Anular", permission: "service_quotes:update", quote: COMPLETE, open: "row" },
  ] as const;
  for (const act_ of acts) await t.test(act_.label, async () => {
    // A aba da OS não tem "Novo orçamento" nem "Anular".
    const doors = act_.label === "Novo orçamento" || act_.label === "Anular" ? [DOORS[0]] : DOORS;
    for (const door of doors) {
      for (const [permissions, expected] of [[PLATFORM, false], [[...PLATFORM, act_.permission], true]] as const) {
        serve({ quote: act_.quote });
        const m = act_.open === "" ? await mount(<OrcamentosPage />, permissions) : await door.open(permissions);
        if (act_.open === "decision" && has(m, "Analisar")) await click(button(m, "Analisar"));
        assert.equal(has(m, act_.label), expected, `${door.name}: ${act_.label} ${expected ? "com" : "sem"} a permissão do ato`);
        await m.unmount();
      }
    }
  });
});

test("[CA-13] aprovar mostra tudo só leitura, com o total e dois botões", async (t) => {
  for (const door of DOORS) await t.test(door.name, async () => {
    serve();
    const m = await door.open();
    await click(button(m, "Analisar"));
    assert.equal(dialog(m)!.getAttribute("aria-label"), "Aprovar orçamento");
    const shown = text(dialog(m)!).replace(/\u00a0/g, " ");
    for (const phrase of [
      "ORC-7", "Remoção leve", "R$ 250,00", "ABC1D23", "Modelo Sintético", "Branca", "Pessoa Sintética", SUL.name, "Rua da Coleta, 10", "Rua da Entrega, 20", "Telefone", "Portão azul",
      "Ao aprovar, será criada uma ordem de serviço com estes dados. O valor fica registrado neste orçamento.",
    ]) assert.ok(shown.includes(phrase), `esperava "${phrase}" em: ${shown}`);
    assert.deepEqual(elements(dialog(m)!, (el) => ["input", "select", "textarea"].includes(el.localName)).length, 0, "nenhum campo editável");
    assert.deepEqual(footer(m), ["Recusar", "Aprovar"]);
    assert.equal(detailReads, 1, "relê o orçamento ao abrir");
    await click(button(m, "Aprovar"));
    assert.deepEqual(sent, [{ method: "POST", path: "/service-quotes/orc-1/approve", body: { expected_version: 3 } }]);
    assert.equal(dialog(m), undefined, "fecha depois de aprovar");
    says(m, "Orçamento aprovado. A ordem de serviço foi criada.");
    const link = one(m, (el) => el.localName === "a" && text(el) === "abrir OS", "link da OS");
    assert.equal(link.getAttribute("href"), "/work-orders/os-9");
    await m.unmount();
  });
});

test("[CA-14] recusar pede o motivo antes de enviar", async () => {
  serve({ writes: [() => reply(200, { data: { ...COMPLETE, status: "rejected" } })] });
  const m = await DOORS[0].open();
  await click(button(m, "Analisar"));
  await click(button(m, "Recusar"));
  assert.deepEqual(footer(m), ["Voltar", "Confirmar recusa"]);
  assert.equal(propsOf(byId(m, "quote-reject-reason")).maxLength, 500);
  await click(button(m, "Confirmar recusa"));
  says(m, "Informe o motivo da recusa.");
  await change(byId(m, "quote-reject-reason"), "   ");
  await click(button(m, "Confirmar recusa"));
  assert.equal(sent.length, 0, "sem motivo, nada sai da tela");
  await change(byId(m, "quote-reject-reason"), " Valor alto ");
  await click(button(m, "Voltar"));
  assert.deepEqual(footer(m), ["Recusar", "Aprovar"]);
  await click(button(m, "Recusar"));
  assert.equal(value(byId(m, "quote-reject-reason")), " Valor alto ", "voltar não perde o texto");
  await click(button(m, "Confirmar recusa"));
  assert.deepEqual(sent, [{ method: "POST", path: "/service-quotes/orc-1/reject", body: { reason: "Valor alto", expected_version: 3 } }]);
  says(m, "Orçamento recusado.");
  await m.unmount();

  for (const [rejectionReason, phrase] of [["Valor alto", "Valor alto"], [null, "Motivo não registrado"]] as const) {
    serve({ quote: { ...COMPLETE, status: "rejected", rejectionReason, rejectedAt: "2026-12-26T12:00:00.000Z" } });
    const decided = await DOORS[0].open();
    says(decided, "Recusado");
    silent(decided, "Rejeitado");
    assert.ok(!has(decided, "Analisar"));
    await click(button(decided, "Ver"));
    assert.deepEqual(footer(decided), [], "já decidido: sem botões");
    assert.ok(text(dialog(decided)!).includes(phrase));
    await decided.unmount();
  }
});

test("[CA-15] orçamento com falta de dados leva a completar", async (t) => {
  for (const door of DOORS) await t.test(door.name, async () => {
    serve({ quote: INCOMPLETE });
    const m = await door.open();
    says(m, "Faltam dados");
    await click(button(m, "Analisar"));
    says(m, "Faltam dados neste orçamento: pátio, origem, outros dados.");
    assert.deepEqual(footer(m), ["Recusar", "Completar dados"]);
    plain(m);
    await click(elements(dialog(m)!, (el) => el.localName === "button" && text(el).trim() === "Completar dados")[0]!);
    assert.equal(dialog(m)!.getAttribute("aria-label"), "Completar dados do orçamento");
    for (const id of ["quote-field-service", "quote-field-unit-price", "quote-field-quantity"]) assert.equal(propsOf(byId(m, id)).readOnly, true, `${id} só leitura`);
    says(m, "Informe a placa do veículo.");
    assert.equal(value(byId(m, "quote-field-vehicle-model")), "Modelo Sintético");
    await submit(m);
    assert.equal(sent.length, 0);
    await change(byId(m, "quote-field-vehicle-plate"), "XYZ9Z99");
    await change(byId(m, "quote-field-yard"), NORTE.id);
    await change(byId(m, "quote-field-service-address"), "Rua Nova, 1");
    const completed = { ...COMPLETE, vehiclePlate: "XYZ9Z99", yardId: NORTE.id, serviceAddress: "Rua Nova, 1", version: 4 };
    writes = [() => { quote = completed; return reply(200, { data: completed }); }];
    await submit(m);
    assert.deepEqual([sent[0]!.method, sent[0]!.path, sent[0]!.body.expected_version, sent[0]!.body.vehicle_plate, sent[0]!.body.yard_id], ["PATCH", "/service-quotes/orc-1", 3, "XYZ9Z99", NORTE.id]);
    for (const fixed of ["service_catalog_id", "price_source", "unit_price", "customer_id", "work_order_id", "client_action_id"]) assert.ok(!(fixed in sent[0]!.body), `${fixed} não muda`);
    assert.equal(dialog(m)!.getAttribute("aria-label"), "Aprovar orçamento", "quem decide segue para a aprovação");
    assert.deepEqual(footer(m), ["Recusar", "Aprovar"]);
    await m.unmount();
  });

  await t.test("quem não edita e pátio fora do alcance", async () => {
    serve({ quote: INCOMPLETE });
    let m = await DOORS[0].open(DECIDE);
    await click(button(m, "Analisar"));
    says(m, "Peça a quem cria orçamentos para completar os dados.");
    assert.deepEqual(footer(m), ["Recusar"]);
    await m.unmount();

    serve({ yards: [NORTE] });
    m = await DOORS[0].open();
    await click(button(m, "Analisar"));
    says(m, "O pátio deste orçamento não está disponível para você.");
    assert.equal(disabled(button(m, "Aprovar")), true);
    assert.ok(footer(m).includes("Completar dados"));
    await m.unmount();

    serve();
    m = await DOORS[0].open(EDIT);
    assert.ok(!has(m, "Analisar") && !has(m, "Aprovar"), "quem não decide não vê a decisão");
    await m.unmount();
  });
});

test("[CA-16] recusas do servidor têm texto claro e o clique duplo envia uma vez", async (t) => {
  const stays: readonly [number, string, string, number][] = [
    [409, "quote_changed", "Este orçamento mudou depois que você abriu. Confira os dados atualizados.", 2],
    [422, "quote_incomplete", "Faltam dados neste orçamento.", 2],
    [422, "quote_expired", "Este orçamento está vencido. Recuse e crie outro.", 1],
    [422, "quote_empty", "Este orçamento não tem valor para aprovar.", 1],
    [409, "quote_yard_outdated", "A ordem de serviço mudou de pátio depois deste orçamento. Atualize os dados antes de aprovar.", 1],
    [422, "work_order_yard_missing", "Esta ordem de serviço está sem pátio. Defina o pátio dela ou crie o orçamento sem ordem de serviço.", 1],
    [404, "work_order_not_found", "Esta ordem de serviço não está disponível para você.", 1],
    [422, "yard_not_available", "O pátio deste orçamento não está disponível para você.", 1],
    [403, "permission_denied", "Você não tem permissão para decidir orçamentos nesta organização.", 1],
    [500, "erro", "Não foi possível confirmar. Feche e confira a situação do orçamento antes de tentar de novo.", 1],
  ];
  const closes: readonly [number, string, string][] = [
    [409, "quote_already_approved", "Este orçamento já foi aprovado e já gerou uma ordem de serviço."],
    [409, "quote_already_rejected", "Este orçamento já foi recusado."],
    [409, "quote_not_approvable", "Este orçamento não está mais em rascunho."],
  ];
  for (const door of DOORS) await t.test(door.name, async () => {
    for (const [status, reason, phrase, reads] of stays) {
      serve({ writes: [() => { quote = { ...quote, version: 4 }; return refusal(status, reason); }] });
      const m = await door.open();
      await click(button(m, "Analisar"));
      await click(button(m, "Aprovar"));
      assert.ok(dialog(m), `${reason}: a janela fica aberta`);
      says(m, phrase);
      assert.equal(detailReads, reads, `${reason}: releituras`);
      plain(m);
      if (reason === "quote_yard_outdated") assert.ok(footer(m).includes("Completar dados"));
      if (reason === "quote_changed") {
        await click(button(m, "Aprovar"));
        assert.equal(sent[1]!.body.expected_version, 4, "a decisão seguinte usa a versão relida");
      }
      await m.unmount();
    }
    for (const [status, reason, phrase] of closes) {
      serve({ writes: [() => refusal(status, reason)] });
      const m = await door.open();
      await click(button(m, "Analisar"));
      await click(button(m, "Aprovar"));
      assert.equal(dialog(m), undefined, `${reason}: fecha`);
      says(m, phrase);
      plain(m);
      await m.unmount();
    }
    let release!: (response: Response) => void;
    serve({ writes: [() => new Promise<Response>((resolve) => { release = resolve; })] });
    const m = await door.open();
    await click(button(m, "Analisar"));
    const approve = button(m, "Aprovar");
    await fire(approve);
    await fire(approve);
    says(m, "Aprovando…");
    assert.equal(sent.length, 1, "o segundo clique não chega ao servidor");
    await act(async () => release(reply(200, { data: { ...COMPLETE, workOrderId: "os-9" } })));
    await settle();
    assert.equal(sent.length, 1);
    await m.unmount();
  });
});

test("[CA-22] escolhida a OS, o pátio é o dela, só leitura", async () => {
  let late!: (response: Response) => void;
  const yardOf = (yard: { id: string; name: string }): Answer => () => reply(200, { data: { yardId: yard.id, yardName: yard.name } });
  serve({ orderYard: { [OS1]: () => new Promise<Response>((resolve) => { late = resolve; }), [OS2]: yardOf(LESTE) }, writes: [() => refusal(422, "quote_yard_mismatch"), () => reply(201, { data: COMPLETE })] });
  const m = await mount(form());
  await fill(m);
  await change(byId(m, "quote-field-work-order"), OS1);
  let field = byId(m, "quote-field-yard");
  assert.deepEqual([field.localName, propsOf(field).readOnly, value(field)], ["input", true, "Carregando…"], "o pátio escolhido antes some na hora");
  says(m, "É o pátio da ordem de serviço.");
  assert.equal(disabled(button(m, "Criar orçamento")), true, "não envia sem saber o pátio");
  await change(byId(m, "quote-field-work-order"), OS2);
  await settle();
  assert.equal(value(byId(m, "quote-field-yard")), LESTE.name);
  await act(async () => late(reply(200, { data: { yardId: NORTE.id, yardName: NORTE.name } })));
  await settle();
  assert.equal(value(byId(m, "quote-field-yard")), LESTE.name, "a resposta atrasada da outra OS é descartada");
  orderYard[OS2] = yardOf(NORTE);
  await submit(m);
  assert.equal(sent[0]!.body.work_order_id, OS2);
  assert.ok(!("yard_id" in sent[0]!.body), "com OS, o pátio não vai no pedido");
  says(m, "O orçamento usa o pátio da ordem de serviço.");
  assert.equal(value(byId(m, "quote-field-yard")), NORTE.name, "relê o pátio da OS");
  await change(byId(m, "quote-field-work-order"), "");
  field = byId(m, "quote-field-yard");
  assert.equal(field.localName, "select", "sem OS, volta a escolha");
  assert.equal(value(field), SUL.id);
  assert.ok(yardReads >= 1);

  for (const [status, reason, phrase] of [
    [422, "work_order_yard_missing", "Esta ordem de serviço está sem pátio. Defina o pátio dela ou crie o orçamento sem ordem de serviço."],
    [404, "work_order_not_found", "Esta ordem de serviço não está disponível para você."],
  ] as const) {
    orderYard[OS1] = () => refusal(status, reason);
    await change(byId(m, "quote-field-work-order"), "");
    await change(byId(m, "quote-field-work-order"), OS1);
    await settle();
    says(m, phrase);
    assert.equal(disabled(button(m, "Criar orçamento")), true);
  }
  await m.unmount();
});

// P-ORCAMENTO-COLUNA-OS-CODIGO — a OS do orçamento fica fora da primeira página de OS (aqui, vazia).
test("coluna OS: mostra o número da OS e nunca o começo do identificador interno", async () => {
  const cell = (m: Mounted) => text(elements(one(m, (el) => el.localName === "tr" && el.getAttribute("aria-expanded") !== null, "linha"), (el) => el.localName === "td")[0]!);
  serve({ quote: { ...COMPLETE, workOrderId: OS1 } });
  orderReads = [];
  orderDetail = { [OS1]: () => reply(200, { data: { id: OS1, code: "OS-000451", title: "Remoção", status: "open", priority: "medium" } }) };
  try {
    let m = await mount(<OrcamentosPage />, READ);
    await settle();
    assert.equal(cell(m), "OS-000451");
    assert.deepEqual(orderReads, [OS1], "uma leitura por OS");
    await m.unmount();

    orderDetail = { [OS1]: () => refusal(404, "work_order_not_found") };
    m = await mount(<OrcamentosPage />, READ);
    await settle();
    assert.equal(cell(m), "Indisponível");
    silent(m, OS1.slice(0, 8));
    await m.unmount();
  } finally {
    orderDetail = {};
  }
});

test("F25 aprovar: orçamento antigo sem placa se completa no próprio diálogo; serviço que não declara é perguntado", async () => {
  serve({ quote: { ...COMPLETE, vehiclePlate: null, missingFields: ["vehicle_plate"] } });
  let m = await DOORS[0].open();
  await click(button(m, "Analisar"));
  await click(button(m, "Aprovar"));
  assert.equal(sent.length, 0);
  says(m, "Informe a placa do veículo.");
  await change(byId(m, "quote-approve-plate"), "abc1d23");
  await click(button(m, "Aprovar"));
  assert.deepEqual(sent.map((call) => call.body), [{ expected_version: 3, plate: "ABC1D23" }]);
  await m.unmount();

  serve();
  catalogDeclares = null;
  m = await DOORS[0].open();
  await click(button(m, "Analisar"));
  await click(button(m, "Aprovar"));
  assert.equal(sent.length, 0);
  says(m, "Responda se é um serviço de veículo.");
  const radios = elements(byId(m, "quote-approve-is-vehicle"), (el) => el.localName === "input");
  assert.deepEqual(radios.map((el) => propsOf(el).checked), [false, false]);
  await act(async () => (propsOf(radios.find((el) => propsOf(el).value === "no")!).onChange as () => void)());
  await click(button(m, "Aprovar"));
  assert.deepEqual(sent.map((call) => call.body), [{ expected_version: 3, is_vehicle: false }]);
  await m.unmount();
});

test("F25 novo orçamento: serviço que não é de veículo não pede placa; o que não declara pergunta antes de enviar", async () => {
  serve();
  catalogDeclares = false;
  let m = await mount(form());
  await fill(m, ["quote-field-vehicle-plate"]);
  writes = [() => reply(201, { data: COMPLETE })];
  await submit(m);
  assert.equal(sent.length, 1);
  assert.equal("vehicle_plate" in sent[0]!.body, false);
  await m.unmount();

  serve();
  catalogDeclares = null;
  m = await mount(form());
  await fill(m);
  await submit(m);
  says(m, "Responda se é um serviço de veículo.");
  assert.equal(sent.length, 0);
  const radios = elements(byId(m, "quote-field-is-vehicle"), (el) => el.localName === "input");
  await act(async () => (propsOf(radios.find((el) => propsOf(el).value === "yes")!).onChange as () => void)());
  writes = [() => reply(201, { data: COMPLETE })];
  await submit(m);
  assert.equal(sent[0]!.body.vehicle_plate, "ABC1D23");
  await m.unmount();
});
