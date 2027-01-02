// B-MAPA-DESPACHO, revisão (REV-A01 a A04) — na página inteira, com a rede dublada: o que a pessoa confirmou
// sobrevive à releitura, em todas as ações da janela, e nada diferente disso é enviado.
import assert from "node:assert/strict";
import test from "node:test";

import { act, all, calls, dom, event, montar, servidor, settle } from "./helpers/pagina-viva";
import { propsOf, text } from "./helpers/mini-dom";

const { OperationsMapPage } = await import("../src/modules/operations/map/pages/OperationsMapPage");

const savedSetInterval = globalThis.setInterval;
const savedClearInterval = globalThis.clearInterval;
test.beforeEach(() => {
  globalThis.setInterval = dom.win.setInterval as unknown as typeof setInterval;
  globalThis.clearInterval = dom.win.clearInterval as unknown as typeof clearInterval;
});
test.afterEach(() => {
  globalThis.setInterval = savedSetInterval;
  globalThis.clearInterval = savedClearInterval;
});

const now = "2027-01-02T02:00:00.000Z";
const technician = (id: string, name: string) => ({ id: `loc-${id}`, operatorUserId: id, userId: id, displayName: name, status: "available", latitude: -23.43, longitude: -51.93, capturedAt: now });
const technicians = [technician("tec-1", "Técnico Um"), technician("tec-2", "Técnico Dois")];
const vehicles = [
  { id: "v-order", plate: "ORD1A11", model: "Plataforma", holder: null },
  { id: "v-fixed", plate: "FIX2B22", model: "Asa delta", holder: { operatorUserId: "tec-1", name: "Técnico Um" } },
];
const permissions = ["field_location:read", "work_orders:read", "field_dispatch:read", "field_dispatch:create", "field_dispatch:update", "field_dispatch:cancel", "field_dispatch:reassign"];
const page = (items: unknown[]) => ({ items, pagination: { limit: 100, offset: 0, total: items.length } });

type Write = { readonly method: string; readonly path: string; readonly body: Record<string, unknown> };

/** Toda gravação responde 503; com `commit`, o servidor gravou antes de a resposta se perder. */
function fake(initial: Record<string, unknown> | null, options: { readonly commit?: boolean } = {}) {
  const state = { stored: initial, orderStatus: initial && initial.status !== "draft" ? "assigned" : "open", writes: [] as Write[], blind: false, cut: false };
  servidor((call) => {
    if (call.method !== "GET") {
      const body = (call.body ?? {}) as Record<string, unknown>;
      state.writes.push({ method: call.method, path: call.path, body });
      if (options.commit !== false) {
        const reassigned = state.stored && body.operatorUserId ? { status: "reassigned" } : {};
        const { idempotencyKey: _key, ...fields } = body;
        state.stored = { id: "d1", workOrderId: "wo-1", operatorUserId: "tec-1", status: "assigned", priority: "medium", createdAt: now, ...state.stored, ...fields, ...reassigned, updatedAt: `2027-01-02T02:0${state.writes.length}:00.000Z`, timeline: [] };
      }
      state.blind = state.cut;
      return { status: 503, body: { error: { code: "UNAVAILABLE", reason: "sync_busy", message: "ocupado" } } };
    }
    // Queda logo depois do envio: as leituras do despacho também falham, até a rede voltar.
    if (state.blind && call.path.startsWith("/operations/dispatches")) return { status: 503, body: { error: { code: "UNAVAILABLE", reason: "sync_busy", message: "ocupado" } } };
    if (call.path === "/field-locations/latest") return { body: { data: technicians } };
    if (call.path === "/work-orders") {
      return { body: page([{ id: "wo-1", code: "OS-00001", title: "Guincho", status: state.orderStatus, priority: "medium", serviceAddress: "Av. das Flores, 100", serviceLatitude: -23.42, serviceLongitude: -51.94, createdAt: now, updatedAt: now, vehicleId: "v-order" }]) };
    }
    if (call.path === "/operations/dispatches") return { body: page(state.stored ? [state.stored] : []) };
    if (call.path === "/operations/dispatches/d1") return { body: { data: state.stored } };
    if (call.path === "/operations/vehicle-assignments") return { body: { items: vehicles } };
    return null;
  });
  return state;
}

const stored = (status: string, extra: Record<string, unknown> = {}) => ({ id: "d1", workOrderId: "wo-1", operatorUserId: "tec-1", status, priority: "medium", createdAt: now, updatedAt: now, timeline: [], ...extra });

