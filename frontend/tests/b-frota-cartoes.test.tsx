import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { calls, dialog, FINANCE, json, mount, plain, press, button, refuse, rows, title, uuid, writes, type Call } from "./helpers/finance-live";
import { byLabel, change, submit } from "./helpers/fill";

// B-FROTA-INTERLIGADA F3 — critério 11: faturas do cartão da frota, pagamento pela baixa agrupada e cadastro sem número.
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");

const URL_CARTOES = "/finance?aba=cartoes-da-frota";
const YARD = uuid(71);
const CARD = { id: uuid(61), label: "Cartão azul", operatorName: "Operadora Modelo", lastDigits: "1234", closingDay: 15, dueDay: 5, isActive: true };
const invoice = (over: Record<string, unknown> = {}) => ({
  fleetCardId: CARD.id, cardLabel: CARD.label, operatorName: CARD.operatorName, lastDigits: CARD.lastDigits, dueDate: "2027-01-05",
  yardId: YARD, yardName: "Pátio Norte", purchases: 2, totalCents: 45000, openCents: 45000, status: "open", ...over,
});
const PURCHASES = [
  title({ id: uuid(81), direction: "payable", partyType: "supplier", partyName: "Posto Modelo", document: "ABAST 1", amount: 150, yardId: YARD }),
  title({ id: uuid(82), direction: "payable", partyType: "supplier", partyName: "Posto Modelo", document: "ABAST 2", amount: 300, yardId: YARD }),
];
const server = (over: { readonly canManage?: boolean; readonly save?: (call: Call) => Response } = {}) => (call: Call) => {
  if (call.path === "/fleet-cards" && call.method === "GET") return json(200, { items: [CARD], canManage: over.canManage ?? true });
  if (call.path === "/fleet-cards/invoices") {
    const all = [invoice(), invoice({ yardId: null, yardName: null, dueDate: "2026-12-05", purchases: 1, totalCents: 9900, openCents: 9900, status: "overdue" })];
    const items = all.filter((item) => !call.query.get("status") || item.status === call.query.get("status"));
    return json(200, {
      items,
      summary: { open: { invoices: 1, cents: 45000 }, overdue: { invoices: 1, cents: 9900 }, paid: { invoices: 0, cents: 0 } },
      pagination: { limit: 20, offset: 0, total: items.length },
    });
  }
  if (call.path === "/fleet-cards/invoices/titles") return json(200, { items: PURCHASES, pagination: { limit: 100, offset: 0, total: 2 } });
  if (call.method !== "GET" && call.path.startsWith("/fleet-cards")) return over.save?.(call);
  return undefined;
};

test("[F3-11] faturas: os blocos vêm do servidor e filtram; a fatura abre com as contas e vai para a baixa já marcada", async () => {
  const screen = await mount(FinanceiroPage, { url: URL_CARTOES, respond: server() });
  const { container } = screen;
  assert.match(plain(button(container, /Em aberto/)!), /R\$ 450,00/);
  assert.equal(rows(container).length, 2);
  await press(button(container, /Vencidas/));
  assert.equal(calls.filter((call) => call.path === "/fleet-cards/invoices").at(-1)!.query.get("status"), "overdue");
  assert.equal(rows(container).length, 1);
  await press(rows(container)[0]);
  assert.equal(button(container, "Pagar fatura") ?? null, null, "conta sem pátio não entra na baixa agrupada");
  assert.match(plain(container), /não têm pátio e são pagas uma a uma/);
  await press(button(container, /Vencidas/));
  await press(rows(container)[0]);
  const query = calls.filter((call) => call.path === "/fleet-cards/invoices/titles").at(-1)!.query;
  assert.deepEqual([query.get("fleet_card_id"), query.get("due_date"), query.get("yard_id")], [CARD.id, "2027-01-05", YARD]);
  await press(button(container, "Pagar fatura"));
  const opened = plain(dialog(container)!);
  assert.match(opened, /Fatura Cartão azul · final 1234, vencimento 05\/01\/2027/);
  assert.match(opened, /2 parcelas marcadas/);
  assert.doesNotMatch(opened, /A receber/);
  assert.deepEqual(writes(), []);
  await screen.unmount();
});

