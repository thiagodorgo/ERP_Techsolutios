import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-REQUISITOS-DE-CRIACAO (F2) — T-11 (CA-11): as três portas que criam OS pedem o pátio responsável, MONTADAS, com um
// servidor de mentira que segue o contrato combinado (GET /work-orders/options/yards; `yard_id` no corpo; recusas 422/503).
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
const { renderToString } = await import("react-dom/server");
const { MemoryRouter, useLocation } = await import("react-router-dom");
const { ROLE_PERMISSIONS } = await import("../../src/modules/core-saas/permissions/catalog");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { WorkOrderCreatePage } = await import("../src/modules/work-orders/pages/WorkOrderCreatePage");
const { DuplicateWorkOrderModal } = await import("../src/modules/work-orders/components/DuplicateWorkOrderModal");
const { ServiceQuoteFormModal } = await import("../src/modules/registry/service-quotes/components/ServiceQuoteFormModal");
const { GeneralInfoTab } = await import("../src/modules/work-orders/components/tabs/GeneralInfoTab");
const { ClientCell, clientCellTitle } = await import("../src/modules/work-orders/pages/views/work-orders.shared");
const { adaptWorkOrderResponse, adaptWorkOrderYardOptions, workOrderYardLabel } = await import("../src/modules/work-orders/work-orders.adapter");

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

const ORG_A = "org-a";
const ORG_B = "org-b";
const NORTE = { id: "22222222-2222-4222-8222-222222222221", name: "Pátio Norte" };
const SUL = { id: "22222222-2222-4222-8222-222222222222", name: "Pátio Sul" };
const LESTE = { id: "22222222-2222-4222-8222-222222222223", name: "Pátio Leste" };
const CHOOSE = "Escolha o pátio responsável por esta ordem de serviço.";
const OPERATOR = [...(ROLE_PERMISSIONS as Record<string, readonly string[]>).operator!];
const FINANCE = [...(ROLE_PERMISSIONS as Record<string, readonly string[]>).finance!];

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => reply(status, { error: { code: "WORK_ORDER_UNPROCESSABLE", reason, message: "texto do servidor" } });
const order = (extra: Json = {}) => ({ id: "os-9", code: "OS-000009", title: "Remoção", status: "open", priority: "medium", createdAt: "2026-12-23T12:00:00.000Z", ...extra });

type YardAnswer = () => Response | Promise<Response>;
let yardAnswers: YardAnswer[] = [];
let postAnswers: YardAnswer[] = [];
let yardReads = 0;
let sent: { path: string; body: Json }[] = [];
const yards = (...items: { id: string; name: string }[]): YardAnswer => () => reply(200, { data: { yards: items } });

/** A última resposta de pátios vale para as leituras seguintes. */
function serve(options: { yards: YardAnswer[]; posts?: YardAnswer[] }) {
  yardAnswers = [...options.yards];
  postAnswers = [...(options.posts ?? [])];
  yardReads = 0;
  sent = [];
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), "http://localhost").pathname.replace("/api/v1", "");
  if ((init?.method ?? "GET") === "POST") {
    sent.push({ path, body: JSON.parse(String(init!.body)) as Json });
    return (postAnswers.shift() ?? (() => reply(201, { data: { ...order(), workOrderId: "os-9" } })))();
  }
  if (path === "/work-orders/options/yards") {
    yardReads += 1;
    return (yardAnswers.length > 1 ? yardAnswers.shift()! : yardAnswers[0]!)();
  }
  return reply(200, { data: [], items: [], pagination: { limit: 20, offset: 0, total: 0 } });
}) as typeof fetch;

let location = "";
let switchTo: ((tenantId: string) => Promise<void>) | null = null;
const contextFor = (tenantId: string, permissions: string[]) => ({
  tenantId, tenantName: "Organização Sintética", tenantStatus: "active", branchId: "", branchName: "", role: "Operação", permissions, enabledModules: ["work-orders"], scope: "tenant",
});
function Probe({ permissions }: { permissions: string[] }) {
  location = useLocation().pathname;
  const { setActiveContext } = useTenantContext();
  switchTo = async (tenantId) => {
    await act(async () => setActiveContext(contextFor(tenantId, permissions) as never));
  };
  return null;
}

