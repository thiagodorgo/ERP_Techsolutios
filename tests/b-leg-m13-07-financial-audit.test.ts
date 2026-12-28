import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

test("T-B01 seleciona somente a allowlist financeira", async () => {
  await withApi(async ({ baseUrl, store, seed }) => {
    const actions = ["charging.settlement_reversed", "cheque.cancelled", "cheque.deleted", "work_order.financial_item_deleted", "financial_account.deleted", "financial_entry.deleted", "financial_entry.reversed", "financial_title.deleted", "other.deleted"];
    actions.forEach((action, i) => saveEvent(store, { id: `e${i}`, action, actor_user_id: seed.adminA.id, tenant_id: seed.tenantA.id, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) }));
    const result = await get(baseUrl, "/api/v1/audit-events?eventClass=financial_adjustment", authHeaders(seed.tenantA, seed.adminA, "tenant_admin"));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.data.map((e: { action: string }) => e.action).sort(), actions.slice(0, 8).sort());
    const porAcao = new Map(result.body.data.map((e: { action: string; kind: string; description: string }) => [e.action, e]));
    assert.equal((porAcao.get("charging.settlement_reversed") as { kind: string }).kind, "reversal");
    assert.equal((porAcao.get("cheque.cancelled") as { kind: string }).kind, "cancellation");
    assert.equal((porAcao.get("cheque.deleted") as { kind: string }).kind, "deletion");
    assert.ok(result.body.data.every((e: { description: string }) => e.description !== "Ajuste financeiro"));
  });
});

test("T-B02 trata status changed como cancelamento somente em cancelled", async () => {
  await withApi(async ({ baseUrl, store, seed }) => {
    ["cancelled", "paid", "open"].forEach((status, i) => saveEvent(store, { id: `s${i}`, action: "financial_title.status_changed", actor_user_id: seed.adminA.id, tenant_id: seed.tenantA.id, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)), metadata: { status } }));
    const result = await get(baseUrl, "/api/v1/audit-events?eventClass=financial_adjustment", authHeaders(seed.tenantA, seed.adminA, "tenant_admin"));
    assert.deepEqual(result.body.data.map((e: { id: string }) => e.id), ["s0"]);
  });
});

test("T-B03 exige audit read", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const result = await get(baseUrl, "/api/v1/audit-events?eventClass=financial_adjustment", authHeaders(seed.tenantA, seed.viewerA, "viewer"));
    assert.equal(result.status, 403);
  });
});

test("T-B04 combina ator periodo familia e paginacao", async () => {
  await withApi(async ({ baseUrl, store, seed }) => {
    for (let i = 0; i < 5; i++) saveEvent(store, { id: `p${i}`, action: "financial_entry.reversed", actor_user_id: i === 4 ? seed.viewerA.id : seed.adminA.id, tenant_id: seed.tenantA.id, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) });
    const url = `/api/v1/audit-events?eventClass=financial_adjustment&actorId=${seed.adminA.id}&from=2026-01-01T00%3A00%3A01Z&to=2026-01-01T00%3A00%3A03Z&limit=2`;
    const result = await get(baseUrl, url, authHeaders(seed.tenantA, seed.adminA, "tenant_admin"));
    assert.deepEqual(result.body.data.map((e: { id: string }) => e.id), ["p3", "p2"]);
    assert.equal(result.body.nextOffset, 2);
    assert.equal(result.body.total, 3);
  });
});

test("T-B05 projeta allowlist sem tenant metadata email valor documento", async () => {
  await withApi(async ({ baseUrl, store, seed }) => {
    saveEvent(store, { id: "safe", action: "financial_entry.deleted", actor_user_id: seed.adminA.id, tenant_id: seed.tenantA.id, timestamp: new Date(), metadata: { email: "private@example.com", amount: 999, document: "secret" } });
    const result = await get(baseUrl, "/api/v1/audit-events?eventClass=financial_adjustment", authHeaders(seed.tenantA, seed.adminA, "tenant_admin"));
    assert.deepEqual(Object.keys(result.body.data[0]).sort(), ["action", "actorId", "actorLabel", "description", "id", "kind", "occurredAt"].sort());
    assert.equal(result.body.data[0].actorLabel, "Admin A");
    assert.equal(result.body.data[0].description, "Exclusão de lançamento financeiro");
    assert.equal(JSON.stringify(result.body).includes("private@example.com"), false);
    assert.equal(JSON.stringify(result.body).includes("secret"), false);
  });
});

