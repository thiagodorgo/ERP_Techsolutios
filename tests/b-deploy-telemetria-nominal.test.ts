import assert from "node:assert/strict";
import test from "node:test";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { deriveScreenPermissions } from "../src/modules/navigation/screen-access.registry.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";

const keys = ["screen:telemetry.rastreamento", "screen:telemetry.quilometragem"];
test("F8: telas de localização não são herdadas por nenhum papel", () => {
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    for (const key of keys) assert.equal(permissions.includes(key as never), false, `${role}: ${key}`);
  }
});
test("F8: ação e módulos não derivam liberação nominal", () => {
  const derived = deriveScreenPermissions(["telemetry:read"], ["vehicles", "telemetry"]);
  for (const key of keys) assert.equal(derived.includes(key), false, key);
});
test("F8: menu oculta as duas telas sem concessão nominal", () => {
  const menu = getMenuForCurrentUser({ tenantId: "synthetic", roles: ["manager"], permissions: ["telemetry:read"], enabledModules: ["vehicles", "telemetry"] });
  assert.equal(JSON.stringify(menu).includes('"id":"telemetry.rastreamento"'), false);
  assert.equal(JSON.stringify(menu).includes('"id":"telemetry.quilometragem"'), false);
});

import { organizationShowsVehicles } from "../src/modules/field-location/vehicle-position-access.js";
import { createTelemetryRouter } from "../src/modules/telemetry/telemetry.routes.js";
import type { Request, Response, NextFunction } from "express";
import { randomUUID } from "node:crypto";

test("F8: contratação consulta organização e assinatura no mesmo contexto", async () => {
  const tenantId = randomUUID();
  let modules = ["vehicles", "telemetry"];
  let subscription: { addons: { id: string }[] } | null = null;
  let broken = false;
  const client = { $transaction: async (work: (tx: unknown) => unknown) => work({
    $executeRaw: async (_sql: unknown, tenant: string) => { assert.equal(tenant, tenantId); },
    tenant: { findUnique: async (args: { where: { id: string } }) => {
      assert.equal(args.where.id, tenantId); if (broken) throw Error("unavailable"); return { modules };
    } },
    tenantSubscription: { findFirst: async (args: { where: { tenant_id: string }; select: { addons: { where: { tenant_id: string } } } }) => {
      assert.equal(args.where.tenant_id, tenantId); assert.equal(args.select.addons.where.tenant_id, tenantId); return subscription;
    } },
  }) };
  const enabled = () => organizationShowsVehicles(tenantId, { prisma: client as never });
  assert.equal(await enabled(), true);
  subscription = { addons: [] }; assert.equal(await enabled(), false);
  subscription = { addons: [{ id: "synthetic" }] }; assert.equal(await enabled(), true);
  for (const absent of ["vehicles", "telemetry"]) { modules = ["vehicles", "telemetry"].filter((m) => m !== absent); assert.equal(await enabled(), false); }
  modules = ["vehicles", "telemetry"]; broken = true; assert.equal(await enabled(), false);
});

for (const path of ["/telemetry/track", "/telemetry/km"]) {
  test(`F8: ${path} recusa contratação ausente e erro antes do controlador`, async () => {
    const tenantId = randomUUID();
    for (const outcome of [false, true, "error"]) {
      const router = createTelemetryRouter(undefined, async (tenant) => { assert.equal(tenant, tenantId); if (outcome === "error") throw Error("unavailable"); return outcome === true; });
      const route = router.stack.find((layer) => layer.route?.path === path)?.route;
      assert.ok(route);
      let status = 0, reason = "", next = 0;
      const response = { status(code: number) { status = code; return this; }, json(body: { error: { reason: string } }) { reason = body.error.reason; } };
      await route.stack[2].handle({ tenantContext: { tenantId } } as unknown as Request, response as unknown as Response, (() => { next++; }) as NextFunction);
      assert.equal(next, outcome === true ? 1 : 0);
      if (outcome !== true) { assert.equal(status, 403); assert.equal(reason, "tracking_not_contracted"); }
    }
  });
}
