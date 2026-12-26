import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

function createComplete(service: any, ctx: any, body: Record<string, unknown>) {
  return service.create(ctx, { category: "other", service_type: "other", pricing_mode: body.base_price !== undefined ? "fixed" : "on_estimate", is_vehicle_service: false, ...body });
}

test("service-catalog service cria, lista, busca, atualiza, desativa e isola tenants", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests } = await import(
    "../src/modules/service-catalog/index.js"
  );
  const service = createMemoryServiceCatalogService();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const managerA = actor(tenantA, randomUUID(), ["manager"], [
    "service_catalog:read",
    "service_catalog:create",
    "service_catalog:update",
  ]);
  const managerB = actor(tenantB, randomUUID(), ["manager"], ["service_catalog:read", "service_catalog:create"]);

  try {
    const first = await createComplete(service, managerA, {
      name: "Guincho de Veiculo Leve",
      description: "Remocao de veiculos ate 3.5t.",
      category: "guincho",
      estimated_duration_minutes: 90,
      base_price: 350.5,
    });
    const second = await createComplete(service, managerA, { name: "Chaveiro Automotivo" });

    assert.equal(first.isActive, true);
    assert.equal(first.status, "active");
    assert.equal(first.tenantId, tenantA);
    assert.equal(first.createdBy, managerA.userId);
    assert.equal(first.basePrice, 350.5);
    assert.equal(typeof first.basePrice, "number");
    assert.equal(first.estimatedDurationMinutes, 90);
    assert.equal(second.basePrice, undefined);

    const listA = await service.list(managerA, { limit: "20", offset: "0" });
    const listB = await service.list(managerB, { limit: "20", offset: "0" });
    assert.equal(listA.total, 2);
    assert.equal(listB.total, 0);

    const fetched = await service.get(managerA, first.id);
    assert.equal(fetched.id, first.id);

    const updated = await service.update(managerA, first.id, { status: "inactive", base_price: 400 });
    assert.equal(updated.status, "inactive");
    assert.equal(updated.basePrice, 400);
    assert.equal(updated.updatedBy, managerA.userId);

    const deactivated = await service.update(managerA, second.id, { isActive: false });
    assert.equal(deactivated.isActive, false);
    const inactive = await service.list(managerA, { isActive: false });
    assert.equal(inactive.total, 1);
    assert.equal(inactive.items[0].id, second.id);

    await assert.rejects(
      () => createComplete(service, managerA, { name: "Guincho de Veiculo Leve" }),
      /already exists/,
    );

    const sameNameOtherTenant = await createComplete(service, managerB, { name: "Guincho de Veiculo Leve" });
    assert.equal(sameNameOtherTenant.tenantId, tenantB);

    await assert.rejects(() => service.get(managerB, first.id), /Service was not found/);
  } finally {
    resetServiceCatalogRuntimeForTests();
  }
});

test("service-catalog service valida payloads e filtros", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests } = await import(
    "../src/modules/service-catalog/index.js"
  );
  const service = createMemoryServiceCatalogService();
  const manager = actor(randomUUID(), randomUUID(), ["manager"], ["service_catalog:create", "service_catalog:read"]);

  try {
    await assert.rejects(() => createComplete(service, manager, { name: "" }), /name is required/);
    await assert.rejects(() => createComplete(service, manager, {}), /name is required/);
    await assert.rejects(
      () => createComplete(service, manager, { name: "Preco Negativo", base_price: -1 }),
      /basePrice must be a number/,
    );
    await assert.rejects(
      () => createComplete(service, manager, { name: "Duracao Invalida", estimated_duration_minutes: -5 }),
      /estimatedDurationMinutes must be an integer/,
    );
    await assert.rejects(() => service.list(manager, { limit: "0" }), /limit must be between 1 and 100/);
  } finally {
    resetServiceCatalogRuntimeForTests();
  }
});

