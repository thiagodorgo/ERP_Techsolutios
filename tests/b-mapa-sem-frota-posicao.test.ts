import assert from "node:assert/strict";
import test from "node:test";

import { FieldLocationService } from "../src/modules/field-location/field-location.service.js";
import { InMemoryFieldLocationRepository } from "../src/modules/field-location/field-location.repository.js";
import type { OperatorProfileService } from "../src/modules/operator-profiles/operator-profile.service.js";
import type { PrismaClient } from "@prisma/client";
import { organizationShowsVehicles } from "../src/modules/field-location/vehicle-position-access.js";

process.env.ERP_VEHICLE_TRACKING_ENABLED = "true";

const actor = { tenantId: "org", userId: "manager", roles: ["manager"] as const, permissions: [] };
const TECH = "cd010000-0000-4000-8000-000000000001";
async function fixture(consent = true) {
  const repository = new InMemoryFieldLocationRepository();
  const profiles = { findByUserId: async () => ({ trackingConsent: consent }) } as unknown as OperatorProfileService;
  const service = new FieldLocationService(repository, async () => profiles, {}, undefined, async () => true);
  const mobile = await repository.record({ tenantId: "org", operatorUserId: TECH, source: "mobile", latitude: -23, longitude: -46, recordedAt: new Date("2026-12-31T10:00:00Z") });
  for (let i = 0; i < 600; i++) await repository.record({ tenantId: "org", operatorUserId: TECH, source: "traccar", latitude: -22, longitude: -45, recordedAt: new Date(Date.parse("2026-12-31T11:00:00Z") + i) });
  return { service, mobile };
}

test("T-01 o ponto do técnico nunca vem do rastreador", async () => {
  const { service, mobile } = await fixture();
  assert.equal((await service.latestLiveForOperator(actor, TECH))?.id, mobile.id);
  assert.deepEqual((await service.listHistory(actor, { operatorUserId: TECH, limit: 500 })).map(p => p.id), [mobile.id]);
});

test("T-02 o técnico com rastreador mais novo continua no mapa pelo celular", async () => {
  const { service, mobile } = await fixture();
  assert.deepEqual((await service.listLatest(actor, { limit: 1 })).map(p => p.id), [mobile.id]);
});

test("CA-01 sem consentimento o rastreador não substitui o celular do técnico", async () => {
  const { service } = await fixture(false);
  assert.equal(await service.latestLiveForOperator(actor, TECH), undefined);
  assert.deepEqual(await service.listLatest(actor, {}), []);
});

test("T-03/T-04 empresa exige Frota e Telemetria e, com assinatura, adicional de rastreamento", async () => {
  for (const modules of [[], ["vehicles"], ["telemetry"], ["vehicles", "telemetry"]]) {
    for (const subscription of [null, { addons: [] }, { addons: [{ id: "tracking" }] }]) {
      const tx = {
        $executeRaw: async () => 0,
        tenant: { findUnique: async () => ({ modules }) },
        tenantSubscription: { findFirst: async () => subscription },
      };
      const prisma = { $transaction: async (work: (reader: typeof tx) => Promise<boolean>) => work(tx) } as unknown as PrismaClient;
      assert.equal(await organizationShowsVehicles("org", { prisma }), modules.length === 2 && (subscription === null || subscription.addons.length > 0));
    }
  }
});

test("CA-04 erro ao ler módulos ou contrato fecha a camada de carros", async () => {
  for (const failure of ["tenant", "subscription"]) {
    const tx = {
      $executeRaw: async () => 0,
      tenant: { findUnique: async () => { if (failure === "tenant") throw new Error("unavailable"); return { modules: ["vehicles", "telemetry"] }; } },
      tenantSubscription: { findFirst: async () => { throw new Error("unavailable"); } },
    };
    const prisma = { $transaction: async (work: (reader: typeof tx) => Promise<boolean>) => work(tx) } as unknown as PrismaClient;
    assert.equal(await organizationShowsVehicles("org", { prisma }), false);
  }
});

test("T-05 o aviso ao vivo do rastreador só sai para empresa com as duas", async () => {
  const { VehicleStreamGate } = await import("../src/modules/field-ops-realtime/field-ops-realtime.routes.js");
  let contracted = true;
  const first = new VehicleStreamGate("org-a", async () => contracted);
  const second = new VehicleStreamGate("org-b", async () => false);
  await Promise.all([first.refresh(), second.refresh()]);
  const tracker = { payload: { source: "traccar" } };
  const mobile = { payload: { source: "mobile" } };
  const dispatch = { payload: { entity_type: "field_dispatch" } };
  assert.equal(first.allows(tracker), true);
  assert.equal(second.allows(tracker), false);
  for (const gate of [first, second]) {
    assert.equal(gate.allows(mobile), true);
    assert.equal(gate.allows(dispatch), true);
  }
  contracted = false;
  await first.refresh();
  assert.equal(first.allows(tracker), false);
  const failure = new VehicleStreamGate("org-a", async () => { throw new Error("unavailable"); });
  await failure.refresh();
  assert.equal(failure.allows(tracker), false);
});
