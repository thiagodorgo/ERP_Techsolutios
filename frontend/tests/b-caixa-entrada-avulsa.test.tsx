import assert from "node:assert/strict";
import { test } from "node:test";

import { CASH_ID, COUNTER, MANAGER, PAYER, REQUEST_ID, TECHNICAL, button, callsTo, current, day, dialog, isDisabled, line, mountPage, movement, ok, plain, press, refusal, rows, send, type, type Reply, type Server } from "./helpers/caixa-page";
import { propsOf } from "./helpers/mini-dom";

// B-CAIXA-ENTRADA-AVULSA (tela) — o botão Entrada, a linha no movimento e o estorno pelo detalhe.

const ENTER = `POST /yard-cash-sessions/${CASH_ID}/cash-ins`;
const REVERSE = `POST /yard-cash-sessions/cash-ins/${REQUEST_ID}/reverse`;
const entered = ok({ id: REQUEST_ID, status: "paid", entry: { id: "m-in" } }, 201);
const cashIn = (over: Record<string, unknown> = {}) => ({ id: REQUEST_ID, reason: "reforço de troco", broughtBy: "Carla", registeredBy: "Ana", reversed: false, reversal: false, canReverse: true, ...over });
const plainRow = { paidOn: null, processId: null, receiptId: null, vehicle: null };
const cashInRow = (over: Record<string, unknown> = {}) => movement({ ...plainRow, id: "m-in", kind: "other_in", amount: "50.00", cashIn: cashIn(over) });
const reversalRow = () => movement({ ...plainRow, id: "m-volta", kind: "other_out", amount: "-50.00", receivedBy: null, cashIn: cashIn({ reversal: true, canReverse: false, registeredBy: "Bruno" }) });
const keyOf = (call: { readonly body: unknown }) => (call.body as { client_action_id: string }).client_action_id;
type Page = Awaited<ReturnType<typeof mountPage>>;

async function fill(page: Page, value = "50,00") {
  await press(button(page.container, /^Entrada$/), "Entrada");
  const window = dialog(page.container)!;
  await type(window, "motivo", "reforço de troco");
  await type(window, "quem", "Carla");
  await type(window, "valor", value);
  return window;
}
/** Só depois da entrada o servidor devolve a linha nova e a gaveta maior. */
function entering(reply: (attempt: number) => Reply): Server {
  const state = { attempts: 0, done: false };
  return {
    [ENTER]: () => { state.attempts += 1; const answer = reply(state.attempts); state.done = answer === entered; return answer; },
    "GET /yard-cash-sessions": () => ok([line({ current: current({ expected: state.done ? "400.00" : "350.00" }) })]),
    "GET /yard-cash-sessions/movements": () => ok(day(state.done ? [cashInRow(), movement()] : [movement()])),
  };
}
const listing = (row: unknown, over: Server = {}): Server => ({ "GET /yard-cash-sessions/movements": () => ok(day([row])), ...over });

test("botão Entrada: as três permissões do servidor, e o porquê com o caixa fechado", async () => {
  const counter = await mountPage({ permissions: COUNTER });
  assert.equal(button(counter.container, /^Entrada$/), undefined, "sem a permissão o botão não existe");
  await counter.unmount();

  const payer = await mountPage({ permissions: PAYER });
  assert.ok(!isDisabled(button(payer.container, /^Entrada$/)));
  await payer.unmount();

  for (const missing of ["charging:settle", "screen:impound_settlement", "charging:cash_out"]) {
    const page = await mountPage({ permissions: PAYER.filter((item) => item !== missing) });
    assert.equal(button(page.container, /^Entrada$/), undefined, `sem ${missing} o servidor recusaria`);
    await page.unmount();
  }

  const closed = await mountPage({ permissions: PAYER, routes: { "GET /yard-cash-sessions": () => ok([line({ current: null })]) } });
  assert.ok(isDisabled(button(closed.container, /^Entrada$/)));
  assert.match(plain(closed.container), /Abra o caixa para entrada, despesa ou retirada\./);
  await closed.unmount();
});

