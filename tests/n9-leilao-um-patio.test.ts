import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryAuctionEventRepository } from "../src/modules/auction/auction.repository.js";
import {
  AuctionEventService, createDefaultAuctionEventService, getMemoryAuctionEventRepositoryForTests,
  type AuctionEligibilityCandidateData,
} from "../src/modules/auction/auction.service.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";
import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";

async function fixture() {
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: ["charging:project"] };
  const branchId = randomUUID();
  const otherBranchId = randomUUID();
  const yardId = randomUUID();
  const otherYardId = randomUUID();
  const enteredAt = new Date(Date.now() - 100 * 86_400_000);
  const candidate = (yardId: string | undefined): AuctionEligibilityCandidateData => ({
    processId: randomUUID(), yardId, authorityId: randomUUID(), branchId, enteredAt, ownerArAt: enteredAt,
    auctionEligibleDay: 60, plate: null, vehicleLabel: null, timezone: "America/Sao_Paulo",
    restrictionAlerts: [], notificationTrailComplete: true, chainOk: true, hasActiveRelease: false,
  });
  const own = candidate(yardId);
  const other = candidate(otherYardId);
  const withoutYard = candidate(undefined);
  const candidates = [other, own, withoutYard];
  const findProcess = async (tenantId: string, id: string) =>
    tenantId === actor.tenantId ? candidates.find(({ processId }) => processId === id) : undefined;
  const repository = new InMemoryAuctionEventRepository(
    async (tenantId, id) => Boolean(await findProcess(tenantId, id)), async () => false,
    async () => true, undefined, undefined, async () => {}, findProcess,
  );
  const auctionOn = new Date(new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10));
  const create = async (branchId: string | null) => (await repository.create(actor.tenantId, actor.userId, randomUUID(), {
    branchId, name: "Leilão", classification: "CONSERVED", legacyClassificationLabel: null, auctionOn, edictOn: null,
  })).event;
  const branch = await create(branchId);
  const global = await create(null);
  const unrelated = await create(otherBranchId);
  const service = (grants: PersistedUserAccessScope[]) => new AuctionEventService(
    repository, { listByUserForTenant: async () => grants }, async () => candidates,
    async (_tenant, _process, asOf) => ({ projectionBalance: "20.00", asOf, asOfSource: "requested" }),
    { listYardBranches: async (ids) => [yardId, otherYardId].filter((id) => ids.includes(id)).map((yardId) => ({ yardId, branchId })) },
  );
  const yard: PersistedUserAccessScope = { scope_type: "YARD", yard_id: yardId };
  const otherYard: PersistedUserAccessScope = { scope_type: "YARD", yard_id: otherYardId };
  const org: PersistedUserAccessScope = { scope_type: "ORGANIZATION" };
  return { actor, branch, global, unrelated, own, other, withoutYard, repository, yard, otherYard, org, service };
}

test("T-N9-montagem: pátio monta no evento da filial e no geral", async () => {
  for (const kind of ["branch", "global"] as const) {
    const f = await fixture();
    const service = f.service([f.yard]);
    const add = (ids: string[]) => service.addLots(f.actor, f[kind].id, { classification: "CONSERVED", process_ids: ids });
    for (const processId of [f.other.processId, f.withoutYard.processId, randomUUID()]) {
      await assert.rejects(add([f.own.processId, processId]), { statusCode: 404, reason: "process_not_found" });
    }
    assert.equal((await f.repository.listLots(f.actor.tenantId, f[kind].id, 0, 10)).total, 0);
    assert.equal((await add([f.own.processId])).created_count, 1);
    assert.equal((await add([f.own.processId])).skipped_count, 1);
  }
});

test("T-N9-misto: autoridade coincidente não substitui o pátio do segundo veículo", async () => {
  const f = await fixture();
  const service = f.service([f.yard, { scope_type: "AUTHORITY", jurisdiction_profile_id: f.other.authorityId }]);
  await assert.rejects(service.addLots(f.actor, f.global.id, {
    process_ids: [f.own.processId, f.other.processId],
  }), { statusCode: 404, reason: "process_not_found" });
  assert.equal((await f.repository.listLots(f.actor.tenantId, f.global.id, 0, 10)).total, 0);
});

