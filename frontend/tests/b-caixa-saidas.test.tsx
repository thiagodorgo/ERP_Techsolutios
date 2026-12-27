import assert from "node:assert/strict";
import { test } from "node:test";

import { CASH_ID, COUNTER, NOW, PAYER, RECEIPT_ID, REQUEST_ID, TECHNICAL, YARD_ID, attach, button, callsTo, cashOutRow, current, day, dialog, isDisabled, line, mountPage, movement, ok, plain, press, refusal, rows, send, type, type Reply, type Server } from "./helpers/caixa-page";
import { propsOf } from "./helpers/mini-dom";

// B-CAIXA-SAIDAS F3 (T-13) — a tela paga, retira, autoriza e estorna em cada estado.

const PAY = `POST /yard-cash-sessions/${CASH_ID}/cash-outs`;
const act = (name: string) => `POST /yard-cash-sessions/cash-outs/${REQUEST_ID}/${name}`;
const paid = ok({ id: REQUEST_ID, status: "paid", entry: { id: "m-out" } }, 201);
const waiting = ok({ id: REQUEST_ID, status: "pending", entry: null }, 202);
const request = (over: Record<string, unknown> = {}) => ({
  id: REQUEST_ID, cashSessionId: CASH_ID, yardId: YARD_ID, kind: "expense", amount: "180.00", destination: "Oficina da Vila", description: "conserto do portão", responsibleName: null, receiptId: RECEIPT_ID, requestedAt: NOW, requestedBy: "Bruno", ...over,
});
const keyOf = (call: { readonly body: unknown }) => (call.body as { client_action_id: string }).client_action_id;
type Page = Awaited<ReturnType<typeof mountPage>>;

async function fillExpense(page: Page, value = "35,00") {
  await press(button(page.container, /^Pagar despesa$/), "Pagar despesa");
  const window = dialog(page.container)!;
  await type(window, "descricao", "material de limpeza");
  await type(window, "destino", "Loja da Esquina");
  await type(window, "valor", value);
  await attach(window);
  return window;
}
/** O dia ganha a linha da saída só depois do pagamento. */
function paying(reply: (attempt: number) => Reply, over: Server = {}) {
  const state = { attempts: 0, paid: false };
  const routes: Server = {
    [PAY]: () => { state.attempts += 1; const answer = reply(state.attempts); state.paid = answer === paid; return answer; },
    "GET /yard-cash-sessions/movements": () => ok(day(state.paid ? [cashOutRow(), movement()] : [movement()])),
    ...over,
  };
  return routes;
}

test("a tela paga retira autoriza e estorna em cada estado: botões por perfil e por caixa", async () => {
  const counter = await mountPage({ permissions: COUNTER });
  assert.equal(button(counter.container, /^Pagar despesa$/), undefined, "sem a permissão o botão não existe");
  assert.equal(button(counter.container, /^Retirada$/), undefined);
  assert.doesNotMatch(plain(counter.container), /Esperando autorização|Limite de pagamento/);
  assert.equal(callsTo("GET /yard-cash-sessions/cash-outs/pending").length, 0, "nem a consulta sai");
  await counter.unmount();

  const payer = await mountPage({ permissions: PAYER });
  assert.ok(!isDisabled(button(payer.container, /^Pagar despesa$/)));
  assert.ok(!isDisabled(button(payer.container, /^Retirada$/)));
  assert.doesNotMatch(plain(payer.container), /Esperando autorização|Limite de pagamento/);
  await payer.unmount();

  const closed = await mountPage({ permissions: PAYER, routes: { "GET /yard-cash-sessions": () => ok([line({ current: null })]) } });
  assert.ok(isDisabled(button(closed.container, /^Pagar despesa$/)));
  assert.ok(isDisabled(button(closed.container, /^Retirada$/)));
  assert.match(plain(closed.container), /Abra o caixa para pagar despesa ou fazer retirada/, "diz por que não abre");
  await closed.unmount();

  const all = await mountPage({ permissions: PAYER, routes: { "GET /yard-cash-sessions": () => ok([line(), line({ yardId: "outro", yardName: "Pátio Sul" })]) } });
  assert.ok(isDisabled(button(all.container, /^Pagar despesa$/)));
  assert.match(plain(all.container), /Escolha um pátio/);
  await all.unmount();
});

