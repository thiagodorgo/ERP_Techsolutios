import assert from "node:assert/strict";
import test, { after } from "node:test";

import { propsOf, text } from "./helpers/mini-dom";
import { act, all, assertSemErroNoConsole, calls, h, montar, servidor, settle } from "./helpers/pagina-viva";

const { PriceTableFormModal } = await import("../src/modules/registry/price-tables/components/PriceTableFormModal");
const { TabelasValoresPage } = await import("../src/modules/registry/price-tables/pages/TabelasValoresPage");
after(assertSemErroNoConsole);

const OLD = {
  id: "t1", name: "Tabela antiga", description: null, currency: "BRL", version: 1, validFrom: null, validTo: null, isActive: true,
  status: "draft", scope: null, vehicleCategory: null,
} as unknown as NonNullable<Parameters<typeof PriceTableFormModal>[0]["priceTable"]>;

function abrir(priceTable: typeof OLD | null) {
  servidor((call) => (call.path.startsWith("/price-tables") ? { body: { data: OLD } } : null));
  const Page = () => h(PriceTableFormModal, { priceTable, context: {}, onClose: () => undefined, onSaved: () => undefined });
  return montar({ page: Page, route: "/patios/tarifas", permissions: ["price_tables:create", "price_tables:update"] });
}
type View = Awaited<ReturnType<typeof montar>>;
const byId = (view: View, id: string) => all(view.container.ownerDocument.body, (el) => el.getAttribute("id") === id)[0]!;
async function salvar(view: View) {
  const form = all(view.container.ownerDocument.body, (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (ev: unknown) => void)({ preventDefault() {} }));
  await settle();
}
const gravacoes = () => calls.filter((call) => call.method !== "GET");

test("tabela de valores: a nova só é criada com o escopo escolhido", async () => {
  const view = await abrir(null);
  try {
    const scope = () => byId(view, "price-table-field-scope");
    assert.deepEqual(all(scope(), (el) => el.localName === "option").map((el) => text(el)), ["Escolha o escopo", "Convênio público", "Contrato privado"]);
    await view.change(byId(view, "price-table-field-name"), { value: "Tabela nova" });
    await salvar(view);
    assert.equal(gravacoes().length, 0, "sem escopo nada vai ao servidor");
    assert.equal(text(byId(view, "price-table-field-scope-error")), "Escolha o escopo: convênio público ou contrato privado.");
    await view.change(scope(), { value: "PRIVATE_CONTRACT" });
    await salvar(view);
    assert.equal(gravacoes().length, 1);
    assert.equal((gravacoes()[0]!.body as { scope?: string }).scope, "PRIVATE_CONTRACT");
  } finally {
    await view.unmount();
  }
});

test("tabela de valores: a antiga sem escopo continua editável", async () => {
  const view = await abrir(OLD);
  try {
    assert.match(text(byId(view, "price-table-field-scope")), /Todos \(público e privado\)/);
    await salvar(view);
    assert.equal(gravacoes().length, 1);
  } finally {
    await view.unmount();
  }
});

test("tabela de valores: durante a primeira carga a contagem diz que está carregando", async () => {
  let responder!: () => void;
  const espera = new Promise<void>((resolve) => { responder = resolve; });
  servidor(async (call) => {
    if (!call.path.startsWith("/price-tables")) return { status: 404, body: {} };
    await espera;
    return { body: { data: [], pagination: { limit: 20, offset: 0, total: 0 } } };
  });
  const view = await montar({ page: TabelasValoresPage, route: "/patios/tarifas", permissions: ["price_tables:read"] });
  try {
    assert.match(view.text(), /Carregando…/);
    assert.doesNotMatch(view.text(), /0 registro|sem dado agora/);
    responder();
    await settle();
    assert.match(view.text(), /0 registros/);
  } finally {
    await view.unmount();
  }
});