test("T-N9-leitura: eventos, lotes e totais por alcance antes da paginação", async () => {
  const f = await fixture();
  await f.repository.addLots(f.actor.tenantId, f.global.id, [f.other.processId, f.own.processId], f.actor.userId, new Map(), { classification: "CONSERVED", legacyLabel: null, mode: "batch" });
  const single = f.service([f.yard]);
  const listed = await single.list(f.actor, { limit: "1" });
  assert.equal(listed.total, 2);
  await assert.rejects(single.get(f.actor, f.unrelated.id), { statusCode: 404, reason: "event_not_found" });
  assert.equal((await single.get(f.actor, f.global.id)).event.id, f.global.id);
  const allEvents = await single.list(f.actor, {});
  assert.equal(allEvents.items.find(({ event }) => event.id === f.global.id)?.lotCount, 1);
  const first = await single.listLots(f.actor, f.global.id, { limit: "1" });
  assert.equal(first.total, 1);
  assert.deepEqual(first.items.map(({ lot }) => lot.processId), [f.own.processId]);
  assert.deepEqual(await single.listLots(f.actor, f.global.id, { limit: "1", page: "2" }), { total: 1, items: [] });
  assert.equal((await f.service([f.yard, f.otherYard]).listLots(f.actor, f.global.id, {})).total, 2);
  assert.equal((await f.service([f.org]).list(f.actor, {})).total, 3);
  assert.equal((await single.summary(f.actor, {})).lots_upcoming, 1);
  await assert.rejects(single.get({ ...f.actor, tenantId: randomUUID() }, f.global.id), { statusCode: 404, reason: "event_not_found" });
});

test("T-N9-aptos: páginas e saldo respeitam os pátios concedidos", async () => {
  const f = await fixture();
  const one = await f.service([f.yard]).listEligible(f.actor, f.global.id, { offset: 0, limit: 1 });
  assert.equal(one.total, 1);
  assert.deepEqual(one.items.map((item) => [item.process_id, item.balance]), [[f.own.processId, "20.00"]]);
  const two = await f.service([f.yard, f.otherYard]).listEligible(f.actor, f.global.id, { offset: 1, limit: 1 });
  assert.equal(two.total, 2);
  assert.deepEqual(two.items.map((item) => item.process_id), [f.own.processId]);
  const whole = await f.service([f.org]).listEligible(f.actor, f.global.id, { offset: 0, limit: 10 });
  assert.equal(whole.total, 3);
});

test("T-N9-evento-escrita: alcance de patio permite montar lote e preserva o controle do cadastro", async () => {
  const f = await fixture();
  const scoped = f.service([f.yard]);
  const body = {
    branch_id: f.branch.branchId,
    name: "Leilao",
    auction_on: f.branch.auctionOn.toISOString().slice(0, 10),
    edict_on: "2026-01-01",
    client_action_id: randomUUID(),
  };
  for (const command of [
    () => scoped.create(f.actor, body),
    () => scoped.update(f.actor, f.branch.id, { name: "Alterado", expectedVersion: 1 }),
    () => scoped.cancel(f.actor, f.branch.id, { reason: "Teste", expectedVersion: 1 }),
  ]) {
    await assert.rejects(command(), { statusCode: 403, reason: "branch_scope_forbidden" });
  }
  await assert.rejects(scoped.publish(f.actor, f.branch.id, { expected_version: 1, edict_on: body.auction_on }),
    { statusCode: 404, reason: "event_not_found" });
  const event = await scoped.get(f.actor, f.branch.id);
  assert.equal(event.event.version, 1);
  assert.equal(event.event.status, "DRAFT");
  assert.equal((await scoped.addLots(f.actor, f.branch.id, { classification: "CONSERVED", process_ids: [f.own.processId] })).created_count, 1);
});

test("T-N9-admin-sem-concessao: administrador em memória lista, abre e cria evento", async () => {
  const service = await createDefaultAuctionEventService();
  const repository = getMemoryAuctionEventRepositoryForTests();
  const actor: AuctionActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"], permissions: [] };
  const auctionOn = new Date(new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10));
  const { event } = await repository.create(actor.tenantId, actor.userId, randomUUID(), {
    branchId: null, name: "Leilão existente", classification: "CONSERVED",
    legacyClassificationLabel: null, auctionOn, edictOn: null,
  });

  const branch = await getMemoryBranchRepositoryForTests().create({
    tenantId: actor.tenantId, name: "Filial do evento", code: "LEILAO", kind: "FILIAL", status: "active",
  });
  const failureReason = (error: { reason?: string }) => error.reason;
  const outcomes = [
    await service.list(actor, {}).then(({ total }) => total, failureReason),
    await service.get(actor, event.id).then((detail) => detail.event.id, failureReason),
    await service.create(actor, {
      name: "Novo leilão", auction_on: auctionOn.toISOString().slice(0, 10), client_action_id: randomUUID(),
      branch_id: branch.id, edict_on: "2026-01-01",
    }).then(({ created }) => created, failureReason),
  ];
  assert.deepEqual(outcomes, [1, event.id, true]);
});
