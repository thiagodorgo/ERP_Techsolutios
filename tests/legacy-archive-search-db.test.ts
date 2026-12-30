import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";

test("Acervo no Postgres: busca encontra registro da segunda página e conta o mesmo recorte sem cursor", async (t) => {
  assert.ok(process.env.DATABASE_URL, "O teste exige Postgres descartável");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  const tenant = store.saveTenant({
    id: randomUUID(), name: "Organização sintética do Acervo", modules: [], status: "active", createdAt: new Date(),
  });
  const user = store.saveUser({
    id: randomUUID(), tenantId: tenant.id, name: "Pessoa de teste", email: randomUUID() + "@example.invalid",
    roles: ["tenant_admin"], status: "active", branchIds: [], teams: [], createdAt: new Date(),
  });
  const where = { tenant_id: tenant.id };
  t.after(async () => {
    try {
      await db.historicalRecord.deleteMany({ where });
      await db.tenant.deleteMany({ where: { id: tenant.id } });
    } finally {
      await db.$disconnect();
    }
  });
  await db.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: "acervo-" + randomUUID() } });

  const rows = ["Recepção", "Na oficina", "Conferência 100% concluída", "Conferência 1000 arquivada"].map((description, index) => ({
    id: randomUUID(),
    ...where,
    source_system: "patio_legacy",
    source_table: "status_veiculos",
    source_key: "status-" + index,
    record_class: "historical",
    period_state: "closed",
    business_date: new Date(Date.UTC(2025, 0, 30 - index)),
    payload: { sv_id: index + 701, sv_descricao: description },
    payload_schema_version: "status_veiculos@1",
  }));
  await db.historicalRecord.createMany({ data: rows });

  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const service = new LegacyArchiveService(new PrismaLegacyArchiveReadRepository(db));
  const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyArchiveService: async () => service });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const url = new URL("/api/v1/legacy-archive/records?screen=yard&source_table=status_veiculos&limit=2", "http://127.0.0.1:" + port);
  const headers = {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": "tenant_admin",
    "x-permissions": "legacy_archive:read,legacy_archive:read_yard",
  };
  async function read(params: Record<string, string> = {}) {
    const request = new URL(url);
    for (const [key, value] of Object.entries(params)) request.searchParams.set(key, value);
    const response = await fetch(request, { headers });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body as { data: { id: string }[]; meta: { total: number; next_cursor: string | null } };
  }

  const first = await read();
  assert.deepEqual(first.data.map(({ id }) => id), rows.slice(0, 2).map(({ id }) => id));
  assert.ok(first.meta.next_cursor);
  const second = await read({ cursor: first.meta.next_cursor });
  assert.deepEqual(second.data.map(({ id }) => id), rows.slice(2).map(({ id }) => id));
  assert.equal(second.meta.total, 4);

  const match = await read({ q: "CONFERêNCIA 100%" });
  assert.deepEqual(match.data.map(({ id }) => id), [rows[2]?.id]);
  assert.deepEqual(match.meta, { total: 1, next_cursor: null });

  const numeric = await read({ q: "703" });
  assert.deepEqual(numeric.data.map(({ id }) => id), [rows[2]?.id]);
  assert.equal(numeric.meta.total, 1);

  const partial = await read({ q: "conferência", limit: "1" });
  assert.deepEqual(partial.data.map(({ id }) => id), [rows[2]?.id]);
  assert.ok(partial.meta.next_cursor);
  assert.equal(partial.meta.total, 2);
  const remaining = await read({ q: "conferência", limit: "1", cursor: partial.meta.next_cursor });
  assert.deepEqual(remaining.data.map(({ id }) => id), [rows[3]?.id]);
  assert.deepEqual(remaining.meta, { total: 2, next_cursor: null });
});
