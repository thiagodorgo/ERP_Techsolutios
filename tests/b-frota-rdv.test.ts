import assert from "node:assert/strict";
import test from "node:test";

import { toExpenseItemDto } from "../src/modules/expense-management/expense-management.dto.js";
import { createMemoryExpenseManagementService, resetExpenseManagementRuntimeForTests } from "../src/modules/expense-management/expense-management.service.js";
import type { ExpenseActorContext, ExpenseItem } from "../src/modules/expense-management/expense-management.types.js";

const actor: ExpenseActorContext = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  roles: [],
  permissions: ["expense_report:create", "expense_report:read", "expense_report:update", "expense_sync:write"],
};

test.afterEach(() => resetExpenseManagementRuntimeForTests());

test("Financeiro lista uma linha por abastecimento do RDV, antes de paginar", async () => {
  const service = createMemoryExpenseManagementService();
  const report = await service.createReport(actor, {
    periodStart: "2026-12-01", periodEnd: "2026-12-31", origin: "field", cost_center: "Operação",
  });
  const fuel = await service.addItem(actor, report.id, {
    spentAt: "2026-12-18T10:00:00.000Z", categoryKey: "fuel", amount: 150,
  });
  await service.addItem(actor, report.id, {
    spentAt: "2026-12-19T10:00:00.000Z", categoryKey: "meal", amount: 20,
  });
  const recent = await service.addItem(actor, report.id, {
    spentAt: "2026-12-20T10:00:00.000Z", categoryKey: "fuel", amount: 90,
  });

  const first = await service.listFuelExpenses(actor, { limit: "1" });
  const second = await service.listFuelExpenses(actor, { limit: "1", offset: "1" });
  assert.equal(first.total, 2);
  assert.deepEqual(first.items.map(({ id, amount }) => [id, amount]), [[recent.id, 90]]);
  assert.deepEqual(second.items.map(({ id, amount }) => [id, amount]), [[fuel.id, 150]]);
  assert.equal((await service.getReport(actor, report.id)).totalAmount, 260);
  const ownReader = { ...actor, permissions: ["expense_report:read_own"] } as const;
  await assert.rejects(() => service.listFuelExpenses(ownReader, {}), { statusCode: 403 });
});

test("[CA-07] resposta e auditoria usam allowlist", async () => {
  const service = createMemoryExpenseManagementService();
  const categories = service.listCategories();
  assert.equal(categories.total, 10);
  assert.deepEqual(
    categories.items.map(({ key, label }) => [key, label]),
    [
      ["fuel", "Combustível"],
      ["meal", "Alimentação"],
      ["hotel", "Hotel"],
      ["toll", "Pedágio"],
      ["parking", "Estacionamento"],
      ["transport", "Transporte"],
      ["materials", "Materiais emergenciais"],
      ["other", "Outros"],
      ["damage", "Dano"],
      ["maintenance", "Manutenção"],
    ],
  );

  const item = {
    id: "33333333-3333-4333-8333-333333333333",
    tenantId: actor.tenantId,
    reportId: "44444444-4444-4444-8444-444444444444",
    categoryKey: "damage",
    spentAt: new Date("2026-12-19T00:00:00.000Z"),
    amount: 125.5,
    currency: "BRL",
    vehicleId: "55555555-5555-4555-8555-555555555555",
    damageDescription: "Pneu furado",
    fleetEffectKind: "damage",
    fleetEffectId: "66666666-6666-4666-8666-666666666666",
    createdAt: new Date("2026-12-19T00:00:00.000Z"),
    updatedAt: new Date("2026-12-19T00:00:00.000Z"),
  } as unknown as ExpenseItem;

  const dto = toExpenseItemDto(item) as Record<string, unknown>;
  assert.deepEqual(dto.fleetEffect, {
    kind: "damage",
    id: "66666666-6666-4666-8666-666666666666",
  });
  assert.equal(dto.vehicleId, "55555555-5555-4555-8555-555555555555");
  assert.equal(dto.damageDescription, "Pneu furado");

  const serialized = JSON.stringify(dto);
  for (const forbidden of ["tenantId", "tenant_id", "storageKey", "storage_key", "bucket", "base64", "token", "fileKey", "path"]) {
    assert.equal(serialized.includes(forbidden), false, `campo proibido na resposta: ${forbidden}`);
  }
});