type Mounted = { readonly container: MiniDomElement; render(node: React.ReactNode): Promise<void>; unmount(): Promise<void> };
async function mount(node: React.ReactNode, permissions = OPERATOR, appearance?: "A" | "B" | "C"): Promise<Mounted> {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions } });
  if (appearance) dom.storage.set(`techsol.aparencia.${ORG_A}.${mockSession.user.id}`, JSON.stringify({ "ordens-de-servico": appearance }));
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify(contextFor(ORG_A, permissions)));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  const render = async (child: React.ReactNode) => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/inicio"]}>
          <AuthProvider><TenantProvider><PermissionProvider><Probe permissions={permissions} />{child}</PermissionProvider></TenantProvider></AuthProvider>
        </MemoryRouter>,
      );
    });
  };
  await render(node);
  await settle();
  return { container, render, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const one = (m: Mounted, match: (el: MiniDomElement) => boolean, what: string) => {
  const found = elements(m.container, match)[0];
  assert.ok(found, `${what} na tela: ${text(m.container)}`);
  return found;
};
const byId = (m: Mounted, id: string) => one(m, (el) => el.getAttribute("id") === id, `campo ${id}`);
const button = (m: Mounted, label: string) => one(m, (el) => el.localName === "button" && text(el).trim() === label, `botão "${label}"`);
const disabled = (el: MiniDomElement) => Boolean(propsOf(el).disabled);
const says = (m: Mounted, phrase: string) => assert.ok(text(m.container).includes(phrase), `esperava "${phrase}" em: ${text(m.container)}`);
const change = async (el: MiniDomElement, value: string) => {
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
};
const submit = async (m: Mounted) => {
  const form = one(m, (el) => el.localName === "form", "formulário");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
};
const click = async (el: MiniDomElement) => {
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await settle();
};
const titleInput = (m: Mounted) => {
  const label = one(m, (el) => el.localName === "label" && text(el).trim() === "Título", "campo Título");
  return elements(label, (el) => el.localName === "input")[0]!;
};
/** Responde "É um serviço de veículo?" (sem serviço do cadastro que declare, a pergunta aparece sem resposta). */
const answerVehicle = async (m: Mounted, id = "work-order-is-vehicle", value = "yes") => {
  const radio = elements(byId(m, id), (el) => el.localName === "input" && propsOf(el).value === value)[0]!;
  await act(async () => (propsOf(radio).onChange as () => void)());
};
/** O chamado só nasce completo: origem, proprietário, placa, modelo e cor (o pátio fica para cada teste escolher). */
const fillCall = async (m: Mounted) => {
  const field = (label: string, tag: "input" | "select") =>
    elements(one(m, (el) => el.localName === "label" && text(el).trim().startsWith(label), `campo ${label}`), (el) => el.localName === tag)[0]!;
  await answerVehicle(m);
  await change(field("Origem do chamado", "select"), "presencial");
  await change(field("Nome do cliente", "input"), "Pessoa Sintética");
  await change(field("Placa do veículo", "input"), "ABC1D23");
  await change(field("Modelo do veículo", "input"), "Modelo Sintético");
  await change(field("Cor do veículo", "input"), "Branca");
};
const optionLabels = (select: MiniDomElement) => elements(select, (el) => el.localName === "option").map((el) => text(el));

const NEW = "work-order-yard";
const DUP = "duplicate-work-order-yard";
const QUOTE = "quote-field-yard";
const page = <WorkOrderCreatePage />;

test("T-12 Nova OS: resposta após sair não tira a pessoa da rota atual", async () => {
  let respond!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { respond = resolve; });
  serve({ yards: [yards(NORTE)], posts: [() => response] });
  const m = await mount(page);
  try {
    await change(titleInput(m), "Remoção de teste");
    await fillCall(m);
    const form = one(m, (el) => el.localName === "form", "formulário");
    const send = propsOf(form).onSubmit as (event: { preventDefault(): void }) => Promise<void>;
    let saving: Promise<void> | undefined;
    await act(async () => { saving = send({ preventDefault() {} }); });
    assert.deepEqual(sent.map(({ path }) => path), ["/work-orders"]);
    await m.render(null);
    assert.equal(location, "/inicio");
    await act(async () => {
      respond(reply(201, { data: order() }));
      await saving;
    });
    assert.equal(location, "/inicio", "a resposta pertence à página que já fechou");
  } finally {
    await m.unmount();
  }
});
const duplicate = (yardId: string | null | undefined, tenantId = ORG_A) => (
  <DuplicateWorkOrderModal workOrderId="os-1" workOrderCode="OS-000001" yardId={yardId} context={{ tenantId, permissions: OPERATOR }} onClose={() => undefined} />
);
const quoteForm = (saved: unknown[] = []) => (
  <ServiceQuoteFormModal context={{ tenantId: ORG_A, permissions: FINANCE }} services={[{ id: "svc-1", label: "Serviço Sintético" }]} onClose={() => undefined} onSaved={(row) => void saved.push(row)} />
);

