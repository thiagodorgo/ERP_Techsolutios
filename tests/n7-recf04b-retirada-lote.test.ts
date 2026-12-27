import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryAuctionRepository, type AuctionImpoundDep } from "../src/modules/auction/auction.repository.js";
import { AuctionService } from "../src/modules/auction/auction.service.js";
import type { AuctionEventRecord, AuctionLotRecord } from "../src/modules/auction/auction.types.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";

async function fixture(options: { otherYard?: boolean; withdrawn?: boolean; sold?: boolean; noReader?: boolean } = {}) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const branchId = randomUUID();
  const yardId = randomUUID();
  const eventId = randomUUID();
  const lotId = randomUUID();
  const processId = randomUUID();
  const now = new Date("2026-12-20T12:00:00Z");
  const actor = { tenantId, userId, roles: [], permissions: ["auction:reclaim"] };
  const scopeStore = getMemoryUserAccessScopeStoreForTests();
  const replaceScopes = (scopes: Parameters<typeof scopeStore.replace>[0]["scopes"]) =>
    scopeStore.replace({ tenantId, userId, actorUserId: userId, scopes });
  await replaceScopes([{ scopeType: "BRANCH", resourceId: branchId }, { scopeType: "YARD", resourceId: yardId }]);
  const revokeYard = () => replaceScopes([{ scopeType: "BRANCH", resourceId: branchId }]);
  // O evento pertence à filial concedida em todos os casos.
  const event = { id: eventId, tenantId, branchId } as AuctionEventRecord;
  let process = {
    id: processId, tenantId, yardId: options.otherYard ? randomUUID() : yardId,
    profileId: randomUUID(), status: options.sold ? "AUCTIONED" : "LOTTED", custodySeqHead: 7,
  } as ImpoundProcess;
  const queries: string[] = [];
  const writes: string[] = [];
  const impound = {
    findProcessById: async (tenant: string, id: string) => {
      queries.push("process");
      return tenant === tenantId && id === processId ? process : undefined;
    },
    clearLegacyFreeze: async () => { writes.push("freeze"); return false; },
    closeDailySuspension: async () => { writes.push("suspension"); return true; },
    applyTransition: async () => {
      writes.push("transition");
      process = { ...process, status: "ACTIVE_CUSTODY", custodySeqHead: process.custodySeqHead + 1 };
      return process;
    },
  } satisfies Partial<AuctionImpoundDep>;
  const repository = new InMemoryAuctionRepository(impound as AuctionImpoundDep, async () => false, undefined, scopeStore);
  repository.getEvent = async () => { queries.push("event"); return event; };
  const lot: AuctionLotRecord = {
    id: lotId, tenantId, eventId, processId, classification: "CONSERVED",
    legacyClassificationLabel: null, status: "PLANNED", createdBy: userId, updatedBy: userId,
    createdAt: now, updatedAt: now, withdrawnAt: options.withdrawn ? now : undefined,
  };
  repository.addLotForTests(lot);
  if (options.sold) {
    repository.seedAttemptForTests({
      id: randomUUID(), tenantId, processId, roundNumber: 1, outcome: "SOLD", createdAt: now, updatedAt: now,
    });
  }
  const noPort = async (): Promise<never> => { throw new Error("unused auction port"); };
  const reader: UserAccessScopeReader = scopeStore;
  const service = new AuctionService(repository, { ...impound, getIntakeState: noPort },
    noPort, noPort, noPort, noPort, noPort, noPort, noPort, noPort, undefined, options.noReader ? undefined : reader);
  const withdraw = (id = lotId) => service.withdrawLot(actor, eventId, id, { reason: "Retirada", custody_seq: 7 });
  const reclaim = () => service.reclaim(actor, processId, { reason: "Devolução", custody_seq: 7 });
  const snapshot = async () => {
    const storedLot = await repository.getLotById(tenantId, eventId, lotId);
    return {
      process,
      withdrawnAt: storedLot?.withdrawnAt,
      withdrawReason: storedLot?.withdrawReason,
      withdrawnBy: storedLot?.withdrawnBy,
      writes: [...writes],
    };
  };
  return { withdraw, reclaim, snapshot, queries, repository, revokeYard, lot };
}

