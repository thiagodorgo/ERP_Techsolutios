import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { PrismaFuelLogUnitOfWork } from "../src/modules/fuel-logs/fuel-log-unit.js";
import { insufficientBalanceError, InventoryError } from "../src/modules/inventory/inventory.types.js";
import { PrismaMaintenanceOrderItemRepository } from "../src/modules/maintenance-orders/maintenance-order-item-prisma.repository.js";
import { PrismaMaintenanceItemUnit } from "../src/modules/maintenance-orders/maintenance-order-item-unit.js";
import { InMemoryMaintenanceOrderRepository } from "../src/modules/maintenance-orders/maintenance-order.repository.js";
import { MaintenanceOrderService } from "../src/modules/maintenance-orders/maintenance-order.service.js";

const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
const vehicleId = randomUUID();
const stockItemId = randomUUID();
const now = new Date("2026-01-01T10:00:00Z");
const tooBusy = { code: "P2028" };
const deadlock = { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "40P01" } } } };

type Row = {
  id: string;
  client_action_id?: string;
  tenant_id: string;
};

function harness(afterWork: (attempt: number, advance: (ms: number) => void) => void = () => {}) {
  let elapsed = 0;
  const waits: number[] = [];
  const clock = {
    now: () => elapsed,
    random: () => 0.5,
    sleep: async (delay: number) => { waits.push(delay); elapsed += delay; },
  };
  const committed: Row[] = [];
  const movements: { source_id: string; quantidade_sinalizada: number }[] = [];
  const attempts: { started: number; options?: { maxWait: number; timeout: number }; writes: number; steps: string[] }[] = [];
  const db = {
    maintenanceOrderItem: {
      findFirst: async ({ where }: { where: Pick<Row, "tenant_id" | "client_action_id"> }) =>
        committed.find((row) => row.tenant_id === where.tenant_id && row.client_action_id === where.client_action_id),
    },
    async $transaction<T>(
      work: (tx: unknown) => Promise<T>,
      options?: { maxWait: number; timeout: number },
    ): Promise<T> {
      const staged: Row[] = [];
      const stagedMovements: typeof movements = [];
      const attempt = { started: elapsed, options, writes: 0, steps: [] as string[] };
      attempts.push(attempt);
      let active = true;
      let tenantContextSet = false;
      const create = async ({ data }: { data: Row }) => {
        assert.ok(active, "a gravação precisa de uma transação ativa");
        assert.ok(tenantContextSet, "cada transação precisa do contexto da organização");
        attempt.steps.push("insert");
        if (data.client_action_id && committed.some((row) => row.client_action_id === data.client_action_id)) {
          throw { code: "P2002", meta: { target: ["tenant_id", "client_action_id"] } };
        }
        const row = { is_active: true, created_at: now, updated_at: now, deleted_at: null, ...data };
        staged.push(row);
        attempt.writes += 1;
        return row;
      };
      try {
        const result = await work({
          $executeRaw: async (_sql: TemplateStringsArray, tenantId: string) => {
            assert.equal(tenantId, actor.tenantId);
            tenantContextSet = true;
          },
          $queryRaw: async (sql: TemplateStringsArray, tenantId: string, targetId: string) => {
            assert.ok(tenantContextSet);
            assert.equal(tenantId, actor.tenantId);
            const text = sql.join("?");
            if (/maintenance_orders.*FOR NO KEY UPDATE/s.test(text)) {
              // G2 — a unidade trava a ordem e relê a situação na transação antes de qualquer escrita de item.
              attempt.steps.push("order");
              return [{ status: "agendada" }];
            }
            assert.match(text, /inventory_items.*FOR UPDATE/s);
            assert.equal(targetId, stockItemId);
            attempt.steps.push("lock");
            return [{ id: targetId, tenant_id: tenantId }];
          },
          tenant: { findUniqueOrThrow: async () => ({ modules: [] }) },
          maintenanceOrderItem: { create },
          fuelLog: { create },
          inventoryItem: { findFirst: async () => ({ id: stockItemId, tenant_id: actor.tenantId }) },
          stockMovement: {
            findFirst: async () => undefined,
            aggregate: async () => ({
              _sum: { quantidade_sinalizada: 1 + movements.reduce((sum, row) => sum + row.quantidade_sinalizada, 0) },
            }),
            create: async ({ data }: { data: (typeof movements)[number] }) => {
              attempt.steps.push("debit");
              stagedMovements.push(data);
              return { id: randomUUID(), created_at: now, ...data };
            },
          },
        });
        afterWork(attempts.length, (ms) => { elapsed += ms; });
        committed.push(...staged);
        movements.push(...stagedMovements);
        return result;
      } finally {
        active = false;
      }
    },
  } as unknown as PrismaClient;
  return { db, clock, waits, attempts, committed, movements };
}