test("T-11 Nova OS pede o pátio responsável: um pátio só vem preenchido, só leitura, e vai no pedido", async () => {
  serve({ yards: [yards(NORTE)] });
  const m = await mount(page);
  const field = byId(m, NEW);
  assert.deepEqual([field.localName, propsOf(field).value, propsOf(field).readOnly], ["input", NORTE.name, true]);
  const card = one(m, (el) => (el.getAttribute("class") ?? "").includes("ui-card") && text(el).startsWith("Identificação"), "cartão Identificação");
  assert.match(text(card), /^IdentificaçãoPátio responsável \*/, "é o primeiro campo da Identificação");
  await change(titleInput(m), "Remoção de teste");
  await fillCall(m);
  await submit(m);
  assert.deepEqual(sent.map((call) => [call.path, call.body.yard_id]), [["/work-orders", NORTE.id]]);
  assert.equal(location, "/work-orders/os-9");
  await m.unmount();
});

test("T-11 Nova OS pede o pátio responsável: com vários, nada vem marcado e não envia sem escolha", async () => {
  serve({ yards: [yards(NORTE, SUL)] });
  const m = await mount(page);
  assert.equal(propsOf(byId(m, NEW)).value, "");
  assert.deepEqual(optionLabels(byId(m, NEW)), ["Escolha o pátio", NORTE.name, SUL.name]);
  await change(titleInput(m), "Remoção de teste");
  await fillCall(m);
  await submit(m);
  assert.equal(sent.length, 0, "sem pátio, nada sai da tela");
  says(m, CHOOSE);
  await change(byId(m, NEW), SUL.id);
  await submit(m);
  assert.deepEqual(sent.map((call) => call.body.yard_id), [SUL.id]);
  await m.unmount();
});

test("T-11 Nova OS pede o pátio responsável: carregando, nenhum pátio e sem permissão desligam o Salvar e dizem o que fazer", async () => {
  let release!: (response: Response) => void;
  serve({ yards: [() => new Promise<Response>((resolve) => { release = resolve; })] });
  let m = await mount(page);
  says(m, "Carregando pátios…");
  assert.equal(disabled(button(m, "Salvar OS")), true);
  await act(async () => release(reply(200, { data: { yards: [] } })));
  await settle();
  says(m, "Você ainda não tem pátio liberado.");
  says(m, "Peça ao administrador.");
  assert.equal(disabled(button(m, "Salvar OS")), true);
  await m.unmount();

  serve({ yards: [() => refusal(403, "permission_denied")] });
  m = await mount(page);
  says(m, "O seu acesso não permite escolher o pátio.");
  assert.equal(disabled(button(m, "Salvar OS")), true);
  await m.unmount();
});