test("service-catalog service aceita base_price como string numerica e arredonda 2 casas", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests } = await import(
    "../src/modules/service-catalog/index.js"
  );
  const service = createMemoryServiceCatalogService();
  const manager = actor(randomUUID(), randomUUID(), ["manager"], ["service_catalog:create", "service_catalog:read"]);

  try {
    const created = await createComplete(service, manager, { name: "Servico Precificado", base_price: "199.999" });
    assert.equal(created.basePrice, 200);
    assert.equal(typeof created.basePrice, "number");

    const { getMemoryServiceCatalogRepositoryForTests } = await import("../src/modules/service-catalog/service-catalog.service.js");
    const zeroPriced = await getMemoryServiceCatalogRepositoryForTests().create({ tenantId: manager.tenantId, name: "Servico Cortesia", basePrice: 0, status: "active", requiresDestination: false });
    assert.equal(zeroPriced.basePrice, 0);
  } finally {
    resetServiceCatalogRuntimeForTests();
  }
});

test("service-catalog persiste service_type + requires_destination e o DTO retorna ambos", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests, toServiceCatalogDto } = await import(
    "../src/modules/service-catalog/index.js"
  );
  const service = createMemoryServiceCatalogService();
  const manager = actor(randomUUID(), randomUUID(), ["manager"], [
    "service_catalog:read",
    "service_catalog:create",
    "service_catalog:update",
  ]);

  try {
    const reboque = await createComplete(service, manager, {
      name: "Reboque",
      service_type: "reboque",
      requires_destination: true,
    });
    assert.equal(reboque.serviceType, "reboque");
    assert.equal(reboque.requiresDestination, true);

    const dto = toServiceCatalogDto(reboque);
    assert.equal(dto.serviceType, "reboque");
    assert.equal(dto.requiresDestination, true);

    // Sem requires_destination → default false; service_type opcional preservado.
    const socorro = await createComplete(service, manager, { name: "Socorro", service_type: "socorro" });
    assert.equal(socorro.serviceType, "socorro");
    assert.equal(socorro.requiresDestination, false);

    const updated = await service.update(manager, socorro.id, { requires_destination: true });
    assert.equal(updated.requiresDestination, true);

    // requires_destination é boolean estrito.
    await assert.rejects(
      () => createComplete(service, manager, { name: "Invalido", requires_destination: "yes" }),
      /requiresDestination must be a boolean/,
    );
  } finally {
    resetServiceCatalogRuntimeForTests();
  }
});

test("B-LEG-M03-02: catálogo persiste franquia e teto quantitativos sem perder casas decimais", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests, toServiceCatalogDto } = await import(
    "../src/modules/service-catalog/index.js"
  );
  const service = createMemoryServiceCatalogService();
  const manager = actor(randomUUID(), randomUUID(), ["manager"], [
    "service_catalog:read",
    "service_catalog:create",
    "service_catalog:update",
  ]);

  try {
    const created = await createComplete(service, manager, {
      name: "Diaria de patio",
      free_allowance: "2.500001",
      quantity_cap: 30,
    });
    assert.equal(created.freeAllowance, 2.500001);
    assert.equal(created.quantityCap, 30);

    const dto = toServiceCatalogDto(created);
    assert.equal(dto.freeAllowance, 2.500001);
    assert.equal(dto.quantityCap, 30);

    const updated = await service.update(manager, created.id, {
      free_allowance: 3,
      quantity_cap: "45.25",
    });
    assert.equal(updated.freeAllowance, 3);
    assert.equal(updated.quantityCap, 45.25);

    await assert.rejects(
      () => createComplete(service, manager, { name: "Franquia invalida", free_allowance: -1 }),
      /freeAllowance must be a number greater than or equal to zero/,
    );
    await assert.rejects(
      () => createComplete(service, manager, { name: "Teto invalido", quantity_cap: Number.POSITIVE_INFINITY }),
      /quantityCap must be a number greater than or equal to zero/,
    );
  } finally {
    resetServiceCatalogRuntimeForTests();
  }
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
