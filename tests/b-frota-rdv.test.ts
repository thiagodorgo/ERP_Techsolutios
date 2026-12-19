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

test("[CA-07] resposta e auditoria usam allowlist", async () => {
  const service = createMemoryExpenseManagementService();
  const categories = service.listCategories();
  assert.equal(categories.total, 9);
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