test("dar entrada: confere antes, um envio em dois cliques, e a linha e a gaveta relidas do servidor", async () => {
  const page = await mountPage({ permissions: PAYER, routes: entering(() => entered) });
  await press(button(page.container, /^Entrada$/), "Entrada");
  const window = dialog(page.container)!;
  for (const label of ["Entrada avulsa", "Por que entra? (ex.: reforço de troco)", "De quem veio? (nome de quem entregou)", "Quanto? (R$)", "Confira antes", "Deve ter na gavetaR$ 350,00", "Vai entrarAinda não informado"]) assert.ok(plain(window).includes(label), label);
  assert.doesNotMatch(plain(window), /comprovante|gestor autoriza|Vai sair/, "nada de saída nesta janela");
  await send(window);
  assert.match(plain(window), /Diga por que o dinheiro entra/);
  await type(window, "motivo", "  reforço de troco ");
  await send(window);
  assert.match(plain(window), /Escreva o nome de quem entregou o dinheiro/);
  await type(window, "quem", "Carla");
  await type(window, "valor", "0");
  await send(window);
  assert.match(plain(window), /Informe o valor em reais/);
  assert.equal(callsTo(ENTER).length, 0, "incompleto não vai ao servidor");
  await type(window, "valor", "50,00");
  assert.match(plain(window), /Vai entrarR\$ 50,00/);
  assert.ok(button(window, /^Registrar entrada de R\$ 50,00$/));
  await send(window, 2);
  assert.equal(callsTo(ENTER).length, 1, "dois cliques, um envio");
  const { client_action_id: key, ...body } = callsTo(ENTER)[0]!.body as Record<string, string>;
  assert.match(key!, /^[0-9a-f-]{36}$/);
  assert.deepEqual(body, { amount: "50.00", reason: "reforço de troco", brought_by: "Carla" }, "só os campos do contrato");
  assert.match(plain(dialog(page.container)!), /Entrou na gaveta/);
  await press(button(dialog(page.container)!, /^Voltar ao caixa$/), "Voltar ao caixa");
  const row = rows(page.container).find((item) => /reforço de troco/.test(plain(item)))!;
  assert.match(plain(row), /Entrada avulsa: reforço de troco.*Dinheiro.*Ana.*R\$ 50,00/);
  assert.doesNotMatch(plain(row), /-\s?R\$|R\$\s?-/);
  assert.equal(button(row, /Estornar/), undefined, "a linha não tem botão");
  assert.equal(propsOf(row)["aria-expanded"], true, "a linha nova aparece aberta");
  assert.match(plain(page.container), /De quem veio\s*Carla/);
  assert.match(plain(page.container), /R\$ 400,00/, "a gaveta é a que o servidor devolveu");
  assert.doesNotMatch(plain(page.container), TECHNICAL);
  await page.unmount();
});

test("entrada sem resposta: não diz que entrou e repete igual, inclusive depois de recarregar", async () => {
  const routes = entering((attempt) => (attempt < 3 ? "offline" : entered));
  const page = await mountPage({ permissions: PAYER, routes });
  await send(await fill(page));
  assert.match(plain(dialog(page.container)!), /Não dá para dizer se o dinheiro entrou.*a mesma entrada não é registrada duas vezes/);
  await press(button(dialog(page.container)!, /^Enviar de novo$/), "Enviar de novo");
  const [first, second] = callsTo(ENTER);
  assert.deepEqual(first!.body, second!.body, "o reenvio é idêntico");
  await page.unmount();

  const back = await mountPage({ permissions: PAYER, routes, keepTab: true });
  await press(button(back.container, /^Entrada$/), "Entrada");
  assert.match(plain(dialog(back.container)!), /Um envio ficou sem resposta/);
  await press(button(dialog(back.container)!, /^Enviar de novo$/), "Enviar de novo");
  assert.deepEqual(callsTo(ENTER)[0]!.body, first!.body, "a mesma chave depois de recarregar");
  assert.match(plain(dialog(back.container)!), /Entrou na gaveta/);
  await back.unmount();
});