test("T-11 Nova OS pede o pátio responsável: falha e resposta estranha oferecem Tentar de novo, nunca lista vazia calada", async () => {
  serve({ yards: [() => refusal(503, "scope_resolution_failed"), () => reply(200, { data: {} }), yards(NORTE, SUL)] });
  const m = await mount(page);
  await change(titleInput(m), "Título digitado");
  for (let i = 0; i < 2; i++) {
    says(m, "Não foi possível carregar os pátios.");
    assert.ok(!text(m.container).includes("Você ainda não tem pátio liberado."));
    assert.equal(disabled(button(m, "Salvar OS")), true);
    await click(button(m, "Tentar de novo"));
  }
  assert.deepEqual(optionLabels(byId(m, NEW)), ["Escolha o pátio", NORTE.name, SUL.name]);
  assert.equal(propsOf(titleInput(m)).value, "Título digitado");
  assert.equal(disabled(button(m, "Salvar OS")), false);
  await m.unmount();
});

test("T-11 Nova OS pede o pátio responsável: a recusa do servidor mantém o digitado e relê os pátios", async () => {
  serve({
    yards: [yards(NORTE, SUL), yards(NORTE, LESTE)],
    posts: [() => refusal(503, "work_order_create_busy"), () => refusal(422, "yard_not_available")],
  });
  const m = await mount(page);
  await change(titleInput(m), "Título digitado");
  await change(byId(m, NEW), SUL.id);
  await fillCall(m);
  await submit(m);
  says(m, "Nada foi gravado. Tente de novo em instantes.");
  assert.deepEqual([propsOf(byId(m, NEW)).value, yardReads], [SUL.id, 1], "ocupado: a escolha fica");
  await submit(m);
  says(m, "Este pátio não está disponível para você.");
  assert.equal(yardReads, 2);
  assert.deepEqual(optionLabels(byId(m, NEW)), ["Escolha o pátio", NORTE.name, LESTE.name]);
  assert.equal(propsOf(byId(m, NEW)).value, "", "o pátio que saiu da lista não fica escolhido");
  assert.equal(propsOf(titleInput(m)).value, "Título digitado");
  assert.equal(location, "/inicio");
  assert.ok(!/yard|422|503|work_order/.test(text(m.container)), "sem termo técnico");
  await m.unmount();
});

test("T-11 Nova OS pede o pátio responsável: trocar de organização esvazia a escolha e descarta a resposta atrasada", async () => {
  let late!: (response: Response) => void;
  serve({ yards: [yards(NORTE, SUL), () => new Promise<Response>((resolve) => { late = resolve; }), yards(LESTE, SUL)] });
  const m = await mount(page);
  await change(byId(m, NEW), SUL.id);
  assert.equal(propsOf(byId(m, NEW)).value, SUL.id);
  await switchTo!(ORG_B);
  assert.equal(propsOf(byId(m, NEW)).value, "");
  assert.deepEqual(optionLabels(byId(m, NEW)), ["Carregando pátios…"], "os pátios da anterior somem na hora");
  await switchTo!("org-c");
  await settle();
  await act(async () => late(reply(200, { data: { yards: [NORTE] } })));
  await settle();
  assert.deepEqual(optionLabels(byId(m, NEW)), ["Escolha o pátio", LESTE.name, SUL.name]);
  assert.equal(propsOf(byId(m, NEW)).value, "", "a escolha era da outra organização");
  await m.unmount();
});

test("T-11 Nova OS pede o pátio responsável: a cópia vem com o pátio da OS copiada; sem pátio, abre vazia", async () => {
  serve({ yards: [yards(NORTE, SUL)], posts: [() => refusal(422, "yard_not_available")] });
  let m = await mount(duplicate(SUL.id));
  assert.equal(propsOf(byId(m, DUP)).value, SUL.id);
  await answerVehicle(m, "duplicate-work-order-is-vehicle", "no");
  await submit(m);
  says(m, "Este pátio não está disponível para você.");
  assert.ok(!text(m.container).includes("Não foi possível duplicar a ordem de serviço."), "não é a mensagem genérica");
  await change(byId(m, DUP), NORTE.id);
  await submit(m);
  assert.deepEqual(sent.map((call) => [call.path, call.body.yard_id]), [["/work-orders/os-1/duplicate", SUL.id], ["/work-orders/os-1/duplicate", NORTE.id]]);
  assert.equal(sent[0]!.body.client_action_id, sent[1]!.body.client_action_id);
  assert.equal(location, "/work-orders/os-9");
  await m.unmount();

  for (const source of [null, LESTE.id]) {
    serve({ yards: [yards(NORTE, SUL)] });
    m = await mount(duplicate(source));
    assert.equal(propsOf(byId(m, DUP)).value, "");
    await answerVehicle(m, "duplicate-work-order-is-vehicle", "no");
    await submit(m);
    assert.equal(sent.length, 0);
    says(m, CHOOSE);
    await m.unmount();
  }
});

