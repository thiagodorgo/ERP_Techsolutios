import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryAuctionEventRepositoryForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";
import {
  ImpoundService,
  getMemoryImpoundRepositoryForTests,
} from "../src/modules/impound/impound.service.js";
import { AUCTION_FUNNEL_STATUSES, type ImpoundActorContext, type ImpoundStatus } from "../src/modules/impound/impound.types.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { getMemoryVehicleTypeRepositoryForTests } from "../src/modules/vehicle-types/vehicle-types.service.js";

type Reply = { status: number; body: Record<string, unknown> };

async function withApp(run: (base: string) => Promise<void>): Promise<void> {
  const { app } = await import("../src/app.js");
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function request(base: string, method: string, path: string, tenantId: string, actorId: string,
  body?: unknown, permissionList: string | null = "impound:read"): Promise<Reply> {
  const response = await fetch(`${base}/api/v1/impound-processes${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-tenant-id": tenantId,
      "x-user-id": actorId,
      "x-role": "tenant_admin",
      ...(permissionList === null ? {} : { "x-permissions": permissionList }),
      "x-screen-path": "/patios/processos",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

function actor(tenantId: string): ImpoundActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read"] };
}

function scopedActor(tenantId: string): ImpoundActorContext {
  return actor(tenantId);
}

async function seedProcess(tenantId: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  getMemoryImpoundRepositoryForTests().seedProcessForTests({
    id,
    tenantId,
    vehicleUnidentified: true,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade",
    custodySeqHead: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as never);
  return id;
}

async function seedFunnel(tenantId: string) {
  const branchRepo = getMemoryBranchRepositoryForTests();
  const branchA = (await branchRepo.create({ tenantId, name: "Filial A", code: `FA-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const branchB = (await branchRepo.create({ tenantId, name: "Filial B", code: `FB-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const vehicleTypes = getMemoryVehicleTypeRepositoryForTests();
  const typeCar = (await vehicleTypes.create({ tenantId, name: "Automóvel", category: "CAR" })).id;
  const typeBike = (await vehicleTypes.create({ tenantId, name: "Motocicleta", category: "MOTORCYCLE" })).id;

  const auctionRepo = getMemoryAuctionEventRepositoryForTests();
  const seedActor = randomUUID();
  async function withLot(processId: string, typeId: string): Promise<void> {
    const auction = await auctionRepo.create(tenantId, seedActor, randomUUID(), {
      branchId: null,
      name: "Leilão ativo",
      auctionOn: new Date("2026-12-20T00:00:00.000Z"),
      edictOn: null,
      classification: "CONSERVED",
      legacyClassificationLabel: null,
    });
    await auctionRepo.addLot(tenantId, auction.event.id, processId, seedActor, "CONSERVED", null);
  }

  const aEligibleNoLotCar = await seedProcess(tenantId, { status: "AUCTION_ELIGIBLE", branchId: branchA, vehicleTypeId: typeCar });
  const aEligibleNoLotBike = await seedProcess(tenantId, { status: "AUCTION_ELIGIBLE", branchId: branchA, vehicleTypeId: typeBike });
  const aEligibleWithLotCar = await seedProcess(tenantId, { status: "AUCTION_ELIGIBLE", branchId: branchA, vehicleTypeId: typeCar });
  await withLot(aEligibleWithLotCar, typeCar);
  const aPrep = await seedProcess(tenantId, { status: "AUCTION_PREP", branchId: branchA });
  const aLotted = await seedProcess(tenantId, { status: "LOTTED", branchId: branchA });
  const aAuctioned = await seedProcess(tenantId, { status: "AUCTIONED", branchId: branchA });
  const aClosed = await seedProcess(tenantId, { status: "AUCTION_CLOSED", branchId: branchA });
  const aRecycling = await seedProcess(tenantId, { status: "DIRECT_RECYCLING", branchId: branchA });
  await seedProcess(tenantId, { status: "ACTIVE_CUSTODY", branchId: branchA });

  const bEligibleNoLotCar = await seedProcess(tenantId, { status: "AUCTION_ELIGIBLE", branchId: branchB, vehicleTypeId: typeCar });
  const bEligibleWithLotBike = await seedProcess(tenantId, { status: "AUCTION_ELIGIBLE", branchId: branchB, vehicleTypeId: typeBike });
  await withLot(bEligibleWithLotBike, typeBike);
  await seedProcess(tenantId, { status: "AUCTION_PREP", branchId: branchB });
  await seedProcess(tenantId, { status: "LOTTED", branchId: branchB });
  await seedProcess(tenantId, { status: "AUCTIONED", branchId: branchB });
  await seedProcess(tenantId, { status: "AUCTION_CLOSED", branchId: branchB });
  await seedProcess(tenantId, { status: "DIRECT_RECYCLING", branchId: branchB });
  await seedProcess(tenantId, { status: "ACTIVE_CUSTODY", branchId: branchB });

  const noBranchEligibleCar = await seedProcess(tenantId, { status: "AUCTION_ELIGIBLE", vehicleTypeId: typeCar });

  return {
    branchA,
    branchB,
    typeCar,
    typeBike,
    ids: {
      aEligibleNoLotCar,
      aEligibleNoLotBike,
      aEligibleWithLotCar,
      aPrep,
      aLotted,
      aAuctioned,
      aClosed,
      aRecycling,
      bEligibleNoLotCar,
      bEligibleWithLotBike,
      noBranchEligibleCar,
    },
  };
}

function branchReader(branchId: string): UserAccessScopeReader {
  return { listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: branchId }] };
}

function orgReader(): UserAccessScopeReader {
  return { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION", resource_id: null }] };
}

function serviceFor(reader: UserAccessScopeReader): ImpoundService {
  return new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, reader);
}

async function listTotal(service: ImpoundService, tenantId: string, status?: ImpoundStatus): Promise<number> {
  const result = await service.list(scopedActor(tenantId), status
    ? { status, page: "1", limit: "100" }
    : { queue: "auction", page: "1", limit: "100" });
  return result.total;
}

async function funnel(service: ImpoundService, tenantId: string) {
  return service.auctionFunnel(scopedActor(tenantId));
}

test("T-01c0-03 funil do leilão: contagem por etapa e aptos sem leilão iguais à lista, no recorte do ator", async () => {
  const tenantId = randomUUID();
  const world = await seedFunnel(tenantId);

  const org = serviceFor(orgReader());
  const scoped = serviceFor(branchReader(world.branchA));

  const orgFunnel = await funnel(org, tenantId);
  assert.equal(orgFunnel.stages.length, 6);
  for (const stage of orgFunnel.stages) {
    assert.equal(stage.count, await listTotal(org, tenantId, stage.status));
  }
  assert.equal(orgFunnel.total, await listTotal(org, tenantId));
  const orgEligible = await listTotal(org, tenantId, "AUCTION_ELIGIBLE");
  assert.equal(orgEligible, 6, JSON.stringify(orgFunnel.stages));
  const orgWithout = (await org.list(scopedActor(tenantId), { status: "AUCTION_ELIGIBLE", without_auction_lot: "true", page: "1", limit: "100" })).total;
  assert.equal(orgFunnel.eligible_without_lot.total, orgWithout);
  assert.equal(orgWithout, 4);
  const orgByType = orgFunnel.eligible_without_lot.by_vehicle_type;
  assert.deepEqual(orgByType.map((row) => [row.name, row.count]).sort(), [["Automóvel", 3], ["Motocicleta", 1]].sort());
  assert.equal(orgFunnel.eligible_without_lot.total, orgByType.reduce((sum, row) => sum + row.count, 0));

  const scopedFunnel = await funnel(scoped, tenantId);
  const scopedStages = new Map(scopedFunnel.stages.map((stage) => [stage.status, stage.count]));
  assert.equal(scopedStages.get("AUCTION_ELIGIBLE"), 3);
  assert.equal(scopedStages.get("AUCTION_PREP"), 1);
  assert.equal(scopedStages.get("LOTTED"), 1);
  assert.equal(scopedStages.get("AUCTIONED"), 1);
  assert.equal(scopedStages.get("AUCTION_CLOSED"), 1);
  assert.equal(scopedStages.get("DIRECT_RECYCLING"), 1);
  assert.equal(scopedFunnel.total, 8);
  const scopedEligible = await listTotal(scoped, tenantId, "AUCTION_ELIGIBLE");
  assert.equal(scopedEligible, 3);
  const scopedWithout = (await scoped.list(scopedActor(tenantId), { status: "AUCTION_ELIGIBLE", without_auction_lot: "true", page: "1", limit: "100" })).total;
  assert.equal(scopedFunnel.eligible_without_lot.total, scopedWithout);
  assert.equal(scopedWithout, 2);
  assert.deepEqual(scopedFunnel.eligible_without_lot.by_vehicle_type, [
    { vehicle_type_id: world.typeCar, name: "Automóvel", count: 1 },
    { vehicle_type_id: world.typeBike, name: "Motocicleta", count: 1 },
  ]);

  for (const stage of scopedFunnel.stages) {
    assert.equal(stage.count, await listTotal(scoped, tenantId, stage.status));
  }

  await withApp(async (base) => {
    const actorId = randomUUID();
    const routeFunnel = await request(base, "GET", "/auction-funnel", tenantId, actorId);
    assert.equal(routeFunnel.status, 200, JSON.stringify(routeFunnel));
    const body = routeFunnel.body;
    assert.equal((body.stages as Array<{ count: number }>).reduce((sum, stage) => sum + stage.count, 0), body.total);
    assert.equal(body.total, orgFunnel.total);

    const list = await request(base, "GET", "?status=AUCTION_ELIGIBLE&page=1&limit=100", tenantId, actorId);
    assert.equal(list.status, 200, JSON.stringify(list));
    const rows = list.body.items as Array<Record<string, unknown>>;
    const withLot = rows.find((row) => row.id === world.ids.aEligibleWithLotCar);
    assert.ok(withLot);
    assert.equal(withLot.vehicleTypeName, "Automóvel");
    assert.deepEqual(withLot.activeAuctionEvent && (withLot.activeAuctionEvent as Record<string, unknown>).name, "Leilão ativo");

    const denied = await request(base, "GET", "/auction-funnel", tenantId, actorId, undefined, "impound:create");
    assert.equal(denied.status, 403, JSON.stringify(denied));
  });
});