test("pagar despesa: textos, foto obrigatória, dois cliques e a linha nova aberta", async () => {
  const page = await mountPage({ permissions: PAYER, routes: paying(() => paid) });
  await press(button(page.container, /^Pagar despesa$/), "Pagar despesa");
  const window = dialog(page.container)!;
  for (const label of ["Despesa do pátio", "O que é? (ex.: material de limpeza)", "Para quem ou para quê? (nome de quem recebe)", "Quanto? (R$)", "Foto do comprovante", "Deve ter na gaveta", "R$ 350,00", "Acima do limite do caixa, o gestor autoriza"]) assert.ok(plain(window).includes(label), label);
  await type(window, "descricao", "material de limpeza");
  await type(window, "destino", "Loja da Esquina");
  await type(window, "valor", "35,00");
  await send(window);
  assert.match(plain(window), /Anexe a foto do comprovante para pagar/);
  assert.equal(callsTo(PAY).length, 0, "sem foto nada é enviado");
  await attach(window);
  assert.ok(button(window, /^Pagar R\$ 35,00$/));
  await send(window, 2);
  assert.equal(callsTo("POST /attachments").length, 1);
  assert.equal(callsTo(PAY).length, 1, "dois cliques, um envio");
  const { client_action_id: key, ...body } = callsTo(PAY)[0]!.body as Record<string, string>;
  assert.match(key!, /^[0-9a-f-]{36}$/);
  assert.deepEqual(body, { kind: "expense", amount: "35.00", destination: "Loja da Esquina", description: "material de limpeza", receipt: RECEIPT_ID });
  assert.match(plain(dialog(page.container)!), /Saiu da gaveta/);
  await press(button(dialog(page.container)!, /^Voltar ao caixa$/), "Voltar ao caixa");
  const row = rows(page.container).find((item) => /Loja da Esquina/.test(plain(item)))!;
  assert.match(plain(row), /Despesa: Loja da Esquina/);
  assert.equal(propsOf(row)["aria-expanded"], true);
  assert.doesNotMatch(plain(page.container), TECHNICAL);
  await page.unmount();
});

test("retirada: quem levou é obrigatório, foto não, e acima do limite espera o gestor", async () => {
  const page = await mountPage({ permissions: PAYER, routes: paying(() => waiting) });
  await press(button(page.container, /^Retirada$/), "Retirada");
  const window = dialog(page.container)!;
  for (const label of ["Retirada da gaveta", "Para onde vai o dinheiro? (ex.: depósito no banco)", "Nome de quem levou"]) assert.ok(plain(window).includes(label), label);
  await type(window, "destino", "depósito no banco");
  await type(window, "valor", "200");
  await send(window);
  assert.match(plain(window), /Escreva o nome de quem levou/);
  await type(window, "quem", "Carlos");
  await send(window);
  const { client_action_id: _key, ...body } = callsTo(PAY)[0]!.body as Record<string, string>;
  assert.deepEqual(body, { kind: "withdrawal", amount: "200.00", destination: "depósito no banco", responsible_name: "Carlos" });
  assert.match(plain(dialog(page.container)!), /Enviado para o gestor\. Nada saiu da gaveta ainda\./);
  assert.doesNotMatch(plain(dialog(page.container)!), /Saiu da gaveta/);
  await page.unmount();
});

