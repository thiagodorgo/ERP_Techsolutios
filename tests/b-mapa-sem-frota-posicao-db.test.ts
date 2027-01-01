import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createMapaDb } from "./helpers/b-mapa-db.js";

test("B-MAPA F1 — técnico, contrato e posição mínima", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async t => {
  const h = await createMapaDb();
  try {
    const tech = await h.user();
    await h.db.$executeRaw`INSERT INTO operator_profiles (tenant_id,user_id,full_name,tracking_consent,tracking_consent_at)
      VALUES (${h.org.tenantId}::uuid,${tech}::uuid,'Técnico',true,now())`;
    const old = new Date(Date.now() - 86_400_000);
    const mobile = await h.db.fieldOperatorLocation.create({ data: { tenant_id: h.org.tenantId, operator_user_id: tech, source: "mobile", latitude: -23, longitude: -46, recorded_at: old, metadata: {} } });
    await h.db.fieldOperatorLocation.createMany({ data: Array.from({ length: 600 }, (_, index) => ({ tenant_id: h.org.tenantId, operator_user_id: tech,
      source: "traccar", latitude: -24, longitude: -47, recorded_at: new Date(old.getTime() + 1_000 + index), metadata: {} })) });
    await t.test("T-01 técnico vem do celular mesmo com 600 posições mais novas do rastreador", async () => {
      const result = await h.request("GET", "/field-locations/latest");
      assert.equal(result.status, 200); assert.equal(result.json.data.length, 1); assert.equal(result.json.data[0].id, mobile.id);
      assert.equal(result.json.data[0].source, "mobile");
    });
    await t.test("T-02 celular antigo não é atualizado pelo carro e sem consentimento desaparece", async () => {
      const result = await h.request("GET", "/field-locations/latest");
      assert.equal(result.json.data[0].id, mobile.id); assert.equal(result.json.data[0].recordedAt, old.toISOString());
      await h.db.operatorProfile.updateMany({ where: { tenant_id: h.org.tenantId, user_id: tech }, data: { tracking_consent: false } });
      assert.equal((await h.request("GET", "/field-locations/latest")).json.data.length, 0);
      await h.db.operatorProfile.updateMany({ where: { tenant_id: h.org.tenantId, user_id: tech }, data: { tracking_consent: true } });
    });
    await t.test("T-03 só as duas liberações ligam a camada, sem exigir tela nominal", async () => {
      for (const modules of [[], ["vehicles"], ["telemetry"], ["vehicles", "telemetry"]]) {
        await h.db.tenant.update({ where: { id: h.org.tenantId }, data: { modules: ["field_operations", ...modules] } });
        const response = await h.request("GET", "/operations/vehicle-positions");
        assert.equal(response.status, 200); assert.deepEqual(response.json, { enabled: modules.length === 2, items: [] });
        assert.match(response.cache ?? "", /no-store/);
      }
    });
    await t.test("T-04 assinatura vigente precisa do adicional vigente", async () => {
      const plan = await h.db.subscriptionPlan.create({ data: { code: `mapa-${randomUUID()}`, name: "Plano teste", kind: "base" } });
      const addon = await h.db.subscriptionPlan.create({ data: { code: `mapa-${randomUUID()}`, name: "Rastreamento teste", kind: "addon_tracking" } });
      const subscription = await h.db.tenantSubscription.create({ data: { tenant_id: h.org.tenantId, plan_id: plan.id, valid_from: new Date(Date.now() - 86_400_000) } });
      assert.equal((await h.request("GET", "/operations/vehicle-positions")).json.enabled, false);
      const extra = await h.db.tenantSubscriptionAddon.create({ data: { tenant_id: h.org.tenantId, subscription_id: subscription.id, plan_id: addon.id, valid_from: new Date(Date.now() - 86_400_000) } });
      assert.equal((await h.request("GET", "/operations/vehicle-positions")).json.enabled, true);
      await h.db.tenantSubscriptionAddon.update({ where: { id: extra.id }, data: { valid_to: new Date(Date.now() - 1_000) } });
      assert.equal((await h.request("GET", "/operations/vehicle-positions")).json.enabled, false);
      await h.db.tenantSubscription.update({ where: { id: subscription.id }, data: { valid_to: new Date(Date.now() - 1_000), status: "ended" } });
    });
    await t.test("T-06 histórico respeita negação individual e continua sem Traccar", async () => {
      const url = `/field-locations/history?operatorUserId=${tech}&limit=500`;
      const permission = await h.db.permission.findUniqueOrThrow({ where: { key: "screen:telemetry.rastreamento" } });
      const denied = await h.db.userPermissionGrant.create({ data: {
        tenant_id: h.org.tenantId, user_id: h.org.userId, permission_id: permission.id, effect: "deny",
        starts_at: new Date("2020-01-01T00:00:00.000Z"), reason: "Recusa individual do cenário",
        created_by: h.org.userId, updated_by: h.org.userId,
      } });
      assert.equal((await h.request("GET", url)).status, 403);
      await h.db.userPermissionGrant.update({ where: { id: denied.id }, data: { revoked_at: new Date() } });
      await h.grant("screen:telemetry.rastreamento");
      const allowed = await h.request("GET", url);
      assert.equal(allowed.status, 200); assert.equal(allowed.json.data.length, 1); assert.equal(allowed.json.data[0].id, mobile.id);
    });
    await t.test("T-07 posição de carro respeita o pátio persistido do leitor", async () => {
      const car = await h.vehicle();
      const binding = await h.db.vehicleTrackingBinding.create({ data: { tenant_id: h.org.tenantId, vehicle_id: car.id, instance_key: `mapa-${randomUUID()}`, external_device_key: randomUUID() } });
      await h.db.$executeRaw`INSERT INTO vehicle_last_positions (tenant_id,vehicle_id,binding_id,latitude,longitude,fix_time,received_at)
        VALUES (${h.org.tenantId}::uuid,${car.id}::uuid,${binding.id}::uuid,-23,-46,now(),now())`;
      const otherOrg = await h.db.tenant.create({ data: { name: "Outra organização", slug: `mapa-other-${randomUUID()}`, modules: ["vehicles", "telemetry"] } });
      const otherCar = await h.db.vehicle.create({ data: { tenant_id: otherOrg.id, plate: "OTH1A11", model: "Outro guincho" } });
      const otherBinding = await h.db.vehicleTrackingBinding.create({ data: { tenant_id: otherOrg.id, vehicle_id: otherCar.id, instance_key: randomUUID(), external_device_key: randomUUID() } });
      await h.db.$executeRaw`INSERT INTO vehicle_last_positions (tenant_id,vehicle_id,binding_id,latitude,longitude,fix_time,received_at)
        VALUES (${otherOrg.id}::uuid,${otherCar.id}::uuid,${otherBinding.id}::uuid,-24,-47,now(),now())`;
      const isolated = await h.request("GET", "/operations/vehicle-positions");
      assert.deepEqual(isolated.json.items.map((item: { vehicleId: string }) => item.vehicleId), [car.id]);
      const branch = await h.db.branch.create({ data: { tenant_id: h.org.tenantId, name: "Outra filial", code: randomUUID() } });
      const yard = await h.db.yard.create({ data: { tenant_id: h.org.tenantId, branch_id: branch.id, name: "Outro pátio", address: "Local teste" } });
      await h.db.vehicle.update({ where: { id: car.id }, data: { base_yard_id: yard.id } });
      await h.db.$executeRaw`UPDATE user_access_scopes SET scope_type='YARD',yard_id=${h.yard.id}::uuid WHERE tenant_id=${h.org.tenantId}::uuid AND user_id=${h.org.userId}::uuid`;
      assert.deepEqual((await h.request("GET", "/operations/vehicle-positions")).json.items, []);
    });
  } finally { await h.close(); }
});
