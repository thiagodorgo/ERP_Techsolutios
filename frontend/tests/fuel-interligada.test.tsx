import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";

import { calls, details, dialog, dom, json, mount, plain, press, button, rows, uuid, type Call } from "./helpers/finance-live";
import { pagedList } from "./helpers/paged-list";
import { byId, byLabel, change, submit } from "./helpers/fill";

// B-FROTA-INTERLIGADA f2 — CA-13 (salvar atualiza cartão, gráfico e tabela sem recarregar) e CA-14 (a caixa antiga sai;
// vencimento só quando a forma de pagamento pede).
const { AbastecimentoPage } = await import("../src/modules/fleet/fuel/pages/AbastecimentoPage");

const VEHICLES = [
  { id: uuid(11), plate: "ABC1D23", model: "Guincho Um", active: true },
  { id: uuid(12), plate: "XYZ9K88", model: "Guincho Dois", active: true },
];
const SUPPLIER = { id: uuid(21), name: "Posto Modelo", active: true };
const CARD = uuid(61);
const log = (over: Record<string, unknown>) => ({
  id: uuid(31), vehicleId: VEHICLES[0].id, fueledAt: "2026-12-01T12:00:00.000Z", fuelType: "diesel", liters: 20,
  totalValue: 100, odometer: 1000, stationType: "external", supplierId: SUPPLIER.id, supplierName: SUPPLIER.name,
  paymentMode: "on_account", paymentDueDate: "2026-12-20", isActive: true, createdAt: "2026-12-01T12:00:00.000Z", ...over,
});

const PERMISSIONS = ["fuel_logs:read", "fuel_logs:create", "fuel_logs:update", "financial_titles:read"];
let logs = [log({})];
const vehicleName = (id: string) => {
  const vehicle = VEHICLES.find((entry) => entry.id === id);
  return vehicle ? `${vehicle.plate} ${vehicle.model}` : "";
};
const respond = (call: Call) => {
  if (call.path === "/vehicles/options") return json(200, { items: VEHICLES });
  if (call.path === "/suppliers") return json(200, { items: [SUPPLIER] });
  if (call.path === "/fuel-logs" && call.method === "GET") {
    // Espelho do servidor: a busca filtra pelos MESMOS campos da lista (placa/modelo/fornecedor/observações/tipo).
    const term = (call.query.get("search") ?? "").trim().toLowerCase();
    const searched = term
      ? logs.filter((item) =>
          [vehicleName(item.vehicleId), item.station, item.supplierName, item.notes, item.fuelType]
            .filter(Boolean)
            .some((value) => String(value).toLowerCase().includes(term)),
        )
      : logs;
    return json(200, { items: searched, pagination: { limit: 100, offset: 0, total: searched.length } });
  }
  if (call.path === "/fuel-logs" && call.method === "POST") {
    const saved = log({ ...call.body, id: uuid(32) });
    logs = [saved, ...logs];
    return json(201, { data: saved });
  }
  if (call.path === `/fuel-logs/${uuid(31)}` && call.method === "GET") return json(200, { data: logs[0] });
  if (call.path === `/fuel-logs/${uuid(31)}` && call.method === "PATCH") {
    logs = logs.map((item) => item.id === uuid(31) ? { ...item, ...call.body } : item);
    return json(200, { data: logs.find((item) => item.id === uuid(31)) });
  }
  if (call.path === "/fleet-cards/options") {
    const dueDate = (call.query.get("fueled_at") ?? "") < "2026-12-16" ? "2027-01-05" : "2027-02-05";
    return json(200, { items: [{ id: CARD, label: "Cartão azul", operatorName: "Operadora Modelo", lastDigits: "1234", isActive: true, dueDate }] });
  }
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
  assert.equal(byId(form, "fuel-field-payment-due"), undefined, "no cartão, o vencimento é o da fatura");
  await change(byId(form, "fuel-field-fueled-at"), { value: "2026-12-10T10:00" });
  const invoiceDue = () => (byId(form, "fuel-field-invoice-due") as unknown as { value: string } | undefined)?.value;

  await change(byId(form, "fuel-field-vehicle"), { value: VEHICLES[1].id });
  await change(byId(form, "fuel-field-supplier"), { value: SUPPLIER.id });
  await change(byId(form, "fuel-field-liters"), { value: "50,00" });
  await change(byId(form, "fuel-field-total-value"), { value: "300,00" });
  await change(byId(form, "fuel-field-odometer"), { value: "2000" });
  await submit(form);
  assert.match(plain(form), /Escolha o cartão da frota\./, "sem cartão não envia");
  assert.equal(calls.some((call) => call.method !== "GET"), false);
  await change(byId(form, "fuel-field-fleet-card"), { value: CARD });
  assert.equal(invoiceDue(), "05/01/2027");
  await change(byId(form, "fuel-field-fueled-at"), { value: "2026-12-20T10:00" });
  assert.equal(invoiceDue(), "05/02/2027", "mudar o dia muda a fatura");
  await change(byId(form, "fuel-field-fueled-at"), { value: "2026-12-10T10:00" });
  await submit(form);

  const writes = calls.filter((call) => call.method !== "GET");
  assert.deepEqual(writes.map((call) => `${call.method} ${call.path}`), ["POST /fuel-logs"], "uma chamada só: a conta nasce no servidor");
  assert.equal(writes[0].body.paymentMode, "fleet_card");
  assert.equal(writes[0].body.fleetCardId, CARD);
  assert.equal("paymentDueDate" in writes[0].body, false, "o vencimento é do servidor");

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
  assert.equal(byId(dialog(container)!, "fuel-field-stock-item"), undefined);
  assert.equal(calls.some((call) => call.path === "/inventory-items"), false);
  await screen.unmount();
});

