import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express from "express";
import type { AddressInfo } from "node:net";
import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import { AuctionService } from "../src/modules/auction/auction.service.js";
import { InMemoryAuctionRepository } from "../src/modules/auction/auction.repository.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";

test("pagamento em massa conserva a segunda pessoa, responde por lote e repete sem novo ato", async () => {
  const tenantId = randomUUID(), eventId = randomUUID(), userId = randomUUID(), otherId = randomUUID();
  const impound = new InMemoryImpoundRepository(), repository = new InMemoryAuctionRepository(impound, async () => false);
  repository.getEvent = async (_tenant, id) => id === eventId ? { id, tenantId, status: "PUBLISHED", branchId: null } as never : undefined;
  const enteredAt = new Date(), frozenAt = new Date();
  const make = async (author: string) => {
    const id = randomUUID(), lotId = randomUUID();
    impound.seedProcessForTests({ id, tenantId, profileId: randomUUID(), vehicleUnidentified: true, originAuthority: "Autoridade", status: "AUCTION_ELIGIBLE", enteredAt, frozenAt, custodySeqHead: 0, createdAt: enteredAt, updatedAt: enteredAt });
    repository.seedAttemptForTests({ id: randomUUID(), tenantId, processId: id, roundNumber: 1, outcome: "SOLD", recordedBy: author, soldAmount: "1500.00", createdAt: enteredAt, updatedAt: enteredAt });
    await repository.registerEdictAtomic({ tenantId, processId: id, roundNumber: 1, occurredAt: enteredAt });
    impound.seedProcessForTests({ ...(await impound.findProcessById(tenantId, id))!, status: "AUCTIONED" });
    repository.mutateEdictForTests(tenantId, id, 1, { eventId, conduct: "AUCTIONEER" });
    repository.addLotForTests({ id: lotId, tenantId, eventId, processId: id, status: "PLANNED", createdAt: enteredAt, updatedAt: enteredAt } as never);
    return { id, lotId };
  };
  const mine = await make(userId), other = await make(otherId);
  const scopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" as const }] };
  const service = new AuctionService(repository, impound, async () => undefined, async () => [], async () => undefined, async () => false,
    async () => ({ examined: true, accrued: 0, errors: 0 }), async () => ({ enteredAt, nAccrueAtFreeze: 0, dailyShortfall: 0 }) as never, async () => true, async () => true, undefined, scopes);
  const app = express(); app.use(express.json(), createAuctionRouter(async () => service));
  const server = app.listen(0, "127.0.0.1"); if (!server.listening) await new Promise<void>(r => server.once("listening", r));
  const call = async (body: unknown, permissions = "impound:read,impound:transition,auction:record_result") => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/auction-events/${eventId}/payments/confirm`, { method: "POST", headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager", "x-permissions": permissions }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => ({})) as { rows?: { status: string; reason?: string }[] } };
  };
  try {
    const input = { payment_confirmed: true, process_ids: [mine.id, other.id, randomUUID()] };
    const first = await call(input); assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.rows?.map(r => r.status), ["WAITING", "APPLIED", "WAITING"]);
    assert.equal(first.body.rows?.[0].reason, "self_confirmation_forbidden");
    assert.equal((await impound.findProcessById(tenantId, mine.id))?.status, "AUCTIONED");
    assert.equal((await impound.findProcessById(tenantId, other.id))?.status, "AUCTION_CLOSED");
    const events = await impound.listEvents(tenantId, other.id);
    const replay = await call(input); assert.equal(replay.body.rows?.[1].status, "REPLAYED");
    assert.deepEqual(await impound.listEvents(tenantId, other.id), events);
    assert.equal((await call(input, "impound:read")).status, 403);
    assert.equal((await call({ ...input, payment_confirmed: false })).status, 422);
  } finally { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
});