async function open() {
  const view = await montar({ page: OperationsMapPage, route: "/operations/map", permissions });
  const dialog = (title: string) => view.dialogs().find((el) => text(el).includes(title))!;
  const field = (title: string, label: string, tag: "select" | "input") =>
    all(all(dialog(title), (el) => el.localName === "label" && text(el).startsWith(label))[0]!, (el) => el.localName === tag)[0]!;
  /** Soltar o chamado num técnico abre a confirmação. */
  const drop = async () => {
    const row = all(view.container, (el) => el.getAttribute("data-tec") !== null)[0]!;
    await act(async () => (propsOf(row).onDrop as (ev: unknown) => void)(event(row, { dataTransfer: { getData: () => "wo-1" } })));
    await settle();
  };
  /** Escolhe o chamado na lista e abre a janela de uma ação da caixa Despacho. */
  const action = async (label: string) => {
    await view.press(view.button(/0001/), "chamado na lista");
    await view.press(view.button(label, view.main()), label);
  };
  const submit = (title: string, label: string) => view.press(view.button(label, dialog(title)), label);
  const disabled = (title: string, label: string) => propsOf(view.button(label, dialog(title))).disabled === true;
  return { view, dialog, field, drop, action, submit, disabled };
}

test("REV-A01: Automática anuncia a viatura da ordem, antes da fixa do técnico", async () => {
  fake(null);
  const screen = await open();
  try {
    await screen.drop();
    const automatic = all(screen.dialog("Confirmar despacho"), (el) => el.localName === "option" && propsOf(el).value === "")[0]!;
    assert.equal(text(automatic).trim(), "Automática · ORD1A11");
  } finally { await screen.view.unmount(); }
});

test("REV-A02: a ordem encerrada na releitura não fecha a janela nem apaga o digitado, e nada é enviado", async () => {
  const server = fake(null);
  const screen = await open();
  try {
    await screen.drop();
    await screen.view.change(screen.field("Confirmar despacho", "Observação", "input"), { value: "portão azul" });
    server.orderStatus = "completed";
    await screen.view.background();
    assert.ok(screen.dialog("Confirmar despacho"), "a janela fica");
    assert.match(text(screen.dialog("Confirmar despacho")), /Chamado encerrado ou fora da lista/);
    assert.equal(propsOf(screen.field("Confirmar despacho", "Observação", "input")).value, "portão azul");
    assert.equal(screen.disabled("Confirmar despacho", "Despachar"), true);
    await screen.submit("Confirmar despacho", "Despachar");
    assert.equal(server.writes.length, 0);
  } finally { await screen.view.unmount(); }
});

test("REV-A04: a observação editada na confirmação é a que vai no envio", async () => {
  const server = fake(null);
  const screen = await open();
  try {
    await screen.drop();
    await screen.view.change(screen.field("Confirmar despacho", "Observação", "input"), { value: "portão azul" });
    await screen.submit("Confirmar despacho", "Despachar");
    assert.equal(server.writes[0]!.body.observation, "portão azul");
  } finally { await screen.view.unmount(); }
});

type Case = {
  readonly name: string;
  readonly initial: Record<string, unknown> | null;
  readonly title: string;
  readonly button: string;
  readonly done: RegExp;
  readonly prepare: (screen: Awaited<ReturnType<typeof open>>) => Promise<void>;
  readonly sent: Record<string, unknown>;
};

const cases: readonly Case[] = [
  { name: "salvar rascunho", initial: null, title: "Confirmar despacho", button: "Despachar", done: /Rascunho já salvo/, sent: { status: "draft" },
    prepare: async (s) => { await s.drop(); await s.view.change(s.field("Confirmar despacho", "Situação inicial", "select"), { value: "draft" }); } },
  { name: "criar", initial: null, title: "Confirmar despacho", button: "Despachar", done: /Despacho já registrado/, sent: { status: "assigned" },
    prepare: async (s) => { await s.drop(); } },
  { name: "ativar o rascunho", initial: stored("draft"), title: "Confirmar despacho", button: "Despachar", done: /Despacho já registrado/, sent: { status: "assigned" },
    prepare: async (s) => { await s.drop(); } },
  { name: "mudar situação", initial: stored("accepted"), title: "Mudar situação", button: "Salvar situação", done: /Situação já alterada/, sent: { status: "on_route" },
    prepare: async (s) => { await s.action("Mudar situação"); await s.view.change(s.field("Mudar situação", "Nova situação", "select"), { value: "on_route" }); } },
  { name: "cancelar", initial: stored("accepted"), title: "Cancelar despacho", button: "Cancelar despacho", done: /Despacho já cancelado/, sent: { status: "cancelled", reason: "duplicado" },
    prepare: async (s) => { await s.action("Cancelar despacho"); await s.view.change(s.field("Cancelar despacho", "Motivo do cancelamento", "input"), { value: "duplicado" }); } },
  { name: "trocar técnico", initial: stored("accepted"), title: "Trocar técnico", button: "Trocar técnico", done: /Técnico já trocado/, sent: { operatorUserId: "tec-2" },
    prepare: async (s) => { await s.action("Trocar técnico"); } },
  { name: "trocar viatura", initial: stored("accepted", { towVehicleId: "v-order" }), title: "Trocar viatura", button: "Trocar viatura", done: /Viatura já trocada/, sent: { towVehicleId: "v-fixed" },
    prepare: async (s) => { await s.action("Trocar viatura"); await s.view.change(s.field("Trocar viatura", "Nova viatura", "select"), { value: "v-fixed" }); } },
];