test("[F3-11] compra no cartão: edição mostra o vencimento gravado; compra antiga sem cartão segue editável", async () => {
  logs = [log({ paymentMode: "fleet_card", fleetCardId: CARD, paymentDueDate: "2027-03-09" })];
  let screen = await mount(AbastecimentoPage, { url: "/fleet/fuel", permissions: PERMISSIONS, respond });
  await press(rows(screen.container)[0]);
  await press(button(screen.container, "Editar"));
  let form = dialog(screen.container)!;
  assert.equal((byId(form, "fuel-field-invoice-due") as unknown as { value: string }).value, "09/03/2027", "regra nova do cartão não muda conta antiga");
  await change(byId(form, "fuel-field-liters"), { value: "21,00" });
  await submit(form);
  let patch = calls.find((call) => call.method === "PATCH")!;
  assert.deepEqual(Object.keys(patch.body), ["liters"]);
  await screen.unmount();

  logs = [log({ paymentMode: "fleet_card" })];
  screen = await mount(AbastecimentoPage, { url: "/fleet/fuel", permissions: PERMISSIONS, respond });
  await press(rows(screen.container)[0]);
  await press(button(screen.container, "Editar"));
  form = dialog(screen.container)!;
  await change(byId(form, "fuel-field-payment-due"), { value: "2026-12-28" });
  await submit(form);
  patch = calls.find((call) => call.method === "PATCH")!;
  assert.deepEqual(patch.body, { paymentDueDate: "2026-12-28" });
  await screen.unmount();
});

test("[P-FROTA-ABASTECIMENTO-SEM-CAMPO-DO-TANQUE] posto interno envia o combustível de estoque escolhido", async () => {
  logs = [log({})];
  const tank = { id: uuid(51), name: "Diesel do tanque", sku: "DIESEL", unit: "L", isFuel: true, isActive: true };
  const part = { id: uuid(52), name: "Filtro de óleo", sku: "FILTRO", unit: "un", isFuel: false, isActive: true };
  const screen = await mount(AbastecimentoPage, {
    url: "/fleet/fuel",
    permissions: [...PERMISSIONS, "inventory_items:read"],
    respond: (call) => {
      if (call.path !== "/inventory-items") return respond(call);
      const offset = Number(call.query.get("offset") ?? 0);
      return json(200, { items: offset === 0 ? [part] : [tank], pagination: { limit: 1, offset, total: 2 } });
    },
  });
  try {
    await press(button(screen.container, "Novo lançamento"));
    const form = dialog(screen.container)!;
    assert.equal(calls.some((call) => call.path === "/inventory-items"), false);
    await change(byId(form, "fuel-field-station-type"), { value: "internal" });
    const select = byId(form, "fuel-field-stock-item");
    assert.ok(select, "posto interno oferece um seletor de combustível");
    assert.match(plain(select), /Diesel do tanque/);
    assert.doesNotMatch(plain(select), /Filtro de óleo/);
    await change(select, { value: tank.id });
    await change(byId(form, "fuel-field-vehicle"), { value: VEHICLES[1].id });
    await change(byId(form, "fuel-field-liters"), { value: "50,00" });
    await change(byId(form, "fuel-field-total-value"), { value: "300,00" });
    await change(byId(form, "fuel-field-odometer"), { value: "2000" });
    await submit(form);
    const saved = calls.find((call) => call.method === "POST" && call.path === "/fuel-logs");
    assert.equal(saved?.body.stockItemId, tank.id);
    assert.equal(saved?.body.stationType, "internal");
    assert.equal("supplierId" in saved!.body, false);
  } finally {
    await screen.unmount();
  }
});

