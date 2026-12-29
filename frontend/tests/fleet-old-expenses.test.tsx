import assert from "node:assert/strict";
import test from "node:test";

import { button, calls, dialog, json, mount, plain, press, refuse, rows, uuid, type Call } from "./helpers/finance-live";
import { byLabel, change } from "./helpers/fill";

// B-FROTA-INTERLIGADA f7 — conferência dos gastos antigos: nada vem marcado, a pessoa confirma e o retrato conferido
// volta inteiro no POST.
const React = await import("react");
const { ReviewOldExpenses } = await import("../src/modules/fleet/shared/ReviewOldExpenses");
const { fuelReviewOperations } = await import("../src/modules/fleet/shared/old-expenses-review.service");

const ready = (n: number, cents: number) => ({
  id: uuid(n), sourceType: "fuel_log", amountCents: cents, incurredAt: "2026-11-03T12:00:00.000Z",
  dueDate: "2026-11-30T00:00:00.000Z", partyName: "Posto Modelo", description: `Abastecimento ${n}`,
});
const summary = (n: number) => ({ id: uuid(n), sourceType: "fuel_log", amountCents: 5000, incurredAt: "2026-10-02T12:00:00.000Z" });

let launched = 0;
const Fuel = () => React.createElement(ReviewOldExpenses, { source: "fuel-logs", operations: fuelReviewOperations, context: {}, onLaunched: () => { launched += 1; } });
const PAGE = { items: [ready(1, 12345), ready(2, 200)], needsDueDate: [summary(3)], needsSettlementReview: [summary(4)], inactiveWithPayable: [], nextOffset: null };

test("lista, nada marcado, confirmação explícita e o retrato volta no POST", async () => {
  let done = false;
  const screen = await mount(Fuel, {
    url: "/fleet/fuel",
    respond: (call: Call) => {
      if (call.path !== "/fuel-logs/payable-review") return undefined;
      if (call.method === "POST") { done = true; return json(200, { data: [{ id: uuid(1), titleId: uuid(51) }] }); }
      return json(200, done ? { ...PAGE, items: [ready(2, 200)] } : PAGE);
    },
  });
  const { container } = screen;
  await press(button(container, "Conferir gastos antigos"));
  const window_ = () => dialog(container)!;
  assert.equal(rows(window_()).length, 2);
  assert.equal(button(window_(), "Lançar 0 contas")!.hasAttribute("disabled"), true);

  const box = () => window_().querySelectorAll("input")[0];
  await change(box(), { checked: true });
  await press(button(window_(), "Lançar 1 conta"));
  assert.equal(calls.filter((call) => call.method === "POST").length, 0, "nada sai sem confirmar");
  await press(button(window_(), "Confirmar lançamento"));

  const post = calls.find((call) => call.method === "POST")!;
  assert.deepEqual(post.body, { items: [ready(1, 12345)] });
  assert.equal(launched, 1);
  assert.match(plain(window_()), /1 conta lançada no Financeiro/);
  assert.equal(rows(window_()).length, 1);
  await screen.unmount();
});

test("sem vencimento lança pela rota da conta; gasto mudado recarrega e avisa; acesso restrito é dito", async () => {
  const screen = await mount(Fuel, {
    url: "/fleet/fuel",
    respond: (call: Call) => {
      if (call.path === `/fuel-logs/${uuid(3)}/payable` && call.method === "POST") return json(201, { data: { id: uuid(52), amount: 50, dueDate: "2027-01-10" } });
      if (call.path !== "/fuel-logs/payable-review") return undefined;
      if (call.method === "POST") return refuse(409, "fuel_log_review_changed");
      return json(200, PAGE);
    },
  });
  const { container } = screen;
  await press(button(container, "Conferir gastos antigos"));
  const window_ = () => dialog(container)!;

  await change(window_().querySelectorAll("input")[0], { checked: true });
  await press(button(window_(), "Lançar 1 conta"));
  await press(button(window_(), "Confirmar lançamento"));
  assert.match(plain(window_()), /Um gasto mudou desde a conferência/);
  assert.ok(button(window_(), "Lançar 0 contas"), "a seleção é refeita pela pessoa");

  await press(button(window_(), /Sem vencimento/));
  await press(rows(window_())[0]);
  assert.match(plain(window_()), /Data do gasto02\/10\/2026/, "o detalhe mostra o valor das propriedades");
  assert.match(plain(window_()), /ValorR\$ 50,00/);
  assert.equal(button(window_(), "Lançar conta")!.hasAttribute("disabled"), true);
  await change(byLabel(window_(), "Vencimento", "input"), { value: "2027-01-10" });
  await press(button(window_(), "Lançar conta"));
  const post = calls.find((call) => call.method === "POST" && call.path === `/fuel-logs/${uuid(3)}/payable`)!;
  assert.equal(post.body.amount, 50);
  assert.equal(post.body.due_date, "2027-01-10");

  await press(button(window_(), /Pagos na hora/));
  assert.equal(window_().querySelectorAll("input").length, 0, "só para conferir: nada a marcar");
  await screen.unmount();

  const restricted = await mount(Fuel, { url: "/fleet/fuel", respond: (call: Call) => (call.path === "/fuel-logs/payable-review" ? refuse(403, "area_needs_whole_company") : undefined) });
  await press(button(restricted.container, "Conferir gastos antigos"));
  assert.match(plain(dialog(restricted.container)!), /acesso à organização inteira/);
  await restricted.unmount();
});