test("cada recusa da entrada tem frase própria, e corrigir mantém a chave", async () => {
  const refusals: readonly (readonly [number, string, RegExp])[] = [
    [422, "cash_in_invalid", /Confira o valor, o motivo e o nome/],
    [400, "invalid_body_field", /Confira o valor, o motivo e o nome/],
    [409, "cash_session_closed", /O caixa foi fechado\. Nada entrou na gaveta/],
    [404, "cash_session_not_found", /Este caixa não está mais no seu alcance/],
    [409, "cash_action_reused", /Feche esta janela e comece de novo/],
    [409, "cash_out_day_changed", /O dia virou durante o envio/],
    [422, "period_closed", /O mês já foi fechado no Financeiro/],
    [422, "account_inactive", /A conta deste caixa está desativada/],
    [422, "currency_mismatch", /A conta deste caixa não é em reais/],
    [403, "permission_denied", /O seu acesso não inclui esta ação/],
  ];
  for (const [status, reason, phrase] of refusals) {
    const page = await mountPage({ permissions: PAYER, routes: entering((attempt) => (attempt === 1 ? refusal(status, reason) : entered)) });
    await send(await fill(page));
    const window = dialog(page.container)!;
    assert.match(plain(window), /Nada foi registrado/, reason);
    assert.match(plain(window), phrase, reason);
    assert.doesNotMatch(plain(window), TECHNICAL, reason);
    await send(window);
    const [first, second] = callsTo(ENTER);
    assert.equal(keyOf(first!), keyOf(second!), "uma janela, uma chave");
    await page.unmount();
  }
});

test("estornar entrada: só quando o servidor deixa, com motivo, uma vez, e relê a página", async () => {
  const state = { reversed: false };
  const routes: Server = {
    "GET /yard-cash-sessions": () => ok([line({ current: current({ expected: state.reversed ? "350.00" : "400.00" }) })]),
    "GET /yard-cash-sessions/movements": () => ok(day(state.reversed ? [reversalRow(), cashInRow({ reversed: true, canReverse: false })] : [cashInRow()])),
    [REVERSE]: () => { state.reversed = true; return ok({ id: REQUEST_ID, status: "cancelled", entryId: "m-in", counterEntryId: "m-volta" }); },
  };
  const page = await mountPage({ permissions: PAYER, routes });
  await press(rows(page.container)[0], "abrir a linha");
  await press(button(page.container, /^Estornar entrada$/), "Estornar entrada");
  const window = dialog(page.container)!;
  assert.match(plain(window), /Entrada avulsaR\$ 50,00De quem veioCarla/);
  assert.match(plain(window), /O dinheiro sai da gaveta/);
  await send(window);
  assert.equal(callsTo(REVERSE).length, 0, "sem motivo não vai");
  await type(window, "motivo", "valor errado");
  await send(window, 2);
  assert.equal(callsTo(REVERSE).length, 1);
  assert.deepEqual(callsTo(REVERSE)[0]!.body, { reason: "valor errado" });
  assert.equal(dialog(page.container), undefined);
  assert.match(plain(page.container), /Estorno de entrada: reforço de troco.*-\s?R\$ 50,00/, "a volta aparece sem recarregar");
  assert.match(plain(page.container), /R\$ 350,00/);
  assert.match(plain(page.container), /Esta entrada já foi estornada/);
  assert.equal(button(page.container, /^Estornar entrada$/), undefined);
  assert.doesNotMatch(plain(page.container), TECHNICAL);
  await page.unmount();
});

