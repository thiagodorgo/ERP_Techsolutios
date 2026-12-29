import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import type { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { readEffectiveReachInTx } from "../src/modules/core-saas/access-scope/effective-reach.js";
import { PrismaProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle-prisma.repository.js";
import { PrismaTowDriverRepository } from "../src/modules/tow-drivers/tow-driver-prisma.repository.js";

function barrier() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return { ready, release };
}

async function fixture(t: TestContext) {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL deve apontar para o Postgres descartável do CI");
  const client = createPrismaClient(url);
  let tenantId: string | undefined;
  t.after(async () => {
    try {
      if (!tenantId) return;
      const tenant_id = tenantId;
      await withTenantRls(client, tenant_id, async (tx) => {
        await tx.towDriver.deleteMany({ where: { tenant_id } });
        await tx.providerVehicle.deleteMany({ where: { tenant_id } });
        await tx.userAccessScope.deleteMany({ where: { tenant_id } });
        await tx.supplier.deleteMany({ where: { tenant_id } });
        await tx.yard.deleteMany({ where: { tenant_id } });
        await tx.user.deleteMany({ where: { tenant_id } });
        await tx.branch.deleteMany({ where: { tenant_id: tenant_id } });
        await tx.tenant.delete({ where: { id: tenant_id } });
      });
    } finally {
      await client.$disconnect();
    }
  });

  const slug = `f10tx-${randomUUID()}`;
  const tenant = await client.tenant.create({ data: { name: slug, slug } });
  tenantId = tenant.id;
  const tenant_id = tenant.id;
  const transact = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => withTenantRls(client, tenant_id, work);
  const data = await transact(async (tx) => {
    const user = await tx.user.create({ data: { tenant_id, name: "Ator", email: `${slug}@example.test` } });
    await tx.userAccessScope.create({
      data: { tenant_id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
    });
    const supplier = await tx.supplier.create({ data: { tenant_id, name: "Prestador F10" } });
    const firstYard = await tx.yard.create({ data: { tenant_id, branch_id: await insertFilialSql(tx, tenant_id), name: "Pátio A", address: "Rua A" } });
    const secondYard = await tx.yard.create({ data: { tenant_id, branch_id: await insertFilialSql(tx, tenant_id), name: "Pátio B", address: "Rua B" } });
    const actorReach = await readEffectiveReachInTx(tx, { tenantId: tenant_id, userId: user.id });
    assert.equal(actorReach.organizationWide, true);
    return { user, supplier, firstYard, secondYard, actorReach };
  });
  const common = {
    tenantId: tenant_id,
    actorReach: data.actorReach,
    readable: { organizationWide: true, includesGlobal: true, branchIds: new Set<string>() },
  };
  const vehicleInput = {
    ...common, actorUserId: data.user.id, supplierId: data.supplier.id, yardId: data.firstYard.id,
    plate: "FTR1A00", kind: "RAMPA" as const, authorizedUntil: new Date("2030-01-01T00:00:00Z"),
  };

  async function changeBeforeWrite<T>(
    change: (tx: Prisma.TransactionClient) => Promise<unknown>,
    write: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    const writerReady = barrier();
    const changeCommitted = barrier();
    const pending = transact(async (tx) => {
      writerReady.release();
      await changeCommitted.ready;
      return write(tx);
    });
    try {
      await Promise.race([writerReady.ready, pending]);
      await transact(change);
    } finally {
      changeCommitted.release();
      await pending.catch(() => undefined);
    }
    return pending;
  }

  return { ...data, common, vehicleInput, transact, changeBeforeWrite };
}

test("T-F10tx-DB-REVOGA concessão retirada antes da gravação deixa zero guincheiros", { timeout: 20_000 }, async (t) => {
  const db = await fixture(t);
  await assert.rejects(
    db.changeBeforeWrite(
      (tx) => tx.userAccessScope.deleteMany({ where: { tenant_id: db.common.tenantId, user_id: db.user.id } }),
      (tx) => new PrismaTowDriverRepository(tx).create({
        ...db.common, createdBy: db.user.id, supplierId: db.supplier.id, yardId: db.firstYard.id, fullName: "Condutor",
      }),
    ),
    { statusCode: 403, reason: "branch_scope_forbidden" },
  );
  assert.equal(await db.transact((tx) => tx.towDriver.count({ where: { tenant_id: db.common.tenantId } })), 0);
});

test("T-F10tx-DB-PATIO pátio desativado antes da gravação deixa zero reboques", { timeout: 20_000 }, async (t) => {
  const db = await fixture(t);
  await assert.rejects(
    db.changeBeforeWrite(
      (tx) => tx.yard.updateMany({ where: { tenant_id: db.common.tenantId, id: db.firstYard.id }, data: { active: false } }),
      (tx) => new PrismaProviderVehicleRepository(tx).create(db.vehicleInput),
    ),
    { statusCode: 404, reason: "yard_not_found" },
  );
  assert.equal(await db.transact((tx) => tx.providerVehicle.count({ where: { tenant_id: db.common.tenantId } })), 0);
});

test("T-F10tx-DB-CRUZADOS duas edições cruzam os pátios e confirmam", { timeout: 20_000 }, async (t) => {
  const db = await fixture(t);
  const [first, second] = await db.transact(async (tx) => {
    const repo = new PrismaProviderVehicleRepository(tx);
    const first = await repo.create(db.vehicleInput);
    const second = await repo.create({ ...db.vehicleInput, plate: "FTR1A01", yardId: db.secondYard.id });
    return [first, second] as const;
  });
  const firstReady = barrier();
  const secondReady = barrier();
  const move = (vehicleId: string, yardId: string, ready: ReturnType<typeof barrier>, other: ReturnType<typeof barrier>) =>
    db.transact(async (tx) => {
      ready.release();
      await other.ready;
      return new PrismaProviderVehicleRepository(tx).update({ ...db.common, actorUserId: db.user.id, vehicleId, yardId });
    });
  const updated = await Promise.all([
    move(first.id, db.secondYard.id, firstReady, secondReady),
    move(second.id, db.firstYard.id, secondReady, firstReady),
  ]);
  assert.deepEqual(updated.map((vehicle) => vehicle?.yardId), [db.secondYard.id, db.firstYard.id]);
  const persisted = await db.transact((tx) => tx.providerVehicle.findMany({ where: { tenant_id: db.common.tenantId } }));
  const yardById = new Map(persisted.map((row) => [row.id, row.yard_id]));
  assert.equal(yardById.get(first.id), db.secondYard.id);
  assert.equal(yardById.get(second.id), db.firstYard.id);
});
