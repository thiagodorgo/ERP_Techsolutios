import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M06-04 — atos sobre um veículo na tela do leilão: resultado e retirada. Servidor de mentira, dados sintéticos.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { EventLotActions } = await import("../src/modules/patios/auction/components/EventLotActions");
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

let writes: { path: string; body: Record<string, unknown> }[] = [];
let lineCode: string | undefined;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  writes.push({ path: String(input).replace(/^.*\/api\/v1/, ""), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
  const row = lineCode ? { row: 1, code: lineCode, reason: "technical message" } : { row: 1, created: true };
  return new Response(JSON.stringify({ data: { rows: [row] } }), { status: 207, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const lot = { custodySeq: 37, id: "lot-1", processId: "proc-1", classification: null, classificationLabel: null, status: "PLANNED", processRestricted: false, plate: "ABC1D23", vehicleLabel: null, vehicleTypeName: null, enteredAt: null, restrictionAlerts: [], withdrawnAt: null, withdrawReason: null, conduct: "INTERNAL" };

async function mount(access: { canRecordResult?: boolean; canWithdraw?: boolean; permissions?: readonly string[] } = {}) {
  const { permissions = ["auction:reclaim"], ...gates } = access;
  writes = []; lineCode = undefined;
  const done: string[] = [];
  let changed = 0;
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as never);
  await act(async () => {
    root.render(<EventLotActions eventId="ev-1" lot={lot} access={{ context: { tenantId: "org-a", permissions }, canRecordResult: true, canWithdraw: true, onChanged: () => { changed += 1; }, ...gates }} onDone={(message) => done.push(message)} />);
  });
  const all = (match: (el: MiniDomElement) => boolean) => elements(container as unknown as MiniDomElement, match);
  const button = (label: string) => all((el) => el.localName === "button" && text(el).trim() === label)[0];
  const click = async (label: string) => {
    const found = button(label);
    assert.ok(found, `botão ${label}: ${text(container as unknown as MiniDomElement)}`);
    await act(async () => (propsOf(found).onClick as (event: unknown) => void)({ preventDefault() {} }));
    await settle();
  };
  const fill = async (label: string, value: string) => {
    const field = all((el) => el.localName === "label" && text(el).includes(label))[0];
    assert.ok(field, `campo ${label}`);
    const input = elements(field, (el) => el.localName === "input")[0] ?? all((el) => el.localName === "input" && el.getAttribute("id") === field.getAttribute("for"))[0]!;
    await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
  };
  const screen = () => text(container as unknown as MiniDomElement);
  const send = async (form: MiniDomElement) => {
    await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    await settle();
  };
  const unmount = async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); };
  return { click, fill, button, screen, send, done, changed: () => changed, all, unmount };
}

test("cada ato só aparece com a sua permissão", async () => {
  const soRetirada = await mount({ canRecordResult: false });
  assert.equal(soRetirada.button("Arrematado"), undefined);
  assert.ok(soRetirada.button("Retirar do leilão"));
  await soRetirada.unmount();
  const soResultado = await mount({ canWithdraw: false });
  assert.ok(soResultado.button("Arrematado"));
  assert.ok(soResultado.button("Deserto"));
  assert.ok(soResultado.button("Sem pagamento"));
  assert.equal(soResultado.button("Retirar do leilão"), undefined);
  await soResultado.unmount();
});

test("resultado vai ao servidor; linha recusada vira frase e nada é dado como feito", async () => {
  const view = await mount();
  await view.click("Arrematado");
  await view.fill("Arrematante", "Arrematante de exemplo");
  await view.fill("Valor arrematado", "8.500,00");
  await view.fill("Nota do leilão", "NL-1");
  const submit = async () => {
    const form = view.all((el) => el.localName === "form")[0]!;
    await view.send(form);
  };
  lineCode = "effective_sale";
  await submit();
  assert.ok(view.screen().includes("já foi arrematado"), view.screen());
  assert.ok(!view.screen().includes("technical message"));
  assert.deepEqual(view.done, []);
  lineCode = undefined;
  await submit();
  assert.equal(view.done.length, 1);
  assert.equal(view.changed(), 1);
  const [first, second] = writes;
  assert.equal(first!.path, "/auction-events/ev-1/results");
  assert.equal((second!.body.results as { outcome: string }[])[0]!.outcome, "SOLD");
  assert.equal(second!.body.client_action_id, first!.body.client_action_id, "o reenvio usa a mesma chave");
  await view.unmount();
});

test("retirada exige motivo", async () => {
  const view = await mount();
  await view.click("Retirar do leilão");
  await view.click("Confirmar retirada");
  assert.deepEqual(writes, []);
  await view.fill("Motivo da retirada", "Pedido do órgão");
  await view.click("Confirmar retirada");
  assert.deepEqual(writes.map((write) => [write.path, write.body]), [["/auction-events/ev-1/lots/lot-1/withdraw", { reason: "Pedido do órgão" }]]);
  assert.equal(view.done.length, 1);
  await view.unmount();
});


test("P01-UI-2 · volta do lote exige confirmação e deixa a rodada para o servidor", async () => {
  const view = await mount();
  try {
    await view.click("Sem pagamento");
    assert.deepEqual(writes, []);
    assert.match(view.screen(), /volta.*custódia.*diárias voltam a contar/i);
    assert.equal(view.all(el => el.localName === "input" && propsOf(el).inputMode === "numeric").length, 0);
    await view.click("Confirmar volta ao pátio");
    assert.equal(writes.length, 1);
    const [result] = writes[0].body.results as Record<string, unknown>[];
    assert.equal(result.outcome, "NO_PAYMENT");
    assert.equal(result.round_number, undefined);
    assert.equal(result.custody_seq, 37, "envia a leitura exibida, sem buscar leitura nova na confirmação");
    assert.equal(result.client_action_id, writes[0].body.client_action_id);
  } finally { await view.unmount(); }
});

test("P01-UI-3 · leitura vencida recusada pela API explica que a pessoa deve atualizar", async () => {
  const view = await mount();
  try {
    lineCode = "auction_reading_stale";
    await view.click("Sem pagamento");
    await view.click("Confirmar volta ao pátio");
    assert.match(view.screen(), /Recarregue.*tente novamente/i);
    assert.deepEqual(view.done, []);
    assert.equal(view.changed(), 0);
    assert.equal(writes.length, 1);
  } finally { await view.unmount(); }
});

test("P01-UI-4 · sem auction:reclaim a entrada Deserto fica oculta", async () => {
  const denied = await mount({ permissions: [] });
  try {
    assert.equal(denied.button("Deserto"), undefined);
    assert.ok(denied.button("Sem pagamento"));
  } finally { await denied.unmount(); }
  const allowed = await mount();
  try { assert.ok(allowed.button("Deserto")); }
  finally { await allowed.unmount(); }
});