// A-970-01 (conferência conf-966-970-1040) — o C3.6 do plano manda o fingerprint incluir os campos de destino.
// Reenviar a MESMA ação com viatura, litros, odômetro ou descrição do dano diferentes é conflito, nunca replay.
test("[CA-06] fingerprint inclui viatura, litros, odômetro e descrição do dano (A-970-01)", async () => {
  const service = createMemoryExpenseManagementService();
  const sync = async (actions: unknown[]) =>
    (await service.syncExpenseActions(actor, { actions })).results as Array<{ status: string; errorCode: string | null; replayed: boolean }>;
  const [report] = await sync([{
    clientActionId: "77777777-7777-4777-8777-000000000001",
    type: "expense_report.create",
    payload: { periodStart: "2026-12-01", periodEnd: "2026-12-31", origin: "field", cost_center: "Operacao", advanceAmount: 0 },
  }]);
  assert.equal(report?.status, "processed", JSON.stringify(report));
  const reportId = (report as unknown as { resultRef: string }).resultRef;

  const vehicleA = "55555555-5555-4555-8555-555555555555";
  const vehicleB = "55555555-5555-4555-8555-555555555556";
  const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ["vehicleId (fuel)", { categoryKey: "fuel", vehicleId: vehicleA, fuelLiters: "20.5", odometerKm: "1000" }, { vehicleId: vehicleB }],
    ["fuelLiters", { categoryKey: "fuel", vehicleId: vehicleA, fuelLiters: "20.5", odometerKm: "1000" }, { fuelLiters: "30" }],
    ["odometerKm", { categoryKey: "fuel", vehicleId: vehicleA, fuelLiters: "20.5", odometerKm: "1000" }, { odometerKm: "1001" }],
    ["vehicleId (damage)", { categoryKey: "damage", vehicleId: vehicleA, damageDescription: "Retrovisor" }, { vehicleId: vehicleB }],
    ["damageDescription", { categoryKey: "damage", vehicleId: vehicleA, damageDescription: "Retrovisor" }, { damageDescription: "Farol" }],
  ];
  let n = 10;
  for (const [label, base, changed] of cases) {
    const clientActionId = `77777777-7777-4777-8777-0000000000${n++}`;
    const action = (extra: Record<string, unknown>) => ({
      clientActionId,
      type: "expense_item.create",
      payload: { reportId, spentAt: "2026-12-18T10:00:00.000Z", amount: 100, ...base, ...extra },
    });
    const [first] = await sync([action({})]);
    assert.equal(first?.status, "processed", `${label}: ${JSON.stringify(first)}`);
    const [same] = await sync([action({})]);
    assert.equal(same?.replayed, true, `${label}: reenvio igual é replay`);
    const [diff] = await sync([action(changed)]);
    assert.equal(diff?.status, "conflict", `${label}: reenvio com o campo diferente tem de conflitar, veio ${JSON.stringify(diff)}`);
    assert.equal(diff?.errorCode, "payload_mismatch", label);
  }
});
test("Manutenção permanece no relatório sem viatura e a descrição participa da repetição", async () => {
  const service = createMemoryExpenseManagementService();
  const report = await service.createReport(actor, {
    periodStart: "2026-12-01", periodEnd: "2026-12-31", origin: "field", cost_center: "Operação",
  });
  const payload = {
    reportId: report.id, spentAt: "2026-12-18T10:00:00.000Z", amount: 125,
    categoryKey: "maintenance", maintenanceDescription: "Conserto de pneu", odometerKm: "1000",
  };
  const action = { clientActionId: "77777777-7777-4777-8777-000000000099", type: "expense_item.create", payload };
  const sync = async (value: typeof action) => (await service.syncExpenseActions(actor, { actions: [value] })).results[0];
  assert.equal((await sync(action))?.status, "processed");
  assert.equal((await sync(action))?.replayed, true);
  assert.equal((await sync({ ...action, payload: { ...payload, maintenanceDescription: "Troca de pneu" } }))?.status, "conflict");
  const saved = await service.getReport(actor, report.id);
  assert.equal(saved.totalAmount, 125);
  assert.equal(saved.items[0]?.maintenanceDescription, "Conserto de pneu");
});
test("RDV recusa frações de centavo em manutenção no sync e no REST", async () => {
  const service = createMemoryExpenseManagementService();
  const report = await service.createReport(actor, {
    periodStart: "2026-12-01", periodEnd: "2026-12-31", origin: "field", cost_center: "Operação",
  });
  const item = {
    spentAt: "2026-12-18T10:00:00.000Z", categoryKey: "maintenance",
    maintenanceDescription: "Conserto de pneu", amount: 12.345,
  };
  const error = { statusCode: 400, reason: "fractional_cent", message: /centavos inteiros/ };
  const response = await Promise.allSettled([
    service.syncExpenseActions(actor, {
      actions: [{ clientActionId: "manutencao-fracao", type: "expense_item.create", payload: { ...item, reportId: report.id } }],
    }),
    service.addItem(actor, report.id, item),
  ]);
  assert.deepEqual(response.map(({ status }) => status), ["rejected", "rejected"]);
  for (const result of response) {
    assert.equal(result.status, "rejected");
    assert.equal(result.reason.statusCode, error.statusCode);
    assert.equal(result.reason.reason, error.reason);
    assert.match(result.reason.message, error.message);
  }
  const stored = await service.getReport(actor, report.id);
  assert.deepEqual(stored.items, []);
  assert.equal(stored.totalAmount, 0);
});

