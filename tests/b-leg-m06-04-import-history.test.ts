import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createMemoryAuctionService, getMemoryAuctionEventRepositoryForTests, getMemoryAuctionRepositoryForTests, resetAuctionRuntimeForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";

test("T-04B-HIST-01: histórico retorna páginas estáveis do evento, sem nome de arquivo ou dados privados", async () => {
  resetAuctionRuntimeForTests();
  const tenantId = randomUUID(), userId = randomUUID();
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const actor: AuctionActorContext = { tenantId, userId, roles: ["manager"], permissions: ["screen:patios.auctions", "auction:record_result", "impound:transition"] };
  const { event } = await getMemoryAuctionEventRepositoryForTests().create(tenantId, userId, randomUUID(), { branchId: null, name: "Evento fictício", auctionOn: new Date("2026-12-20"), edictOn: null, classification: "CONSERVED", legacyClassificationLabel: null });
  const repository = getMemoryAuctionRepositoryForTests();
  const createdAt = new Date("2026-12-20T12:00:00Z");
  const ids = Array.from({ length: 23 }, () => randomUUID()).sort().reverse();
  for (const id of ids) await repository.createResultImport({ id, tenantId, eventId: event.id, fileSha256: "a".repeat(64), fileName: "private-file.csv", rowCount: 3, appliedCount: 1, replayedCount: 1, rejectedCount: 1, status: "PARTIAL", createdBy: userId, createdAt });
  await repository.createResultImport({ id: randomUUID(), tenantId, eventId: randomUUID(), fileSha256: "b".repeat(64), fileName: "another-event.csv", rowCount: 1, appliedCount: 1, replayedCount: 0, rejectedCount: 0, status: "COMPLETE", createdBy: userId, createdAt });
  const service = createMemoryAuctionService();
  const first = await service.listResultImportHistory(actor, event.id, { limit: 20, offset: 0 });
  assert.deepEqual(first.items.map((row) => row.id), ids.slice(0, 20));
  assert.equal(first.hasMore, true);
  assert.deepEqual(Object.keys(first.items[0]!).sort(), ["appliedCount", "createdAt", "id", "rejectedCount", "replayedCount", "rowCount", "status"].sort());
  const second = await service.listResultImportHistory(actor, event.id, { limit: 20, offset: 20 });
  assert.deepEqual(second.items.map((row) => row.id), ids.slice(20));
  assert.equal(second.hasMore, false);
  await assert.rejects(service.listResultImportHistory(actor, event.id, { limit: 201, offset: 0 }), { reason: "invalid_pagination" });
  for (const missing of actor.permissions) await assert.rejects(service.listResultImportHistory({ ...actor, permissions: actor.permissions.filter((key) => key !== missing) }, event.id, { limit: 20, offset: 0 }), { statusCode: 403 });
});
