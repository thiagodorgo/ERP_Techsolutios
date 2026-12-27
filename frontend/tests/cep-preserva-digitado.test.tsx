// B-CEP-EM-TODO-ENDERECO — comportamento do campo comum de CEP e das telas que o usam. Só o fetch é dublê.
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { CepField } = await import("../src/components/patterns/CepField");
const { RetiradorModal } = await import("../src/modules/patios/release/components/RetiradorModal");
const { YardFormModal } = await import("../src/modules/patios/yards/components/YardFormModal");
const { CustomerFormModal } = await import("../src/modules/registry/customers/components/CustomerFormModal");
const { SupplierFormModal } = await import("../src/modules/registry/suppliers/components/SupplierFormModal");
const { WorkOrderForm } = await import("../src/modules/work-orders/components/WorkOrderForm");
const { MemoryRouter } = await import("react-router-dom");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const settle = async () => {
  for (let step = 0; step < 6; step += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const SE = { cep: "01001-000", logradouro: "Praça da Sé", complemento: "lado ímpar", bairro: "Sé", cidade: "São Paulo", uf: "SP", ibge: "3550308" };
const RECIFE = { cep: "50030-230", logradouro: "Avenida Exemplo", complemento: "", bairro: "Recife", cidade: "Recife", uf: "PE", ibge: "2611606" };
const CIDADE_INTEIRA = { cep: "55000-000", logradouro: "", complemento: "", bairro: "", cidade: "Cidade Exemplo", uf: "PE", ibge: "2600000" };
const KNOWN: Record<string, typeof SE> = { "01001000": SE, "50030230": RECIFE, "55000000": CIDADE_INTEIRA };

const calls: string[] = [];
const held = new Map<string, () => void>();
let hold: readonly string[] = [];
let down = false;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const cep = /\/geo\/cep\/(\d+)/.exec(String(input))?.[1];
  if (String(input).includes("/service-catalog")) return reply(200, { data: [{ id: "s1", code: "REB", name: "Reboque", category: "Guincho", isActive: true, requiresDestination: true, serviceType: "tow" }] });
  if (!cep) return reply(200, { data: [] });
  calls.push(cep);
  if (hold.includes(cep)) await new Promise<void>((resolve) => held.set(cep, resolve));
  if (down) return reply(503, { error: { code: "X", reason: "cep_provider_unavailable", message: "x" } });
  return KNOWN[cep] ? reply(200, { data: KNOWN[cep] }) : reply(404, { error: { code: "X", reason: "cep_not_found", message: "x" } });
}) as typeof fetch;

async function mount(element: React.ReactElement) {
  calls.length = 0;
  held.clear();
  hold = [];
  down = false;
  const host = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(host as never);
  await act(async () => root.render(element));
  await settle();
  const inputs = () => elements(dom.doc.body, (el) => el.localName === "input");
  return {
    host,
    byId: (id: string) => inputs().find((el) => el.getAttribute("id") === id)!,
    labelled: (label: string, index = 0) =>
      elements(elements(dom.doc.body, (el) => el.localName === "label" && elements(el, (child) => child.localName === "span").some((span) => text(span) === label))[index]!, (el) => el.localName === "input")[0]!,
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(host); },
  };
}
const signedIn = (element: React.ReactElement) => {
  setStoredAuthSession(mockSession);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização", tenantStatus: "active", role: "tenant_admin", permissions: [], enabledModules: [], scope: "tenant" }));
  return h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, element))));
};
type Page = Awaited<ReturnType<typeof mount>>;
const valueOf = (el: MiniDomElement) => String(propsOf(el).value);
async function type(el: MiniDomElement, value: string) {
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: Object.assign(el, { value }), currentTarget: { value } }));
  await settle();
}
const live = () => elements(dom.doc.body, (el) => el.localName === "small" && el.getAttribute("aria-live") === "polite");

/** Formulário mínimo: rua, número e o CEP comum. */
function Form({ cep = "", street = "", found }: { readonly cep?: string; readonly street?: string; readonly found?: (uf: string) => void }) {
  const [state, setState] = React.useState({ cep, street });
  return h("div", null,
    h(CepField, { id: "cep", context: {}, value: state.cep, focusId: "numero", withButton: true, onValueChange: (next: string) => setState((c) => ({ ...c, cep: next })), onFound: (a) => { found?.(a.uf); setState((c) => ({ ...c, street: a.logradouro || c.street })); } }),
    h("input", { id: "rua", value: state.street, onChange: () => undefined }),
    h("input", { id: "numero", defaultValue: "" }));
}
// O DOM mínimo não tem `getElementById`; o foco é conferido por ele.
(dom.doc as unknown as { getElementById: (id: string) => MiniDomElement | null }).getElementById = (id) => elements(dom.doc.body, (el) => el.getAttribute("id") === id)[0] ?? null;