for (const item of cases) {
  test(`REV-A03, ${item.name}: gravou e a resposta se perdeu — a janela diz que já valeu e não envia outra coisa`, async () => {
    const server = fake(item.initial);
    server.cut = true;
    const screen = await open();
    try {
      await item.prepare(screen);
      await screen.submit(item.title, item.button);
      server.blind = false;
      await screen.view.background();
      assert.equal(server.writes.length, 1);
      for (const [key, value] of Object.entries(item.sent)) assert.equal(server.writes[0]!.body[key], value, key);
      assert.match(text(screen.dialog(item.title)), item.done);
      assert.equal(screen.disabled(item.title, item.button), true);
      await screen.submit(item.title, item.button);
      assert.equal(server.writes.length, 1, JSON.stringify(server.writes));
    } finally { await screen.view.unmount(); }
  });

  test(`REV-A03, ${item.name}: nada gravado — repetir manda o mesmo pedido`, async () => {
    const server = fake(item.initial, { commit: false });
    const screen = await open();
    try {
      await item.prepare(screen);
      await screen.submit(item.title, item.button);
      await screen.view.background();
      await screen.submit(item.title, item.button);
      assert.equal(server.writes.length, 2);
      assert.deepEqual(server.writes[1], server.writes[0]);
    } finally { await screen.view.unmount(); }
  });
}

for (const item of cases.filter((entry) => entry.initial)) {
  test(`REV-A03, ${item.name}: a releitura imediata já mostra o efeito — fecha, avisa e não repete`, async () => {
    const server = fake(item.initial);
    const screen = await open();
    try {
      await item.prepare(screen);
      await screen.submit(item.title, item.button);
      assert.equal(server.writes.length, 1);
      assert.equal(screen.dialog(item.title), undefined);
      assert.match(screen.view.text(), /registrada|alocada/);
    } finally { await screen.view.unmount(); }
  });
}

test("REV-A03: rascunho enviado sem gravar não vira ativação quando outra sessão salva o rascunho", async () => {
  const server = fake(null, { commit: false });
  const screen = await open();
  try {
    await screen.drop();
    await screen.view.change(screen.field("Confirmar despacho", "Situação inicial", "select"), { value: "draft" });
    await screen.submit("Confirmar despacho", "Despachar");
    server.stored = stored("draft", { operatorUserId: "tec-2" });
    await screen.view.background();
    await screen.view.press(screen.view.button("Conferir", screen.dialog("Confirmar despacho")), "Conferir");
    // A janela segue sendo a de salvar o rascunho que a pessoa pediu, e o pedido repetido é o mesmo.
    assert.equal(propsOf(screen.field("Confirmar despacho", "Situação inicial", "select")).value, "draft");
    await screen.submit("Confirmar despacho", "Despachar");
    assert.equal(server.writes.length, 2);
    assert.deepEqual(server.writes[1], server.writes[0]);
  } finally { await screen.view.unmount(); }
});

test("trocar viatura sem escolher nada não desfaz a troca feita por outra pessoa", async () => {
  const server = fake(stored("accepted", { towVehicleId: "v-order" }));
  const screen = await open();
  try {
    await screen.action("Trocar viatura");
    server.stored = stored("accepted", { towVehicleId: "v-fixed", updatedAt: "2027-01-02T02:09:00.000Z" });
    await screen.view.background();
    await screen.view.press(screen.view.button("Conferir", screen.dialog("Trocar viatura")), "Conferir");
    assert.equal(screen.disabled("Trocar viatura", "Trocar viatura"), true);
    assert.equal(server.writes.length, 0);
    assert.ok(calls.length > 0);
  } finally { await screen.view.unmount(); }
});
