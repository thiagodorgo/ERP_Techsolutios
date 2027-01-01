import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { TelemetryService } from "../src/modules/telemetry/telemetry.service.js";
import { InMemoryTelemetryRepository } from "../src/modules/telemetry/telemetry.repository.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { FLEET_PROFILE_DEFAULTS, restrictFleetToReach } from "../src/modules/core-saas/permissions/fleet-profile-policy.js";
import { classifyYardArea } from "../src/modules/navigation/yard-areas.js";

const profileId = "10000000-0000-4000-8000-000000000001";
const actor = { tenantId: "10000000-0000-4000-8000-000000000002", userId: "10000000-0000-4000-8000-000000000003", roles: ["manager"] as const, permissions: ["telemetry:read"] as const };
const window = { from: "2027-01-01T00:00:00Z", to: "2027-01-01T23:00:00Z", professionalId: profileId };

test("T-R1 trajeto autorizado lê pessoa, alcance e pontos na mesma transação", async () => {
  const events: string[] = [];
  const tx = { operatorProfile: { findFirst: async (query: unknown) => {
    assert.deepEqual(query, { where: { tenant_id: actor.tenantId, id: profileId }, select: { user_id: true, full_name: true } });
    events.push("profile");
    return { user_id: actor.userId, full_name: "Profissional" };
  } } } as unknown as Prisma.TransactionClient;
  const repository = new InMemoryTelemetryRepository();
  Object.assign(repository, {
    inReadTransaction: async (tenant: string, work: (repo: unknown, transaction: unknown) => Promise<unknown>) => {
      assert.equal(tenant, actor.tenantId);
      events.push("begin");
      const result = await work(repository, tx);
      events.push("end");
      return result;
    },
    listPoints: async (input: { tenantId: string; operatorProfileId: string }) => {
      assert.equal(input.tenantId, actor.tenantId);
      assert.equal(input.operatorProfileId, profileId);
      events.push("points");
      return [];
    },
  });
  const legacyLookup = async () => ({ get: async () => ({ userId: actor.userId, fullName: "Profissional" }) });
  const readReach = async (input: { userIds: readonly string[] }, transaction?: Prisma.TransactionClient) => {
    assert.equal(transaction, tx);
    assert.deepEqual(input.userIds, [actor.userId]);
    events.push("reach");
    const scope = resolveUserAccessScope([]);
    return { actorScope: scope, scopeOf: () => scope };
  };
  const service = new TelemetryService(repository, legacyLookup as never, readReach);
  assert.deepEqual(await service.getTrack(actor, window), []);
  assert.deepEqual(events, ["begin", "profile", "reach", "points", "end"]);
});

test("T-R2 Rastreamento disponível aos perfis aprovados com alcance por pátio", () => {
  for (const role of ["tenant_admin", "manager", "operator", "field_dispatcher", "auditor"]) {
    const permissions = restrictFleetToReach(FLEET_PROFILE_DEFAULTS[role]!, false);
    assert.ok(permissions.includes("screen:telemetry.rastreamento"), role);
  }
});

test("T-R3 portões de trajeto e opções usam recorte do servidor", () => {
  for (const path of ["/telemetry/track", "/telemetry/vehicle-track", "/telemetry/vehicle-options"]) {
    assert.equal(classifyYardArea("GET", path)?.class, "SEPARA", path);
  }
});

test("T-R4 leitor recusa alcance vazio antes de consultar pontos", async () => {
  const tx = { operatorProfile: { findFirst: async () => ({ user_id: "10000000-0000-4000-8000-000000000004", full_name: "Profissional" }) } } as unknown as Prisma.TransactionClient;
  const repository = new InMemoryTelemetryRepository();
  repository.inReadTransaction = async (_tenant, work) => work(repository, tx);
  let pointReads = 0;
  repository.listPoints = async () => { pointReads++; return []; };
  const nobody = resolveUserAccessScope([]);
  const readReach = async () => ({ actorScope: nobody, scopeOf: () => nobody });
  const service = new TelemetryService(repository, undefined, readReach);
  await assert.rejects(service.getTrack(actor, window), { statusCode: 404, reason: "professional_not_found" });
  assert.equal(pointReads, 0);
});