test("T-B05 rotulos seguros para sistema e cadastro sem nome valido", async () => {
  await withApi(async ({ baseUrl, store, seed }) => {
    const cases = [
      { id: "system-event", actorId: "system", label: "Sistema" },
      { id: "empty-event", actorId: "actor-empty-123", label: "Usuário", name: "   " },
      { id: "raw-event", actorId: "actor-raw-456", label: "Usuário", name: "123456789" },
      { id: "missing-event", actorId: "actor-missing-789", label: "Usuário" },
    ];
    for (const item of cases) {
      if (item.name !== undefined) store.saveUser({ ...seed.adminA, id: item.actorId, name: item.name });
      saveEvent(store, { id: item.id, action: "financial_entry.deleted", actor_user_id: item.actorId,
        tenant_id: seed.tenantA.id, timestamp: new Date("2026-01-01T00:00:00Z"),
        metadata: { actorLabel: "METADATA SECRET 999", amount: 987654 } });
    }
    const result = await get(baseUrl, "/api/v1/audit-events?eventClass=financial_adjustment", authHeaders(seed.tenantA, seed.adminA, "tenant_admin"));
    assert.equal(result.status, 200);
    assert.equal(result.body.total, cases.length);
    assert.equal(result.body.data.length, cases.length);
    for (const item of cases) {
      const event = result.body.data.find((entry: { id: string }) => entry.id === item.id);
      assert.ok(event, item.id);
      assert.deepEqual(Object.keys(event).sort(), ["action", "actorId", "actorLabel", "description", "id", "kind", "occurredAt"].sort());
      assert.equal(event.actorId, item.actorId);
      assert.equal(event.actorLabel, item.label, item.id);
      assert.notEqual(event.actorLabel, item.actorId);
      assert.equal(event.actorLabel.includes("METADATA SECRET"), false);
      assert.equal(event.actorLabel.includes("987654"), false);
    }
  });
});

test("T-B06 devolve contagem completa para impressao", async () => {
  await withApi(async ({ baseUrl, store, seed }) => {
    for (let i = 0; i < 3; i++) saveEvent(store, { id: `d${i}`, action: "financial_title.deleted", actor_user_id: seed.adminA.id, tenant_id: seed.tenantA.id, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) });
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const first = await get(baseUrl, "/api/v1/audit-events?eventClass=financial_adjustment&limit=2", headers);
    const second = await get(baseUrl, `/api/v1/audit-events?eventClass=financial_adjustment&limit=2&offset=${first.body.nextOffset}`, headers);
    assert.equal(first.body.total, 3);
    assert.equal(second.body.total, 3);
    assert.deepEqual([...first.body.data, ...second.body.data].map((e: { id: string }) => e.id), ["d2", "d1", "d0"]);
  });
});

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly adminA: User;
  readonly viewerA: User;
};

type StoreLike = {
  saveUser(user: User): User;
  saveAuditEvent(event: {
    id: string;
    action: string;
    actor_user_id: string;
    tenant_id: string;
    timestamp: Date;
    metadata?: Record<string, unknown>;
  }): unknown;
  clearAuditEvents(): void;
};

type ApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
  readonly store: StoreLike;
};

function saveEvent(store: StoreLike, event: Parameters<StoreLike["saveAuditEvent"]>[0]): void {
  store.saveAuditEvent(event);
}

async function withApi(callback: (context: ApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";

  const [{ app }, { coreSaasService, coreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/index.js"),
  ]);

  coreSaasService.reset();

  const tenantA = coreSaasService.createTenant({ name: "Tenant Audit A" });
  const tenantB = coreSaasService.createTenant({ name: "Tenant Audit B" });
  const adminA = coreSaasService.createUser({
    tenantId: tenantA.id,
    name: "Admin A",
    email: "admin-audit-a@example.com",
    roles: ["tenant_admin"],
  });
  const viewerA = coreSaasService.createUser({
    tenantId: tenantA.id,
    name: "Viewer A",
    email: "viewer-audit-a@example.com",
    roles: ["viewer"],
  });

  // createTenant/createUser emitem eventos de auditoria (aud_NNNNNN, timestamp=now) —
  // ruído p/ as asserções determinísticas. Limpa só o ledger de auditoria (preserva o seed).
  (coreSaasStore as unknown as StoreLike).clearAuditEvents();

  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({
      baseUrl,
      seed: { tenantA, tenantB, adminA, viewerA },
      store: coreSaasStore as unknown as StoreLike,
    });
  } finally {
    await closeServer(server);
  }
}

function authHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
  };
}

async function get(baseUrl: string, path: string, headers: Record<string, string>) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });

  return {
    status: response.status,
    body: await response.json(),
  };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    server.once("listening", resolve);
  });

  const address = server.address();

  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");

  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}
