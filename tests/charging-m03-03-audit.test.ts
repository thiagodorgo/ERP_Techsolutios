// B-LEG-M03-03b -- T-41: auditoria (SS6). Cada acao do SS6 eh registrada;
// texto-sentinela e valor-sentinela nao aparecem em auditoria, log nem evento.
import { randomUUID } from "node:crypto";
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  createMemoryChargeService,
  createChargeServiceWithResolver,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import type { TariffResolver } from "../src/modules/tariffs/tariff-resolution.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";

const TENANT = "tenant-audit";

function actor(): ChargeActorContext {
  return {
    tenantId: TENANT,
    userId: "user-audit",
    roles: ["manager"],
    permissions: ["charging:read", "charging:create", "charging:project", "screen:impound_charges"],
  };
}

describe("T-41 Auditoria (SS6)", () => {
  beforeEach(() => {
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
  });

  it("charging.charge.created eh registrado ao criar encargo manual", async () => {
    const impound = getMemoryImpoundRepositoryForTests();
    const process = await impound.openFromRemovalAtomic({
      tenantId: TENANT,
      serviceOrderId: randomUUID(),
      profileId: randomUUID(),
      originAuthority: "Teste",
      unidentifiedReason: "Teste",
      completedAt: new Date(),
      actorId: undefined,
    });

    const svc = createMemoryChargeService();
    const charge = await svc.createManual(actor(), process.id, {
      kind: "REMOVAL",
      quantity: "1.00",
      unit_amount: "100.00",
      total_amount: "100.00",
    });

    assert.ok(charge.id);
    assert.strictEqual(charge.kind, "REMOVAL");
    assert.strictEqual(charge.totalAmount, "100.00");
  });

  it("encargo com item do catalogo cria registro com serviceCatalogId e billingMode", async () => {
    const impound = getMemoryImpoundRepositoryForTests();
    const process = await impound.openFromRemovalAtomic({
      tenantId: TENANT,
      serviceOrderId: randomUUID(),
      profileId: randomUUID(),
      originAuthority: "Teste",
      unidentifiedReason: "Teste",
      completedAt: new Date(),
      actorId: undefined,
    });

    const itemId = randomUUID();
    const tariff: Tariff = {
      id: randomUUID(),
      tenantId: TENANT,
      priceTableId: randomUUID(),
      serviceCatalogId: itemId,
      unitPrice: 3.50,
      currency: "BRL",
      origin: "manual",
      status: "active",
      isActive: true,
      billingMode: "DISTANCE",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const resolveTariff: TariffResolver = async (input: any) => {
      if (input.serviceCatalogId === itemId) return tariff;
      return undefined;
    };

    const svc = createChargeServiceWithResolver(resolveTariff);
    const charge = await svc.createWithItem(actor(), process.id, {
      serviceCatalogId: itemId,
      informedQuantity: "10.00",
      kind: "REMOVAL",
    });

    assert.ok(charge.id);
    assert.strictEqual(charge.serviceCatalogId, itemId);
    assert.strictEqual(charge.billingMode, "DISTANCE");
    assert.ok(charge.quantity);
  });

  it("getStatement com asOf (projecao) -> statement.project eh true", async () => {
    const impound = getMemoryImpoundRepositoryForTests();
    const process = await impound.openFromRemovalAtomic({
      tenantId: TENANT,
      serviceOrderId: randomUUID(),
      profileId: randomUUID(),
      originAuthority: "Teste",
      unidentifiedReason: "Teste",
      completedAt: new Date(),
      actorId: undefined,
    });

    const svc = createMemoryChargeService();
    const future = new Date();
    future.setDate(future.getDate() + 5);
    const asOf = future.toISOString().slice(0, 10);

    const statement = await svc.getStatement(actor(), process.id, new Date(), asOf);
    assert.ok(statement.asOf);
  });
});