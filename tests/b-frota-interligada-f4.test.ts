import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import test from "node:test";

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

test("T-F4-OFICINA — conclusão soma estoque no custo, lança só serviço e compra, e desfaz erro", async (t) => {
  const { tenant, vehicle, titles, periods, request } = await fixture(t);
  const created = await request("/maintenance-orders", "POST", {
    vehicle_id: vehicle.id, type: "preventiva", supplier: "Oficina de teste", description: "Revisão",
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
  const rejected = await request(path, "PATCH", completion);
  assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
  assert.equal((await request(path)).body.data.status, "em_execucao");
  assert.equal(await title(), undefined);

  periods.setPeriodStatus(tenant.id, "2026-11", "reopened");
  const completed = await request(path, "PATCH", completion);
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  assert.equal(completed.body.data.totals.total, 141);
  assert.equal((await title())?.amount, 128.65);
  assert.equal((await title())?.partyName, "Oficina de teste");
  const deactivated = await request(path, "PATCH", { is_active: false });
  assert.equal(deactivated.status, 200, JSON.stringify(deactivated.body));
  assert.equal(await title(), undefined);

  const { body: manual } = await request("/maintenance-orders", "POST", {
    vehicle_id: vehicle.id, type: "corretiva", description: "Serviço avulso",
  });
  const manualPath = `/maintenance-orders/${manual.data.id}`;
  assert.equal((await request(manualPath, "PATCH", { status: "em_execucao" })).status, 200);
  assert.equal((await request(manualPath, "PATCH", { ...completion, cost: 37.19 })).status, 200);
  const manualTitle = await titles.findActiveBySource(tenant.id, "maintenance_order", manual.data.id, "payable");
  assert.equal(manualTitle?.amount, 37.19);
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
