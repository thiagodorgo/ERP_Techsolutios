import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

test("financial-institutions service cria, lista, busca, atualiza, inativa e isola tenants", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createMemoryFinancialInstitutionService, resetFinancialInstitutionRuntimeForTests } = await import(
    "../src/modules/financial-institutions/index.js"
  );
  const service = createMemoryFinancialInstitutionService();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const managerA = actor(tenantA, randomUUID(), ["manager"], ["financial_institutions:read", "financial_institutions:manage"]);
  const managerB = actor(tenantB, randomUUID(), ["manager"], ["financial_institutions:read", "financial_institutions:manage"]);

  try {
    const first = await service.create(managerA, { name: "Banco Safra" });
    const second = await service.create(managerA, { name: "Banco Pan", aliases: ["PAN"] });

    assert.equal(first.isActive, true);
    assert.equal(first.tenantId, tenantA);
    assert.equal(first.createdBy, managerA.userId);
    assert.deepEqual(first.aliases, undefined);
    assert.deepEqual(second.aliases, ["PAN"]);

    const listA = await service.list(managerA, { limit: "20", offset: "0" });
    const listB = await service.list(managerB, { limit: "20", offset: "0" });
    assert.equal(listA.total, 2);
    assert.equal(listB.total, 0);

    const fetched = await service.get(managerA, first.id);
    assert.equal(fetched.id, first.id);

    const updated = await service.update(managerA, first.id, { name: "Banco Safra S.A.", isActive: true });
    assert.equal(updated.name, "Banco Safra S.A.");
    assert.equal(updated.updatedBy, managerA.userId);

    const deactivated = await service.update(managerA, second.id, { isActive: false });
    assert.equal(deactivated.isActive, false);
    const inactive = await service.list(managerA, { isActive: false });
    assert.equal(inactive.total, 1);
    assert.equal(inactive.items[0].id, second.id);

    await assert.rejects(() => service.create(managerA, { name: "banco safra s.a." }), /already exists/);

    const sameNameOtherTenant = await service.create(managerB, { name: "Banco Safra" });
    assert.equal(sameNameOtherTenant.tenantId, tenantB);

    await assert.rejects(() => service.get(managerB, first.id), /was not found/);
  } finally {
    resetFinancialInstitutionRuntimeForTests();
  }
});

test("financial-institutions service valida payloads e filtros", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createMemoryFinancialInstitutionService, resetFinancialInstitutionRuntimeForTests } = await import(
    "../src/modules/financial-institutions/index.js"
  );
  const service = createMemoryFinancialInstitutionService();
  const manager = actor(randomUUID(), randomUUID(), ["manager"], ["financial_institutions:read", "financial_institutions:manage"]);

  try {
    await assert.rejects(() => service.create(manager, { name: "" }), /name is required/);
    await assert.rejects(() => service.create(manager, { name: "   " }), /name is required/);
    await assert.rejects(() => service.create(manager, {}), /name is required/);
    await assert.rejects(() => service.create(manager, { name: "X", aliases: ["a", ""] }), /aliases\[1\] must be a non-empty name/);
    await assert.rejects(() => service.list(manager, { limit: "0" }), /limit must be between 1 and 100/);
    await assert.rejects(() => service.get(manager, "not-a-uuid"), /financialInstitutionId must be a valid UUID/);
  } finally {
    resetFinancialInstitutionRuntimeForTests();
  }
});

test("planFinancialInstitutionImport manda duplicados para a área de espera e cria os únicos", async () => {
  const { planFinancialInstitutionImport } = await import("../src/modules/financial-institutions/index.js");
  const rows = [
    { sourceKey: "1", name: "Banco A" },
    { sourceKey: "2", name: "Banco B" },
    { sourceKey: "3", name: "Banco A" },
    { sourceKey: "4", name: "Banco C" },
    { sourceKey: "5", name: "  banco c  " },
  ];

  const plan = planFinancialInstitutionImport(rows);

  assert.equal(plan.create.length, 1);
  assert.equal(plan.create[0].name, "Banco B");
  assert.equal(plan.hold.length, 2);
  assert.deepEqual(
    plan.hold.map((item) => item.sourceKeys.length).sort((a, b) => a - b),
    [2, 2],
  );
  const heldNames = plan.hold.map((item) => item.name).sort();
  assert.deepEqual(heldNames, ["Banco A", "Banco C"]);
});

function actor(
  tenantId: string,
  userId: string,
  roles: readonly string[],
  permissions: readonly string[],
) {
  return {
    tenantId,
    userId,
    roles,
    permissions,
  } as never;
}
