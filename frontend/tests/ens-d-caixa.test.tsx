import assert from "node:assert/strict";
import { test } from "node:test";

import { CASH_ID, COUNTER, NOW, PAYER, MANAGER, RECEIPT_ID, TECHNICAL, YARD_ID, button, callsTo, cashOutRow, current, day, dialog, line, mountPage, movement, ok, plain, press, rows, send, type } from "./helpers/caixa-page";

// Ensaio geral de 02/01, caixa do pátio: o que já foi gravado aparece com o nome certo (D14, D16 a D19 e D22).

const rowOf = (page: Awaited<ReturnType<typeof mountPage>>, what: RegExp) => rows(page.container).find((item) => what.test(plain(item)));
const movements = (data: Record<string, unknown>) => ({ "GET /yard-cash-sessions/movements": () => ok(data) });
const detail = (over: Record<string, unknown> = {}) => ({
  opening: "50.00", received: "0.00", otherInflow: "0.00", otherOutflow: "0.00", expected: "50.00", counted: null, difference: null, differenceJustification: null,
  openedBy: "Ana", openedAt: NOW, closedBy: null, closedAt: null, receipts: [], receiptTotal: 0, ...over,
});
const reversal = { kind: "expense", destination: "Loja da Esquina", description: "material de limpeza" };

test("D16: o estorno diz de qual saída é, e a saída estornada não oferece estornar de novo", async () => {
  const page = await mountPage({ permissions: MANAGER, routes: movements(day([
    movement({ id: "m-back", kind: "other_in", amount: "35.00", receivedBy: "Bruno", paidOn: null, processId: null, receiptId: null, vehicle: null, cashOutReversalOf: reversal }),
    cashOutRow({ cashOutReversed: true }),
  ])) });
  const back = rowOf(page, /Estorno de despesa: Loja da Esquina/);
  assert.ok(back, "a linha do estorno tem nome próprio");
  await press(back, "estorno");
  assert.match(plain(page.container), /Estorno de despesa.*material de limpeza.*Quem estornou ?Bruno/s);
  await press(rowOf(page, /^(?!.*Estorno).*Despesa: Loja da Esquina/), "saída");
  assert.match(plain(page.container), /Esta saída já foi estornada\./);
  assert.equal(button(page.container, /^Estornar$/), undefined);
  assert.doesNotMatch(plain(page.container), TECHNICAL);
  await page.unmount();
});

test("D17: quem pediu vê o pedido que espera e o recusado com o motivo; o gestor não vê o que espera em dobro", async () => {
  const mine = (over: Record<string, unknown>) => ({ id: "p-1", yardId: YARD_ID, kind: "withdrawal", amount: "80.00", destination: "depósito no banco", description: null, status: "pending", requestedAt: NOW, rejectReason: null, ...over });
  const data = { ...day(), myCashOuts: [mine({}), mine({ id: "p-2", kind: "expense", destination: "Oficina da Vila", description: "conserto do portão", status: "rejected", rejectReason: "Use o fornecedor de sempre" })] };
  const page = await mountPage({ permissions: PAYER, routes: movements(data) });
  assert.match(plain(page.container), /Meus pedidos ?2 pedidos/);
  assert.ok(rowOf(page, /depósito no banco.*Esperando o gestor.*R\$ 80,00/));
  await press(rowOf(page, /Oficina da Vila.*Recusado/), "recusado");
  assert.match(plain(page.container), /Motivo da recusa ?Use o fornecedor de sempre/);
  assert.match(plain(page.container), /1 lançamento/, "o pedido não entra na conta do dia");
  assert.doesNotMatch(plain(page.container), TECHNICAL);
  await page.unmount();
  const manager = await mountPage({ permissions: MANAGER, routes: movements(data) });
  assert.match(plain(manager.container), /Meus pedidos ?1 pedido/);
  await manager.unmount();
  const none = await mountPage({ permissions: PAYER });
  assert.doesNotMatch(plain(none.container), /Meus pedidos/, "sem pedido, sem quadro");
  await none.unmount();
});

