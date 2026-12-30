import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { databaseErrorCodes } from "../src/modules/inventory/inventory-prisma.repository.js";
import { RlsPrismaMaintenanceOrderItemRepository } from "../src/modules/maintenance-orders/maintenance-order-item-prisma.repository.js";
import { PrismaMaintenanceItemUnit } from "../src/modules/maintenance-orders/maintenance-order-item-unit.js";
import { RlsPrismaMaintenanceOrderRepository } from "../src/modules/maintenance-orders/maintenance-order-prisma.repository.js";
import { MaintenanceOrderService } from "../src/modules/maintenance-orders/maintenance-order.service.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const databaseUrl = process.env.DATABASE_URL;
const count = 36;

test("N8-DB · 36 inclusões da mesma peça persistem 36 itens e 36 baixas", {
  skip: databaseUrl ? false : "Requer DATABASE_URL de um PostgreSQL de testes migrado.",
  timeout: 60_000,
}, async (t) => {
  const db = createPrismaClient(databaseUrl!);
  const tenantId = randomUUID();
  const slug = `estoque-n8-${tenantId}`;
  try {
    const { orderId, stockItemId, users } = await withTenantRls(db, tenantId, async (tx) => {
      await tx.tenant.create({ data: { id: tenantId, name: slug, slug, modules: ["vehicles"] } });
      const users = await Promise.all(["a", "b"].map(async (name) => {
        const user = await tx.user.create({
          data: { tenant_id: tenantId, name, email: `${slug}-${name}@example.invalid`, status: "active" },
          select: { id: true },
        });
        // A viatura tem pátio de base: quem inclui peça precisa alcançá-lo.
        await tx.userAccessScope.create({
          data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
        });
        return { tenantId, userId: user.id, roles: [], permissions: [] };
      }));
      const yard = await tx.yard.create({
        data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Base inicial", address: "Rua de teste" },
        select: { id: true },
      });
      const vehicle = await tx.vehicle.create({
        data: { tenant_id: tenantId, plate: "TST1A23", model: "Guincho", base_yard_id: yard.id },
        select: { id: true },
      });
      const order = await tx.maintenanceOrder.create({
        data: { tenant_id: tenantId, vehicle_id: vehicle.id, type: "corretiva", description: "Revisão" },
        select: { id: true },
      });
      const piece = await tx.inventoryItem.create({
        data: { tenant_id: tenantId, sku: slug, name: "Correia", unit: "UN", avg_cost: 5 },
        select: { id: true },
      });
      await tx.stockMovement.create({
        data: { tenant_id: tenantId, item_id: piece.id, type: "entrada", quantidade_sinalizada: count, unit_cost: 5 },
      });
      return { orderId: order.id, stockItemId: piece.id, users };
    });

    // Observa o erro antes de a unidade traduzir a recusa para stock_busy, inclusive na base.
    const inclusionCodes = new AsyncLocalStorage<Set<string>>();
    const observed = new Proxy(db, {
      get(target, property, receiver) {
        if (property !== "$transaction") return Reflect.get(target, property, receiver);
        return new Proxy(target.$transaction, {
          async apply(transaction, _, args) {
            try {
              return await Reflect.apply(transaction, target, args);
            } catch (error) {
              const codes = inclusionCodes.getStore();
              for (const code of databaseErrorCodes(error)) codes?.add(code);
              throw error;
            }
          },
        });
      },
    });
    const service = new MaintenanceOrderService(
      new RlsPrismaMaintenanceOrderRepository(observed),
      { itemUnit: new PrismaMaintenanceItemUnit(observed) },
      new RlsPrismaMaintenanceOrderItemRepository(observed),
    );
    const codesByInclusion = Array.from({ length: count }, () => new Set<string>());
    const results = await Promise.allSettled(Array.from({ length: count }, (_, index) =>
      inclusionCodes.run(codesByInclusion[index]!, () => service.addItemOrReplay(users[index % users.length]!, orderId, {
        item_type: "stock", description: "Correia", stock_item_id: stockItemId,
        quantity: 1, unit_value: 5, client_action_id: randomUUID(),
      })),
    ));
    const refusals = results.flatMap((result, index) => {
      if (result.status === "fulfilled") return [];
      const error: unknown = result.reason;
      const codes = [...new Set([
        ...codesByInclusion[index]!,
        ...databaseErrorCodes(error),
        ...databaseErrorCodes(error instanceof Error ? error.cause : undefined),
      ])];
      return [{ inclusion: index + 1, codes, reason: error instanceof Error ? error.message : String(error) }];
    });
    t.diagnostic(JSON.stringify({ accepted: count - refusals.length, refusals }));
    assert.deepEqual(refusals, []);

    const ids = results.flatMap((result) => result.status === "fulfilled" ? [result.value.item.id] : []);
    assert.equal(new Set(ids).size, count);
    await withTenantRls(db, tenantId, async (tx) => {
      const items = await tx.maintenanceOrderItem.findMany({
        where: { tenant_id: tenantId, maintenance_order_id: orderId, stock_item_id: stockItemId },
        select: { id: true },
      });
      const movements = await tx.stockMovement.findMany({
        where: { tenant_id: tenantId, item_id: stockItemId, source_type: "maintenance_item" },
        select: { source_id: true, quantidade_sinalizada: true },
      });
      const balance = await tx.stockMovement.aggregate({
        where: { tenant_id: tenantId, item_id: stockItemId, custody_type: "base" },
        _sum: { quantidade_sinalizada: true },
      });
      assert.deepEqual(items.map(({ id }) => id).sort(), ids.sort());
      assert.deepEqual(movements.map(({ source_id }) => source_id).sort(), ids);
      assert.ok(movements.every(({ quantidade_sinalizada }) => Number(quantidade_sinalizada) === -1));
      assert.equal(Number(balance._sum.quantidade_sinalizada), 0);
    });
  } finally {
    try {
      await sweepTenant(db, tenantId, []);
    } finally {
      await db.$disconnect();
    }
  }
});
