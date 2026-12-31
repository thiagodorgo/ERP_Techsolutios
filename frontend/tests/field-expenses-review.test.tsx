import assert from "node:assert/strict";
import test from "node:test";

import { button, calls, json, mount, plain, press, refuse, rows, uuid, writes, type Call } from "./helpers/finance-live";
import { byLabel, change, submit } from "./helpers/fill";
import { elements } from "./helpers/mini-dom";

// B-FROTA-INTERLIGADA f5 — o Financeiro avalia o gasto que veio do campo: cartões que filtram, detalhe com o relatório
// inteiro e só as ações que o servidor devolveu.
const React = await import("react");
const { FieldExpensesPage } = await import("../src/modules/finance/expenses/FieldExpensesPage");
const Page = () => React.createElement(FieldExpensesPage);

const REPORT = uuid(20);
const expense = (n: number, over = {}) => ({
  id: uuid(n), reportId: REPORT, spentAt: "2026-12-10T12:00:00.000Z", amount: 120, currency: "BRL", yardId: null,
  category: "maintenance", plate: "TST0A00", employeeName: "Pessoa do campo", reportStatus: "approved_manager", hasReceipt: false, ...over,
});
const item = (n: number, categoryKey: string, amount: number, extra = {}) => ({ id: uuid(n), categoryKey, spentAt: "2026-12-10T12:00:00.000Z", amount, currency: "BRL", notes: null, ...extra });
const review = (over = {}) => ({
  id: REPORT, status: "approved_manager", periodStart: "2026-12-01", periodEnd: "2026-12-15", totalAmount: 170, advanceAmount: 50,
  reimbursementAmount: 120, advanceReturnAmount: 0, currency: "BRL", costCenter: "Operação", employeeName: "Pessoa do campo",
  items: [item(1, "maintenance", 120, { maintenanceDescription: "Conserto de pneu" }), item(2, "damage", 50, { damageDescription: "Retrovisor" })],
  lastDecision: null, reimbursement: null, actions: ["approve_finance", "return", "reject"], ...over,
});
const server = (state: { review: object; onPost?: (call: Call) => Response }) => (call: Call) => {
  if (call.path === "/expense-reports") {
    return json(200, { items: [expense(1), expense(2, { category: "damage" })], pagination: { limit: 20, offset: 0, total: 2 }, summary: { submitted: 3, approved_manager: 2, approved_finance: 7, returned: 4, rejected: 1 } });
  }
  if (call.path === `/expense-reports/${REPORT}`) return json(200, { data: state.review });
  if (call.method === "POST") return state.onPost?.(call);
  return undefined;
};
const byClass = (root: Parameters<typeof elements>[0], name: string) => elements(root, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes(name));
const dialogs = (root: Parameters<typeof elements>[0]) => elements(root, (el) => el.getAttribute("role") === "dialog");
const listCall = () => calls.filter((call) => call.path === "/expense-reports").at(-1)!;

test("cartões e tipos filtram a lista; dano aparece; o servidor recebe a situação", async () => {
  const { container, unmount } = await mount(Page, { url: "/finance?aba=gastos-de-campo", permissions: ["expense_report:read"], respond: server({ review: review() }) });
  assert.match(plain(container), /3Aguardando o gestor/);
  assert.match(plain(container), /2Aguardando o Financeiro/);
  assert.match(plain(container), /7Aprovados pelo Financeiro/);
  assert.match(plain(container), /4Devolvidos ao autor/);
  assert.match(plain(container), /1Recusados/);
  assert.equal(byClass(container, "pat-kpi-row--auto").length, 1, "os cartões usam a grade automática do sistema");
  await press(button(container, /^Aguardando o Financeiro$/));
  assert.equal(listCall().query.get("report_status"), "approved_manager");
  assert.equal(button(container, /^Aguardando o Financeiro$/)!.getAttribute("aria-pressed"), "true");
  await press(button(container, "Dano"));
  assert.deepEqual([listCall().query.get("category"), listCall().query.get("report_status")], ["damage", "approved_manager"]);
  await press(button(container, /^Aguardando o Financeiro$/));
  assert.equal(listCall().query.get("report_status"), null, "clicar de novo tira o filtro");
  await unmount();
});

