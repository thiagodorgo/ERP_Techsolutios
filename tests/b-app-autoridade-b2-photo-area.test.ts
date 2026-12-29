import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";

test("G1 · triador de pátio lista e baixa fotos somente no alcance do chamado", async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.DATABASE_URL = "postgresql://fixture:fixture@127.0.0.1:1/fixture";
  process.env.LOG_LEVEL = "silent";

  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const callId = randomUUID();
  const photoRef = randomUUID();
  const yardId = randomUUID();
  const localUser = randomUUID();
  const otherYardUser = randomUUID();
  const otherTenantUser = randomUUID();
  const yards = new Map([
    [localUser, yardId],
    [otherYardUser, randomUUID()],
    [otherTenantUser, yardId],
  ]);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mOIAgAAXABbdTws1wAAAABJRU5ErkJggg==", "base64");
  const storageKey = `${tenantId}/authority_removal_photo/${photoRef}`;
  const photo = {
    id: photoRef,
    content_type: "image/png",
    size_bytes: png.length,
    checksum_sha256: createHash("sha256").update(png).digest("hex"),
    storage_provider: "local",
    storage_key: storageKey,
  };
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (_sql: TemplateStringsArray, organization: string, call: string) =>
      organization === tenantId && call === callId
        ? [{ id: callId, yard_id: yardId, process_yard_id: null, status: "OPEN" }]
        : [],
    user: { findFirst: async () => ({ status: "active", local_auth_credentials: [] }) },
    userRoleAssignment: { findMany: async () => [{ role: { id: "operator", key: "operator" } }] },
    rolePermission: { findMany: async () =>
      ["authority_removals:read", "authority_removals:receive"].map((key) => ({ permission: { key } })) },
    userPermissionGrant: { findMany: async () => [] },
    userAccessScope: {
      findMany: async ({ where }: { where: { user_id: string } }) => [
        { id: where.user_id, scope_type: "YARD", yard_id: yards.get(where.user_id) },
      ],
    },
    attachment: {
      findMany: async ({ where }: { where: { tenant_id: string; entity_id: { in: string[] }; id?: string } }) =>
        where.tenant_id === tenantId && where.entity_id.in.includes(callId) && (!where.id || where.id === photoRef)
          ? [photo]
          : [],
    },
  };
  const globalClient = globalThis as { prisma?: unknown };
  const previousClient = globalClient.prisma;
  globalClient.prisma = { $transaction: (work: (data: typeof tx) => Promise<unknown>) => work(tx) };
  t.after(() => { globalClient.prisma = previousClient; });

  const { env } = await import("../src/config/env.js");
  const { createApp } = await import("../src/app.js");
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const { sessionLiveness } = await import("../src/modules/auth/services/session-liveness.service.js");
  const { personalDataAccess } = await import("../src/modules/auth/services/personal-data-access.service.js");
  const { LocalChecklistStorageProvider } = await import("../src/modules/checklists/storage/local-checklist-storage.provider.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");

  t.mock.method(sessionLiveness, "check", async () => "alive" as const);
  t.mock.method(personalDataAccess, "check", async () => false);
  t.mock.method(LocalChecklistStorageProvider.prototype, "getObject", async (input) => {
    assert.equal(input.storageKey, storageKey);
    return { body: png };
  });
  const store = new InMemoryCoreSaasStore();
  for (const id of [tenantId, otherTenantId]) {
    store.saveTenant({ id, name: id, status: "active", modules: ["patios"], createdAt: new Date() });
  }
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(store)));
  // O modo memória pula a trava de área. Ative-a depois da montagem, com o cliente acima como única persistência.
  env.CORE_SAAS_PERSISTENCE = "prisma";
  t.after(() => { env.CORE_SAAS_PERSISTENCE = "memory"; });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => closeServer(server));
  const baseUrl = await getBaseUrl(server);
  const getPhotos = async (organization: string, userId: string) => {
    const token = await signAccessToken({
      tenant_id: organization, user_id: userId, email: "triagem@example.com", roles: ["operator"],
    });
    const url = `${baseUrl}/api/v1/authority-removals/${callId}/photos`;
    const options = { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) };
    return Promise.all([fetch(url, options), fetch(`${url}/${photoRef}`, options)]);
  };

  const [list, download] = await getPhotos(tenantId, localUser);
  assert.deepEqual([list.status, download.status], [200, 200],
    `lista: ${await list.clone().text()}; download: ${await download.clone().text()}`);
  assert.deepEqual(await list.json(), { data: [{ photo_ref: photoRef, content_type: "image/png" }] });
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), png);

  for (const [organization, userId] of [[tenantId, otherYardUser], [otherTenantId, otherTenantUser]] as const) {
    const responses = await getPhotos(organization, userId);
    for (const response of responses) {
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), { error: { code: "NOT_FOUND" } });
    }
  }
});