test("não busca ao abrir com CEP gravado; busca uma vez ao completar 8 dígitos", async () => {
  const page = await mount(h(Form, { cep: "01001-000", street: "Rua gravada" }));
  try {
    assert.deepEqual(calls, []);
    assert.equal(valueOf(page.byId("rua")), "Rua gravada");
    await type(page.byId("cep"), "5003023");
    assert.deepEqual(calls, [], "7 dígitos não buscam");
    await type(page.byId("cep"), "50030230");
    await type(page.byId("cep"), "50030-230");
    assert.deepEqual(calls, ["50030230"], "pôr o traço não repete a busca");
    assert.equal(valueOf(page.byId("rua")), "Avenida Exemplo");
    assert.match(text(live()[0]!), /Endereço preenchido pelo CEP/);
  } finally { await page.unmount(); }
});

test("resposta atrasada de um CEP anterior é descartada", async () => {
  const page = await mount(h(Form));
  try {
    hold = ["01001000"];
    await type(page.byId("cep"), "01001000");
    assert.match(text(live()[0]!), /Buscando…/);
    await type(page.byId("cep"), "50030230");
    assert.equal(valueOf(page.byId("rua")), "Avenida Exemplo");
    held.get("01001000")!();
    await settle();
    assert.equal(valueOf(page.byId("rua")), "Avenida Exemplo", "o CEP antigo não sobrescreve");
    // Apagar o CEP no meio da busca também descarta.
    hold = ["01001000"];
    await type(page.byId("cep"), "01001000");
    await type(page.byId("cep"), "0100");
    held.get("01001000")!();
    await settle();
    assert.equal(valueOf(page.byId("rua")), "Avenida Exemplo");
    assert.equal(text(live()[0]!), "");
  } finally { await page.unmount(); }
});

test("não achou ou serviço fora: mensagem curta, nada é apagado e o botão tenta de novo", async () => {
  const page = await mount(h(Form, { street: "Rua à mão" }));
  try {
    await type(page.byId("cep"), "99999999");
    assert.match(text(live()[0]!), /CEP não encontrado/);
    down = true;
    await type(page.byId("cep"), "01001000");
    assert.match(text(live()[0]!), /digite o endereço à mão/);
    assert.equal(valueOf(page.byId("rua")), "Rua à mão");
    assert.ok(!propsOf(page.byId("cep")).disabled, "o campo continua livre");
    down = false;
    await act(async () => elements(page.host, (el) => el.localName === "button")[0]!.click());
    await settle();
    assert.equal(valueOf(page.byId("rua")), "Praça da Sé");
  } finally { await page.unmount(); }
});

test("o foco vai ao número só de quem ficou no CEP, e não vai quando o CEP não traz a rua", async () => {
  const page = await mount(h(Form));
  try {
    page.byId("cep").focus();
    await type(page.byId("cep"), "55000000");
    assert.equal(dom.doc.activeElement, page.byId("cep"), "CEP de cidade inteira");
    await type(page.byId("cep"), "01001000");
    assert.equal(dom.doc.activeElement, page.byId("numero"));
    page.byId("cep").focus();
    hold = ["50030230"];
    await type(page.byId("cep"), "50030230");
    page.byId("rua").focus();
    held.get("50030230")!();
    await settle();
    assert.equal(dom.doc.activeElement, page.byId("rua"), "quem já saiu do campo não perde o foco");
  } finally { await page.unmount(); }
});

test("fechar a janela no meio da busca não preenche nada", async () => {
  const found: string[] = [];
  const page = await mount(h(Form, { found: (uf) => found.push(uf) }));
  hold = ["01001000"];
  await type(page.byId("cep"), "01001000");
  await page.unmount();
  held.get("01001000")!();
  await settle();
  assert.deepEqual(found, []);
});

const RETIRADOR = { processId: "p1", context: {}, vehicle: "TST0A00", canReadPersonal: true, busy: false, blocked: false, notice: null, onClose: () => undefined, onSubmit: async () => null } as const;

