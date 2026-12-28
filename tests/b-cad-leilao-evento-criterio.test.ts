import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

test("CA-F13-3: criação exige filial e data válida do edital", async () => {
  const { app } = await import("../src/app.js");
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const branchId = (await getMemoryBranchRepositoryForTests().create({ tenantId, name: "Filial", code: randomUUID(), kind: "FILIAL", status: "active" })).id;
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: actorId, actorUserId: actorId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auction-events`;
  const headers = { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": actorId, "x-role": "tenant_admin", "x-permissions": "screen:patios.auctions,auction:manage,impound:read", "x-screen-path": "/patios/leiloes" };
  const base = { name: "Evento", auction_on: "2099-06-30" };
  try {
    for (const fields of [{}, { branch_id: branchId }, { edict_on: "2099-06-01" }, { branch_id: branchId, edict_on: "2099-02-30" }]) {
      const response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ ...base, ...fields, client_action_id: randomUUID() }) });
      assert.equal(response.status, 422, JSON.stringify({ fields, body: await response.text() }));
      const list = await fetch(url, { headers });
      assert.equal(list.status, 200);
      assert.equal((await list.json() as { total: number }).total, 0);
    }
    const response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ ...base, branch_id: branchId, edict_on: "2099-06-01", client_action_id: randomUUID() }) });
    assert.equal(response.status, 201, await response.text());
    const list = await fetch(url, { headers });
    assert.equal((await list.json() as { total: number }).total, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

// CA-F13-3: os critérios são exigidos apenas na criação de eventos novos.

test("CA-F13-3: evento legado sem filial e edital continua editável", async () => {
  const { app } = await import("../src/app.js");
  const { getMemoryAuctionEventRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
  const tenantId = randomUUID();
  const actorId = randomUUID();
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: actorId, actorUserId: actorId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const seeded = await getMemoryAuctionEventRepositoryForTests().create(tenantId, actorId, randomUUID(), {
    branchId: null, name: "Legado", auctionOn: new Date("2099-06-30T00:00:00Z"), edictOn: null,
    classification: null, legacyClassificationLabel: null,
  });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auction-events/${seeded.event.id}`;
    const headers = { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": actorId, "x-role": "tenant_admin", "x-permissions": "screen:patios.auctions,auction:manage,impound:read", "x-screen-path": "/patios/leiloes" };
    const response = await fetch(url, { method: "PATCH", headers, body: JSON.stringify({ expectedVersion: 1, name: "Legado editado" }) });
    assert.equal(response.status, 200, await response.text());
    const read = await fetch(url, { headers });
    assert.equal(read.status, 200);
    const body = await read.json() as { name: string; branch_id: string | null; edict_on: string | null };
    assert.equal(body.name, "Legado editado");
    assert.equal(body.branch_id, null);
    assert.equal(body.edict_on, null);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