test("estorno indisponível: a tela obedece ao servidor e diz o porquê", async () => {
  const conferred = "Este lançamento já foi conferido com o banco. Desfaça a conciliação antes de estornar.";
  const cases: readonly (readonly [readonly string[], Record<string, unknown>, RegExp])[] = [
    [MANAGER, { canReverse: false, reverseUnavailableReason: conferred }, /já foi conferido com o banco/],
    [PAYER, { canReverse: false, registeredBy: "Bruno" }, /Só quem registrou, ou o gestor, estorna, com o caixa ainda aberto/],
  ];
  for (const [permissions, over, phrase] of cases) {
    const page = await mountPage({ permissions, routes: listing(cashInRow(over)) });
    await press(rows(page.container)[0], "abrir a linha");
    assert.equal(button(page.container, /^Estornar entrada$/), undefined);
    assert.match(plain(page.container), phrase);
    await page.unmount();
  }
  const reversal = await mountPage({ permissions: MANAGER, routes: listing(reversalRow()) });
  await press(rows(reversal.container)[0], "abrir a linha");
  assert.equal(button(reversal.container, /^Estornar entrada$/), undefined, "o estorno não se estorna");
  assert.match(plain(reversal.container), /Quem estornou\s*Bruno/);
  await reversal.unmount();
});

test("cada recusa do estorno da entrada tem frase própria", async () => {
  const refusals: readonly (readonly [number, string, RegExp])[] = [
    [409, "already_reversed", /Esta entrada já foi estornada/],
    [409, "cash_drawer_insufficient", /A gaveta não tem esse valor para devolver/],
    [409, "cash_session_closed", /O caixa foi fechado\. Nada saiu da gaveta/],
    [403, "cash_in_reverse_forbidden", /Só quem registrou esta entrada, ou o gestor, pode estornar/],
    [404, "cash_in_not_found", /Esta entrada não está mais no seu alcance/],
    [409, "cash_in_not_paid", /não pode ser estornada por aqui/],
    [409, "cash_out_entry_mismatch", /não pode ser estornada por aqui/],
    [422, "cash_in_reason_invalid", /Escreva o motivo com 3 a 500 letras/],
    [422, "entry_reconciled", /já foi conferida com o banco/],
    [422, "period_closed", /O mês já foi fechado no Financeiro/],
  ];
  for (const [status, reason, phrase] of refusals) {
    const page = await mountPage({ permissions: PAYER, routes: listing(cashInRow(), { [REVERSE]: () => refusal(status, reason) }) });
    await press(rows(page.container)[0], "abrir a linha");
    await press(button(page.container, /^Estornar entrada$/), "Estornar entrada");
    await type(dialog(page.container)!, "motivo", "valor errado");
    await send(dialog(page.container)!);
    assert.match(plain(dialog(page.container)!), phrase, reason);
    assert.doesNotMatch(plain(dialog(page.container)!), TECHNICAL, reason);
    await page.unmount();
  }
});

test("entrada sem resposta e caixa trocado: resolve a antiga, com a mesma chave, antes de outra", async () => {
  const lost = await mountPage({ permissions: PAYER, routes: { [ENTER]: () => "offline" } });
  await send(await fill(lost));
  const original = callsTo(ENTER)[0]!.body;
  await lost.unmount();
  const other = "66666666-6666-4666-8666-666666666666";
  const page = await mountPage({ permissions: PAYER, keepTab: true, routes: {
    "GET /yard-cash-sessions": () => ok([line({ current: current({ id: other }) })]),
    [ENTER]: () => entered,
  } });
  assert.match(plain(page.container), /Entrada de R\$ 50,00 em Pátio Norte ficou sem resposta/);
  await press(button(page.container, /^Entrada$/), "Entrada");
  await press(button(dialog(page.container)!, /^Enviar de novo$/), "Enviar de novo");
  assert.deepEqual(callsTo(ENTER).map((call) => call.body), [original]);
  assert.equal(callsTo(`POST /yard-cash-sessions/${other}/cash-ins`).length, 0);
  assert.match(plain(dialog(page.container)!), /Este envio já valeu, no caixa em que foi feito/);
  await page.unmount();
});