const orderId = randomUUID();
const writers = {
  oficina: ({ db, clock }: ReturnType<typeof harness>) => new PrismaMaintenanceItemUnit(db, clock).run(actor, orderId, (items) =>
    items.create({
      id: randomUUID(), tenantId: actor.tenantId, maintenanceOrderId: orderId,
      itemType: "stock", description: "Correia", unitValue: 5, quantity: 1,
    }),
  ),
  abastecimento: ({ db, clock }: ReturnType<typeof harness>) => new PrismaFuelLogUnitOfWork(db, clock).run(actor, (unit) =>
    unit.fuelLogs.create({
      id: randomUUID(), tenantId: actor.tenantId, vehicleId, fueledAt: now,
      fuelType: "diesel", liters: 1, totalValue: 5, odometer: 100, stationType: "internal",
    }),
  ),
};

for (const [name, write] of Object.entries(writers)) {
  test(`N8-T1 · ${name}: dois transitórios reabrem a transação inteira e só um efeito confirma`, async () => {
    const h = harness((attempt) => {
      if (attempt === 1) throw tooBusy;
      if (attempt === 2) throw deadlock;
    });
    const result = await write(h);

    assert.deepEqual(h.attempts.map(({ writes }) => writes), [1, 1, 1]);
    assert.deepEqual(h.committed.map(({ id }) => id), [result.id]);
    assert.deepEqual(h.waits, [30, 60]);
  });

  test(`N8-T2 · ${name}: sempre transitório termina em 503 na quarta tentativa`, async () => {
    const error = { code: "P2024" };
    const h = harness(() => { throw error; });

    await assert.rejects(() => write(h), (thrown) =>
      thrown instanceof InventoryError && thrown.statusCode === 503 && thrown.reason === "stock_busy" && thrown.cause === error,
    );
    assert.equal(h.attempts.length, 4);
    assert.equal(h.waits.length, 3);
    assert.deepEqual(h.committed, []);
  });

  test(`N8-T3 · ${name}: saldo insuficiente sai na primeira tentativa`, async () => {
    const error = insufficientBalanceError(0);
    const h = harness((attempt) => { if (attempt === 1) throw error; });

    await assert.rejects(() => write(h), (thrown) => thrown === error);
    assert.equal(h.attempts.length, 1);
    assert.deepEqual(h.waits, []);
    assert.deepEqual(h.committed, []);
  });

  test(`N8-T5 · ${name}: o orçamento de 8 s inclui conexão, transação e espera`, async () => {
    const h = harness((attempt, advance) => {
      advance(attempt === 1 ? 7_900 : 50);
      throw tooBusy;
    });

    await assert.rejects(() => write(h), { statusCode: 503, reason: "stock_busy" });
    assert.equal(h.attempts.length, 2);
    assert.equal(h.waits.length, 1);
    for (const { started, options } of h.attempts) {
      assert.ok(options && options.maxWait > 0 && options.timeout > 0);
      assert.ok(started + options.maxWait + options.timeout <= 8_000);
    }
    assert.deepEqual(h.committed, []);
  });
}

test("N8-T4 · oficina trava antes da FK e a mesma ação relê o vencedor após consumir a última peça", async () => {
  const h = harness();
  const orders = new InMemoryMaintenanceOrderRepository();
  const order = await orders.create({
    tenantId: actor.tenantId, vehicleId, type: "corretiva", status: "agendada", description: "Revisão",
  });
  const items = new PrismaMaintenanceOrderItemRepository(h.db);
  let missInitialRead = false;
  const findByClientAction = items.findByClientAction.bind(items);
  items.findByClientAction = async (tenantId, key) => {
    if (missInitialRead) {
      missInitialRead = false;
      return undefined;
    }
    return findByClientAction(tenantId, key);
  };
  const service = new MaintenanceOrderService(orders, { itemUnit: new PrismaMaintenanceItemUnit(h.db, h.clock) }, items);
  const body = {
    client_action_id: randomUUID(), item_type: "stock", stock_item_id: stockItemId,
    description: "Correia", unit_value: 5, quantity: 1,
  };
  const first = await service.addItemOrReplay(actor, order.id, body);
  missInitialRead = true;
  const replay = await service.addItemOrReplay(actor, order.id, body);

  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(replay.item.id, first.item.id);
  assert.deepEqual(h.committed.map(({ id }) => id), [first.item.id]);
  assert.deepEqual(h.attempts.map(({ writes }) => writes), [1, 0]);
  assert.deepEqual(h.attempts.map(({ steps }) => steps), [["order", "lock", "insert", "lock", "debit"], ["order", "lock", "insert"]]);
  assert.deepEqual(h.movements.map(({ source_id, quantidade_sinalizada }) => [source_id, quantidade_sinalizada]), [[first.item.id, -1]]);
  assert.deepEqual(h.waits, []);
});