test("[F3-11] cadastro: envia o corpo certo, e a recusa do servidor aparece com o texto do sistema", async () => {
  let refusal = true;
  const screen = await mount(FinanceiroPage, {
    url: URL_CARTOES,
    respond: server({ save: (call) => (refusal ? refuse(409, "duplicate_fleet_card") : json(201, { data: { ...CARD, id: uuid(62), label: call.body.label } })) }),
  });
  const { container } = screen;
  await press(button(container, "Novo cartão"));
  const form = dialog(container)!;
  await change(byLabel(form, "Apelido", "input"), { value: "Cartão verde" });
  await change(byLabel(form, "Operadora", "input"), { value: "Operadora Modelo" });
  await change(byLabel(form, "Fecha no", "select"), { value: "31" });
  await change(byLabel(form, "Vence no", "select"), { value: "10" });
  await submit(form);
  assert.match(plain(dialog(container)!), /Já existe um cartão com este apelido/);
  refusal = false;
  await submit(dialog(container)!);
  assert.equal(dialog(container) ?? null, null);
  assert.match(plain(container), /Cartão verde cadastrado/);
  assert.deepEqual(writes().at(-1)!.body, { label: "Cartão verde", operator_name: "Operadora Modelo", last_digits: null, closing_day: 31, due_day: 10 });
  await screen.unmount();
});

test("[F3-11] cadastro: a tela marca como obrigatório o mesmo que o servidor cobra, e sem eles nada é enviado", async () => {
  const LABELS: Readonly<Record<string, string>> = { card_label: "Apelido", operator_name: "Operadora", closing_day: "Fecha no", due_day: "Vence no" };
  const registry = JSON.parse(readFileSync(new URL("../../config/requisitos-de-criacao.json", import.meta.url), "utf8"));
  const demanded = (registry.cadastros.fleetCard.exige as string[]).map((field) => LABELS[field]);
  const screen = await mount(FinanceiroPage, { url: URL_CARTOES, respond: server() });
  await press(button(screen.container, "Novo cartão"));
  const form = dialog(screen.container)!;
  const fields = [...form.querySelectorAll("label")].map((label) => ({
    name: plain(label.querySelector("span")!), required: label.querySelector("input, select")!.hasAttribute("required"),
  }));
  assert.deepEqual(fields.filter(({ required }) => required).map(({ name }) => name).sort(), demanded.map((name) => `${name} *`).sort());
  assert.deepEqual(fields.filter(({ required }) => !required).map(({ name }) => name), ["Dígitos finais (opcional)"]);
  await submit(form);
  assert.equal(dialog(screen.container)!.querySelectorAll('[aria-invalid="true"]').length, demanded.length);
  assert.deepEqual(writes(), []);
  await screen.unmount();
});

test("[F3-11] desativar pede confirmação; quem não administra só consulta; sem Contas a pagar não abre", async () => {
  let screen = await mount(FinanceiroPage, { url: URL_CARTOES, respond: server({ save: () => json(200, { data: { ...CARD, isActive: false } }) }) });
  await press(button(screen.container, "Cartões"));
  await press(rows(screen.container)[0]);
  await press(button(screen.container, "Desativar"));
  assert.deepEqual(writes(), []);
  await press(button(screen.container, "Confirmar desativação"));
  assert.deepEqual(writes().map((call) => [call.method, call.path, call.body]), [["PATCH", `/fleet-cards/${CARD.id}`, { is_active: false }]]);
  await screen.unmount();

  screen = await mount(FinanceiroPage, { url: URL_CARTOES, respond: server({ canManage: false }) });
  assert.equal(button(screen.container, "Novo cartão") ?? null, null);
  await press(button(screen.container, "Cartões"));
  await press(rows(screen.container)[0]);
  assert.ok(button(screen.container, "Ver faturas"));
  assert.equal(button(screen.container, "Editar") ?? null, null);
  await screen.unmount();

  screen = await mount(FinanceiroPage, { url: URL_CARTOES, permissions: FINANCE.filter((key) => key !== "screen:finance.payables"), respond: server() });
  assert.match(plain(screen.container), /Acesso não permitido/);
  assert.equal(calls.some((call) => call.path.startsWith("/fleet-cards")), false);
  await screen.unmount();
});