test("[P-FROTA-ABASTECIMENTO-PAGO-NA-HORA] financeiro escolhe conta e meio no mesmo envio", async () => {
  logs = [log({})];
  const account = { id: uuid(61), name: "Conta da oficina", kind: "bank", currency: "BRL", openingBalance: 0, active: true };
  const screen = await mount(AbastecimentoPage, {
    url: "/fleet/fuel",
    permissions: [...PERMISSIONS, "financial_accounts:read", "financial_entries:create"],
    modules: ["dashboard", "finance", "fleet"],
    respond: (call) => call.path === "/financial-accounts" ? json(200, { items: [account] }) : respond(call),
  });
  try {
    await press(button(screen.container, "Novo lançamento"));
    const form = dialog(screen.container)!;
    assert.equal(calls.some((call) => call.path === "/financial-accounts"), false);
    await change(byId(form, "fuel-field-payment-mode"), { value: "paid_now" });
    await change(byId(form, "fuel-field-payment-account"), { value: account.id });
    await change(byId(form, "fuel-field-payment-method"), { value: "pix" });
    await change(byId(form, "fuel-field-vehicle"), { value: VEHICLES[1].id });
    await change(byId(form, "fuel-field-supplier"), { value: SUPPLIER.id });
    await change(byId(form, "fuel-field-liters"), { value: "50,00" });
    await change(byId(form, "fuel-field-total-value"), { value: "300,00" });
    await change(byId(form, "fuel-field-odometer"), { value: "2000" });
    await submit(form);
    const writes = calls.filter((call) => call.method !== "GET");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].path, "/fuel-logs");
    assert.equal(writes[0].body.paymentMode, "paid_now");
    assert.equal(writes[0].body.financialAccountId, account.id);
    assert.equal(writes[0].body.paymentMethod, "pix");
  } finally {
    await screen.unmount();
  }
});

test("[P-FROTA-ABASTECIMENTO-EDICAO] edição de observação não reapresenta litros nem posto do tanque", async () => {
  logs = [log({ stationType: "internal", supplierId: null, paymentMode: "internal", notes: "Observação antiga" })];
  const screen = await mount(AbastecimentoPage, { url: "/fleet/fuel", permissions: PERMISSIONS, respond });
  try {
    await press(rows(screen.container)[0]);
    await press(button(screen.container, /Editar/) ?? button(screen.container, "Editar"));
    await change(byId(dialog(screen.container)!, "fuel-field-notes"), { value: "Conferido na base" });
    await submit(dialog(screen.container)!);
    const detail = calls.filter((call) => call.method === "GET" && call.path === `/fuel-logs/${uuid(31)}`);
    assert.equal(detail.length, 2, "consulta o detalhe antes e depois da edição");
    assert.deepEqual(calls.find((call) => call.method === "PATCH")?.body, { notes: "Conferido na base" });
  } finally {
    await screen.unmount();
  }
});

test("[CA-13] a busca da barra lateral encontra os abastecimentos da tela", async () => {
  logs = [log({})];
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const screen = await mount(AbastecimentoPage, {
    url: "/fleet/fuel", permissions: [...PERMISSIONS, "screen:fleet.fuel"], respond,
  });
  try {
    const matches = await findPaletteItems("ABC1D23");
    assert.deepEqual(matches.map((match) => match.id), [logs[0]!.id]);
    assert.match(matches[0]!.label, /ABC1D23/);
    assert.deepEqual(await findPaletteItems("XYZ9K88"), []);
  } finally {
    await screen.unmount();
  }
});

test("[G2.1] a busca conserva o resultado remoto de uma viatura fora da página do cadastro", async () => {
  const target = log({ id: uuid(201), vehicleId: uuid(202) });
  const registryPage = Array.from({ length: 100 }, (_, index) => ({
    id: uuid(300 + index), plate: `AAA0A${String(index).padStart(2, "0")}`, model: "Guincho", active: true,
  }));
  const screen = await mount(AbastecimentoPage, {
    url: "/fleet/fuel",
    permissions: [...PERMISSIONS, "screen:fleet.fuel"],
    respond: (call) => {
      if (call.path === "/vehicles/options") {
        return json(200, { items: registryPage, pagination: { limit: 100, offset: 0, total: 101 } });
      }
      if (call.path === "/fuel-logs" && call.method === "GET") {
        const items = call.query.get("search") === "ZZZ9Z99" ? [target] : [log({})];
        return json(200, { items, pagination: { limit: 100, offset: 0, total: 1 } });
      }
      return respond(call);
    },
  });
  try {
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    const matches = await findPaletteItems("ZZZ9Z99");
    assert.ok(calls.some((call) => call.path === "/fuel-logs" && call.query.get("search") === "ZZZ9Z99"));
    assert.deepEqual(matches.map((match) => match.id), [target.id]);
  } finally {
    await screen.unmount();
  }
});

