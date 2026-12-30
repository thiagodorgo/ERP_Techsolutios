import assert from "node:assert/strict";
import { test } from "node:test";

import { COUNTER, MANAGER, PROCESS_ID, TECHNICAL, YARD_ID, button, callsTo, current, day, dialog, find, idle, isDisabled, line, mountPage, movement, ok, plain, press, refusal, rows, send, type, type Call, type Server } from "./helpers/caixa-page";
import { propsOf } from "./helpers/mini-dom";

// B-PAGINA-DO-CAIXA F3 (T-09) — "Receber" acha o veículo pela placa e abre a MESMA janela de quitação da ficha.

const SETTLE = `POST /impound-processes/${PROCESS_ID}/charges/settle`;
const PREVIEW = `GET /impound-processes/${PROCESS_ID}/charges/settlement-preview`;
const PROCESS = { id: PROCESS_ID, vehiclePlate: "EXE2B22", vehicleBrand: "Marca", vehicleModel: "Modelo Dois", vehicleColor: "Prata", yardId: YARD_ID, profileId: "custody", status: "ACTIVE_CUSTODY", enteredAt: "2026-12-20T12:00:00.000Z" };
const preview = (over: Record<string, unknown> = {}) => ({
  kind: "payment", amount: "480.00", currency: "BRL", chargeCount: 2, reversedDailyCount: 0, account: { id: "acc-1", name: "Conta do Norte" }, accountProblem: null, today: "2026-12-27", earliestPaidOn: "2026-12-20", cashSessionOpen: true, ...over,
});
const settled = { settledTotal: "480.00", settledCount: 2, estornoCount: 0, chargeIds: ["c1", "c2"], settlement: { amount: "480.00" }, replayed: false };
const NEW_ROW = movement({ id: "m-novo", amount: "480.00", processId: PROCESS_ID, receiptId: null, vehicle: { plate: "EXE2B22", model: "Modelo Dois" } });

/** Servidor em que o recebimento só aparece no dia depois de registrado. */
function world(settle: (call: Call, attempt: number) => ReturnType<typeof ok>, over: Server = {}) {
  const state = { registered: false, attempts: 0 };
  const routes: Server = {
    "GET /impound-processes": () => ok({ items: [PROCESS], pagination: { total: 1, limit: 10, offset: 0 } }),
    [`GET /impound-processes/${PROCESS_ID}`]: () => ok(PROCESS),
    [PREVIEW]: () => ok(state.registered ? preview({ kind: "nothing_due", amount: "0.00", chargeCount: 0 }) : preview()),
    [SETTLE]: (call) => {
      state.attempts += 1;
      const reply = settle(call, state.attempts);
      return reply;
    },
    "GET /yard-cash-sessions/movements": () => ok(day(state.registered ? [NEW_ROW, movement()] : [movement()])),
    "GET /yard-cash-sessions": () => ok([line({ current: current(state.registered ? { received: "780.00", expected: "830.00" } : {}) })]),
    ...over,
  };
  return { state, routes };
}

async function searchPlate(page: Awaited<ReturnType<typeof mountPage>>, plate = "exe2b22") {
  await press(button(page.container, /^Receber$/), "Receber");
  await type(dialog(page.container)!, "placa", plate);
  await send(dialog(page.container)!);
}
async function choose(page: Awaited<ReturnType<typeof mountPage>>, method: string) {
  const radio = find(dialog(page.container)!, "input", (el) => propsOf(el).type === "radio" && propsOf(el).value === method);
  assert.ok(radio, `não achei a forma ${method}`);
  const { act } = await import("./helpers/caixa-page");
  await act(async () => (propsOf(radio).onChange as (event: unknown) => void)({ target: { value: method, checked: true } }));
}

test("receber pela placa registra uma vez: dois cliques, um registro só, e a volta traz a linha nova aberta", async () => {
  const { state, routes } = world(() => { state.registered = true; return ok(settled); });
  const page = await mountPage({ permissions: COUNTER, routes });
  await searchPlate(page);
  assert.equal(callsTo("GET /impound-processes")[0]?.query.get("plate"), "EXE2B22", "a placa vai limpa ao servidor");
  const window = dialog(page.container)!;
  assert.match(plain(window), /Registrar quitação/, "é a janela de quitação que já existe");
  assert.match(plain(window), /R\$ 480,00/, "o valor vem do servidor");

  await choose(page, "cash");
  await send(window, 2);
  assert.equal(callsTo(SETTLE).length, 1, "dois cliques, um registro");
  const close = button(dialog(page.container)!, /^(Fechar|Voltar|Concluir)/);
  await press(close, "fechar a quitação");
  assert.equal(dialog(page.container), undefined);
  const opened = rows(page.container).find((row) => /EXE2B22/.test(plain(row)));
  assert.ok(opened, "a linha nova está na lista");
  assert.equal(propsOf(opened)["aria-expanded"], true, "a linha nova volta aberta");
  assert.match(plain(page.container), /R\$ 830,00/, "os blocos foram relidos");
  assert.doesNotMatch(plain(page.container), TECHNICAL);
  await page.unmount();
});