test("resposta perdida: não diz que pagou, repete igual com a mesma chave, inclusive ao reabrir", async () => {
  const routes = paying((attempt) => (attempt < 3 ? "offline" : paid));
  const page = await mountPage({ permissions: PAYER, routes });
  await fillExpense(page);
  await send(dialog(page.container)!);
  assert.match(plain(dialog(page.container)!), /Não dá para dizer se o dinheiro saiu/);
  await press(button(dialog(page.container)!, /^Enviar de novo$/), "Enviar de novo");
  await page.unmount();
  const [first, second] = callsTo(PAY);
  assert.deepEqual(first!.body, second!.body, "o reenvio é idêntico");

  const back = await mountPage({ permissions: PAYER, routes, keepTab: true });
  await press(button(back.container, /^Pagar despesa$/), "Pagar despesa");
  assert.match(plain(dialog(back.container)!), /Um envio ficou sem resposta/);
  await press(button(dialog(back.container)!, /^Enviar de novo$/), "Enviar de novo");
  assert.deepEqual(callsTo(PAY)[0]!.body, first!.body, "a mesma chave depois de recarregar");
  assert.match(plain(dialog(back.container)!), /Saiu da gaveta/);
  await back.unmount();
});

test("gaveta insuficiente: diz quanto deve ter, e corrigir o valor mantém a chave", async () => {
  const page = await mountPage({ permissions: PAYER, routes: paying((attempt) => (attempt === 1 ? refusal(422, "cash_out_insufficient_drawer") : paid)) });
  await fillExpense(page, "900,00");
  await send(dialog(page.container)!);
  assert.match(plain(dialog(page.container)!), /Não há R\$ 900,00 na gaveta\. Quanto deve ter: R\$ 350,00/);
  await type(dialog(page.container)!, "valor", "35,00");
  await send(dialog(page.container)!);
  const sent = callsTo(PAY);
  assert.equal(sent.length, 2);
  assert.equal(keyOf(sent[0]!), keyOf(sent[1]!), "uma janela, uma chave");
  assert.equal(callsTo("POST /attachments").length, 1, "a mesma foto não sobe duas vezes");
  await page.unmount();
});

test("caixa fechado no meio e foto recusada: nada foi registrado", async () => {
  const page = await mountPage({ permissions: PAYER, routes: paying(() => refusal(409, "cash_session_closed")) });
  await fillExpense(page);
  await send(dialog(page.container)!);
  assert.match(plain(dialog(page.container)!), /O caixa foi fechado\. Nada saiu da gaveta/);
  await page.unmount();
  const photo = await mountPage({ permissions: PAYER, routes: { "POST /attachments": () => "offline" } });
  await fillExpense(photo);
  await send(dialog(photo.container)!);
  assert.match(plain(dialog(photo.container)!), /A foto não foi guardada e nada foi pago/);
  assert.equal(callsTo(PAY).length, 0);
  await photo.unmount();
});

test("esperando autorização: o gestor vê, autoriza com o saldo e recusa com motivo", async () => {
  let items: unknown[] = [request()];
  const routes: Server = {
    "GET /yard-cash-sessions/cash-outs/pending": () => ok({ total: items.length, limit: 200, offset: 0, items }),
    "GET /yard-cash-sessions/movements": () => ok(day(items.length ? [movement()] : [cashOutRow({ destination: "Oficina da Vila", amount: "-180.00" })])),
    [act("approve")]: () => { items = []; return ok({ id: REQUEST_ID, status: "paid", entry: { id: "m-out" } }); },
    [act("reject")]: () => { items = []; return ok({ id: REQUEST_ID, status: "rejected" }); },
  };
  const page = await mountPage({ routes });
  const row = rows(page.container).find((item) => /Oficina da Vila/.test(plain(item)))!;
  assert.match(plain(row), /Despesa.*Oficina da Vila.*Bruno.*R\$ 180,00/);
  assert.equal(button(row, /Autorizar|Recusar/), undefined, "a linha não tem botão");
  await press(row, "abrir o pedido");
  assert.match(plain(page.container), /conserto do portão/);
  await press(button(page.container, /^Autorizar$/), "Autorizar");
  assert.match(plain(dialog(page.container)!), /Deve ter na gavetaR\$ 350,00/);
  assert.equal(callsTo(act("approve")).length, 0, "só depois de confirmar");
  await send(dialog(page.container)!, 2);
  assert.equal(callsTo(act("approve")).length, 1);
  assert.match(plain(page.container), /Nenhum pedido esperando autorização/);
  assert.equal(propsOf(rows(page.container)[0]!)["aria-expanded"], true, "a saída paga aparece aberta");
  await page.unmount();

  items = [request()];
  const rejecting = await mountPage({ routes });
  await press(rows(rejecting.container)[0], "abrir o pedido");
  await press(button(rejecting.container, /^Recusar$/), "Recusar");
  await send(dialog(rejecting.container)!);
  assert.match(plain(dialog(rejecting.container)!), /Escreva o motivo/);
  assert.equal(callsTo(act("reject")).length, 0);
  await type(dialog(rejecting.container)!, "motivo", "sem orçamento");
  await send(dialog(rejecting.container)!);
  assert.deepEqual(callsTo(act("reject"))[0]!.body, { reason: "sem orçamento" });
  await rejecting.unmount();
});

