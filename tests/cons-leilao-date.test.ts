import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
const { auctionDateReasons } = await import("../src/modules/auction/auction-date-eligibility.js");
const { InMemoryAuctionEventRepository } = await import("../src/modules/auction/auction.repository.js");
const { getMemoryAuctionRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
const { seedEligibleProcess } = await import("./helpers/auction-eligible-memory.js");
const { getMemoryAuctionEventRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
const { AuctionResultDifferenceService } = await import("../src/modules/auction/auction-result-difference.service.js");
const { InMemoryAuctionReturnRepository } = await import("../src/modules/auction/auction-return.repository.js");
const { resolveUserAccessScope } = await import("../src/modules/core-saas/access-scope/user-access-scope.js");

test("D8: prazo na data do leilão respeita AR, entrada, piso federal e perfil maior", () => {
  const base = { enteredAt: new Date("2026-12-01T12:00:00Z"), ownerArAt: new Date("2026-12-31T12:00:00Z"), auctionEligibleDay: 60 };
  const now = new Date("2026-12-31T12:00:00Z");
  assert.deepEqual(auctionDateReasons(base, "2027-01-29", "UTC", now), ["deadline_not_reached"]);
  assert.deepEqual(auctionDateReasons(base, "2027-01-30", "UTC", now), []);
  assert.deepEqual(auctionDateReasons({ ...base, auctionEligibleDay: 90 }, "2027-01-30", "UTC", now), ["deadline_not_reached"]);
  assert.deepEqual(auctionDateReasons({ ...base, auctionEligibleDay: 0 }, "2027-01-29", "UTC", now), ["deadline_not_reached"]);
  assert.deepEqual(auctionDateReasons({ ...base, enteredAt: undefined }, "2027-01-30", "UTC", now), ["deadline_not_reached"]);
});

test("D8: registrar venda sem AR no cadastro não é barrado pelo prazo; mudar a data sem AR continua recusado", () => {
  const semAr = { enteredAt: new Date("2026-12-01T12:00:00Z"), auctionEligibleDay: 60 };
  const now = new Date("2026-12-31T12:00:00Z");
  assert.deepEqual(auctionDateReasons(semAr, "2026-12-30", "UTC", now), []);
  assert.deepEqual(auctionDateReasons(semAr, "2027-01-30", "UTC", now, false), ["owner_notice_missing"]);
  assert.deepEqual(auctionDateReasons({ ...semAr, ownerArAt: new Date("2026-12-20T12:00:00Z") }, "2026-12-30", "UTC", now), ["deadline_not_reached"]);
});

test("D8: mudança inválida recusa 409, preserva data, versão, histórico e todos os lotes", async () => {
  const tenantId = randomUUID(), actorId = randomUUID();
  const processId = await seedEligibleProcess(tenantId);
  const process = (await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId))!;
  getMemoryImpoundRepositoryForTests().seedProcessForTests({ ...process, vehicleUnidentified: false, vehiclePlate: "SYN1A11" });
  getMemoryAuctionRepositoryForTests().setAuctionProfileForTests(tenantId, process.profileId, {
    scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 200,
  });
  const repo = new InMemoryAuctionEventRepository(async () => true, async () => false, async () => true);
  const fields = { name: "Leilão de teste", branchId: null, auctionOn: new Date(Date.now() + 220 * 86400000), edictOn: null, classification: "CONSERVED" as const, legacyClassificationLabel: null };
  const { event } = await repo.create(tenantId, actorId, randomUUID(), fields);
  await repo.addLot(tenantId, event.id, processId, actorId, "CONSERVED", null);
  const before = structuredClone(await repo.listLots(tenantId, event.id, 0, 100));
  await assert.rejects(repo.update(tenantId, event.id, actorId, 1, { ...fields, auctionOn: new Date(Date.now() + 86400000) }, null),
    (error: unknown) => {
      const refused = error as { statusCode: number; reason: string; message: string; items: { process_id: string; plate: string }[] };
      assert.equal(refused.statusCode, 409);
      assert.equal(refused.reason, "auction_date_not_eligible");
      assert.equal(refused.items[0]?.process_id, processId);
      assert.equal(refused.items[0]?.plate, "SYN1A11");
      assert.match(refused.message, /SYN1A11/);
      return true;
    });
  assert.equal((await repo.get(tenantId, event.id))?.version, 1);
  assert.equal((await repo.get(tenantId, event.id))?.auctionOn.getTime(), fields.auctionOn.getTime());
  assert.equal((await repo.changes(tenantId, event.id)).length, 1);
  assert.deepEqual(await repo.listLots(tenantId, event.id, 0, 100), before);
  const next = await repo.update(tenantId, event.id, actorId, 1, { ...fields, auctionOn: new Date(Date.now() + 230 * 86400000) }, null);
  assert.equal(next.version, 2);
});

// Mesma preparação para recusa e venda: só o prazo do perfil muda, porque o regime do processo não muda depois de lido.
async function lottedSaleSample(auctionEligibleDay: number) {
  const tenantId = randomUUID(), actorId = randomUUID();
  const processId = await seedEligibleProcess(tenantId);
  const impound = getMemoryImpoundRepositoryForTests();
  const repo = getMemoryAuctionRepositoryForTests();
  const process = (await impound.findProcessById(tenantId, processId))!;
  repo.setAuctionProfileForTests(tenantId, process.profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay });
  impound.seedProcessForTests({ ...process, status: "AUCTION_ELIGIBLE" });
  const auctionOn = new Date(Date.now() - 86400000);
  const events = getMemoryAuctionEventRepositoryForTests();
  const { event } = await events.create(tenantId, actorId, randomUUID(), { name: "Leilão sintético", branchId: null, auctionOn, edictOn: null, classification: "CONSERVED", legacyClassificationLabel: null });
  await events.addLot(tenantId, event.id, processId, actorId, "CONSERVED", null);
  await repo.registerEdictAtomic({ tenantId, processId, roundNumber: 1, actorId, occurredAt: new Date() });
  repo.mutateEdictForTests(tenantId, processId, 1, { conduct: "AUCTIONEER", status: "LOTTED", eventId: event.id });
  impound.seedProcessForTests({ ...(await impound.findProcessById(tenantId, processId))!, status: "LOTTED" });
  const sale = { tenantId, processId, actorId, eventId: event.id, roundNumber: 1, expectedFrom: "LOTTED" as const, soldAmount: "100.00", allowExternalSale: true, occurredAt: new Date() };
  return { tenantId, actorId, processId, impound, repo, process, auctionOn, event, sale };
}

