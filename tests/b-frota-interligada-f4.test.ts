import assert from "node:assert/strict";
import { deriveCompetencia } from "../src/config/business-time.js";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import test from "node:test";

import type { MaintenanceItemUnitOfWork } from "../src/modules/maintenance-orders/maintenance-order.service.js";
import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

grantFleetScreensForRouteTests();

async function fixture(t: { after(callback: () => Promise<void>): void }) {
  const { createApp } = await import("../src/app.js");
  const { coreSaasService } = await import("../src/modules/core-saas/core-saas-singleton.js");
  const { createCoreSaasService } = await import("../src/modules/core-saas/core-saas-runtime.js");
  const { getMemoryVehicleRepositoryForTests } = await import("../src/modules/vehicles/vehicle.service.js");
  const { getMemoryOperatorProfileRepositoryForTests } = await import("../src/modules/operator-profiles/operator-profile.service.js");
  const { getMemoryProfessionalStatementRepositoryForTests } = await import("../src/modules/professional-statements/professional-statement.service.js");
  const { getMemoryFinancialTitleRepositoryForTests, getMemoryFinancialPeriodCloseRepositoryForTests } =
    await import("../src/modules/financial-titles/financial-title.service.js");
  const tenant = coreSaasService.createTenant({ name: randomUUID(), modules: ["vehicles", "finance"] });
  const user = coreSaasService.createUser({
    tenantId: tenant.id, name: "Administração", email: `${randomUUID()}@example.invalid`, roles: ["tenant_admin"],
  });
  const vehicle = await getMemoryVehicleRepositoryForTests().create({
    tenantId: tenant.id, plate: "TST4F41", model: "Viatura de teste", status: "active", isActive: true,
  });
  const driver = coreSaasService.createUser({
    tenantId: tenant.id, name: "Condutor", email: `${randomUUID()}@example.invalid`, roles: ["field_technician"],
  });
  const profile = await getMemoryOperatorProfileRepositoryForTests().create({
    tenantId: tenant.id, userId: driver.id, fullName: "Condutor de teste", trackingConsent: false,
  });
  const server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

  return {
    tenant, vehicle, driver, profile,
    titles: getMemoryFinancialTitleRepositoryForTests(),
    periods: getMemoryFinancialPeriodCloseRepositoryForTests(),
    statements: getMemoryProfessionalStatementRepositoryForTests(),
    async request(path: string, method = "GET", body?: object) {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1${path}`, {
        method,
        headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "tenant_admin" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    },
  };
}

test("T-F7-SEGURO: a apólice legada aparece para conferência com vigência e sem vencimento inventado", async (t) => {
  const { tenant, vehicle, request, titles } = await fixture(t);
  const { getMemoryInsurancePolicyRepositoryForTests } = await import("../src/modules/insurance-policies/insurance-policy.service.js");
  const policies = getMemoryInsurancePolicyRepositoryForTests();
  const starts = new Date("2026-10-01T03:00:00Z");
  const ends = new Date("2027-10-01T03:00:00Z");
  const data = {
    tenantId: tenant.id, vehicleId: vehicle.id, seguradora: "Seguradora de teste",
    vigenciaInicio: starts, vigenciaFim: ends, valor: 832.15, cobertura: "Colisão",
  };
  const pending = await policies.create({ ...data, status: "vigente", numeroApolice: "AP-F7-1" });
  await policies.create({ ...data, status: "cancelada", numeroApolice: "AP-F7-2" });
  const review = await request("/insurance-policies/payable-review");
  assert.equal(review.status, 200, JSON.stringify(review.body));
  assert.deepEqual(review.body, {
    items: [], nextOffset: null,
    needsInstallmentSchedule: [{
      id: pending.id, sourceType: "insurance_policy", partyName: data.seguradora, amountCents: 83215,
      coverageStartsAt: starts.toISOString(), coverageEndsAt: ends.toISOString(),
    }],
  });
  assert.equal(await titles.findActiveBySource(tenant.id, "insurance_policy", pending.id, "payable"), undefined);
});

test("T-F4-OFICINA — conclusão soma estoque no custo, lança só serviço e compra, e desfaz erro", async (t) => {
  const { tenant, vehicle, titles, periods, request } = await fixture(t);
  const created = await request("/maintenance-orders", "POST", {
    vehicle_id: vehicle.id, type: "preventiva", budget_due_date: "2027-02-20", supplier: "Oficina de teste", description: "Revisão",
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  const path = `/maintenance-orders/${id}`;
  for (const [item_type, unit_value] of [["service", 101.25], ["product", 27.40], ["stock", 12.35]] as const) {
    const added = await request(`${path}/items`, "POST", { item_type, unit_value, quantity: 1, description: item_type });
    assert.equal(added.status, 201, JSON.stringify(added.body));
  }
  const started = await request(path, "PATCH", { status: "em_execucao" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const completion = { status: "concluida", cost: 900, completed_at: "2026-11-08T13:00:00Z" };
  const title = () => titles.findActiveBySource(tenant.id, "maintenance_order", id, "payable");

  periods.setPeriodStatus(tenant.id, "2026-11", "closed");
  const currentPeriod = deriveCompetencia(new Date());
  periods.setPeriodStatus(tenant.id, currentPeriod, "closed");
  const rejected = await request(path, "PATCH", completion);
  assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
  assert.equal((await request(path)).body.data.status, "em_execucao");
  assert.equal(await title(), undefined);

  periods.setPeriodStatus(tenant.id, currentPeriod, "reopened");
  periods.setPeriodStatus(tenant.id, "2026-11", "reopened");
  const completed = await request(path, "PATCH", completion);
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  assert.equal(completed.body.data.totals.total, 141);
  assert.equal((await title())?.amount, 128.65);
  assert.equal((await title())?.partyName, "Oficina de teste");
  const deactivated = await request(path, "PATCH", { is_active: false });
  assert.equal(deactivated.status, 200, JSON.stringify(deactivated.body));
  assert.equal(await title(), undefined);

  // T-F5-COMPETENCIA: a rota confirma o gasto tardio e conserva sua data original.
  const earlierPeriod = deriveCompetencia(new Date(Date.parse(`${currentPeriod}-01T12:00:00Z`) - 86_400_000));
  periods.setPeriodStatus(tenant.id, earlierPeriod, "closed");
  const { body: late } = await request("/maintenance-orders", "POST", {
    vehicle_id: vehicle.id, type: "corretiva", budget_due_date: "2027-02-20", supplier: "Oficina de teste", description: "Conserto em período já encerrado",
  });
  const latePath = `/maintenance-orders/${late.data.id}`;
  assert.equal((await request(latePath, "PATCH", { status: "em_execucao" })).status, 200);
  const incurredAt = `${earlierPeriod}-08T13:00:00.000Z`;
  const posted = await request(latePath, "PATCH", { status: "concluida", cost: 100, completed_at: incurredAt });
  assert.equal(posted.status, 200, JSON.stringify(posted.body));
  assert.equal(posted.body.data.completedAt, incurredAt);
  assert.deepEqual(posted.body.data.accountingPosting, { incurredPeriod: earlierPeriod, postedPeriod: currentPeriod });
  const lateTitle = await titles.findActiveBySource(tenant.id, "maintenance_order", late.data.id, "payable");
  assert.equal(lateTitle?.competencia, currentPeriod);
  assert.equal(lateTitle?.dueDate.toISOString(), incurredAt);

  const { body: manual } = await request("/maintenance-orders", "POST", {
    vehicle_id: vehicle.id, type: "corretiva", budget_due_date: "2027-02-20", supplier: "Oficina de teste", description: "Serviço avulso",
  });
  const manualPath = `/maintenance-orders/${manual.data.id}`;
  assert.equal((await request(manualPath, "PATCH", { status: "em_execucao" })).status, 200);
  assert.equal((await request(manualPath, "PATCH", { ...completion, cost: 37.19 })).status, 200);
  const manualTitle = await titles.findActiveBySource(tenant.id, "maintenance_order", manual.data.id, "payable");
  assert.equal(manualTitle?.amount, 37.19);
});

test("T-F5-MULTA-TARDIA: a obrigação mantém prazo e competência aberta ao corrigir o valor", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-29T14:00:00Z") });
  const { tenant, vehicle, profile, titles, periods, request } = await fixture(t);
  periods.setPeriodStatus(tenant.id, "2026-11", "closed");
  const created = await request("/fines", "POST", {
    vehicle_id: vehicle.id, responsible_operator_profile_id: profile.id, numero_auto: "F5-TARDIA",
    orgao: "Órgão de teste", data_infracao: "2026-11-09T13:00:00.000Z",
    prazo_pagamento: "2026-11-30T13:00:00.000Z", valor: 120.50,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.dataInfracao, "2026-11-09T13:00:00.000Z");
  assert.deepEqual(created.body.data.accountingPosting, { incurredPeriod: "2026-11", postedPeriod: "2026-12" });
  const id = created.body.data.id;
  const title = () => titles.findActiveBySource(tenant.id, "fine", id, "payable");
  const first = await title();
  assert.equal(first?.dueDate.toISOString(), "2026-11-30T13:00:00.000Z");
  const corrected = await request(`/fines/${id}`, "PATCH", { valor: 121.50 });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  const current = await title();
  assert.deepEqual([current?.id, current?.amount, current?.competencia], [first?.id, 121.50, "2026-12"]);
});

test("T-F4-MULTA — obrigação integral do órgão com e sem recuperação do condutor", async (t) => {
  const { tenant, vehicle, driver, profile, titles, statements, request } = await fixture(t);
  const input = {
    vehicle_id: vehicle.id, orgao: "Órgão de teste", valor: 132.51, pontos: 0,
    data_infracao: "2026-11-08T13:00:00Z", prazo_pagamento: "2026-12-08T13:00:00Z",
  };
  const withRecovery = { ...input, numero_auto: "TESTE-2", responsible_operator_profile_id: profile.id };
  const rejected = await request("/fines", "POST", {
    ...withRecovery, valor: 0.01, responsible_installment_total: 2,
  });
  assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
  assert.equal(rejected.body.error.reason, "installment_amount_too_small");
  assert.equal((await request("/fines")).body.pagination.total, 0);
  assert.equal((await titles.list({ tenantId: tenant.id, includeDeleted: true, limit: 10, offset: 0 })).total, 0);
  assert.deepEqual(await statements.findLedger({ tenantId: tenant.id, operatorProfileId: profile.id }), []);

  for (const body of [{ ...input, numero_auto: "TESTE-1", driver_id: driver.id }, withRecovery]) {
    const created = await request("/fines", "POST", body);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.data.id;
    const title = await titles.findActiveBySource(tenant.id, "fine", id, "payable");
    assert.ok(title);
    assert.equal(title.amount, 132.51);
    assert.equal(title.partyName, input.orgao);
    assert.equal(title.dueDate.toISOString().slice(0, 10), "2026-12-08");

    const recovery = await statements.findActiveBySource(tenant.id, "fine", id);
    assert.equal(recovery.length, body === withRecovery ? 1 : 0);
    if (body === withRecovery) assert.equal(recovery[0]?.amount, 132.51);

    await titles.applyPaymentGuarded({ tenantId: tenant.id, financialTitleId: title.id, amount: 1 });
    const blocked = await request(`/fines/${id}`, "PATCH", { valor: 100 });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.equal(blocked.body.error.reason, "fleet_cost_already_paid");
    assert.equal((await request(`/fines/${id}`)).body.data.valor, 132.51);
    assert.equal((await titles.findById(tenant.id, title.id))?.paidAmount, 1);
  }
});

// G1 · CA-F4-MULTA — a correção do valor não pode deixar o débito do responsável para trás:
// aberto → estorno e novo lançamento na mesma unidade; já descontado → 409; reenvio → estável.
test("T-F4-MULTA-G1 — correção do valor ajusta o débito do responsável na mesma unidade", async (t) => {
  const { tenant, vehicle, profile, titles, statements, request } = await fixture(t);
  const input = {
    vehicle_id: vehicle.id, orgao: "Órgão de teste", pontos: 0,
    data_infracao: "2026-11-08T13:00:00Z", prazo_pagamento: "2026-12-08T13:00:00Z",
    responsible_operator_profile_id: profile.id,
  };
  const cents = (entries: readonly { amount: number }[]) =>
    entries.reduce((sum, entry) => sum + Math.round(entry.amount * 100), 0);

  // (a) Débito ABERTO: o PATCH do valor ajusta multa, conta e débito, preservando o plano de parcelas.
  const created = await request("/fines", "POST", {
    ...input, numero_auto: "G1-ABERTO", valor: 132.51, responsible_installment_total: 2,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const openId = created.body.data.id;
  assert.equal(cents(await statements.findActiveBySource(tenant.id, "fine", openId)), 13251);

  const patched = await request(`/fines/${openId}`, "PATCH", { valor: 100 });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal(patched.body.data.valor, 100);
  assert.equal((await titles.findActiveBySource(tenant.id, "fine", openId, "payable"))?.amount, 100);
  const restated = await statements.findActiveBySource(tenant.id, "fine", openId);
  assert.equal(restated.length, 2);
  assert.equal(cents(restated), 10000);
  assert.equal(restated[0]?.installmentTotal, 2);

  // (b) REENVIO do mesmo pedido: nada de novo estorno nem novo lançamento.
  const replay = await request(`/fines/${openId}`, "PATCH", { valor: 100 });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  const afterReplay = await statements.findActiveBySource(tenant.id, "fine", openId);
  assert.equal(afterReplay.length, 2);
  assert.equal(cents(afterReplay), 10000);

  // (c) Débito JÁ DESCONTADO (parcela liquidada): recusa com motivo claro e reversão integral.
  const settled = await request("/fines", "POST", { ...input, numero_auto: "G1-DESCONTADO", valor: 132.51 });
  assert.equal(settled.status, 201, JSON.stringify(settled.body));
  const settledId = settled.body.data.id;
  const group = await statements.findActiveBySource(tenant.id, "fine", settledId);
  assert.equal(group.length, 1);
  const head = group[0];
  assert.ok(head);
  assert.equal(statements.settleInstallmentForTests(tenant.id, head.groupId, 1), true);

  const refused = await request(`/fines/${settledId}`, "PATCH", { valor: 100 });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error.reason, "statement_entry_locked");
  assert.equal((await request(`/fines/${settledId}`)).body.data.valor, 132.51);
  assert.equal((await titles.findActiveBySource(tenant.id, "fine", settledId, "payable"))?.amount, 132.51);
  const untouched = await statements.findActiveBySource(tenant.id, "fine", settledId);
  assert.equal(untouched.length, 1);
  assert.equal(untouched[0]?.amount, 132.51);
  assert.equal(untouched[0]?.status, "settled");
});

test("T-F4-OFICINA-G2 — ordem concluída preserva itens, custo, fornecedor e título", async (t) => {
  const { tenant, vehicle, titles, request } = await fixture(t);
  const created = await request("/maintenance-orders", "POST", {
    vehicle_id: vehicle.id, type: "preventiva", budget_due_date: "2027-02-20", supplier: "Oficina de teste", description: "Revisão",
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const path = `/maintenance-orders/${created.body.data.id}`;
  const serviceBody = {
    item_type: "service", unit_value: 101.25, quantity: 1, description: "service", client_action_id: randomUUID(),
  };
  const service = await request(`${path}/items`, "POST", serviceBody);
  assert.equal(service.status, 201, JSON.stringify(service.body));
  const itemPath = `${path}/items/${service.body.data.id}`;
  assert.equal((await request(`${path}/items`, "POST", {
    item_type: "stock", unit_value: 12.35, quantity: 1, description: "stock",
  })).status, 201);
  assert.equal((await request(path, "PATCH", { status: "em_execucao" })).status, 200);
  const completion = { status: "concluida", cost: 900, completed_at: "2026-11-08T13:00:00Z" };
  assert.equal((await request(path, "PATCH", completion)).status, 200);

  const writes = [
    ["incluir", `${path}/items`, "POST", { item_type: "service", unit_value: 50, quantity: 1, description: "extra" }],
    ["editar", itemPath, "PATCH", { unit_value: 200, quantity: 2 }],
    ["excluir", itemPath, "DELETE", undefined],
    ["trocar fornecedor", path, "PATCH", { supplier: "Outra oficina" }],
    ["trocar vínculo do fornecedor", path, "PATCH", { supplier_id: randomUUID() }],
    ["alterar custo", path, "PATCH", { cost: 850 }],
  ] as const;
  for (const [name, target, method, body] of writes) {
    await t.test(name, async () => {
      const response = await request(target, method, body);
      assert.equal(response.status, 409, JSON.stringify(response.body));
      assert.equal(response.body.error.reason, "completed_order_locked");
    });
  }

  const replay = await request(`${path}/items`, "POST", serviceBody);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.data.id, service.body.data.id);
  const detail = (await request(path)).body.data;
  assert.equal(detail.totals.itemCount, 2);
  assert.equal(detail.totals.total, 113.60);
  assert.equal(Number(detail.cost), 900);
  assert.equal(detail.supplier, "Oficina de teste");
  const title = await titles.findActiveBySource(tenant.id, "maintenance_order", created.body.data.id, "payable");
  assert.equal(title?.amount, 101.25);
  assert.equal(title?.partyName, "Oficina de teste");
});

// G2 · CA-F4-OFICINA — inclusão concorrente com a conclusão: a porta relê a situação no momento da escrita
// (no Prisma, SOB TRAVA da ordem na mesma transação); com a conclusão já commitada, o item em curso recusa.
test("T-F4-OFICINA-G2-CONCORRENTE — inclusão em curso vê a conclusão commitada e recusa 409", async () => {
  const {
    MaintenanceOrderService,
    getMemoryMaintenanceOrderRepositoryForTests,
    getMemoryMaintenanceOrderItemRepositoryForTests,
  } = await import("../src/modules/maintenance-orders/maintenance-order.service.js");
  const { MaintenanceOrderError } = await import("../src/modules/maintenance-orders/maintenance-order.types.js");
  const orders = getMemoryMaintenanceOrderRepositoryForTests();
  const items = getMemoryMaintenanceOrderItemRepositoryForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: [] as string[], permissions: [] as string[] };
  const order = await orders.create({
    tenantId, vehicleId: randomUUID(), type: "corretiva", status: "em_execucao", description: "Revisão",
  });

  let release!: () => void;
  let arrived!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const atGate = new Promise<void>((resolve) => { arrived = resolve; });
  const unit: MaintenanceItemUnitOfWork = {
    async run(context, orderId, work) {
      arrived();
      await gate; // a conclusão commita enquanto a porta espera a trava
      const locked = await orders.findById(context.tenantId, orderId);
      return work(items, async () => {}, async () => {}, async () => {}, locked?.status, async () => false);
    },
  };
  const service = new MaintenanceOrderService(orders, { itemUnit: unit }, items);
  const pending = service.addItemOrReplay(actor, order.id, {
    item_type: "service", description: "Item concorrente", unit_value: 50, quantity: 1,
  });

  const result = assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof MaintenanceOrderError);
    assert.equal(error.statusCode, 409);
    assert.equal(error.reason, "completed_order_locked");
    return true;
  });
  await atGate;
  try {
    const completed = await service.update(actor, order.id, {
      status: "concluida", completed_at: "2026-11-08T13:00:00Z", cost: 100,
    });
    assert.equal(completed.status, "concluida");
  } finally {
    release();
  }
  await result;
  assert.deepEqual(await items.listByOrder(tenantId, order.id), []);
});

test("J1-LEGADO multa antiga corrigida continua sem conta ate escolha expressa", async (t) => {
  const { tenant, vehicle, driver, titles, request } = await fixture(t);
  const { getMemoryFineRepositoryForTests } = await import("../src/modules/fines/fine.service.js");
  const old = await getMemoryFineRepositoryForTests().create({
    tenantId: tenant.id, vehicleId: vehicle.id, driverId: driver.id,
    numeroAuto: "J1-LEGADO", orgao: "Orgao de teste", valor: 100, pontos: 0, status: "recebida",
    dataInfracao: new Date("2026-11-08T13:00:00Z"), prazoPagamento: new Date("2026-12-08T13:00:00Z"),
  });
  assert.equal(await titles.findActiveBySource(tenant.id, "fine", old.id, "payable"), undefined);
  const response = await request("/fines/" + old.id, "PATCH", { valor: 110 });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.valor, 110);
  const payable = await titles.findActiveBySource(tenant.id, "fine", old.id, "payable");
  assert.equal(payable?.amount, undefined, "PATCH ordinario gerou conta a pagar de " + payable?.amount);
});

test("J1-LEGADO — reativar manutenção concluída não lança uma obrigação", async (t) => {
  const { tenant, vehicle, titles, request } = await fixture(t);
  const { getMemoryMaintenanceOrderRepositoryForTests } = await import("../src/modules/maintenance-orders/maintenance-order.service.js");
  const order = await getMemoryMaintenanceOrderRepositoryForTests().create({
    tenantId: tenant.id, vehicleId: vehicle.id, type: "corretiva", status: "concluida", isActive: false,
    completedAt: new Date("2026-11-08T13:00:00Z"), cost: 95, description: "Manutenção histórica",
  });
  const response = await request(`/maintenance-orders/${order.id}`, "PATCH", { is_active: true });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal((await getMemoryMaintenanceOrderRepositoryForTests().findById(tenant.id, order.id))?.isActive, true);
  const title = await titles.findActiveBySource(tenant.id, "maintenance_order", order.id, "payable");
  assert.equal(title?.amount, undefined);
});

test("J1-LEGADO — mudar forma de pagamento do abastecimento não lança uma obrigação", async (t) => {
  const { tenant, vehicle, driver, titles, request } = await fixture(t);
  const { getMemoryFuelLogRepositoryForTests } = await import("../src/modules/fuel-logs/fuel-log.service.js");
  const log = await getMemoryFuelLogRepositoryForTests().create({
    tenantId: tenant.id, vehicleId: vehicle.id, operatorId: driver.id, fuelType: "diesel",
    stationType: "external", paymentMode: "not_informed", liters: 20, totalValue: 100, odometer: 1000,
    fueledAt: new Date("2026-11-08T13:00:00Z"),
  });
  const response = await request(`/fuel-logs/${log.id}`, "PATCH", { payment_mode: "on_account" });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal((await getMemoryFuelLogRepositoryForTests().findById(tenant.id, log.id))?.paymentMode, "on_account");
  const title = await titles.findActiveBySource(tenant.id, "fuel_log", log.id, "payable");
  assert.equal(title?.amount, undefined);
});

test("T-F7-MULTA — conferência em lote é atômica e o reenvio preserva os títulos", async (t) => {
  const { tenant, vehicle, titles, periods, request } = await fixture(t);
  const { getMemoryFineRepositoryForTests } = await import("../src/modules/fines/fine.service.js");
  const repo = getMemoryFineRepositoryForTests();
  const seed = (number: string, date: string, status: "recebida" | "paga" = "recebida") => repo.create({
    tenantId: tenant.id, vehicleId: vehicle.id, numeroAuto: number, orgao: "Órgão de teste",
    valor: 100, pontos: 0, status, dataInfracao: new Date(date), prazoPagamento: new Date("2026-12-08T13:00:00Z"),
  });
  const first = await seed("F7-1", "2026-10-08T13:00:00Z");
  const second = await seed("F7-2", "2026-11-08T13:00:00Z");
  await seed("F7-PAGA", "2026-11-08T13:00:00Z", "paga");

  const path = "/fines/payable-review";
  const inventory = await request(path);
  assert.equal(inventory.status, 200, JSON.stringify(inventory.body));
  const items = inventory.body.items as Array<{ id: string; amountCents: number; incurredAt: string }>;
  items.sort((left, right) => left.incurredAt.localeCompare(right.incurredAt));
  assert.deepEqual(new Set(items.map(({ id }) => id)), new Set([first.id, second.id]));
  assert.equal(items.every(({ amountCents }) => amountCents === 10000), true);

  const allTitles = () => titles.list({ tenantId: tenant.id, includeDeleted: true, limit: 10, offset: 0 });
  const manual = await request(`/fines/${first.id}/payable`, "POST", {
    party_type: "other", party_name: "Órgão de teste", amount: 100, due_date: "2026-12-08",
  });
  assert.equal(manual.status, 409);
  assert.equal(manual.body.error.reason, "fine_review_required");
  const changed = items.map((item) => item.id === first.id ? { ...item, amountCents: 13000 } : item);
  const stale = await request(path, "POST", { items: changed });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.reason, "fine_review_changed");
  assert.equal((await allTitles()).total, 0);

  periods.setPeriodStatus(tenant.id, "2026-11", "closed");
  const closed = await request(path, "POST", { items });
  assert.equal(closed.status, 422);
  assert.equal((await allTitles()).total, 0);

  periods.setPeriodStatus(tenant.id, "2026-11", "reopened");
  const confirmed = await request(path, "POST", { items });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.data.length, 2);
  const replay = await request(path, "POST", { items });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body.data, confirmed.body.data);
  assert.equal((await allTitles()).total, 2);
  assert.deepEqual((await request(path)).body.items, []);
  const { getMemoryFinancialTitleChangeRepositoryForTests } = await import("../src/modules/financial-titles/financial-title.service.js");
  for (const title of (await allTitles()).items) {
    const history = await getMemoryFinancialTitleChangeRepositoryForTests().listByTitle(tenant.id, title.id, 10);
    assert.deepEqual(history.map(({ kind }) => kind), ["launched"]);
    assert.equal(history[0]?.actor.userId, title.createdBy);
  }
});

test("T-F7-OFICINA — conferência usa serviço e peças compradas e preserva reenvio", async (t) => {
  const { tenant, vehicle, titles, request } = await fixture(t);
  const { getMemoryMaintenanceOrderRepositoryForTests, getMemoryMaintenanceOrderItemRepositoryForTests } =
    await import("../src/modules/maintenance-orders/maintenance-order.service.js");
  const repo = getMemoryMaintenanceOrderRepositoryForTests();
  const first = await repo.create({
    tenantId: tenant.id, vehicleId: vehicle.id, type: "corretiva", status: "concluida",
    completedAt: new Date("2026-11-08T13:00:00Z"), cost: 999, description: "Ordem de oficina", supplier: "Oficina",
  });
  const second = await repo.create({
    tenantId: tenant.id, vehicleId: vehicle.id, type: "preventiva", status: "concluida",
    completedAt: new Date("2026-11-08T13:00:00Z"), cost: 33, description: "Custo informado", supplier: "Oficina",
  });
  for (const [itemType, unitValue] of [["service", 101.25], ["product", 27.40], ["stock", 12.35]] as const) {
    await getMemoryMaintenanceOrderItemRepositoryForTests().create({
      tenantId: tenant.id, maintenanceOrderId: first.id, itemType, unitValue, quantity: 1, description: itemType,
    });
  }

  const path = "/maintenance-orders/payable-review";
  const inventory = await request(path);
  assert.equal(inventory.status, 200, JSON.stringify(inventory.body));
  const items = inventory.body.items as Array<{ id: string; amountCents: number }>;
  assert.deepEqual(new Map(items.map(({ id, amountCents }) => [id, amountCents])), new Map([[first.id, 12865], [second.id, 3300]]));
  const manual = await request(`/maintenance-orders/${first.id}/payable`, "POST", {
    party_type: "other", party_name: "Oficina", amount: 128.65, due_date: "2026-11-08",
  });
  assert.equal(manual.status, 409, JSON.stringify(manual.body));
  assert.equal(manual.body.error.reason, "maintenance_review_required");
  assert.equal((await titles.list({ tenantId: tenant.id, includeDeleted: true, limit: 10, offset: 0 })).total, 0);
  const accepted = await request(path, "POST", { items });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  const replay = await request(path, "POST", { items });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body.data, accepted.body.data);
  const title = await titles.findActiveBySource(tenant.id, "maintenance_order", first.id, "payable");
  assert.equal(title?.amount, 128.65);
  assert.equal((await titles.list({ tenantId: tenant.id, includeDeleted: true, limit: 10, offset: 0 })).total, 2);
});

test("T-F7-POSTO — conferência mostra a conta que ficou ativa e lança só a seleção", async (t) => {
  const { tenant, vehicle, driver, titles, request } = await fixture(t);
  const { getMemoryFuelLogRepositoryForTests } = await import("../src/modules/fuel-logs/fuel-log.service.js");
  const logs = getMemoryFuelLogRepositoryForTests();
  const common = {
    tenantId: tenant.id, vehicleId: vehicle.id, operatorId: driver.id, fuelType: "diesel",
    stationType: "external", liters: 20, odometer: 1000, fueledAt: new Date("2026-11-08T13:00:00Z"),
  } as const;
  const pending = await logs.create({ ...common, totalValue: 123.45, paymentMode: "not_informed", paymentDueDate: "2026-12-08" });
  const withoutDueDate = await logs.create({ ...common, totalValue: 50, paymentMode: "not_informed" });
  const inactive = await logs.create({ ...common, totalValue: 90, paymentMode: "on_account", isActive: false });
  await logs.create({ ...common, totalValue: 12, paymentMode: "expense_report" });
  const kept = await titles.create({
    tenantId: tenant.id, direction: "payable", partyType: "other", partyName: "Posto",
    amount: 90, currency: "BRL", status: "open", sourceType: "fuel_log", sourceId: inactive.id,
    issueDate: common.fueledAt, dueDate: new Date("2026-12-08T13:00:00Z"), competencia: "2026-11", createdBy: driver.id,
  });

  const path = "/fuel-logs/payable-review";
  const page = await request(path);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.deepEqual(page.body.items.map(({ id }: { id: string }) => id), [pending.id]);
  assert.deepEqual(page.body.needsDueDate.map(({ id }: { id: string }) => id), [withoutDueDate.id]);
  assert.deepEqual(page.body.inactiveWithPayable.map(({ id }: { id: string }) => id), [inactive.id]);

  const result = await request(path, "POST", { items: page.body.items });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const replay = await request(path, "POST", { items: page.body.items });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body.data, result.body.data);
  assert.equal((await titles.findActiveBySource(tenant.id, "fuel_log", pending.id, "payable"))?.amount, 123.45);
  assert.equal((await titles.findActiveBySource(tenant.id, "fuel_log", inactive.id, "payable"))?.id, kept.id);
  assert.equal(await titles.findActiveBySource(tenant.id, "fuel_log", withoutDueDate.id, "payable"), undefined);
});

test("T-F7-POSTO-BAIXA — inventário mostra gasto pago na hora que ainda exige conferência da baixa", async (t) => {
  const { tenant, vehicle, driver, titles, request } = await fixture(t);
  const { getMemoryFuelLogRepositoryForTests } = await import("../src/modules/fuel-logs/fuel-log.service.js");
  const logs = getMemoryFuelLogRepositoryForTests();
  const common = {
    tenantId: tenant.id, vehicleId: vehicle.id, operatorId: driver.id, fuelType: "diesel",
    stationType: "external", liters: 20, odometer: 1000, fueledAt: new Date("2026-11-08T13:00:00Z"),
    paymentMode: "paid_now", paymentDueDate: "2026-11-08",
  } as const;
  const needsReview = await logs.create({ ...common, totalValue: 37.5 });
  const linked = await logs.create({ ...common, totalValue: 90 });
  await logs.create({ ...common, totalValue: 51, isActive: false });
  await titles.create({
    tenantId: tenant.id, direction: "payable", partyType: "other", partyName: "Posto",
    amount: 90, currency: "BRL", status: "open", sourceType: "fuel_log", sourceId: linked.id,
    issueDate: common.fueledAt, dueDate: common.fueledAt, competencia: "2026-11", createdBy: driver.id,
  });

  const inventory = await request("/fuel-logs/payable-review");
  assert.equal(inventory.status, 200, JSON.stringify(inventory.body));
  assert.deepEqual(inventory.body.needsSettlementReview, [{
    id: needsReview.id, sourceType: "fuel_log", incurredAt: common.fueledAt.toISOString(), amountCents: 3750,
  }]);
  assert.deepEqual(inventory.body.items, []);

  const attempted = await request("/fuel-logs/payable-review", "POST", { items: [{
    id: needsReview.id, sourceType: "fuel_log", amountCents: 3750, incurredAt: common.fueledAt.toISOString(),
    dueDate: common.fueledAt.toISOString(), partyName: "Posto", description: "Abastecimento da frota",
  }] });
  assert.equal(attempted.status, 409, JSON.stringify(attempted.body));
  assert.equal(await titles.findActiveBySource(tenant.id, "fuel_log", needsReview.id, "payable"), undefined);
});

test("J1-F7-POSTO-AVULSO — gasto histórico pago na hora permanece sem conta aberta", async (t) => {
  const { tenant, vehicle, driver, titles, request } = await fixture(t);
  const { getMemoryFuelLogRepositoryForTests } = await import("../src/modules/fuel-logs/fuel-log.service.js");
  const logs = getMemoryFuelLogRepositoryForTests();
  const common = {
    tenantId: tenant.id, vehicleId: vehicle.id, operatorId: driver.id, fuelType: "diesel",
    stationType: "external", liters: 20, odometer: 1000, fueledAt: new Date("2026-11-08T13:00:00Z"),
    paymentDueDate: "2026-11-08", totalValue: 37.50,
  } as const;
  const paidNow = await logs.create({ ...common, paymentMode: "paid_now" });
  const onAccount = await logs.create({ ...common, paymentMode: "on_account" });
  const reviewPath = "/fuel-logs/payable-review";
  const inventory = await request(reviewPath);
  assert.equal(inventory.status, 200, JSON.stringify(inventory.body));
  assert.deepEqual(inventory.body.needsSettlementReview.map(({ id }: { id: string }) => id), [paidNow.id]);
  const titlesFor = (sourceId: string) => titles.list({
    tenantId: tenant.id, sourceTypes: ["fuel_log"], sourceId, direction: "payable", includeDeleted: true, limit: 10, offset: 0,
  });
  assert.equal((await titlesFor(paidNow.id)).total, 0);

  const payload = { amount: 37.50, due_date: "2026-11-09" };
  const refused = await request(`/fuel-logs/${paidNow.id}/payable`, "POST", payload);
  const after = await titlesFor(paidNow.id);
  assert.equal(after.total, 0, JSON.stringify({
    http: refused.status, titles: after.items.map(({ amount, status, paidAmount }) => ({ amount, status, paidAmount })),
  }));
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error.reason, "fuel_log_settlement_review_required");
  assert.equal(refused.body.error.message, "Confira a baixa do abastecimento pago na hora antes de lançar uma conta.");
  assert.deepEqual(await logs.findById(tenant.id, paidNow.id), paidNow);
  assert.deepEqual((await request(reviewPath)).body.needsSettlementReview, inventory.body.needsSettlementReview);

  const launched = await request(`/fuel-logs/${onAccount.id}/payable`, "POST", payload);
  assert.equal(launched.status, 201, JSON.stringify(launched.body));
  const { items, total } = await titlesFor(onAccount.id);
  assert.equal(total, 1);
  assert.equal(items[0]?.amount, 37.5);
  assert.equal(items[0]?.status, "open");
  assert.equal((await logs.findById(tenant.id, onAccount.id))?.paymentDueDate, payload.due_date);
});