test("Iniciar liberação e Completar quem retira: preenchem o que pedem e não apagam número e complemento", async () => {
  for (const release of [null, { id: "r1", processId: "p1", kind: "STANDARD", status: "PENDING", recipientName: "Pessoa Um", version: "v1" }]) {
    const page = await mount(h(RetiradorModal, { ...RETIRADOR, release } as never));
    try {
      const at = (name: string) => page.byId(`retirador-${name}`);
      await type(at("recipientNumber"), "77");
      await type(at("recipientComplement"), "Sala 2");
      await type(at("recipientPostalCode"), "01001000");
      assert.equal(valueOf(at("recipientPostalCode")), "01001-000");
      assert.equal(valueOf(at("recipientStreet")), "Praça da Sé");
      assert.equal(valueOf(at("recipientNeighborhood")), "Sé");
      assert.equal(valueOf(at("recipientCity")), "São Paulo");
      assert.equal(valueOf(at("recipientState")), "SP");
      assert.equal(valueOf(at("recipientNumber")), "77");
      assert.equal(valueOf(at("recipientComplement")), "Sala 2");
      await type(at("recipientStreet"), "Rua corrigida");
      assert.equal(valueOf(at("recipientStreet")), "Rua corrigida", "tudo continua editável");
    } finally { await page.unmount(); }
  }
});

test("Pátio: preenche rua, bairro, cidade, UF e o código da cidade", async () => {
  const page = await mount(h(MemoryRouter, null, h(YardFormModal, { yard: null, context: {}, branches: [], onClose: () => undefined, onSaved: () => undefined } as never)));
  try {
    const cep = page.labelled("CEP *");
    await type(cep, "01001000");
    assert.deepEqual(calls, ["01001000"]);
    const values = elements(dom.doc.body, (el) => el.localName === "input").map(valueOf);
    for (const expected of ["Praça da Sé", "Sé", "São Paulo", "SP", "3550308"]) assert.ok(values.includes(expected), expected);
  } finally { await page.unmount(); }
});

test("Cliente e Fornecedor: o endereço em um campo só é preenchido, e o já digitado fica", async () => {
  const cliente = await mount(h(CustomerFormModal, { customer: null, context: {}, onClose: () => undefined, onSaved: () => undefined } as never));
  try {
    await type(cliente.labelled("CEP"), "01001000");
    assert.equal(valueOf(cliente.labelled("Endereço")), "Praça da Sé, Sé");
    assert.equal(valueOf(cliente.labelled("Cidade")), "São Paulo");
    await type(cliente.labelled("Endereço"), "Praça da Sé, 100, Sé");
    await type(cliente.labelled("CEP"), "50030230");
    assert.equal(valueOf(cliente.labelled("Endereço")), "Praça da Sé, 100, Sé");
    assert.match(live().map(text).join(" "), /O endereço já digitado foi mantido/);
  } finally { await cliente.unmount(); }
  const fornecedor = await mount(signedIn(h(SupplierFormModal, { supplier: null, context: {}, onClose: () => undefined, onSaved: () => undefined } as never)));
  try {
    await type(fornecedor.labelled("CEP (preenche o endereço)"), "01001000");
    assert.equal(valueOf(fornecedor.labelled("Endereço")), "Praça da Sé, Sé, São Paulo - SP");
  } finally { await fornecedor.unmount(); }
});

test("Ordem de Serviço: atendimento e destino separados, e a localização escolhida fica como estava", async () => {
  const page: Page = await mount(signedIn(h(WorkOrderForm, { context: {}, customers: [], services: [], onSubmit: async () => undefined, onCancel: () => undefined } as never)));
  try {
    const service = elements(dom.doc.body, (el) => el.localName === "select").find((el) => /Reboque/.test(text(el)))!;
    await act(async () => (propsOf(service).onChange as (event: unknown) => void)({ target: { value: "s1" } }));
    await settle();
    await type(page.labelled("Latitude"), "-8.05");
    await type(page.labelled("Longitude"), "-34.9");
    await type(page.labelled("CEP"), "01001000");
    assert.equal(valueOf(page.labelled("Endereço de origem")), "Praça da Sé, Sé");
    assert.equal(valueOf(page.labelled("Cidade")), "São Paulo");
    assert.equal(valueOf(page.labelled("Latitude")), "-8.05");
    assert.equal(valueOf(page.labelled("Longitude")), "-34.9");
    assert.equal(valueOf(page.labelled("Endereço de destino")), "", "o destino não muda junto");
    await type(page.labelled("CEP", 1), "50030230");
    assert.equal(valueOf(page.labelled("Endereço de destino")), "Avenida Exemplo, Recife");
    assert.equal(valueOf(page.labelled("Endereço de origem")), "Praça da Sé, Sé");
  } finally { await page.unmount(); }
});