test("[G2.3] a busca abre o detalhe lido do servidor para um abastecimento fora da lista da tela", async () => {
  const target = log({ id: uuid(201), vehicleId: VEHICLES[1].id, notes: "Resumo da busca" });
  const pages = Array.from({ length: 101 }, (_, index) => log({ id: uuid(300 + index) }));
  const screen = await mount(AbastecimentoPage, {
    url: `/fleet/fuel?q=ABC1D23&vehicle=${VEHICLES[0].id}&page=2`,
    permissions: [...PERMISSIONS, "screen:fleet.fuel"],
    respond: (call) => {
      if (call.path === "/fuel-logs" && call.method === "GET") {
        const search = call.query.get("search");
        const items = search === "XYZ9K88" ? [target] : pages;
        return json(200, pagedList(call.query, items));
      }
      if (call.path === `/fuel-logs/${target.id}` && call.method === "GET") {
        return json(200, { data: { ...target, notes: "Observação lida no detalhe do servidor" } });
      }
      return respond(call);
    },
  });
  try {
    assert.ok(rows(screen.container).length > 0);
    assert.ok(rows(screen.container).every((row) => row.getAttribute("data-row-key") !== target.id));
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    const matches = await findPaletteItems("XYZ9K88");
    assert.deepEqual(matches.map((match) => match.id), [target.id]);
    await act(async () => { matches[0]!.open(); });
    const opened = details(screen.container);
    assert.equal(opened.length, 1);
    assert.match(plain(opened[0]!), /Observação lida no detalhe do servidor/);
    assert.equal(calls.filter((call) => call.method === "GET" && call.path === `/fuel-logs/${target.id}`).length, 1);
  } finally {
    await screen.unmount();
  }
});

test("[CA-F6-CUSTO] abre a leitura consolidada com as chaves da rota e usa os centavos do servidor", async () => {
  const record = (call: Call) => call.path === "/fuel-logs/fleet-consumption"
    ? json(200, { data: { costCents: 82500, recoveredCents: 12500, netCents: 70000, unpricedFuelCount: 2, groups: [] } })
    : respond(call);
  const denied = await mount(AbastecimentoPage, { url: "/fleet/fuel", permissions: PERMISSIONS, respond: record });
  try {
    assert.equal(Boolean(button(denied.container, /Custos da frota/)), false);
  } finally {
    await denied.unmount();
  }

  const allowed = await mount(AbastecimentoPage, {
    url: "/fleet/fuel?from=2026-12-01&to=2026-12-31",
    permissions: [...PERMISSIONS, "screen:fleet.fuel"], respond: record,
  });
  try {
    const open = button(allowed.container, /Custos da frota/);
    assert.ok(open, "a sessão autorizada deve poder consultar o custo consolidado");
    await press(open);
    assert.deepEqual(calls.filter(({ path }) => path === "/fuel-logs/fleet-consumption").map(({ query }) => query.toString()),
      ["from=2026-12-01&through=2026-12-31"]);
    assert.match(plain(allowed.container), /825,00/);
    assert.match(plain(allowed.container), /125,00/);
    assert.match(plain(allowed.container), /700,00/);
    assert.match(plain(allowed.container), /2 abastecimentos sem preço/);
  } finally {
    await allowed.unmount();
  }
});

test("[CA-F6-CUSTO] relatório financeiro consulta o mesmo resumo quando também tem acesso à Frota", async () => {
  (dom.win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
  const { FinancialReportPage } = await import("../src/modules/financial-reports/FinancialReportPage");
  const screen = await mount(FinancialReportPage, {
    url: "/relatorios/financeiro?de=2026-12-01&ate=2026-12-31",
    permissions: ["reports:read", "reports:money:read", "fuel_logs:read", "screen:fleet.fuel"],
    respond: (call) => call.path === "/fuel-logs/fleet-consumption"
      ? json(200, { data: { costCents: 82500, recoveredCents: 12500, netCents: 70000, unpricedFuelCount: 2, groups: [] } })
      : undefined,
  });
  try {
    await press(button(screen.container, /Custos da frota/));
    assert.deepEqual(calls.filter(({ path }) => path === "/fuel-logs/fleet-consumption").map(({ query }) => query.toString()),
      ["from=2026-12-01&through=2026-12-31"]);
    assert.match(plain(screen.container), /700,00/);
  } finally {
    await screen.unmount();
  }
});
