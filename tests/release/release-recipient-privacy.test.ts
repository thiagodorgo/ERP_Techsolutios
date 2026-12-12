import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

// B-LEG-M08-03b A-02 — o servidor é a autoridade da máscara da liberação: sem parties:read_personal o nome
// e o documento saem mascarados; com a permissão saem completos; deny individual (x-permissions explícito)
// vence o papel.
test("GET /release: máscara de nome/documento por parties:read_personal e deny individual", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;

  const [
    { createApp },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
    { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests },
    { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests },
    { getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests },
  ] = await Promise.all([
    import("../../src/app.js"),
    import("../../src/modules/core-saas/services/core-saas.service.js"),
    import("../../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../../src/modules/core-saas/store/core-saas.store.js"),
    import("../../src/modules/charging/charge.service.js"),
    import("../../src/modules/impound/impound.service.js"),
    import("../../src/modules/release/release.service.js"),
  ]);

  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização Liberação Sintética", modules: ["customers"] });
  const manager = core.createUser({ tenantId: tenant.id, name: "Gestor Sintético", email: "release-privacy@example.invalid", roles: ["manager"] });

  const processId = await makeActiveProcess(tenant.id, getMemoryImpoundRepositoryForTests(), getMemoryChargeRepositoryForTests());
  await getMemoryReleaseRepositoryForTests().startReleaseAtomic({
    tenantId: tenant.id,
    processId,
    expectedFrom: "ACTIVE_CUSTODY",
    kind: "STANDARD",
    requirements: [],
    recipientName: "Pessoa Sintética Alfa",
    recipientDocument: "52998224725",
    recipientRelationship: "OWNER",
    actorId: manager.id,
    occurredAt: new Date(),
    chargeBasis: { expectedDailyCount: 0, enteredAt: new Date(), frozenAt: null },
  });

  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${processId}/release`;
    const headers = (permissions?: string) => ({
      "x-tenant-id": tenant.id,
      "x-user-id": manager.id,
      "x-role": "manager",
      ...(permissions !== undefined ? { "x-permissions": permissions } : {}),
    });

    const full = await fetch(base, { headers: headers() });
    assert.equal(full.status, 200);
    const fullBody = await full.json() as { data: { recipientName: string | null; recipientDocument: string | null } };
    assert.equal(fullBody.data.recipientName, "Pessoa Sintética Alfa");
    assert.equal(fullBody.data.recipientDocument, "52998224725");

    const masked = await fetch(base, { headers: headers("impound:read") });
    assert.equal(masked.status, 200);
    const maskedBody = await masked.json() as { data: { recipientName: string | null; recipientDocument: string | null } };
    assert.equal(maskedBody.data.recipientName, "P. S. A.");
    assert.equal(maskedBody.data.recipientDocument, "********725");
    assert.ok(!JSON.stringify(maskedBody).includes("Pessoa Sintética Alfa"));
    assert.ok(!JSON.stringify(maskedBody).includes("52998224725"));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    resetReleaseRuntimeForTests();
  }
});

async function makeActiveProcess(tenantId: string, impound: { openFromRemovalAtomic(input: Record<string, unknown>): Promise<{ id: string }>; applyTransition(input: Record<string, unknown>): Promise<unknown> }, charge: { setProfileForTests(tenantId: string, profileId: string, value: Record<string, unknown>): unknown }): Promise<string> {
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const arrivedAt = new Date(Date.now() - 2 * 86_400_000);
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade Sintética",
    unidentifiedReason: "Aguardando vistoria",
    completedAt: arrivedAt,
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: arrivedAt, actorId: undefined },
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "RECEPTION",
    to: "ACTIVE_CUSTODY",
    setEnteredAt: false,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  charge.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
    dailyServiceCatalogId,
  });
  return process.id;
}