test("preservação Pátio", async () => {
  const page = await mount(h(MemoryRouter, null, h(YardFormModal, { yard: null, context: {}, branches: [], onClose: () => undefined, onSaved: () => undefined } as never)));
  try { await type(page.labelled("Cidade"), "Cidade digitada"); await type(page.labelled("CEP *"), "01001000"); assert.equal(valueOf(page.labelled("Cidade")), "Cidade digitada"); } finally { await page.unmount(); }
});

test("preservação Cliente", async () => {
  const page = await mount(h(CustomerFormModal, { customer: null, context: {}, onClose: () => undefined, onSaved: () => undefined } as never));
  try { await type(page.labelled("Cidade"), "Cidade digitada"); await type(page.labelled("CEP"), "01001000"); assert.equal(valueOf(page.labelled("Cidade")), "Cidade digitada"); } finally { await page.unmount(); }
});

test("preservação Retirador", async () => {
  const page = await mount(h(RetiradorModal, { ...RETIRADOR, release: null } as never));
  try { await type(page.byId("retirador-recipientStreet"), "Rua digitada"); await type(page.byId("retirador-recipientPostalCode"), "01001000"); assert.equal(valueOf(page.byId("retirador-recipientStreet")), "Rua digitada"); } finally { await page.unmount(); }
});


// Regressões de preservação ao trocar o CEP e após correção manual.
test("troca de CEP atualiza somente campos ainda preenchidos pela busca", async () => {
  const page = await mount(h(MemoryRouter, null, h(YardFormModal, { yard: null, context: {}, branches: [], onClose: () => undefined, onSaved: () => undefined } as never)));
  try {
    await type(page.labelled("CEP *"), "01001000");
    assert.equal(valueOf(page.labelled("Cidade")), "São Paulo");
    await type(page.labelled("CEP *"), "50030230");
    assert.equal(valueOf(page.labelled("Cidade")), "Recife");
    await type(page.labelled("Cidade"), "Cidade corrigida");
    await type(page.labelled("CEP *"), "01001000");
    assert.equal(valueOf(page.labelled("Cidade")), "Cidade corrigida");
  } finally { await page.unmount(); }
});

// O endereço recebido pelo formulário é preservado ao abrir e ao enviar.
test("edição e envio preservam endereço existente", async () => {
  const { CepAddressFields } = await import("../src/components/patterns/CepAddressFields");
  const saved = { cep: "01001-000", logradouro: "Rua salva", numero: "10", complemento: "Sala", bairro: "Centro", cidade: "Cidade salva", uf: "SP", ibge: "3550308" };
  let sent: typeof saved | undefined;
  function Edit() {
    const [address, setAddress] = React.useState(saved);
    return h("form", { onSubmit: (event: { preventDefault: () => void }) => { event.preventDefault(); sent = address; } }, h(CepAddressFields, { context: {}, value: address, onChange: setAddress }), h("button", { type: "submit" }, "Salvar"));
  }
  const page = await mount(h(Edit));
  try {
    assert.deepEqual(calls, []);
    assert.equal(valueOf(page.byId("address-cidade")), "Cidade salva");
    const form = elements(page.host, (el) => el.localName === "form")[0]!;
    await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    assert.deepEqual(sent, saved);
  } finally { await page.unmount(); }
});

test("retirador envia os campos preservados depois da busca", async () => {
  let sent: Record<string, unknown> | undefined;
  const page = await mount(h(RetiradorModal, { ...RETIRADOR, release: null, onSubmit: async (input: Record<string, unknown>) => { sent = input; return null; } } as never));
  try {
    for (const [key, value] of [["recipientName", "Pessoa Um"], ["recipientPhone", "81900000000"], ["recipientStreet", "Rua digitada"], ["recipientNumber", "10"], ["recipientPostalCode", "01001000"]]) await type(page.byId(`retirador-${key}`), value);
    const form = elements(page.host, (el) => el.localName === "form")[0]!;
    await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    await settle();
    assert.ok(sent);
    assert.equal(sent.recipientStreet, "Rua digitada");
    assert.equal(sent.recipientCity, "São Paulo");
    assert.equal(sent.recipientState, "SP");
  } finally { await page.unmount(); }
});
