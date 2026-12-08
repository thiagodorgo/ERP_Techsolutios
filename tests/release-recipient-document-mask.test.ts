import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import type { User } from "../src/modules/core-saas/types/core-saas.types.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const ORG_A = "00000000-0000-4000-8000-000000000001";

type Row = { tenantId: string; processId: string };
type Fixture = { baseUrl: string; users: Map<string, User>; x1: Row };
let f: Fixture;
let server: Server;

const SEM_PESSOAL = { "x-permissions": ROLE_PERMISSIONS.manager.filter((p) => p !== "parties:read_personal").join(",") };

function headers(tenantId: string, role: "manager" | "tenant_admin"): Record<string, string> {
  return {
    "x-tenant-id": tenantId,
    "x-user-id": f.users.get(`${tenantId}:${role}`)!.id,
    "x-role": role,
  };
}

async function getRelease(tenantId = ORG_A, role: "manager" | "tenant_admin" = "manager", extra: Record<string, string> = {}) {
  const response = await fetch(`${f.baseUrl}/api/v1/impound-processes/${f.x1.processId}/release`, {
    headers: { ...headers(tenantId, role), ...extra },
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Record<string, any> };
}

before(async () => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, yards, impounds, releases] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/yard/yard.service.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/release/release.service.js"),
  ]);
  yards.resetYardRuntimeForTests();
  impounds.resetImpoundRuntimeForTests();
  releases.resetReleaseRuntimeForTests();
  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  const tenant = store.saveTenant({ id: ORG_A, name: "Organização Fictícia", status: "active", modules: ["dashboard", "patios"], createdAt: new Date("2026-01-01T00:00:00.000Z") });
  const users = new Map<string, User>();
  for (const role of ["manager", "tenant_admin"] as const) {
    const user = core.createUser({ tenantId: tenant.id, name: `Usuário ${role}`, email: `${role}@example.test`, roles: [role] });
    users.set(`${tenant.id}:${role}`, user);
  }
  const yard = await yards.getMemoryYardRepositoryForTests().createYard({ tenantId: ORG_A, name: "Pátio Central", address: "Rua A, 1", timezone: "America/Sao_Paulo" });
  const profileId = randomUUID();
  const process = await impounds.getMemoryImpoundRepositoryForTests().createProcess({
    tenantId: ORG_A,
    profileId,
    yardId: yard.id,
    vehicleUnidentified: false,
    vehiclePlate: "AAA0001",
    vehicleChassis: "CHASSIS0001",
    ownerName: "Dono Teste",
    originAuthority: "Autoridade de teste",
    openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: null }, occurredAt: new Date("2026-01-02T02:00:00.000Z") },
  });
  await impounds.getMemoryImpoundRepositoryForTests().applyTransition({ tenantId: ORG_A, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date("2026-01-02T02:30:00.000Z") } });
  await impounds.getMemoryImpoundRepositoryForTests().applyTransition({ tenantId: ORG_A, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date("2026-01-02T03:00:00.000Z") } });
  await releases.getMemoryReleaseRepositoryForTests().startReleaseAtomic({
    tenantId: ORG_A,
    processId: process.id,
    expectedFrom: "ACTIVE_CUSTODY",
    kind: "STANDARD",
    requirements: [],
    recipientName: "Fulano de Tal",
    recipientDocument: "98765432100",
    occurredAt: new Date("2026-01-03T12:00:00.000Z"),
    chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: null },
  });
  server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  const address = server.address() as AddressInfo;
  f = { baseUrl: `http://127.0.0.1:${address.port}`, users, x1: { tenantId: ORG_A, processId: process.id } };
});

after(async () => { if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); });

test("T-09 toReleaseViewDto mascara recipientDocument por padrão", async () => {
  const { toReleaseViewDto } = await import("../src/modules/release/release.dto.js");
  const view = await (await import("../src/modules/release/release.service.js")).getMemoryReleaseRepositoryForTests().getActiveReleaseView(ORG_A, f.x1.processId);
  assert.ok(view);
  const dto = toReleaseViewDto(view);
  assert.equal(dto.data.recipientDocument, "********100");
});

test("T-11 GET da liberação sem parties:read_personal devolve recipientDocument mascarado", async () => {
  const got = await getRelease(ORG_A, "manager", SEM_PESSOAL);
  assert.equal(got.status, 200);
  assert.equal(got.body.data.recipientDocument, "********100");
});

test("T-10 toReleaseViewDto com personalDataRead=true devolve o documento em claro", async () => {
  const { toReleaseViewDto } = await import("../src/modules/release/release.dto.js");
  const view = await (await import("../src/modules/release/release.service.js")).getMemoryReleaseRepositoryForTests().getActiveReleaseView(ORG_A, f.x1.processId);
  assert.ok(view);
  const dto = toReleaseViewDto(view, true);
  assert.equal(dto.data.recipientDocument, "98765432100");
});

test("T-12 GET da liberação como tenant_admin devolve recipientDocument em claro", async () => {
  const got = await getRelease(ORG_A, "tenant_admin");
  assert.equal(got.status, 200);
  assert.equal(got.body.data.recipientDocument, "98765432100");
});
