import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-MAPA-DESPACHO — caixa Despacho, janelas e fichas no nível de componente (CA-11 a CA-20 e CA-26). Os componentes
// são puros: cada teste confere o que aparece e o que é pedido à página, nunca a rede.
const dom = installMiniDom();
const React = await import("react");
const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { OperationsDispatchBox, dispatchCreatePayload, DispatchBoxHeading } = await import("../src/modules/operations/map/components/OperationsDispatchBox");
const { OperationsDispatchWindows } = await import("../src/modules/operations/map/components/OperationsDispatchWindows");
const { OperationsTechnicianWindow } = await import("../src/modules/operations/map/components/OperationsTechnicianWindow");
const { OperationsVehicleWindow } = await import("../src/modules/operations/map/components/OperationsVehicleWindow");

const call = { workOrderId: "w1", code: "OS-14", priority: "urgent" as const, customerName: "Seguradora Alfa", dueLabel: "18 min", serviceLabel: "Remoção", plate: "ABC1D23", address: "Av. das Flores, 10" };
const technicians = [
  { userId: "u1", name: "Técnico Um", status: "available" as const, statusLabel: "Disponível", distanceKm: 2, minutes: 4 },
  { userId: "u2", name: "Técnico Dois", status: "route" as const, statusLabel: "Em rota", distanceKm: 14.2, minutes: 30 },
];
const vehicles = [
  { id: "v1", plate: "AAA1A11", model: "Plataforma", holder: { operatorUserId: "u1", name: "Técnico Um" } },
  { id: "v2", plate: "BBB2B22", model: "Asa delta", holder: { operatorUserId: "u2", name: "Técnico Dois" } },
];
const none = { changeStatus: false, cancel: false, reassign: false, create: false };
const all = { changeStatus: true, cancel: true, reassign: true, create: true };
const dispatch = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "d1", workOrderId: "w1", operatorUserId: "u1", operatorName: "Técnico Um", status: status as "assigned", priority: "urgent" as const,
  createdAt: "2027-01-01T12:00:00.000Z", timeline: [] as never[], ...extra,
});

const settle = async () => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

async function mount(element: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(element));
  await settle();
  return {
    container,
    render: async (next: React.ReactElement) => { await act(async () => root.render(next)); await settle(); },
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); },
  };
}

const find = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const button = (root: MiniDomNode, label: string) => find(root, (el) => el.localName === "button" && el.textContent === label)[0];
const field = (root: MiniDomNode, label: string, tag: "input" | "select") => {
  const wrapper = find(root, (el) => el.localName === "label" && el.textContent.startsWith(label))[0];
  assert.ok(wrapper, `campo ${label} não encontrado`);
  return elements(wrapper, (el) => el.localName === tag)[0]!;
};
const options = (select: MiniDomElement) => elements(select, (el) => el.localName === "option").map((el) => el.textContent);
const radios = (root: MiniDomNode) => find(root, (el) => el.localName === "input" && propsOf(el).type === "radio");
const checkedOf = (root: MiniDomNode) => radios(root).map(propsOf).find((props) => props.checked)?.value;
const isDisabled = (el: MiniDomElement | undefined) => { assert.ok(el, "botão não encontrado"); return Boolean(propsOf(el).disabled); };

