import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const permissions = "screen:patios.auctions,auction:manage,impound:read,impound:transition";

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

async function request(base: string, method: string, path: string, tenantId: string, actorId: string, body?: unknown, permissionList = permissions) {
  const response = await fetch(`${base}/api/v1/auction-events${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-tenant-id": tenantId,
      "x-user-id": actorId,
      "x-role": "tenant_admin",
      "x-permissions": permissionList,
      "x-screen-path": "/patios/leiloes",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

test("T-01 evento: criar e repetir client_action_id devolve mesmo ID", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const payload = { name: "Leilão de junho", auction_on: "2026-06-30", client_action_id: randomUUID() };
    const first = await request(base, "POST", "", tenantId, actorId, payload);
    const replay = await request(base, "POST", "", tenantId, actorId, payload);
    assert.equal(first.status, 201, JSON.stringify(first));
    assert.equal(replay.status, 200, JSON.stringify(replay));
    assert.equal(replay.body.id, first.body.id);
  });
});

test("T-02 evento: lista busca, ordena e pagina mais de 101 registros", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    for (let index = 0; index < 105; index += 1) {
      const created = await request(base, "POST", "", tenantId, actorId, {
        name: `Evento ${String(index).padStart(3, "0")}`, auction_on: "2026-06-30", client_action_id: randomUUID(),
      });
      assert.equal(created.status, 201, JSON.stringify(created));
    }
    const pageOne = await request(base, "GET", "?page=1&limit=100&order=asc", tenantId, actorId);
    const pageTwo = await request(base, "GET", "?page=2&limit=100&order=asc", tenantId, actorId);
    assert.equal(pageOne.status, 200);
    assert.equal(pageTwo.status, 200);
    assert.equal(pageOne.body.total, 105);
    assert.equal((pageOne.body.items as unknown[]).length, 100);
    assert.equal((pageTwo.body.items as unknown[]).length, 5);
    const searched = await request(base, "GET", "?search=Evento%20042", tenantId, actorId);
    assert.equal(searched.body.total, 1);
    assert.equal((searched.body.items as Array<{ name: string }>)[0].name, "Evento 042");
  });
});

test("T-03 evento: PATCH exige versão, e após publicação exige motivo", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const created = await request(base, "POST", "", tenantId, actorId, {
      name: "Evento original", auction_on: "2026-06-30", client_action_id: randomUUID(),
    });
    assert.equal(created.status, 201);
    const eventId = String(created.body.id);
    const first = await request(base, "PATCH", `/${eventId}`, tenantId, actorId, {
      expectedVersion: 1, name: "Evento editado", auction_on: "2026-07-01",
    });
    assert.equal(first.status, 200, JSON.stringify(first));
    assert.equal(first.body.version, 2);
    const stale = await request(base, "PATCH", `/${eventId}`, tenantId, actorId, {
      expectedVersion: 1, name: "Sobrescrita", auction_on: "2026-07-02",
    });
    assert.equal(stale.status, 409);
    const { getMemoryAuctionEventRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
    await getMemoryAuctionEventRepositoryForTests().publish(tenantId, eventId, actorId, new Date("2026-07-01T00:00:00Z"));
    const noReason = await request(base, "PATCH", `/${eventId}`, tenantId, actorId, {
      expectedVersion: 3, name: "Sem motivo", auction_on: "2026-07-02",
    });
    assert.equal(noReason.status, 422);
    const justified = await request(base, "PATCH", `/${eventId}`, tenantId, actorId, {
      expectedVersion: 3, name: "Com motivo", auction_on: "2026-07-02", reason: "Correção de data",
    });
    assert.equal(justified.status, 200, JSON.stringify(justified));
    const detail = await request(base, "GET", `/${eventId}`, tenantId, actorId);
    assert.equal((detail.body.changes as unknown[]).length, 4);
  });
});

test("T-04 evento: cancelamento retira da lista ativa e preserva histórico", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const created = await request(base, "POST", "", tenantId, actorId, {
      name: "Evento cancelável", auction_on: "2026-06-30", client_action_id: randomUUID(),
    });
    const eventId = String(created.body.id);
    const cancelled = await request(base, "POST", `/${eventId}/cancel`, tenantId, actorId, { expectedVersion: 1, reason: "Edital retirado" });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled));
    assert.equal(cancelled.body.status, "CANCELLED");
    const list = await request(base, "GET", "", tenantId, actorId);
    assert.equal(list.body.total, 0);
    const detail = await request(base, "GET", `/${eventId}`, tenantId, actorId);
    assert.equal(detail.body.status, "CANCELLED");
    assert.equal((detail.body.changes as unknown[]).length, 2);
  });
});

test("T-10 evento: tela e ação são exigidas na rota direta", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const payload = { name: "Restrito", auction_on: "2026-06-30", client_action_id: randomUUID() };
    const noManage = await request(base, "POST", "", tenantId, actorId, payload, "screen:patios.auctions,impound:read");
    const noScreen = await request(base, "POST", "", tenantId, actorId, payload, "auction:manage,impound:read");
    assert.equal(noManage.status, 403);
    assert.equal(noScreen.status, 403);
  });
});

test("T-11 evento: DTO e change só expõem campos públicos", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const created = await request(base, "POST", "", tenantId, actorId, {
      name: "Evento público", auction_on: "2026-06-30", client_action_id: randomUUID(),
      tenant_id: randomUUID(), token: "secret-sentinel", bucket: "secret-bucket", appraisal_amount: "999.99",
    });
    assert.equal(created.status, 201, JSON.stringify(created));
    const detail = await request(base, "GET", `/${created.body.id}`, tenantId, actorId);
    const json = JSON.stringify(detail.body);
    for (const hidden of [tenantId, "secret-sentinel", "secret-bucket", "999.99", "appraisal_amount", "client_action_id"])
      assert.equal(json.includes(hidden), false, hidden);
    assert.equal((detail.body.changes as Array<{ actor_id: string }>)[0].actor_id, actorId);
  });
});

test("T-08/T-14 lote: vínculo idempotente, tenant isolado e rótulo sem mapa em espera", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const otherTenant = randomUUID();
    const actorId = randomUUID();
    const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
    const process = await getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
      tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade",
      unidentifiedReason: "Sem placa", completedAt: new Date(), actorId: undefined,
    });
    const created = await request(base, "POST", "", tenantId, actorId, {
      name: "Evento com lote", auction_on: "2026-12-20", client_action_id: randomUUID(),
    });
    assert.equal(created.status, 201);
    const path = `/${created.body.id}/lots`;
    const body = { process_id: process.id, legacy_classification_label: "SEM CORRESPONDÊNCIA" };
    const first = await request(base, "POST", path, tenantId, actorId, body);
    const replay = await request(base, "POST", path, tenantId, actorId, body);
    assert.equal(first.status, 201, JSON.stringify(first));
    assert.equal(replay.status, 200, JSON.stringify(replay));
    assert.equal(first.body.id, replay.body.id);
    assert.equal(first.body.classification, null);
    assert.equal(first.body.legacy_classification_label, "SEM CORRESPONDÊNCIA");
    assert.equal(first.body.classification_pending, true);
    const other = await request(base, "POST", path, otherTenant, actorId, { ...body, tenant_id: tenantId });
    assert.equal(other.status, 404);
    const lots = await request(base, "GET", path, tenantId, actorId);
    assert.equal(lots.body.total, 1);
  });
});

test("T-05 evento: lista de um tenant não revela o evento de outro", async () => {
  await withApp(async (base) => {
    const actorId = randomUUID();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const created = await request(base, "POST", "", tenantA, actorId, {
      name: "Leilão reservado", auction_on: "2026-06-30", client_action_id: randomUUID(), tenant_id: tenantB,
    });
    assert.equal(created.status, 201, JSON.stringify(created));
    const other = await request(base, "GET", `/${created.body.id}`, tenantB, actorId);
    assert.equal(other.status, 404, JSON.stringify(other));
    const list = await request(base, "GET", "", tenantB, actorId);
    assert.equal(list.status, 200, JSON.stringify(list));
    assert.equal(JSON.stringify(list.body).includes(String(created.body.id)), false);
  });
});

test("T-14 evento: rótulo legado desconhecido fica em espera sem classe presumida", async () => {
  await withApp(async (base) => {
    const created = await request(base, "POST", "", randomUUID(), randomUUID(), {
      name: "Leilão importado", auction_on: "2026-06-30", client_action_id: randomUUID(),
      legacy_classification_label: "CLASSE SEM MAPA",
    });
    assert.equal(created.status, 201, JSON.stringify(created));
    assert.equal(created.body.classification, null);
    assert.equal(created.body.legacy_classification_label, "CLASSE SEM MAPA");
    assert.equal(created.body.classification_pending, true);
  });
});
