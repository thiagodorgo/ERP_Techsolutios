import assert from "node:assert/strict";
import test, { after } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import { all, act, assertSemErroNoConsole, dom, h, montar, servidor, settle } from "./helpers/pagina-viva";
import { propsOf, text } from "./helpers/mini-dom";

const { ApiError } = await import("../src/services/api/client");
const { describeDispatchRefusal, describeDispatchWriteError } = await import("../src/modules/operations/dispatches/dispatches-view.logic");
const { OperationsDispatchFollowUp } = await import("../src/modules/operations/map/components/OperationsDispatchFollowUp");
const { OperationsDispatchesPage } = await import("../src/modules/operations/dispatches/pages/OperationsDispatchesPage");
after(assertSemErroNoConsole);

const AT = "2027-01-02T12:00:00.000Z";
const despacho = (workOrderStatus: string) => ({
  id: "d-1", workOrderId: "wo-1", workOrderCode: "OS-00001", workOrderTitle: "Guincho", workOrderStatus, priority: "medium",
  operatorUserId: "op-a", operatorName: "Técnico Um", status: "accepted" as const, observation: null, reason: null, createdAt: AT, updatedAt: AT,
});
const TEXTOS = {
  vehicle_change_after_arrival: "Atendimento iniciado. Não é possível trocar a viatura.",
  previous_vehicle_required: "Atendimento iniciado. Use a viatura da tentativa anterior.",
} as const;
const INTERNO = "texto interno do servidor";

function botaoDoMapa(html: string, rotulo: string) {
  const tag = new RegExp(`<button([^>]*)>${rotulo}</button>`).exec(html);
  assert.ok(tag, `botão ${rotulo}`);
  return { desligado: /\sdisabled=""/.test(tag[1]!), titulo: /title="([^"]*)"/.exec(tag[1]!)?.[1] };
}

test("T-20 botão trava pela situação da OS", () => {
  const ficha = (workOrderStatus: string) => renderToStaticMarkup(h(OperationsDispatchFollowUp, {
    call: { workOrderId: "wo-1", code: "OS-00001", priority: "medium" }, dispatch: despacho(workOrderStatus),
    permissions: { changeStatus: false, cancel: false, reassign: true, create: true }, onAction: () => undefined, onRedispatch: () => undefined,
  }));
  for (const situacao of ["on_site", "in_progress", "paused"]) {
    assert.deepEqual(botaoDoMapa(ficha(situacao), "Trocar viatura"), { desligado: true, titulo: "Atendimento iniciado" }, situacao);
  }
  for (const situacao of ["assigned", "accepted", "on_route"]) {
    assert.deepEqual(botaoDoMapa(ficha(situacao), "Trocar viatura"), { desligado: false, titulo: undefined }, situacao);
  }
});

test("T-21 cada recusa tem o seu texto", () => {
  for (const [reason, esperado] of Object.entries(TEXTOS)) {
    const erro = new ApiError(409, INTERNO, "WORK_ORDER_VEHICLE_CHANGE_NOT_ALLOWED", reason);
    assert.equal(erro.reason, reason);
    assert.equal(describeDispatchRefusal(erro), esperado);
    assert.notEqual(describeDispatchRefusal(erro), describeDispatchWriteError(erro));
  }
});

async function despachos(workOrderStatus: string, permissions: readonly string[], recusa?: string) {
  const item = despacho(workOrderStatus);
  servidor((call) => {
    if (call.method !== "GET") return { status: 409, body: { error: { code: "WORK_ORDER_VEHICLE_CHANGE_NOT_ALLOWED", reason: recusa, message: INTERNO } } };
    if (call.path === "/operations/dispatches/d-1") return { body: { data: { ...item, timeline: [] } } };
    if (call.path === "/operations/dispatches") return { body: { items: [item], pagination: { limit: 20, offset: 0, total: 1 } } };
    if (call.path === "/users/options") return { body: { data: [{ id: "op-b", name: "Técnico Dois", active: true, hasTeam: false }] } };
    return { body: { items: [], data: [] } };
  });
  const view = await montar({ page: OperationsDispatchesPage, route: "/operations/dispatches", permissions });
  const abrir = all(view.main(), (el) => el.localName === "button" && el.getAttribute("aria-expanded") === "false" && text(el).includes("OS-00001"))[0];
  await view.press(abrir, "cartão do despacho");
  return view;
}

const LEITURA = ["field_dispatch:read"];

test("T-22 a página de Despachos mostra o texto da recusa", async () => {
  for (const [reason, esperado] of Object.entries(TEXTOS)) {
    const view = await despachos("accepted", [...LEITURA, "field_dispatch:reassign", "field_dispatch:create"], reason);
    try {
      await view.press(view.button("Reatribuir", view.main()), "Reatribuir");
      const campo = all(dom.doc.body, (el) => el.localName === "input" && el.getAttribute("placeholder") === "Nome do operador")[0];
      await view.change(campo, { value: "Dois" });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
      await settle();
      const escolha = all(dom.doc.body, (el) => el.localName === "select" && all(el, (o) => o.getAttribute("value") === "op-b").length > 0)[0];
      await view.change(escolha, { value: "op-b" });
      const form = all(dom.doc.body, (el) => el.localName === "form")[0]!;
      await act(async () => (propsOf(form).onSubmit as (ev: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
      await settle();
      const tela = text(dom.doc.body);
      assert.ok(tela.includes(esperado), tela);
      assert.ok(!tela.includes(INTERNO), "o texto interno do servidor não aparece");
    } finally {
      await view.unmount();
    }
  }
});

test("T-23 Reatribuir desligado em No local e oculto sem permissão", async () => {
  for (const [situacao, permissao, esperado] of [
    ["on_site", true, { desligado: true, titulo: "Atendimento iniciado" }],
    ["accepted", true, { desligado: false, titulo: null }],
    ["on_site", false, null],
    ["accepted", false, null],
  ] as const) {
    // Sem a permissão de reatribuir, outra ação mantém a barra desenhada: só a condição do botão decide.
    const view = await despachos(situacao, [...LEITURA, permissao ? "field_dispatch:reassign" : "field_dispatch:update"]);
    try {
      const botao = view.button("Reatribuir", view.main());
      assert.deepEqual(
        botao ? { desligado: propsOf(botao).disabled === true, titulo: botao.getAttribute("title") } : null,
        esperado, `${situacao} permissão=${permissao}`,
      );
    } finally {
      await view.unmount();
    }
  }
});