async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "botão não encontrado");
  assert.equal(Boolean(propsOf(el).disabled), false, `botão desabilitado: ${el.textContent}`);
  await act(async () => el.click());
  await settle();
}
async function type(el: MiniDomElement, value: string) {
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value } }));
  await settle();
}
async function submit(root: MiniDomNode) {
  const form = find(root, (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}

function boxProps(over: Record<string, unknown> = {}) {
  const asked: unknown[] = [];
  const actions: string[] = [];
  const props = {
    call, technicians, vehicles, canDispatch: true, permissions: all,
    onRequestDispatch: (_call: unknown, request: unknown) => void asked.push(request),
    onAction: (action: string) => void actions.push(action),
    ...over,
  };
  return { props: props as unknown as React.ComponentProps<typeof OperationsDispatchBox>, asked, actions };
}

test("CA-11/CA-12: Despachar só pede a confirmação, com técnico, viatura, situação e observação escolhidos", async () => {
  const { props, asked } = boxProps();
  const view = await mount(h(OperationsDispatchBox, props));
  assert.equal(checkedOf(view.container), "u1");
  assert.match(field(view.container, "Viatura", "select").textContent, /Automática · AAA1A11/);
  await type(field(view.container, "Viatura", "select"), "v2");
  assert.match(view.container.textContent, /Com Técnico Dois/);
  await type(field(view.container, "Situação inicial", "select"), "draft");
  await type(field(view.container, "Observação", "input"), "Portão lateral");
  await submit(view.container);
  assert.deepEqual(asked, [{ operatorUserId: "u1", operatorName: "Técnico Um", vehicle: "v2", status: "draft", observation: "Portão lateral" }]);
  await view.unmount();
});

test("CA-12: o pedido leva viatura ausente (automática), nula (sem viatura) ou o id, e observação só se houver", () => {
  const base = { operatorUserId: "u1", status: "assigned" as const, observation: "  " };
  assert.deepEqual(dispatchCreatePayload("w1", { ...base, vehicle: "" }), { workOrderId: "w1", operatorUserId: "u1", status: "assigned" });
  assert.deepEqual(dispatchCreatePayload("w1", { ...base, vehicle: "none" }), { workOrderId: "w1", operatorUserId: "u1", status: "assigned", towVehicleId: null });
  assert.deepEqual(dispatchCreatePayload("w1", { ...base, vehicle: "v2", observation: " ok " }), { workOrderId: "w1", operatorUserId: "u1", status: "assigned", observation: "ok", towVehicleId: "v2" });
});

test("CA-22 (caixa): a releitura reordena os técnicos e não troca a escolha nem apaga o digitado", async () => {
  const { props } = boxProps();
  const view = await mount(h(OperationsDispatchBox, props));
  await type(field(view.container, "Observação", "input"), "não apagar");
  await view.render(h(OperationsDispatchBox, { ...props, technicians: [technicians[1]!, technicians[0]!] }));
  assert.equal(checkedOf(view.container), "u1");
  assert.equal(propsOf(field(view.container, "Observação", "input")).value, "não apagar");
  await view.render(h(OperationsDispatchBox, { ...props, technicians: [technicians[1]!] }));
  assert.match(view.container.textContent, /Técnico UmSem posição/);
  await view.unmount();
});

test("CA-10/CA-20: sem leitura dos despachos ou sem permissão, não há Despachar; Bairro só com dado", async () => {
  const unknown = await mount(h(OperationsDispatchBox, boxProps({ dispatchesKnown: false }).props));
  assert.equal(button(unknown.container, "Despachar"), undefined);
  assert.match(unknown.container.textContent, /Não foi possível conferir o despacho/);
  await unknown.unmount();
  const { props } = boxProps({ canDispatch: false });
  const auditor = await mount(h(OperationsDispatchBox, props));
  assert.equal(button(auditor.container, "Despachar"), undefined);
  assert.equal(radios(auditor.container).length, 0);
  assert.doesNotMatch(auditor.container.textContent, /Bairro/);
  await auditor.render(h(OperationsDispatchBox, { ...props, call: { ...call, neighborhood: "Centro" } }));
  assert.match(auditor.container.textContent, /BairroCentro/);
  await auditor.unmount();
});

test("CA-11: chamado de autoridade mostra órgão e pátio e o botão é Designar guincho", async () => {
  const view = await mount(h(OperationsDispatchBox, boxProps({ call: { ...call, agency: "Guarda Municipal", yardName: "Pátio Norte" } }).props));
  assert.ok(button(view.container, "Designar guincho"));
  assert.match(view.container.textContent, /ÓrgãoGuarda MunicipalPátioPátio Norte/);
  await view.unmount();
});

test("CA-14: seis etapas com a hora do servidor, traço sem hora, distância, posição e histórico", async () => {
  const detail = dispatch("on_route", {
    acceptedAt: "2027-01-01T12:05:00.000Z", onRouteAt: "2027-01-01T12:10:00.000Z", towVehicle: { id: "v1", plate: "AAA1A11", model: "Plataforma", type: null },
    timeline: [{ id: "e1", dispatchId: "d1", workOrderId: "w1", eventType: "status", message: "Despacho aceito", createdAt: "2027-01-01T12:05:00.000Z" }],
  });
  const view = await mount(h(OperationsDispatchBox, boxProps({ dispatch: detail, tracking: { distanceKm: 1.9, minutes: 4, positionAgeMinutes: 1 } }).props));
  const list = find(view.container, (el) => el.getAttribute("aria-label") === "Etapas")[0]!;
  const stages = elements(list, (el) => el.localName === "li");
  assert.equal(stages.length, 6);
  const hour = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  assert.ok(stages[0]!.textContent.includes(hour(detail.createdAt)));
  assert.ok(stages[2]!.textContent.includes(hour("2027-01-01T12:10:00.000Z")));
  assert.ok(stages[3]!.textContent.includes("—"));
  assert.ok(stages[5]!.textContent.includes("—"));
  assert.match(view.container.textContent, /Distância1,9 kmTempo4 min/);
  assert.match(view.container.textContent, /Posiçãohá 1 min/);
  assert.match(view.container.textContent, /Despacho aceito/);
  assert.match(view.container.textContent, /ViaturaAAA1A11/);
  await view.unmount();
});

test("CA-14/P-02: Atribuído e Reatribuído mostram há quanto tempo sem resposta, pelo último despacho ou troca", async () => {
  const timeline = [{ id: "e1", dispatchId: "d1", workOrderId: "w1", eventType: "reassigned", toStatus: "reassigned" as const, message: "Trocado", createdAt: "2027-01-01T12:30:00.000Z" }];
  const view = await mount(h(OperationsDispatchBox, boxProps({ dispatch: dispatch("reassigned", { timeline }), now: Date.parse("2027-01-01T12:42:00.000Z") }).props));
  assert.match(view.container.textContent, /Sem respostahá 12 min/);
  await view.unmount();
});

test("CA-20: cada ação só aparece com a permissão da sua rota", async () => {
  const render = async (permissions: typeof all) => mount(h(OperationsDispatchBox, boxProps({ dispatch: dispatch("assigned"), permissions }).props));
  const auditor = await render(none);
  for (const label of ["Cancelar despacho", "Trocar viatura", "Trocar técnico", "Mudar situação"]) assert.equal(button(auditor.container, label), undefined);
  await auditor.unmount();
  const operator = await render({ ...all, cancel: false, reassign: false });
  assert.equal(button(operator.container, "Cancelar despacho"), undefined);
  assert.equal(button(operator.container, "Trocar técnico"), undefined);
  assert.ok(button(operator.container, "Mudar situação"));
  await operator.unmount();
  const draft = await mount(h(OperationsDispatchBox, boxProps({ dispatch: dispatch("draft") }).props));
  assert.equal(button(draft.container, "Trocar técnico"), undefined);
  assert.ok(button(draft.container, "Cancelar despacho"));
  await draft.unmount();
});

// T-17 e T-18: um caso por situação (antes, no local, em atendimento), para técnico e viatura.
for (const [status, locked] of [["assigned", false], ["reassigned", false], ["on_route", false], ["arrived", true], ["in_service", true], ["reassigned", true]] as const) {
  test(`CA-17/CA-18: em ${status}${status === "reassigned" && locked ? " com chegada registrada" : ""}, Trocar técnico e Trocar viatura ${locked ? "ficam travados" : "ficam liberados"}`, async () => {
    const { props, actions } = boxProps({ dispatch: dispatch(status, status === "reassigned" && locked ? { arrivedAt: "2027-01-01T13:00:00.000Z" } : {}) });
    const view = await mount(h(OperationsDispatchBox, props));
    for (const label of ["Trocar técnico", "Trocar viatura"]) {
      const target = button(view.container, label);
      assert.equal(isDisabled(target), locked, label);
      assert.equal(target!.getAttribute("title"), locked ? "Atendimento iniciado" : null, label);
      if (!locked) await click(target);
    }
    assert.deepEqual(actions, locked ? [] : ["technician", "vehicle"]);
    await view.unmount();
  });
}

test("CA-19: Cancelado e Falhou oferecem Despachar de novo e Voltar retorna; Concluído não", async () => {
  for (const status of ["cancelled", "failed"]) {
    const { props } = boxProps({ dispatch: dispatch(status, { reason: "Cliente desistiu" }) });
    const view = await mount(h(OperationsDispatchBox, props));
    assert.match(view.container.textContent, /MotivoCliente desistiu/);
    await click(button(view.container, "Despachar de novo"));
    assert.ok(button(view.container, "Despachar"));
    await click(button(view.container, "Voltar"));
    assert.ok(button(view.container, "Despachar de novo"));
    assert.equal(button(view.container, "Despachar"), undefined);
    await view.unmount();
  }
  const done = await mount(h(OperationsDispatchBox, boxProps({ dispatch: dispatch("completed") }).props));
  assert.equal(button(done.container, "Despachar de novo"), undefined);
  assert.equal(button(done.container, "Mudar situação"), undefined);
  await done.unmount();
});

test("CA-19: depois de Falhou, a viatura tem de ser escolhida e a que não serviu não vem pré-escolhida", async () => {
  const drafts = { w1: { operatorUserId: "u1", operatorName: "Técnico Um", vehicle: "v1", status: "assigned" as const, observation: "" } };
  let kept: Record<string, { vehicle: string; vehicleRequired?: boolean }> = drafts;
  const asked: unknown[] = [];
  const base = boxProps({ dispatch: dispatch("failed"), onRequestDispatch: (_c: unknown, request: unknown) => void asked.push(request) }).props;
  const element = () => h(OperationsDispatchBox, { ...base, drafts: kept as never, onDraftsChange: (next) => { kept = next; } });
  const view = await mount(element());
  await click(button(view.container, "Despachar de novo"));
  await view.render(element());
  const vehicle = field(view.container, "Viatura", "select");
  assert.equal(propsOf(vehicle).value, "");
  assert.doesNotMatch(vehicle.textContent, /Automática/);
  assert.equal(isDisabled(button(view.container, "Despachar")), true);
  await submit(view.container);
  assert.deepEqual(asked, []);
  await type(vehicle, "v2");
  await view.render(element());
  assert.equal(isDisabled(button(view.container, "Despachar")), false);
  await view.unmount();
});

type Windows = React.ComponentProps<typeof OperationsDispatchWindows>;
async function openWindow(spec: Record<string, unknown>, extra: Partial<Windows> = {}) {
  const sent: unknown[] = [];
  let closed = 0;
  let outcome: { kind: string; message?: string } = { kind: "ok" };
  const props = {
    window: { onSubmit: async (value: unknown) => { sent.push(value); return outcome; }, ...spec },
    call, vehicles, close: () => void (closed += 1), ...extra,
  } as unknown as Windows;
  const view = await mount(h(OperationsDispatchWindows, props));
  return { view, props, sent, closed: () => closed, answer: (next: typeof outcome) => void (outcome = next) };
}
const confirmSpec = { kind: "confirm", request: { operatorUserId: "u1", vehicle: "", status: "assigned", observation: "" }, technician: technicians[0] };

test("CA-11: Confirmar despacho não grava antes do sim; Voltar e Esc fecham sem gravar", async () => {
  const first = await openWindow(confirmSpec);
  assert.match(first.view.container.textContent, /Confirmar despacho/);
  assert.match(first.view.container.textContent, /2,0 km · 4 min/);
  assert.deepEqual(first.sent, []);
  await click(button(first.view.container, "Voltar"));
  await act(async () => void dom.win.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} } as never));
  assert.equal(first.closed(), 2);
  assert.deepEqual(first.sent, []);
  await first.view.unmount();
  const second = await openWindow(confirmSpec);
  await submit(second.view.container);
  assert.deepEqual(second.sent, [confirmSpec.request]);
  assert.equal(second.closed(), 1);
  await second.view.unmount();
});