test("T-11 Nova OS pede o pátio responsável: o Financeiro escolhe o pátio ao criar o orçamento, e a OS herda", async () => {
  assert.ok(FINANCE.includes("service_quotes:approve") && !FINANCE.includes("work_orders:create"), "é a pessoa que não cria OS");
  const saved: unknown[] = [];
  serve({ yards: [yards(NORTE, SUL)], posts: [() => refusal(422, "yard_not_available"), () => reply(201, { data: { id: "orc-1", serviceCatalogId: "svc-1" } })] });
  const m = await mount(quoteForm(saved), FINANCE);
  for (const [id, value] of [
    ["quote-field-service", "svc-1"], ["quote-field-vehicle-plate", "ABC1D23"], ["quote-field-vehicle-model", "Modelo Sintético"], ["quote-field-vehicle-color", "Branca"],
    ["quote-field-owner-name", "Pessoa Sintética"], ["quote-field-service-address", "Rua Digitada, 10"], ["quote-field-destination-address", "Rua do Destino, 20"],
  ] as const) await change(byId(m, id), value);
  await answerVehicle(m, "quote-field-is-vehicle");
  await submit(m);
  assert.equal(sent.length, 0);
  says(m, "Escolha o pátio responsável.");
  await change(byId(m, QUOTE), SUL.id);
  await submit(m);
  says(m, "Não foi possível salvar");
  assert.equal(yardReads, 2, "recusa por pátio relê a lista");
  assert.equal(propsOf(byId(m, "quote-field-service-address")).value, "Rua Digitada, 10");
  assert.equal(propsOf(byId(m, QUOTE)).value, SUL.id);
  await submit(m);
  assert.deepEqual(sent.map((call) => [call.path, call.body.yard_id]), [["/service-quotes", SUL.id], ["/service-quotes", SUL.id]]);
  assert.equal(saved.length, 1);
  await m.unmount();

  serve({ yards: [yards()] });
  const none = await mount(quoteForm(), FINANCE);
  says(none, "Você ainda não tem pátio liberado.");
  assert.equal(disabled(button(none, "Criar orçamento")), true);
  await none.unmount();
});

test("T-11 Nova OS pede o pátio responsável: lista e detalhe dizem o pátio, e ausente não vira Sem pátio", () => {
  const cases: readonly [Json, string | null][] = [
    [{ yardId: NORTE.id, yardName: NORTE.name }, NORTE.name],
    [{ yardId: null, yardName: null }, "Sem pátio"],
    [{ yardId: NORTE.id }, null],
    [{ yardId: null }, null],
    [{}, null],
  ];
  for (const [fields, label] of cases) {
    const adapted = adaptWorkOrderResponse({ data: order(fields) })!;
    assert.equal(workOrderYardLabel(adapted), label, JSON.stringify(fields));
    const row = renderToString(<ClientCell order={adapted} />).replace(/<!-- -->|<[^>]+>/g, "");
    assert.equal(row.includes("Sem pátio"), label === "Sem pátio");
    assert.equal(row.includes(`Pátio: ${NORTE.name}`) && clientCellTitle(adapted).includes(`Pátio: ${NORTE.name}`), label === NORTE.name);
    const detail = renderToString(
      <MemoryRouter><GeneralInfoTab workOrder={adapted} timeline={[]} context={{ tenantId: ORG_A } as never} canDecide={false} /></MemoryRouter>,
    ).replace(/<!-- -->|<[^>]+>/g, "");
    assert.ok(detail.includes(`Pátio${label ?? "Não informado"}`), detail.slice(0, 300));
  }
  assert.equal(adaptWorkOrderYardOptions({ data: { yards: [{ id: "x" }] } }), null, "item sem nome é falha");
  assert.deepEqual(adaptWorkOrderYardOptions({ data: { yards: [] } }), []);
});