test("esperando autorização: caixa do pedido fechado, próprio pedido, falha e sem acesso", async () => {
  const list = (item: unknown): Server => ({ "GET /yard-cash-sessions/cash-outs/pending": () => ok({ total: 1, limit: 200, offset: 0, items: [item] }) });
  const old = await mountPage({ routes: list(request({ cashSessionId: "caixa-antigo" })) });
  await press(rows(old.container)[0], "abrir o pedido");
  assert.match(plain(old.container), /não pode mais ser pago/);
  assert.equal(button(old.container, /^Autorizar$/), undefined);
  assert.ok(button(old.container, /^Recusar$/));
  await old.unmount();

  const own = await mountPage({ routes: { ...list(request()), [act("approve")]: () => refusal(403, "cash_out_self_approval_forbidden") } });
  await press(rows(own.container)[0], "abrir o pedido");
  await press(button(own.container, /^Autorizar$/), "Autorizar");
  await send(dialog(own.container)!);
  assert.match(plain(dialog(own.container)!), /Quem pediu não pode autorizar a própria saída/);
  await own.unmount();

  const failed = await mountPage({ routes: { "GET /yard-cash-sessions/cash-outs/pending": () => "offline" } });
  assert.match(plain(failed.container), /Não foi possível carregar os pedidos/);
  assert.doesNotMatch(plain(failed.container), /Nenhum pedido esperando/);
  await failed.unmount();
  const denied = await mountPage({ routes: { "GET /yard-cash-sessions/cash-outs/pending": () => refusal(403, "forbidden") } });
  assert.doesNotMatch(plain(denied.container), /Esperando autorização/);
  await denied.unmount();
});

test("estornar pelo detalhe da linha: com motivo, uma vez, e só com o caixa dela aberto", async () => {
  const routes: Server = {
    "GET /yard-cash-sessions": () => ok([line({ current: current({ openedAt: new Date(Date.parse(NOW) - 60_000).toISOString() }) })]),
    "GET /yard-cash-sessions/movements": () => ok(day([cashOutRow()])),
    [act("reverse")]: () => ok({ id: REQUEST_ID, status: "cancelled", entryId: "m-out", counterEntryId: "m-volta" }),
  };
  const page = await mountPage({ permissions: PAYER, routes });
  await press(rows(page.container)[0], "abrir a linha");
  await press(button(page.container, /^Estornar$/), "Estornar");
  assert.match(plain(dialog(page.container)!), /Por que está estornando\?/);
  assert.match(plain(dialog(page.container)!), /O dinheiro volta para a gaveta/);
  await send(dialog(page.container)!);
  assert.equal(callsTo(act("reverse")).length, 0, "sem motivo não vai");
  await type(dialog(page.container)!, "motivo", "valor errado");
  await send(dialog(page.container)!, 2);
  assert.equal(callsTo(act("reverse")).length, 1);
  assert.deepEqual(callsTo(act("reverse"))[0]!.body, { reason: "valor errado" });
  assert.equal(dialog(page.container), undefined);
  await page.unmount();

  const closed = await mountPage({ permissions: PAYER, routes: { ...routes, "GET /yard-cash-sessions": () => ok([line({ current: null })]) } });
  await press(rows(closed.container)[0], "abrir a linha");
  assert.equal(button(closed.container, /^Estornar$/), undefined);
  assert.match(plain(closed.container), /Estorno pelo Financeiro/);
  await closed.unmount();
  const reader = await mountPage({ permissions: COUNTER, routes });
  await press(rows(reader.container)[0], "abrir a linha");
  assert.equal(button(reader.container, /^Estornar$/), undefined);
  await reader.unmount();
});