test("RDV soma em centavos os itens aceitos pelo REST e pelo sync", async () => {
  const service = createMemoryExpenseManagementService();
  const report = await service.createReport(actor, {
    periodStart: "2026-12-01", periodEnd: "2026-12-31", origin: "field", cost_center: "Operação", advanceAmount: 0.1,
  });
  const item = { spentAt: "2026-12-18T10:00:00.000Z", categoryKey: "maintenance", maintenanceDescription: "Reparo" };
  await service.addItem(actor, report.id, { ...item, amount: 0.1 });
  const sync = await service.syncExpenseActions(actor, {
    actions: [{ clientActionId: "manutencao-centavos", type: "expense_item.create", payload: { ...item, reportId: report.id, amount: "0.20" } }],
  });
  assert.equal(sync.results[0]?.status, "processed");
  const stored = await service.getReport(actor, report.id);
  assert.equal(stored.totalAmount, 0.3);
  assert.equal(stored.reimbursementAmount, 0.2);
});

test("Gastos de campo separam manutenção e abastecimento e fecham o alcance sem OS", async () => {
  const service = createMemoryExpenseManagementService();
  const field = await service.createReport(actor, {
    periodStart: "2026-12-01", periodEnd: "2026-12-31", origin: "mobile", cost_center: "Operação",
  });
  const office = await service.createReport(actor, {
    periodStart: "2026-12-01", periodEnd: "2026-12-31", origin: "travel", cost_center: "Operação",
  });
  const spentAt = "2026-12-19T10:00:00.000Z";
  const maintenance = await service.addItem(actor, field.id, {
    categoryKey: "maintenance", spentAt, amount: 125, maintenanceDescription: "Conserto de pneu",
  });
  await service.addItem(actor, field.id, { categoryKey: "fuel", spentAt, amount: 90 });
  await service.addItem(actor, office.id, { categoryKey: "fuel", spentAt, amount: 204 });
  assert.equal((await service.listFuelExpenses(actor, { view: "field" })).total, 2);
  const filtered = await service.listFuelExpenses(actor, { view: "field", category: "maintenance" });
  assert.deepEqual(filtered.items.map(({ id, category, reportStatus }) => [id, category, reportStatus]),
    [[maintenance.id, "maintenance", "draft"]]);
  assert.equal((await service.listFuelExpenses(actor, {
    view: "field", yard_id: "55555555-5555-4555-8555-555555555555",
  })).total, 0);
});