test("receber pela placa registra uma vez: resposta perdida repete a mesma chave", async () => {
  const { state, routes } = world((_call, attempt) => { if (attempt === 1) return "offline"; state.registered = true; return ok({ ...settled, replayed: true }); });
  const page = await mountPage({ permissions: COUNTER, routes });
  await searchPlate(page);
  await choose(page, "counter_received");
  await send(dialog(page.container)!);
  assert.doesNotMatch(plain(dialog(page.container)!), /Quitação registrada/, "sem resposta, não diz que registrou");
  await idle();
  const again = button(dialog(page.container)!, /^(Enviar de novo|Registrar|Reenviar|Receber|Confirmar|Conferir)/);
  if (find(dialog(page.container)!, "form", () => true)) await send(dialog(page.container)!);
  else await press(again, "enviar de novo");
  const sent = callsTo(SETTLE).map((call) => (call.body as { client_action_id: string }).client_action_id);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1], "o reenvio leva a mesma chave");
  await page.unmount();
});

test("receber: caixa fechado no meio avisa e nada é registrado", async () => {
  const { routes } = world(() => refusal(409, "cash_session_required"));
  const page = await mountPage({ permissions: COUNTER, routes });
  await searchPlate(page);
  await choose(page, "cash");
  await send(dialog(page.container)!);
  assert.match(plain(dialog(page.container)!), /caixa/i);
  assert.doesNotMatch(plain(dialog(page.container)!), /Quitação registrada|technical message/);
  assert.equal(callsTo(SETTLE).length, 1);
  await page.unmount();
});

test("receber: placa sem resultado, falha e mais de um veículo são coisas diferentes", async () => {
  let reply = ok({ items: [], pagination: { total: 0, limit: 10, offset: 0 } });
  const { routes } = world(() => ok(settled), { "GET /impound-processes": () => reply });
  const page = await mountPage({ permissions: COUNTER, routes });
  await searchPlate(page, "zzz9z99");
  assert.match(plain(dialog(page.container)!), /Nenhum veículo com a placa ZZZ9Z99/);
  reply = "offline";
  await send(dialog(page.container)!);
  assert.match(plain(dialog(page.container)!), /Não foi possível procurar/);
  assert.doesNotMatch(plain(dialog(page.container)!), /Nenhum veículo/, "falha não é placa sem resultado");
  reply = ok({ items: [PROCESS, { ...PROCESS, id: "outro", vehiclePlate: "EXE2B23" }], pagination: { total: 2, limit: 10, offset: 0 } });
  await type(dialog(page.container)!, "placa", "EXE2B");
  await send(dialog(page.container)!);
  assert.match(plain(dialog(page.container)!), /Qual é o veículo\?/);
  await press(button(dialog(page.container)!, /EXE2B22/), "o veículo certo");
  assert.match(plain(dialog(page.container)!), /Registrar quitação/);
  await page.unmount();
});

test("cabeçalho: com o caixa fechado o primário é Abrir caixa, e Receber segue para Pix e cartão", async () => {
  const page = await mountPage({ permissions: MANAGER, routes: { "GET /yard-cash-sessions": () => ok([line({ current: null })]) } });
  const primary = (label: RegExp) => /pat-btn--primary/.test(button(page.container, label)?.getAttribute("class") ?? "");
  assert.ok(primary(/^Abrir caixa$/));
  assert.ok(!primary(/^Receber$/));
  assert.ok(!isDisabled(button(page.container, /^Receber$/)));
  assert.match(String(propsOf(button(page.container, /^Receber$/)!).title), /Dinheiro pede o caixa aberto/);
  await page.unmount();
  const open = await mountPage({ permissions: MANAGER });
  assert.match(button(open.container, /^Receber$/)?.getAttribute("class") ?? "", /pat-btn--primary/);
  assert.ok(button(open.container, /^Conferir e fechar$/));
  await open.unmount();
  const noProcess = await mountPage({ permissions: COUNTER.filter((key) => key !== "impound:read") });
  assert.equal(button(noProcess.container, /^Receber$/), undefined, "quem não vê os veículos não recebe por aqui");
  await noProcess.unmount();
});