test("limite: o gestor lê, muda em centavos sem conta, e valor fora da faixa não vai", async () => {
  let cents = 5000;
  const page = await mountPage({ routes: {
    "GET /yard-cash-sessions/cash-out-limit": () => ok({ limit_cents: cents }),
    "PATCH /yard-cash-sessions/cash-out-limit": (call) => { cents = (call.body as { limit_cents: number }).limit_cents; return ok({ limit_cents: cents }); },
  } });
  assert.match(plain(page.container), /Limite de pagamento do caixa: R\$ 50,00/);
  await press(button(page.container, /^Mudar o limite$/), "Mudar o limite");
  assert.match(plain(dialog(page.container)!), /Pagamentos até esse valor saem na hora; acima, só com a sua autorização/);
  await type(dialog(page.container)!, "limite", "0,50");
  await send(dialog(page.container)!);
  assert.match(plain(dialog(page.container)!), /O limite vai de R\$ 1,00 a R\$ 10\.000,00/);
  await type(dialog(page.container)!, "limite", "1.250,75");
  await send(dialog(page.container)!);
  assert.deepEqual(callsTo("PATCH /yard-cash-sessions/cash-out-limit").map((call) => call.body), [{ limit_cents: 125075 }]);
  assert.match(plain(page.container), /Limite de pagamento do caixa: R\$ 1\.250,75/);
  await press(button(page.container, /^Pagar despesa$/), "Pagar despesa");
  assert.match(plain(dialog(page.container)!), /Acima de R\$ 1\.250,75 o gestor autoriza/);
  await page.unmount();
});

const OTHER_CASH = "66666666-6666-4666-8666-666666666666";
const payAt = (cashId: string) => `POST /yard-cash-sessions/${cashId}/cash-outs`;
async function withdraw(page: Page) {
  await press(button(page.container, /^Retirada$/), "Retirada");
  await type(dialog(page.container)!, "destino", "depósito no banco");
  await type(dialog(page.container)!, "quem", "Carlos");
  await type(dialog(page.container)!, "valor", "20,00");
  await send(dialog(page.container)!);
}

test("resposta perdida e caixa trocado: o envio antigo fica à vista e vem antes de outro igual, com a mesma chave", async () => {
  const lost = await mountPage({ permissions: PAYER, routes: { [PAY]: () => "offline" } });
  await withdraw(lost);
  await press(button(dialog(lost.container)!, /^Fechar janela$/), "Fechar janela");
  assert.match(plain(lost.container), /Retirada de R\$ 20,00 em Pátio Norte ficou sem resposta/, "à vista na página, com o caixa ainda aberto");
  const original = callsTo(PAY)[0]!.body;
  await lost.unmount();

  const swapped: Server = {
    "GET /yard-cash-sessions": () => ok([line({ current: current({ id: OTHER_CASH, openedBy: "Bruno" }) })]),
    [PAY]: () => paid,
    [payAt(OTHER_CASH)]: () => paid,
  };
  const page = await mountPage({ permissions: PAYER, keepTab: true, routes: swapped });
  assert.match(plain(page.container), /Retirada de R\$ 20,00 em Pátio Norte ficou sem resposta/);
  await press(button(page.container, /^Retirada$/), "Retirada");
  const window = dialog(page.container)!;
  assert.match(plain(window), /Um envio ficou sem resposta.*depósito no banco/, "o antigo vem antes de um formulário novo");
  assert.match(plain(window), /caixa aberto por Ana/, "o caixa em que ele nasceu");
  await press(button(window, /^Enviar de novo$/), "Enviar de novo");
  assert.deepEqual(callsTo(PAY).map((call) => call.body), [original], "na sessão original, com a mesma chave");
  assert.equal(callsTo(payAt(OTHER_CASH)).length, 0, "nada saiu do caixa novo");
  assert.match(plain(dialog(page.container)!), /Este envio já valeu, no caixa em que foi feito\. Não envie de novo\./);
  await press(button(dialog(page.container)!, /^Voltar ao caixa$/), "Voltar ao caixa");
  assert.doesNotMatch(plain(page.container), /ficou sem resposta/, "resolvido, some");
  await withdraw(page);
  assert.equal(callsTo(payAt(OTHER_CASH)).length, 1, "só agora outra igual pode sair");
  assert.notEqual(keyOf(callsTo(payAt(OTHER_CASH))[0]!), (original as { client_action_id: string }).client_action_id);
  await page.unmount();
});