test("CA-13: no rascunho a confirmação mostra a viatura gravada, sem seletor", async () => {
  const draft = await openWindow({ ...confirmSpec, request: { ...confirmSpec.request, vehicle: "v2", status: "draft" }, draftVehiclePlate: "AAA1A11" });
  assert.equal(find(draft.view.container, (el) => el.localName === "select").length, 0);
  assert.match(draft.view.container.textContent, /ViaturaAAA1A11/);
  await submit(draft.view.container);
  assert.deepEqual(draft.sent, [{ operatorUserId: "u1", vehicle: "", status: "assigned", observation: "" }]);
  await draft.view.unmount();
});

test("CA-15: Mudar situação oferece só as próximas recebidas", async () => {
  const w = await openWindow({ kind: "status", technicianName: "Técnico Um", status: "assigned", options: ["on_route", "failed"] });
  assert.equal(options(field(w.view.container, "Nova situação", "select")).length, 2);
  assert.doesNotMatch(field(w.view.container, "Nova situação", "select").textContent, /Aceito|Cancelado/);
  await submit(w.view.container);
  assert.deepEqual(w.sent, [{ status: "on_route" }]);
  await w.view.unmount();
});

test("CA-16: cancelar sem motivo não grava, avisa e leva o foco ao campo", async () => {
  const w = await openWindow({ kind: "cancel", technicianName: "Técnico Um", status: "assigned" });
  await submit(w.view.container);
  assert.match(w.view.container.textContent, /Informe o motivo/);
  assert.equal(dom.doc.activeElement, field(w.view.container, "Motivo do cancelamento", "input"));
  assert.deepEqual(w.sent, []);
  assert.equal(w.closed(), 0);
  await type(field(w.view.container, "Motivo do cancelamento", "input"), " Cliente desistiu ");
  await submit(w.view.container);
  assert.deepEqual(w.sent, [{ reason: "Cliente desistiu" }]);
  await w.view.unmount();
});

