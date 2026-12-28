import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryAuctionEventRepositoryForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";

const permissions = "screen:patios.auctions,auction:manage,impound:read";
const readOnly = "screen:patios.auctions,impound:read";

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
  body?: unknown, permissionList: string | null = permissions): Promise<Reply> {
  const response = await fetch(`${base}/api/v1/auction-events${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-tenant-id": tenantId,
      "x-user-id": actorId,
      "x-role": "tenant_admin",
      ...(permissionList === null ? {} : { "x-permissions": permissionList }),
      "x-screen-path": "/patios/leiloes",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

function reason(reply: Reply): unknown {
  return (reply.body.error as { reason?: unknown } | undefined)?.reason;
}

async function seedProcess(tenantId: string): Promise<string> {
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
  } as never);
  return id;
}

test("T-01c0-05 publicar pelo leilão: grava evento e trilha juntos; recusas e permissão sem escrita", async (t) => {
  const { env } = await import("../src/config/env.js");
  const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
  t.after(() => { env.AUCTION_INTERNAL_CONDUCT_ENABLED = original; });
  env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
  const tenantId = randomUUID();
  const actorId = randomUUID();
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId: actorId, actorUserId: actorId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  const repo = getMemoryAuctionEventRepositoryForTests();

  async function seedEvent(overrides: Record<string, unknown> = {}, withLot = false) {
    const created = await repo.create(tenantId, actorId, randomUUID(), {
      branchId: null,
      name: "Leilão a publicar",
      auctionOn: new Date("2026-12-20T00:00:00.000Z"),
      edictOn: null,
      classification: "CONSERVED",
      legacyClassificationLabel: null,
      ...overrides,
    });
    if (withLot) {
      await repo.addLot(tenantId, created.event.id, await seedProcess(tenantId), actorId, "CONSERVED", null);
    }
    return created.event;
  }

  const success = await seedEvent({}, true);
  const lots = await repo.listLots(tenantId, success.id, 0, 10);
  const processId = lots.items[0]?.lot.processId ?? "";
  assert.ok(processId);

  const cancelled = await seedEvent({});
  await repo.cancel(tenantId, cancelled.id, actorId, 1, "Suspenso");
  const published = await seedEvent({}, true);
  await repo.publish(tenantId, published.id, actorId, new Date());
  const noClass = await seedEvent({ classification: null }, true);
  const noLots = await seedEvent({});
  const versionConflict = await seedEvent({}, true);

  await withApp(async (base) => {
    const changesBefore = (await repo.changes(tenantId, success.id)).length;
    const ok = await request(base, "POST", `/${success.id}/publish`, tenantId, actorId, {
      expectedVersion: 1,
      edict_on: "2026-12-18",
    });
    assert.equal(ok.status, 200, JSON.stringify(ok));
    assert.equal(ok.body.status, "PUBLISHED");
    assert.equal(ok.body.edict_on, "2026-12-18");
    assert.equal(ok.body.version, 2);
    assert.ok(typeof ok.body.published_at === "string" && (ok.body.published_at as string).length > 0);

    const detail = await request(base, "GET", `/${success.id}`, tenantId, actorId);
    const changes = detail.body.changes as Array<{ reason: string | null; before: { status: string }; after: { status: string } }>;
    assert.equal(changes.length, changesBefore + 1);
    assert.equal(changes.at(-1)?.reason, null);
    assert.equal(changes.at(-1)?.before.status, "DRAFT");
    assert.equal(changes.at(-1)?.after.status, "PUBLISHED");
    assert.equal((detail.body as Record<string, unknown>).status, "PUBLISHED");

    const unchanged = getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
    assert.ok(unchanged);
    assert.equal((await Promise.resolve(unchanged)).status, "ACTIVE_CUSTODY");

    const patch = await request(base, "PATCH", `/${success.id}`, tenantId, actorId, { expectedVersion: 2, name: "Novo nome" });
    assert.equal(patch.status, 422, JSON.stringify(patch));
    assert.equal(reason(patch), "reason_required");

    const cases: Array<{ eventId: string; expectedVersion: number; edict_on: string; status: number; reason: string }> = [
      { eventId: cancelled.id, expectedVersion: 1, edict_on: "2026-12-18", status: 409, reason: "event_cancelled" },
      { eventId: published.id, expectedVersion: 1, edict_on: "2026-12-18", status: 409, reason: "already_published" },
      { eventId: versionConflict.id, expectedVersion: 2, edict_on: "2026-12-18", status: 409, reason: "version_conflict" },
      { eventId: noClass.id, expectedVersion: 1, edict_on: "2026-12-18", status: 422, reason: "publish_requires_classification" },
      { eventId: noLots.id, expectedVersion: 1, edict_on: "2026-12-18", status: 422, reason: "publish_requires_lots" },
    ];
    for (const refusal of cases) {
      const changesBeforeRefusal = (await repo.changes(tenantId, refusal.eventId)).length;
      const reply = await request(base, "POST", `/${refusal.eventId}/publish`, tenantId, actorId, {
        expectedVersion: refusal.expectedVersion,
        edict_on: refusal.edict_on,
      });
      assert.equal(reply.status, refusal.status, `${refusal.reason} ${JSON.stringify(reply)}`);
      assert.equal(reason(reply), refusal.reason);
      const after = await request(base, "GET", `/${refusal.eventId}`, tenantId, actorId);
      assert.equal((after.body.changes as unknown[]).length, changesBeforeRefusal, refusal.reason);
    }

    const missingBody = await request(base, "POST", `/${versionConflict.id}/publish`, tenantId, actorId, { expectedVersion: 0, edict_on: "2026-12-18" });
    assert.equal(missingBody.status, 422, JSON.stringify(missingBody));
    assert.equal(reason(missingBody), "expected_version_invalid");
    const badDate = await request(base, "POST", `/${versionConflict.id}/publish`, tenantId, actorId, { expectedVersion: 1, edict_on: "xx" });
    assert.equal(reason(badDate), "edict_on_invalid");

    const denied = await request(base, "POST", `/${versionConflict.id}/publish`, tenantId, actorId,
      { expectedVersion: 1, edict_on: "2026-12-18" }, readOnly);
    assert.equal(denied.status, 403, JSON.stringify(denied));

    const otherOrg = await request(base, "POST", `/${success.id}/publish`, randomUUID(), randomUUID(),
      { expectedVersion: 2, edict_on: "2026-12-18" });
    assert.equal(otherOrg.status, 404, JSON.stringify(otherOrg));
    const randomId = await request(base, "POST", `/${randomUUID()}/publish`, tenantId, actorId,
      { expectedVersion: 1, edict_on: "2026-12-18" });
    assert.equal(randomId.status, 404, JSON.stringify(randomId));
  });
});