test("aprovar pede vencimento e manda uma vez; devolver pede motivo", async () => {
  const state = {
    review: review() as object,
    onPost: (call: Call) => {
      state.review = call.path.endsWith("finance-approval")
        ? review({ status: "approved_finance", actions: [], reimbursement: { titleId: uuid(90), amount: 120, dueDate: "2027-01-10", status: "open" } })
        : review({ status: "returned", actions: [], lastDecision: { decision: "returned", reason: "Falta a nota", actorName: "Pessoa do Financeiro", decidedAt: "2026-12-20T15:00:00.000Z" } });
      return json(200, { data: state.review });
    },
  };
  const { container, unmount } = await mount(Page, { url: "/finance?aba=gastos-de-campo", permissions: ["expense_report:read"], respond: server(state) });
  await press(rows(container)[0]);
  const open = plain(container);
  for (const text of [/Conserto de pneu/, /Retrovisor/, /Total do relatórioR\$ 170,00/, /AdiantamentoR\$ 50,00/, /ReembolsoR\$ 120,00/]) assert.match(open, text);

  await press(button(container, "Aprovar e lançar conta"));
  assert.equal(writes().length, 0, "o primeiro clique só abre o vencimento");
  const [dialog] = dialogs(container);
  assert.equal(dialog?.getAttribute("aria-label"), "Aprovar e lançar conta", "a decisão abre numa janela");
  assert.equal(byClass(container, "ui-modal--landscape").length, 1, "em paisagem");
  assert.match(plain(dialog), /Pessoa do campo.*Total do relatórioR\$ 170,00.*ReembolsoR\$ 120,00/, "a janela mostra o que está sendo decidido");
  const [footer] = byClass(container, "ui-modal__footer");
  assert.ok(footer && button(footer, "Confirmar aprovação"), "o botão fica no rodapé fixo");
  await press(button(footer, "Voltar"));
  assert.equal(dialogs(container).length, 0);
  await press(button(container, "Aprovar e lançar conta"));
  assert.equal(button(container, "Confirmar aprovação")!.hasAttribute("disabled"), true);
  await change(byLabel(container, "Vencimento", "input"), { value: "2027-01-10" });
  await submit(container);
  assert.deepEqual(writes().map(({ path, body }) => [path, body]), [[`/expense-reports/${REPORT}/finance-approval`, { dueDate: "2027-01-10" }]]);
  assert.match(plain(container), /Relatório aprovado/);
  assert.equal(dialogs(container).length, 0, "a janela fecha quando grava");
  assert.match(plain(container), /Conta a pagarR\$ 120,00, vence em 10\/01\/2027/);
  assert.equal(button(container, "Aprovar e lançar conta"), undefined);

  state.review = review();
  await press(rows(container)[0]);
  await press(rows(container)[0]);
  await press(button(container, "Devolver ao autor"));
  assert.equal(button(container, "Confirmar devolução")!.hasAttribute("disabled"), true);
  const reason = elements(container, (el) => el.localName === "textarea")[0];
  await change(reason, { value: " Falta a nota " });
  await submit(container);
  assert.deepEqual(writes().at(-1)!.body, { reason: "Falta a nota" });
  assert.match(plain(container), /Falta a nota/);
  await unmount();
});

test("só as ações do servidor; recusa vira frase, sem texto cru; sem reembolso não pede vencimento", async () => {
  const state = { review: review({ status: "submitted", actions: ["approve_manager"] }) as object, onPost: () => refuse(409, "status_not_approvable") };
  const { container, unmount } = await mount(Page, { url: "/finance?aba=gastos-de-campo", permissions: ["expense_report:read"], respond: server(state) });
  await press(rows(container)[0]);
  assert.equal(button(container, "Devolver ao autor"), undefined);
  assert.equal(button(container, "Aprovar e lançar conta"), undefined);
  await press(button(container, "Aprovar como gestor"));
  await submit(container);
  assert.equal(writes().at(-1)!.path, `/expense-reports/${REPORT}/manager-approval`);
  assert.match(plain(container), /já foi avaliado por outra pessoa/);
  assert.match(plain(dialogs(container)[0]), /já foi avaliado por outra pessoa/, "a recusa aparece na própria janela");
  assert.doesNotMatch(plain(container), /corpo cru/);

  state.review = review({ reimbursementAmount: 0, advanceAmount: 170, actions: ["approve_finance"] });
  await press(rows(container)[0]);
  await press(rows(container)[0]);
  await press(button(container, "Aprovar no Financeiro"));
  assert.equal(byLabel(container, "Vencimento", "input"), undefined);
  assert.equal(button(container, "Confirmar aprovação")!.hasAttribute("disabled"), false);
  await unmount();
});

test("gasto retirado pelo autor aparece com motivo e data, fora do total e da lista do relatório", async () => {
  const state = { review: review({
    status: "submitted", totalAmount: 120,
    items: [item(1, "maintenance", 120, { maintenanceDescription: "Conserto de pneu" })],
    withdrawnItems: [item(2, "fuel", 70, { withdrawal: { reason: "Valor digitado errado", withdrawnAt: "2026-12-11T12:00:00.000Z" } })],
    withdrawnAmount: 70.25,
  }) as object };
  const { container, unmount } = await mount(Page, { url: "/finance?aba=gastos-de-campo", permissions: ["expense_report:read"], respond: server(state) });
  await press(rows(container)[0]);
  assert.match(plain(container), /Total do relatórioR\$ 120,00/);
  assert.match(plain(container), /Retirado pelo autor1 gasto, R\$ 70,25 fora do total/, "o valor é o do servidor, sem soma na tela");
  const [kept, withdrawn] = ["Gastos do relatório", "Gastos retirados pelo autor"].map((name) => elements(container, (el) => el.getAttribute("aria-label") === name)[0]);
  assert.doesNotMatch(plain(kept!), /70,00/);
  assert.match(plain(withdrawn!), /Abastecimento · 10\/12\/2026Retirado em 11\/12\/2026: Valor digitado erradoR\$ 70,00/);

  state.review = review();
  await press(rows(container)[0]);
  await press(rows(container)[0]);
  assert.doesNotMatch(plain(container), /[Rr]etirado/, "sem retirada, nada a mais na tela");
  await unmount();
});