test("D8: lançamento e venda de leiloeiro recusam prazo insuficiente sem gravar estado", async () => {
  const { tenantId, actorId, processId, impound, repo, process, auctionOn, event, sale } = await lottedSaleSample(200);
  const before = structuredClone(await repo.getState(tenantId, processId));
  await assert.rejects(repo.recordSaleAtomic(sale), { reason: "auction_date_not_eligible", statusCode: 409 });
  assert.deepEqual(await repo.getState(tenantId, processId), before);
  assert.equal((await impound.findProcessById(tenantId, processId))?.status, "LOTTED");
  const returns = new InMemoryAuctionReturnRepository();
  returns.events.set(event.id, { id: event.id, tenantId, name: event.name, branchId: null, auctionOn: auctionOn.toISOString().slice(0, 10), status: "PUBLISHED" });
  const itemId = randomUUID();
  returns.items.push({ tenantId, eventId: event.id, itemId, lotId: itemId, processId, yardId: process.yardId ?? null, lotNumber: "1", plate: null, vehicle: null, roundNumber: 1 });
  await assert.rejects(returns.launch({ tenantId, eventId: event.id, itemId, actorId, clientActionId: randomUUID(), saleAmount: "100.00", scope: resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]) }), { reason: "auction_date_not_eligible", statusCode: 409 });
  assert.equal((await returns.listItems(tenantId, event.id))[0]?.entry, undefined);
  // Com o prazo atendido, a mesma preparação precisa efetivar a venda: a recusa acima é só pelo prazo.
  const eligible = await lottedSaleSample(60);
  assert.equal((await eligible.repo.recordSaleAtomic(eligible.sale)).status, "AUCTIONED");
});

test("D8: corrigir o resultado de sem lance para vendido confere o mesmo prazo legal da venda", async () => {
  for (const [days, allowed] of [[200, false], [60, true]] as const) {
    const f = await lottedSaleSample(days);
    f.repo.seedAttemptForTests({
      id: randomUUID(), tenantId: f.tenantId, processId: f.processId, roundNumber: 1, outcome: "DESERTED",
      auctionedOn: f.auctionOn.toISOString().slice(0, 10), createdAt: new Date(), updatedAt: new Date(),
    });
    const difference = await f.repo.createPending({
      tenantId: f.tenantId, processId: f.processId, eventId: f.event.id, roundNumber: 1, saved: { outcome: "DESERTED" },
      proposed: { outcome: "SOLD", soldAmount: "120.00" }, changedFields: ["outcome", "sold_amount"], proposedAt: new Date(),
    });
    const service = new AuctionResultDifferenceService(f.repo, { processYard: async () => undefined });
    const confirm = () => service.decide({ tenantId: f.tenantId, userId: f.actorId }, f.event.id, undefined,
      { differenceIds: [difference.id], decision: "confirm", reason: "Corrigir a planilha" });
    const before = structuredClone(await f.repo.getState(f.tenantId, f.processId));
    if (allowed) {
      await confirm();
      assert.equal((await f.impound.findProcessById(f.tenantId, f.processId))?.status, "AUCTIONED");
    } else {
      await assert.rejects(confirm(), { reason: "auction_date_not_eligible", statusCode: 409 });
      assert.deepEqual(await f.repo.getState(f.tenantId, f.processId), before);
      assert.equal((await f.impound.findProcessById(f.tenantId, f.processId))?.status, "LOTTED");
      assert.equal((await f.repo.listPendingByEvent(f.tenantId, f.event.id)).length, 1);
    }
  }
});

test("D1: catálogo de filiais independe de leilões e usa o alcance de escrita", async () => {
  const { getMemoryBranchRepositoryForTests } = await import("../src/modules/branches/branch.service.js");
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  const { createDefaultAuctionEventService } = await import("../src/modules/auction/auction.service.js");
  const tenantId = randomUUID(), userId = randomUUID();
  const branches = getMemoryBranchRepositoryForTests();
  const first = await branches.create({ tenantId, name: "Filial A", code: "A", kind: "FILIAL", status: "active" } as never);
  await branches.create({ tenantId, name: "Filial B", code: "B", kind: "FILIAL", status: "active" } as never);
  const scopes = getMemoryUserAccessScopeStoreForTests();
  const actor = { tenantId, userId, roles: ["manager"], permissions: ["impound:read", "auction:manage"] } as const;
  const service = await createDefaultAuctionEventService();
  await scopes.replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  assert.equal((await service.writableBranches(actor)).length, 2);
  await scopes.replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "BRANCH", resourceId: first.id }] });
  assert.deepEqual(await service.writableBranches(actor), [{ id: first.id, name: first.name }]);
  await scopes.replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "YARD", resourceId: randomUUID() }] });
  assert.deepEqual(await service.writableBranches(actor), []);
});