const missingLot = {
  statusCode: 404, code: "AUCTION_LOT_NOT_FOUND", reason: "lot_not_found", message: "Auction lot was not found.",
};

for (const [label, state] of [
  ["LOTTED", {}], ["vendido", { sold: true }], ["já retirado", { withdrawn: true }],
] as const) {
  test(`T-N7-01 · outro pátio (${label}) tem o mesmo 404 de lote inexistente e zero escrita`, async (t) => {
    const ctx = await fixture({ ...state, otherYard: true });
    const stateRead = t.mock.method(ctx.repository, "getState");
    const mark = t.mock.method(ctx.repository, "withdrawLotAtomic");
    const before = await ctx.snapshot();
    await assert.rejects(ctx.withdraw(randomUUID()), missingLot);
    await assert.rejects(ctx.withdraw(), missingLot);
    assert.equal(stateRead.mock.callCount(), 0);
    assert.equal(mark.mock.callCount(), 0);
    assert.deepEqual(await ctx.snapshot(), before);
  });
}

test("T-N7-02 · pátio próprio continua devolvendo à custódia e marcando o lote", async () => {
  const ctx = await fixture();
  const result = await ctx.withdraw() as { lot: AuctionLotRecord; processStatus: string };
  assert.equal(result.processStatus, "LOTTED");
  assert.equal(result.lot.withdrawReason, "Retirada");
  assert.ok(result.lot.withdrawnAt);
  const after = await ctx.snapshot();
  assert.equal(after.process.status, "ACTIVE_CUSTODY");
  assert.equal(after.process.custodySeqHead, 8);
  assert.equal(after.withdrawnAt, result.lot.withdrawnAt);
  assert.equal(after.withdrawReason, result.lot.withdrawReason);
  assert.equal(after.withdrawnBy, result.lot.withdrawnBy);
});

test("T-N7-03 · falha na operação de marcar o lote deixa a custódia intacta", async () => {
  const ctx = await fixture();
  const before = await ctx.snapshot();
  const failure = new Error("falha ao marcar o lote");
  Object.defineProperty(ctx.lot, "updatedAt", { get: () => { throw failure; } });
  await assert.rejects(ctx.withdraw(), failure);
  assert.deepEqual(await ctx.snapshot(), before);
});

test("T-N7-04 · sem leitor de alcance devolve 503 antes de consultar evento ou processo", async () => {
  const ctx = await fixture({ noReader: true });
  await assert.rejects(ctx.withdraw(), { statusCode: 503, reason: "scope_reader_unavailable" });
  assert.deepEqual(ctx.queries, []);
});

for (const method of ["reclaimAtomic", "withdrawLotAtomic"] as const) {
  test(`T-N7-05 · ${method} relê a concessão antes de gravar`, async (t) => {
    const ctx = await fixture();
    const before = await ctx.snapshot();
    if (method === "reclaimAtomic") {
      const reclaim = ctx.repository.reclaimAtomic.bind(ctx.repository);
      t.mock.method(ctx.repository, method, async (input: Parameters<typeof reclaim>[0]) => {
        await ctx.revokeYard();
        return reclaim(input);
      });
      await assert.rejects(ctx.reclaim(), { statusCode: 404, code: "AUCTION_PROCESS_NOT_FOUND", reason: "process_not_found" });
    } else {
      const withdraw = ctx.repository.withdrawLotAtomic.bind(ctx.repository);
      t.mock.method(ctx.repository, method, async (input: Parameters<typeof withdraw>[0]) => {
        await ctx.revokeYard();
        return withdraw(input);
      });
      await assert.rejects(ctx.withdraw(), missingLot);
    }
    assert.deepEqual(await ctx.snapshot(), before);
  });
}
