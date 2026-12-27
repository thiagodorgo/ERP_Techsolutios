import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import { RlsPrismaProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle-prisma.repository.js";
import { RlsPrismaTowDriverRepository } from "../src/modules/tow-drivers/tow-driver-prisma.repository.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const actorId = "10000000-0000-4000-8000-000000000002";
const yardId = "10000000-0000-4000-8000-000000000003";
const supplierId = "10000000-0000-4000-8000-000000000004";
const recordId = "10000000-0000-4000-8000-000000000005";
const targetUserId = "10000000-0000-4000-8000-000000000006";
const actorReach = { ...resolveUserAccessScope([]), organizationWide: true };
const readable = { organizationWide: true, branchIds: new Set<string>(), includesGlobal: true };
const common = { tenantId, actorReach, readable };
const audit = { createdBy: actorId, updatedBy: actorId };
const date = new Date("2027-01-01T00:00:00Z");

function fixture(allowed: boolean, active = true) {
  const events: string[] = [];
  const yard = { id: yardId, branch_id: null, active };
  const record = {
    id: recordId, tenant_id: tenantId, yard_id: yardId, branch_id: null,
    supplier_id: supplierId, plate: "ABC1D23", kind: "MUNK", is_active: true,
    authorized_until: date, created_at: date, updated_at: date,
  };
  const write = () => {
    events.push("write");
    return record;
  };
  const tx = {
    $executeRaw: async () => { events.push("rls"); },
    $queryRaw: async (parts: TemplateStringsArray) => {
      const sql = parts.join("?");
      if (sql.includes("FROM users")) {
        assert.match(sql, /FOR SHARE/i);
        events.push("user-lock");
        return [{ id: actorId }];
      }
      if (sql.includes("FROM yards")) {
        assert.match(sql, /FOR SHARE/i);
        events.push("yard-lock");
        return !active && /\bAND\s+(?:\w+\.)?active\b/i.test(sql) ? [] : [yard];
      }
      events.push("record-lock");
      return [record];
    },
    userAccessScope: {
      findMany: async () => {
        events.push("scope");
        return allowed ? [{ id: actorId, scope_type: "ORGANIZATION" }] : [];
      },
    },
    user: { findFirst: async () => ({ branch_id: null }) },
    userRoleAssignment: { count: async () => 0 },
    yard: { findFirst: async () => yard, findMany: async () => [yard] },
    supplier: { findFirst: async () => ({ id: supplierId }) },
    towDriver: {
      findFirst: async ({ where }: Prisma.TowDriverFindFirstArgs) => where?.user_id ? null : record,
      create: async () => write(),
      updateManyAndReturn: async () => [write()],
    },
    providerVehicle: {
      findFirst: async () => record,
      findMany: async () => [],
      create: async () => write(),
      updateManyAndReturn: async () => [write()],
    },
  };
  const root = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(tx),
  } as unknown as PrismaClient;
  return {
    vehicle: new RlsPrismaProviderVehicleRepository(root),
    driver: new RlsPrismaTowDriverRepository(root),
    tx,
    events,
  };
}

const doors = [
  ["reboque create", ({ vehicle }: ReturnType<typeof fixture>) =>
    vehicle.create({ ...common, ...audit, actorUserId: actorId, supplierId, yardId, plate: "ABC1D23", kind: "MUNK", authorizedUntil: date })],
  ["reboque update", ({ vehicle }: ReturnType<typeof fixture>) =>
    vehicle.update({ ...common, ...audit, actorUserId: actorId, vehicleId: recordId })],
  ["guincheiro create", ({ driver }: ReturnType<typeof fixture>) =>
    driver.create({ ...common, ...audit, supplierId, yardId, fullName: "Guincheiro" })],
  ["guincheiro linkUserToDriver", ({ driver }: ReturnType<typeof fixture>) =>
    driver.linkUserToDriver({ ...common, ...audit, userId: targetUserId, supplierId, yardId, fullName: "Guincheiro" })],
  ["guincheiro update", ({ driver }: ReturnType<typeof fixture>) =>
    driver.update({ ...common, ...audit, driverId: recordId })],
] as const;

for (const [name, write] of doors) {
  test(`T-F10tx ${name} recusa concessão retirada com zero escritas`, async () => {
    const db = fixture(false);
    await assert.rejects(() => write(db), { statusCode: 403, reason: "branch_scope_forbidden" });
    assert.deepEqual(db.events.slice(0, 3), ["rls", "user-lock", "yard-lock"]);
    assert.ok(db.events.includes("scope"));
    assert.ok(!db.events.includes("write"));
  });

  test(`T-F10tx ${name} usa a mesma transação e trava pátio antes da escrita`, async () => {
    const db = fixture(true);
    assert.ok(await write(db));
    assert.deepEqual(db.events.slice(0, 3), ["rls", "user-lock", "yard-lock"]);
    assert.ok(db.events.indexOf("scope") > db.events.indexOf("yard-lock"));
    assert.equal(db.events.at(-1), "write");
    const recordLock = db.events.indexOf("record-lock");
    if (recordLock !== -1) assert.ok(recordLock > db.events.indexOf("yard-lock"));
  });

  test(`T-F10tx ${name} recusa pátio inativo com zero escritas`, async () => {
    const db = fixture(true, false);
    await assert.rejects(() => write(db), { statusCode: 404, reason: "yard_not_found" });
    assert.ok(db.events.includes("yard-lock"));
    assert.ok(!db.events.includes("write"));
  });
}

test("T-F10tx guincheiro update mantém a checagem recebida na mesma transação", async () => {
  const db = fixture(true);
  await db.driver.update({ ...common, ...audit, driverId: recordId }, async (current, tx) => {
    assert.equal(current.id, recordId);
    assert.equal(tx, db.tx);
    assert.ok(db.events.includes("record-lock"));
    db.events.push("check");
  });
  assert.deepEqual(db.events.slice(-2), ["check", "write"]);
});