test("CA-17: a recusa pedindo viatura mantém a janela e os campos, tira a Automática e foca a viatura", async () => {
  const w = await openWindow({ kind: "technician", technicianName: "Técnico Um", currentOperatorUserId: "u1", technicians });
  assert.doesNotMatch(field(w.view.container, "Novo técnico", "select").textContent, /Técnico Um/);
  await type(field(w.view.container, "Motivo", "input"), "Pane");
  w.answer({ kind: "vehicle-choice" });
  await submit(w.view.container);
  assert.equal(w.closed(), 0);
  assert.equal(propsOf(field(w.view.container, "Motivo", "input")).value, "Pane");
  const vehicle = field(w.view.container, "Viatura", "select");
  assert.doesNotMatch(vehicle.textContent, /Automática/);
  assert.equal(dom.doc.activeElement, vehicle);
  assert.equal(isDisabled(button(w.view.container, "Trocar técnico")), true);
  await type(vehicle, "none");
  w.answer({ kind: "ok" });
  await submit(w.view.container);
  assert.deepEqual(w.sent.at(-1), { operatorUserId: "u2", reason: "Pane", towVehicleId: null });
  assert.equal(w.closed(), 1);
  await w.view.unmount();
});

test("CA-18: Trocar viatura fica desabilitado com a viatura igual à atual", async () => {
  const w = await openWindow({ kind: "vehicle", technicianName: "Técnico Um", operatorUserId: "u1", currentVehicleId: "v1", currentVehiclePlate: "AAA1A11" });
  assert.equal(isDisabled(button(w.view.container, "Trocar viatura")), true);
  await submit(w.view.container);
  assert.deepEqual(w.sent, []);
  await type(field(w.view.container, "Nova viatura", "select"), "v2");
  assert.equal(isDisabled(button(w.view.container, "Trocar viatura")), false);
  await submit(w.view.container);
  assert.deepEqual(w.sent, [{ towVehicleId: "v2" }]);
  await w.view.unmount();
});

