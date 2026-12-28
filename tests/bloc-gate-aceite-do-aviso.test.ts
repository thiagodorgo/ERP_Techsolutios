import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

const ACCEPT_ROUTE = "/api/v1/mobile/location-consent";
const REVOKE_ROUTE = "/api/v1/mobile/location-consent/revoke";
const POSITION_ROUTE = "/api/v1/mobile/field-locations";
const NEW_TEXT_VERSION = "2026-12.b-loc-gate.v1";
const OLD_TEXT_VERSION = "2026-11.b-san3-17.v1";

type Headers = Record<string, string>;
type JsonResponse = { readonly status: number; readonly body: any };
type Harness = Awaited<ReturnType<typeof createHarness>>;

async function createHarness() {
  const [{ createApp }, fieldLocation, coreSaas, memory, store, profiles] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/field-location/field-location.service.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/operator-profiles/operator-profile.service.js"),
  ]);
  fieldLocation.resetFieldLocationRuntimeForTests();
  profiles.resetOperatorProfileRuntimeForTests();

  const registry = new coreSaas.CoreSaasRegistry(new store.InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização do teste do aviso" });
  const admin = registry.createUser({
    tenantId: tenant.id,
    name: "Admin do teste",
    email: `loc-gate-admin-${randomUUID()}@example.com`,
    roles: ["tenant_admin"],
  });
  const server: Server = createApp(new memory.MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const request = async (path: string, headers: Headers, method = "GET", body?: unknown): Promise<JsonResponse> => {
    const response = await fetch(baseUrl + path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  };
  const as = (userId: string, role: string): Headers => ({
    "x-tenant-id": tenant.id,
    "x-user-id": userId,
    "x-role": role,
  });

  return {
    request,
    as,
    admin: as(admin.id, "tenant_admin"),
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fieldLocation.resetFieldLocationRuntimeForTests();
      profiles.resetOperatorProfileRuntimeForTests();
    },
  };
}

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await createHarness();
  try {
    await run(harness);
  } finally {
    await harness.close();
  }
}

function decision(textVersion: string, offsetMs = 1_000): Record<string, unknown> {
  return {
    decided_at: new Date(Date.now() + offsetMs).toISOString(),
    client_action_id: randomUUID(),
    text_version: textVersion,
  };
}

async function createProfile(harness: Harness, userId: string, trackingConsent: boolean): Promise<string> {
  const response = await harness.request("/api/v1/operator-profiles", harness.admin, "POST", {
    user_id: userId,
    full_name: "Pessoa Operadora", phone: "11999990000",
    tracking_consent: trackingConsent,
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data.id as string;
}

test("TB1 aviso novo em perfil desligado responde 200 applied e liga o registro", async () => {
  await withHarness(async (harness) => {
    const technician = randomUUID();
    const profileId = await createProfile(harness, technician, false);

    const accepted = await harness.request(
      ACCEPT_ROUTE,
      harness.as(technician, "field_technician"),
      "POST",
      decision(NEW_TEXT_VERSION),
    );

    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.data.status, "applied");
    assert.equal(accepted.body.data.granted, true);
    const profile = await harness.request(`/api/v1/operator-profiles/${profileId}`, harness.admin);
    assert.equal(profile.body.data.trackingConsent, true);
  });
});

test("TB2 perfil já ligado aceita o texto novo e responde 200 applied", async () => {
  await withHarness(async (harness) => {
    const technician = randomUUID();
    await createProfile(harness, technician, false);
    const actor = harness.as(technician, "field_technician");
    const oldAccepted = await harness.request(ACCEPT_ROUTE, actor, "POST", decision(OLD_TEXT_VERSION, 1_000));
    assert.equal(oldAccepted.status, 200, JSON.stringify(oldAccepted.body));

    const newAccepted = await harness.request(ACCEPT_ROUTE, actor, "POST", decision(NEW_TEXT_VERSION, 2_000));

    assert.equal(newAccepted.status, 200, JSON.stringify(newAccepted.body));
    assert.equal(newAccepted.body.data.status, "applied");
    assert.equal(newAccepted.body.data.granted, true);
  });
});

test("TB3 gestor não liga perfil e perfis negados continuam desligados até ato do titular", async () => {
  await withHarness(async (harness) => {
    const technician = randomUUID();
    const profileId = await createProfile(harness, technician, false);

    const managerAttempt = await harness.request(`/api/v1/operator-profiles/${profileId}`, harness.admin, "PATCH", {
      tracking_consent: true,
    });

    assert.equal(managerAttempt.status, 422, JSON.stringify(managerAttempt.body));
    const profile = await harness.request(`/api/v1/operator-profiles/${profileId}`, harness.admin);
    assert.equal(profile.body.data.trackingConsent, false);
  });
});

test("TB4 retirada com texto novo desliga e a posição seguinte recebe tracking_consent_required", async () => {
  await withHarness(async (harness) => {
    const technician = randomUUID();
    await createProfile(harness, technician, false);
    const actor = harness.as(technician, "field_technician");
    assert.equal((await harness.request(ACCEPT_ROUTE, actor, "POST", decision(NEW_TEXT_VERSION))).status, 200);

    const revoked = await harness.request(REVOKE_ROUTE, actor, "POST", decision(NEW_TEXT_VERSION, 2_000));
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.equal(revoked.body.data.status, "applied");
    assert.equal(revoked.body.data.granted, false);

    const position = await harness.request(POSITION_ROUTE, actor, "POST", {
      latitude: -23.55052,
      longitude: -46.633308,
    });
    assert.equal(position.status, 422, JSON.stringify(position.body));
    assert.equal(position.body.error?.reason, "tracking_consent_required");
  });
});
