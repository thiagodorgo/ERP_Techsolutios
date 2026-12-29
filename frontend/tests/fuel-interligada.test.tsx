import assert from "node:assert/strict";
import test from "node:test";

import { calls, dialog, json, mount, plain, press, button, rows, uuid, type Call } from "./helpers/finance-live";
import { byId, byLabel, change, submit } from "./helpers/fill";

// B-FROTA-INTERLIGADA f2 — CA-13 (salvar atualiza cartão, gráfico e tabela sem recarregar) e CA-14 (a caixa antiga sai;
// vencimento só quando a forma de pagamento pede).
const { AbastecimentoPage } = await import("../src/modules/fleet/fuel/pages/AbastecimentoPage");

const VEHICLES = [
  { id: uuid(11), plate: "ABC1D23", model: "Guincho Um", active: true },
  { id: uuid(12), plate: "XYZ9K88", model: "Guincho Dois", active: true },
];
const SUPPLIER = { id: uuid(21), name: "Posto Modelo", active: true };
const log = (over: Record<string, unknown>) => ({
  id: uuid(31), vehicleId: VEHICLES[0].id, fueledAt: "2026-12-01T12:00:00.000Z", fuelType: "diesel", liters: 20,
  totalValue: 100, odometer: 1000, stationType: "external", supplierId: SUPPLIER.id, supplierName: SUPPLIER.name,
  paymentMode: "on_account", paymentDueDate: "2026-12-20", isActive: true, createdAt: "2026-12-01T12:00:00.000Z", ...over,
});

const PERMISSIONS = ["fuel_logs:read", "fuel_logs:create", "fuel_logs:update", "financial_titles:read"];
let logs = [log({})];
const respond = (call: Call) => {
  if (call.path === "/vehicles") return json(200, { items: VEHICLES });
  if (call.path === "/suppliers") return json(200, { items: [SUPPLIER] });
  if (call.path === "/fuel-logs" && call.method === "GET") return json(200, { items: logs, pagination: { limit: 100, offset: 0, total: logs.length } });
  if (call.path === "/fuel-logs" && call.method === "POST") {
    const saved = log({ ...call.body, id: uuid(32) });
    logs = [saved, ...logs];
    return json(201, { data: saved });
  }
  if (call.path === `/fuel-logs/${uuid(31)}` && call.method === "PATCH") return json(200, { data: log({ ...call.body }) });
  if (call.path === `/fuel-logs/${uuid(32)}/payable`) return json(200, { data: { id: uuid(41), amount: 300, dueDate: "2027-01-05T00:00:00.000Z" } });
  return undefined;
};

test("[CA-13/CA-14] salvar atualiza cartão, gráfico e tabela; o formulário não lança conta por fora", async () => {
  const screen = await mount(AbastecimentoPage, { url: "/fleet/fuel", permissions: PERMISSIONS, respond });
  const { container } = screen;
  const card = () => plain(button(container, /Total em R\$/)!);

  assert.match(card(), /R\$ 100,00/);
  assert.equal(rows(container).length, 1);
  assert.doesNotMatch(plain(container), /XYZ9K88 ·|Gerar lançamento/);
  assert.equal(button(container, /Conferir gastos antigos/) ?? null, null);

  await press(button(container, "Novo lançamento"));
  const form = dialog(container)!;
  assert.doesNotMatch(plain(form), /Gerar lançamento em contas a pagar/);
  const mode = () => byId(form, "fuel-field-payment-mode");
  assert.ok(byId(form, "fuel-field-payment-due"), "a prazo pede vencimento");
  await change(mode(), { value: "paid_now" });
  assert.equal(byId(form, "fuel-field-payment-due"), undefined, "pago na hora não pede vencimento");
  await change(mode(), { value: "fleet_card" });
  await change(byId(form, "fuel-field-payment-due"), { value: "2027-01-05" });

  await change(byId(form, "fuel-field-vehicle"), { value: VEHICLES[1].id });
  await change(byId(form, "fuel-field-supplier"), { value: SUPPLIER.id });
  await change(byId(form, "fuel-field-liters"), { value: "50,00" });
  await change(byId(form, "fuel-field-total-value"), { value: "300,00" });
  await change(byId(form, "fuel-field-odometer"), { value: "2000" });
  await submit(form);

  const writes = calls.filter((call) => call.method !== "GET");
  assert.deepEqual(writes.map((call) => `${call.method} ${call.path}`), ["POST /fuel-logs"], "uma chamada só: a conta nasce no servidor");
  assert.equal(writes[0].body.paymentMode, "fleet_card");
  assert.equal(writes[0].body.paymentDueDate, "2027-01-05");

  assert.match(card(), /R\$ 400,00/);
  assert.equal(rows(container).length, 2);
  assert.ok(button(container, /XYZ9K88/), "a barra da viatura nova está no gráfico");
  assert.match(plain(container), /Abastecimento salvo\. Conta de R\$ 300,00 vence em 05\/01\./);
  await screen.unmount();
});

test("[CA-14] editar sem mexer no pagamento não reenvia forma nem vencimento; posto interno não pergunta", async () => {
  logs = [log({})];
  const screen = await mount(AbastecimentoPage, { url: "/fleet/fuel", permissions: PERMISSIONS, respond });
  const { container } = screen;
  await press(rows(container)[0]);
  await press(button(container, /Editar/) ?? button(container, "Editar"));
  const form = dialog(container)!;
  assert.equal((byId(form, "fuel-field-payment-due") as unknown as { value: string }).value, "2026-12-20");
  await change(byLabel(form, "Observações", "input") ?? byId(form, "fuel-field-liters"), { value: "21,00" });
  await submit(form);
  const patch = calls.find((call) => call.method === "PATCH")!;
  assert.equal("paymentMode" in patch.body, false);
  assert.equal("paymentDueDate" in patch.body, false);

  await press(button(container, "Novo lançamento"));
  await change(byId(dialog(container)!, "fuel-field-station-type"), { value: "internal" });
  assert.equal(byId(dialog(container)!, "fuel-field-payment-mode"), undefined);
  await screen.unmount();
});