test("CA-17/CA-18: a recusa 409 do servidor mostra o motivo e mantém os campos", async () => {
  const w = await openWindow({ kind: "vehicle", technicianName: "Técnico Um", operatorUserId: "u1", currentVehicleId: "v1" });
  await type(field(w.view.container, "Nova viatura", "select"), "v2");
  w.answer({ kind: "refused", message: "Atendimento iniciado" });
  await submit(w.view.container);
  assert.match(w.view.container.textContent, /Atendimento iniciado/);
  assert.equal(propsOf(field(w.view.container, "Nova viatura", "select")).value, "v2");
  assert.equal(w.closed(), 0);
  await w.view.unmount();
});

test("CA-21 (janela): chamado mudado por outra pessoa para o gravar até Conferir", async () => {
  let acknowledged = 0;
  const spec = { kind: "status", technicianName: "Técnico Um", status: "assigned", options: ["on_route"] };
  const w = await openWindow(spec, { changedElsewhere: true, onAcknowledge: () => void (acknowledged += 1) });
  assert.equal(isDisabled(button(w.view.container, "Salvar situação")), true);
  await submit(w.view.container);
  assert.deepEqual(w.sent, []);
  await click(button(w.view.container, "Conferir"));
  assert.equal(acknowledged, 1);
  await w.view.unmount();
});