test("resposta perdida com o caixa fechado: resolve pelo aviso, e só a recusa do servidor libera", async () => {
  const lost = await mountPage({ permissions: PAYER, routes: { [PAY]: () => "offline" } });
  await withdraw(lost);
  await lost.unmount();
  let answers = 0;
  const page = await mountPage({ permissions: PAYER, keepTab: true, routes: {
    "GET /yard-cash-sessions": () => ok([line({ current: null })]),
    [PAY]: () => (++answers === 1 ? "offline" : refusal(409, "cash_session_closed")),
  } });
  assert.ok(isDisabled(button(page.container, /^Retirada$/)));
  await press(button(page.container, /^Resolver agora$/), "Resolver agora");
  await press(button(dialog(page.container)!, /^Enviar de novo$/), "Enviar de novo");
  assert.match(plain(dialog(page.container)!), /Não dá para dizer se o dinheiro saiu/);
  assert.match(plain(page.container), /ficou sem resposta\. Confirme/, "sem decisão, continua à vista");
  await press(button(dialog(page.container)!, /^Enviar de novo$/), "Enviar de novo");
  assert.match(plain(dialog(page.container)!), /Nada foi registrado.*O caixa foi fechado/);
  assert.equal(button(dialog(page.container)!, /^Retirar/), undefined, "nada novo nasce num caixa que já fechou");
  await press(button(dialog(page.container)!, /^Voltar ao caixa$/), "Voltar ao caixa");
  assert.doesNotMatch(plain(page.container), /ficou sem resposta/);
  assert.doesNotMatch(plain(page.container), TECHNICAL);
  await page.unmount();
});

test("a tela só oferece o que o servidor aceita: estorno alheio só ao gestor, e ninguém autoriza o próprio pedido", async () => {
  const routes: Server = {
    "GET /yard-cash-sessions": () => ok([line({ current: current({ openedAt: new Date(Date.parse(NOW) - 60_000).toISOString() }) })]),
    "GET /yard-cash-sessions/movements": () => ok(day([cashOutRow({ registeredBy: "Bruno" })])),
  };
  const other = await mountPage({ permissions: PAYER, routes });
  await press(rows(other.container)[0], "abrir a linha");
  assert.equal(button(other.container, /^Estornar$/), undefined, "saída de outra pessoa");
  assert.match(plain(other.container), /Só quem registrou esta saída, ou o gestor, pode estornar/);
  await other.unmount();
  const manager = await mountPage({ routes });
  await press(rows(manager.container)[0], "abrir a linha");
  assert.ok(button(manager.container, /^Estornar$/), "o gestor estorna a de outra pessoa");
  await manager.unmount();

  const own = await mountPage({ routes: { "GET /yard-cash-sessions/cash-outs/pending": () => ok({ total: 1, limit: 200, offset: 0, items: [request({ requestedBy: "Ana" })] }) } });
  await press(rows(own.container)[0], "abrir o pedido");
  assert.equal(button(own.container, /^Autorizar$/), undefined, "o próprio pedido");
  assert.match(plain(own.container), /Este pedido é seu\. Outro gestor precisa autorizar/);
  assert.ok(button(own.container, /^Recusar$/));
  await own.unmount();
});
