import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { deriveBusinessDate } from "../src/config/business-time.js";
import { AuctionEventService, getMemoryAuctionEventRepositoryForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";

function addDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function dateObj(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

function actor(tenantId: string): AuctionActorContext {
  return { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["auction:manage", "impound:read", "screen:patios.auctions"] };
}

function branchReader(branchId: string): UserAccessScopeReader {
  return { listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: branchId }] };
}

async function seedProcess(tenantId: string, overrides: Record<string, unknown> = {}) {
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

async function seedBranches(tenantId: string) {
  const repo = getMemoryBranchRepositoryForTests();
  const branchA = (await repo.create({ tenantId, name: "Filial A", code: `FA-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const branchB = (await repo.create({ tenantId, name: "Filial B", code: `FB-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  return { branchA, branchB };
}

test("T-01c0-FX-1 resumo restrito à filial A não expõe evento nem filial da filial B", async () => {
  const tenantId = randomUUID();
  const repo = getMemoryAuctionEventRepositoryForTests();
  const { branchA, branchB } = await seedBranches(tenantId);
  const seedActor = randomUUID();
  const today = deriveBusinessDate(new Date());

  const eventB = await repo.create(tenantId, seedActor, randomUUID(), {
    branchId: branchB,
    name: "Oculto B",
    auctionOn: dateObj(today),
    edictOn: null,
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  const eventA = await repo.create(tenantId, seedActor, randomUUID(), {
    branchId: branchA,
    name: "Visível A",
    auctionOn: dateObj(addDays(today, 1)),
    edictOn: null,
    classification: "SCRAP",
    legacyClassificationLabel: null,
  });

  const service = new AuctionEventService(repo, branchReader(branchA));
  const summary = await service.summary(actor(tenantId), { month: today.slice(0, 7) });

  assert.equal(summary.active, 1);
  assert.equal(summary.next_event?.id, eventA.event.id);
  assert.deepEqual(summary.branches.map((row) => row.id), [branchA]);
  assert.equal(summary.branches.some((row) => row.id === branchB || row.name === "Filial B"), false);
});

test("T-01c0-FX-2 situation=passed em memória aplica filial e data depois do status", async () => {
  const tenantId = randomUUID();
  const repo = getMemoryAuctionEventRepositoryForTests();
  const { branchA, branchB } = await seedBranches(tenantId);
  const seedActor = randomUUID();
  const today = deriveBusinessDate(new Date());

  const passedA = await repo.create(tenantId, seedActor, randomUUID(), {
    branchId: branchA,
    name: "Passado A",
    auctionOn: dateObj(addDays(today, -1)),
    edictOn: null,
    classification: "SCRAP",
    legacyClassificationLabel: null,
  });
  await repo.publish(tenantId, passedA.event.id, seedActor, new Date());
  const passedB = await repo.create(tenantId, seedActor, randomUUID(), {
    branchId: branchB,
    name: "Passado B",
    auctionOn: dateObj(addDays(today, -2)),
    edictOn: null,
    classification: "SCRAP",
    legacyClassificationLabel: null,
  });
  await repo.publish(tenantId, passedB.event.id, seedActor, new Date());

  const service = new AuctionEventService(repo, {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  });
  const byBranch = await service.list(actor(tenantId), { situation: "passed", branch_id: branchA });
  assert.deepEqual(byBranch.items.map((row) => row.event.id), [passedA.event.id]);

  const fromToday = await service.list(actor(tenantId), { situation: "passed", auction_on_from: today });
  assert.deepEqual(fromToday.items, []);
});

test("T-01c0-FX-3 publicar evento da filial B por ator da filial A devolve 404 e não escreve", async () => {
  const tenantId = randomUUID();
  const repo = getMemoryAuctionEventRepositoryForTests();
  const { branchA, branchB } = await seedBranches(tenantId);
  const seedActor = randomUUID();
  const today = deriveBusinessDate(new Date());

  const eventB = await repo.create(tenantId, seedActor, randomUUID(), {
    branchId: branchB,
    name: "Evento B",
    auctionOn: dateObj(addDays(today, 5)),
    edictOn: null,
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  await repo.addLot(tenantId, eventB.event.id, await seedProcess(tenantId), seedActor, "CONSERVED", null);

  const service = new AuctionEventService(repo, branchReader(branchA));
  const err404 = (error: unknown) => (error as { statusCode?: number }).statusCode === 404;

  await assert.rejects(service.publish(actor(tenantId), eventB.event.id, { expectedVersion: 1, edict_on: addDays(today, 5) }), err404);
  const after = await repo.get(tenantId, eventB.event.id);
  assert.equal(after?.status, "DRAFT");
  assert.equal(after?.version, 1);
  assert.equal((await repo.changes(tenantId, eventB.event.id)).length, 1);
});