test("CA-18: a ficha da viatura confirma antes de trocar quem já tem o carro, solta o fixo e mostra o histórico", async () => {
  const saved: unknown[] = [];
  let released = 0;
  const view = await mount(h(OperationsVehicleWindow, {
    vehicle: vehicles[0]!, calls: [{ workOrderId: "w1", code: "OS-14", detail: "Técnico Um", status: "assigned" }],
    technicians: technicians.map(({ userId, name }) => ({ userId, name })), canEdit: true,
    history: [{ id: "h1", source: "manual", startedAt: "2027-01-01T09:00:00.000Z", endedAt: null, holder: { name: "Técnico Um" } }],
    onSave: async (userId: string, replace: boolean) => void saved.push([userId, replace]), onRelease: async () => void (released += 1),
    onOpenCall: () => undefined, onClose: () => undefined,
  }));
  assert.match(view.container.textContent, /– agora/);
  assert.match(view.container.textContent, /OS-14/);
  assert.equal(isDisabled(button(view.container, "Salvar fixo")), true);
  await type(field(view.container, "Técnico do carro fixo", "select"), "u2");
  await click(button(view.container, "Salvar fixo"));
  assert.deepEqual(saved, []);
  assert.match(view.container.textContent, /Trocar o responsável\?/);
  await click(button(view.container, "Confirmar troca"));
  assert.deepEqual(saved, [["u2", true]]);
  await click(button(view.container, "Soltar fixo"));
  assert.equal(released, 1);
  await view.unmount();
});

test("CA-18/CA-20: sem field_dispatch:create a ficha da viatura só mostra", async () => {
  const view = await mount(h(OperationsVehicleWindow, {
    vehicle: vehicles[0]!, calls: [], technicians: [], canEdit: false,
    onSave: async () => undefined, onRelease: async () => undefined, onOpenCall: () => undefined, onClose: () => undefined,
  }));
  for (const label of ["Salvar fixo", "Soltar fixo"]) assert.equal(button(view.container, label), undefined);
  assert.doesNotMatch(view.container.textContent, /Histórico/);
  await view.unmount();
});

test("ficha do técnico: dados, chamados, Alocar só com chamado escolhido e foco devolvido", async () => {
  const opener = dom.doc.body.appendChild(dom.doc.createElement("button"));
  Object.defineProperty(opener, "isConnected", { value: true });
  opener.focus();
  const opened: string[] = [];
  let allocated = 0;
  const props = {
    name: "Técnico Um", statusLabel: "Disponível", fixedVehicleLabel: null, positionAgeMinutes: 2,
    calls: [{ workOrderId: "w1", code: "OS-14", detail: "Seguradora Alfa", status: "assigned" as const }],
    onOpenCall: (id: string) => void opened.push(id), onClose: () => undefined,
  };
  const view = await mount(h(OperationsTechnicianWindow, props));
  assert.match(view.container.textContent, /Carro fixoSem viaturaPosiçãohá 2 minChamados1/);
  assert.equal(find(view.container, (el) => el.localName === "button" && el.textContent.startsWith("Alocar")).length, 0);
  await click(find(view.container, (el) => el.localName === "button" && el.textContent.startsWith("OS-14"))[0]);
  assert.deepEqual(opened, ["w1"]);
  await view.render(h(OperationsTechnicianWindow, { ...props, allocateCode: "OS-15", onAllocate: () => void (allocated += 1) }));
  await click(button(view.container, "Alocar OS-15"));
  assert.equal(allocated, 1);
  await view.unmount();
  assert.equal(dom.doc.activeElement, opener);
});

test("CA-26: toda janela é paisagem, com os botões no próprio diálogo", async () => {
  const specs: Record<string, unknown>[] = [
    confirmSpec,
    { kind: "status", technicianName: "Técnico Um", status: "assigned", options: ["on_route"] },
    { kind: "cancel", technicianName: "Técnico Um", status: "assigned" },
    { kind: "technician", technicianName: "Técnico Um", currentOperatorUserId: "u1", technicians },
    { kind: "vehicle", technicianName: "Técnico Um", operatorUserId: "u1", currentVehicleId: "v1" },
  ];
  const landscape = (root: MiniDomNode) => find(root, (el) => (el.getAttribute("class") ?? "").includes("ui-modal--landscape")).length;
  for (const spec of specs) {
    const w = await openWindow(spec);
    assert.equal(landscape(w.view.container), 1, `janela ${String(spec.kind)} sem paisagem`);
    assert.ok(button(w.view.container, "Voltar"));
    await w.view.unmount();
  }
  const ficha = await mount(h(OperationsTechnicianWindow, { name: "Técnico Um", statusLabel: "Disponível", calls: [], onOpenCall: () => undefined, onClose: () => undefined }));
  assert.equal(landscape(ficha.container), 1);
  await ficha.unmount();
});

test("cabeçalho da caixa: código, prioridade e situação em português", async () => {
  const view = await mount(h(DispatchBoxHeading, { call, status: "on_route" }));
  assert.match(view.container.textContent, /^OS-14Urgente/);
  assert.doesNotMatch(view.container.textContent, /on_route/);
  await view.unmount();
});