test("D18: o detalhe da saída diz o que é, quem levou, quem autorizou e abre o comprovante", async () => {
  const page = await mountPage({ permissions: PAYER, routes: movements(day([cashOutRow({ cashOutDescription: "material de limpeza", cashOutResponsible: "Carlos", cashOutApprovedBy: "Bruno", cashOutReceiptId: RECEIPT_ID })])) });
  await press(rowOf(page, /Despesa: Loja da Esquina/), "saída");
  const shown = plain(page.container);
  for (const part of [/O que é ?material de limpeza/, /Quem levou ?Carlos/, /Quem autorizou ?Bruno/, /Comprovante ?Com foto/]) assert.match(shown, part);
  await press(button(page.container, /Ver comprovante/), "Ver comprovante");
  assert.match(plain(dialog(page.container)!), /Comprovante/);
  await page.unmount();
});

test("D19: o pedido que passou do limite diz o limite, o já usado e que pedido em espera conta", async () => {
  const pay = `POST /yard-cash-sessions/${CASH_ID}/cash-outs`;
  const page = await mountPage({ permissions: PAYER, routes: { [pay]: () => ok({ id: "p", status: "pending", entry: null, limit_cents: 5000, used_today_cents: 3505 }, 202) } });
  await press(button(page.container, /^Retirada$/), "Retirada");
  await type(dialog(page.container)!, "destino", "depósito no banco");
  await type(dialog(page.container)!, "quem", "Carlos");
  await type(dialog(page.container)!, "valor", "20");
  await send(dialog(page.container)!);
  assert.match(plain(dialog(page.container)!), /Enviado para o gestor.*limite do pátio é de R\$ 50,00 por dia.*já tinha usado R\$ 35,05 hoje.*Pedido que espera o gestor também conta/s);
  await page.unmount();
});

test("D22: na conferência do caixa, a linha diz despesa, retirada ou o estorno, com a descrição", async () => {
  const receipt = (over: Record<string, unknown>) => ({ amount: "-35.00", occurredAt: NOW, receivedBy: "Ana", origin: "other_out", postClosure: false, ...over });
  const routes = { [`GET /yard-cash-sessions/${CASH_ID}`]: () => ok(detail({ receiptTotal: 4, receipts: [
    receipt({ cashOutRequestId: "r1", cashOutKind: "expense", destination: "Loja da Esquina", cashOutDescription: "material de limpeza" }),
    receipt({ cashOutRequestId: "r2", cashOutKind: "withdrawal", destination: "depósito no banco" }),
    receipt({ amount: "35.00", origin: "other", cashOutReversalOf: reversal }),
    receipt({ receivedBy: null }),
  ] })) };
  const page = await mountPage({ permissions: COUNTER, routes });
  await press(button(page.container, /^Conferir e fechar$/), "Conferir e fechar");
  const shown = plain(dialog(page.container)!);
  for (const part of ["Ana (despesa: material de limpeza)", "Ana (retirada: depósito no banco)", "Ana (estorno de despesa: material de limpeza)", "outra saída"]) assert.ok(shown.includes(part), `${part} em ${shown}`);
  await page.unmount();
});

test("D14: aberto o caixa, a janela fecha com o aviso, e dois cliques seguidos não chegam a fechar o caixa", async () => {
  let open = false;
  const page = await mountPage({ permissions: COUNTER, routes: {
    "GET /yard-cash-sessions": () => ok([line({ current: open ? current() : null })]),
    "POST /yard-cash-sessions/open": () => { open = true; return ok({ id: CASH_ID }, 201); },
    [`GET /yard-cash-sessions/${CASH_ID}`]: () => ok(detail()),
  } });
  await press(button(page.container, /^Abrir caixa$/), "Abrir caixa");
  await type(dialog(page.container)!, "valor", "50");
  await send(dialog(page.container)!, 2);
  assert.equal(dialog(page.container), undefined, "a janela fechou");
  assert.match(plain(page.container), /Caixa aberto ?Ana ficou como quem abriu/);
  assert.equal(callsTo("POST /yard-cash-sessions/open").length, 1);
  assert.equal(callsTo(`POST /yard-cash-sessions/${CASH_ID}/close`).length, 0);
  await page.unmount();
});
