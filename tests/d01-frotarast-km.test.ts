import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { TelemetryService } from "../src/modules/telemetry/telemetry.service.js";
import { InMemoryTelemetryRepository } from "../src/modules/telemetry/telemetry.repository.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { FLEET_PROFILE_DEFAULTS, restrictFleetToReach } from "../src/modules/core-saas/permissions/fleet-profile-policy.js";
import { classifyYardArea } from "../src/modules/navigation/yard-areas.js";

test("T-K1 somas usam os pontos da transação que conferiu o alcance", async () => {
  const actor = { tenantId: "10000000-0000-4000-8000-000000000002", userId: "10000000-0000-4000-8000-000000000003", roles: ["manager"] as const, permissions: ["telemetry:read"] as const };
  const profileId = "10000000-0000-4000-8000-000000000001";
  const events: string[] = [];
  const tx = { operatorProfile: { findFirst: async () => {
    events.push("profile");
    return { user_id: actor.userId, full_name: "Profissional" };
  } } } as unknown as Prisma.TransactionClient;
  const repository = new InMemoryTelemetryRepository();
  for (const point of [0, 1]) await repository.insert({ tenantId: actor.tenantId, operatorProfileId: profileId, eventType: "heartbeat", capturedAt: new Date(`2027-01-01T1${point}:00:00Z`), lat: point * 0.001, lng: 0, clientActionId: `point-${point}` });
  repository.inReadTransaction = async (tenant, work) => {
    assert.equal(tenant, actor.tenantId);
    events.push("begin");
    const result = await work(repository, tx);
    events.push("end");
    return result;
  };
  const readReach = async (_input: unknown, transaction?: Prisma.TransactionClient) => {
    assert.equal(transaction, tx);
    events.push("reach");
    const scope = resolveUserAccessScope([]);
    return { actorScope: scope, scopeOf: () => scope };
  };
  const service = new TelemetryService(repository, (async () => ({ get: async () => ({ userId: actor.userId, fullName: "Profissional" }) })) as never, readReach);
  const result = await service.getKm(actor, { professionalId: profileId, from: "2027-01-01T00:00:00Z", to: "2027-01-01T23:00:00Z" });
  assert.deepEqual(result, [{ professionalLabel: "Profissional", day: "2027-01-01", kmTotal: 0.1, pointsUsed: 2 }]);
  assert.deepEqual(events, ["begin", "profile", "reach", "end"]);
});

test("T-K2 Quilometragem disponível por pátio apenas nos perfis aprovados", () => {
  for (const role of ["tenant_admin", "manager", "auditor", "operator", "field_dispatcher", "finance"]) {
    const permissions = restrictFleetToReach(FLEET_PROFILE_DEFAULTS[role]!, false);
    assert.equal(permissions.includes("screen:telemetry.quilometragem"), ["tenant_admin", "manager", "auditor"].includes(role), role);
  }
});

test("T-K3 portão da Quilometragem usa recorte do servidor", () => {
  assert.equal(classifyYardArea("GET", "/telemetry/km")?.class, "SEPARA");
});