test("[CA-01] chamado mostra título e origens num layout só, qualquer que seja a aparência salva", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    serve({ yards: [yards(NORTE)] });
    const m = await mount(page, OPERATOR, appearance);
    try {
      // D-DONO-2112-TELAS-UMA-APARENCIA: a preferência salva da lista não muda a tela de criação.
      const variants = elements(m.container, (el) => el.getAttribute("data-appearance") !== null || /work-order-create--/.test(el.getAttribute("class") ?? String(propsOf(el).className ?? "")));
      assert.deepEqual(variants, [], `layout único com a preferência ${appearance}`);
      const headings = elements(m.container, (el) => el.localName === "h1");
      assert.equal(text(headings[0]).trim(), "Inserir chamado", appearance);
      const origin = one(m, (el) => el.localName === "label" && text(el).includes("Origem do chamado"), "origem");
      const select = elements(origin, (el) => el.localName === "select")[0];
      assert.ok(select);
      assert.deepEqual(optionLabels(select), ["Selecione", "WhatsApp", "Telefone", "Presencial", "Portal da autoridade", "Outro"]);
      says(m, "Telefone de quem pediu");
    } finally { await m.unmount(); }
  }
});
const VEHICLE_REQUIRED = "Responda se é um serviço de veículo.";

test("F25 Nova OS: sem serviço que declare, a pergunta vem sem resposta e nada sai sem ela; quem responde não vai sem placa", async () => {
  serve({ yards: [yards(NORTE)] });
  const m = await mount(page);
  await change(titleInput(m), "Remoção de teste");
  await fillCall(m);
  const radios = () => elements(byId(m, "work-order-is-vehicle"), (el) => el.localName === "input");
  await answerVehicle(m, "work-order-is-vehicle", "no");
  await submit(m);
  assert.deepEqual(sent.map((call) => (call.body.service_details as Json).is_vehicle), [false]);
  assert.equal((sent[0]!.body.service_details as Json).plate, undefined, "sem veículo não vai placa");
  assert.equal(radios().length, 2);
  await m.unmount();

  serve({ yards: [yards(NORTE)] });
  const fresh = await mount(page);
  assert.deepEqual(elements(byId(fresh, "work-order-is-vehicle"), (el) => el.localName === "input").map((el) => propsOf(el).checked), [false, false]);
  await change(titleInput(fresh), "Remoção de teste");
  await submit(fresh);
  assert.equal(sent.length, 0);
  says(fresh, VEHICLE_REQUIRED);
  await fresh.unmount();
});

test("F25 duplicar: sem resposta nada sai; veículo sem placa é cobrado; com placa vai no pedido; o que a OS já diz não é perguntado", async () => {
  serve({ yards: [yards(NORTE)] });
  let m = await mount(duplicate(NORTE.id));
  await submit(m);
  assert.equal(sent.length, 0);
  says(m, VEHICLE_REQUIRED);
  await answerVehicle(m, "duplicate-work-order-is-vehicle", "yes");
  await submit(m);
  assert.equal(sent.length, 0);
  says(m, "Informe a placa do veículo.");
  await change(byId(m, "duplicate-work-order-plate"), "abc1d23");
  await submit(m);
  assert.deepEqual(sent.map((call) => call.body.service_details), [{ is_vehicle: true, plate: "ABC1D23" }]);
  await m.unmount();

  serve({ yards: [yards(NORTE)] });
  m = await mount(
    <DuplicateWorkOrderModal workOrderId="os-1" workOrderCode="OS-000001" yardId={NORTE.id} storedIsVehicle storedPlate="XYZ9Z99" context={{ tenantId: ORG_A, permissions: OPERATOR }} onClose={() => undefined} />,
  );
  assert.equal(elements(m.container, (el) => el.getAttribute("id") === "duplicate-work-order-is-vehicle").length, 0);
  await submit(m);
  assert.deepEqual(sent.map((call) => call.body.service_details), [{ plate: "XYZ9Z99" }]);
  await m.unmount();
});
