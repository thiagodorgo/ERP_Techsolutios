import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { signAuthoritySession } from "../src/modules/portal-shared/index.js";
import {
  AuthorityRemovalTrackingService,
  estimateTowTravel,
} from "../src/modules/authority/authority-removal-tracking.service.js";
import {
  PrismaAuthorityRemovalTrackingRepository,
  type AuthorityRemovalTrackingRepository,
} from "../src/modules/authority/authority-removal-tracking.repository.js";

test("T-J5-04 · rótulo honesto de distância e tempo", () => {
  assert.deepEqual(estimateTowTravel(14), {
    distanceLabel: "~14 km (linha reta)",
    durationLabel: "~30 min (estimado, sem trânsito)",
    distanceKm: 14,
    durationMinutes: 30,
  });
  assert.equal(estimateTowTravel(null), null);
  assert.equal(estimateTowTravel(Number.NaN), null);
});

test("T-J5-04 · projeção calcula linha reta e marca posição antiga sem inventar destino", async () => {
  const credentialId = randomUUID();
  const requestId = randomUUID();
  const secret = "b-j5-tracking-unit-session-secret";
  let status = "on_route";
  let yardArrived = false;
  const repository: AuthorityRemovalTrackingRepository = {
    async findOwnTracking(input) {
      assert.equal(input.credentialId, credentialId);
      assert.equal(input.requestId, requestId);
      return {
        status,
        yardArrived,
        driverLabel: "Equipe operacional",
        towVehicleLabel: "TOW1A23 · Guincho",
        latitude: -23.5505,
        longitude: -46.6333,
        capturedAt: new Date("2026-12-19T23:40:00.000Z"),
        yardLabel: "Pátio central",
        yardLatitude: -23.5005,
        yardLongitude: -46.6003,
      };
    },
  };
  const service = new AuthorityRemovalTrackingService({
    tenantId: randomUUID(),
    sessionSecret: secret,
    repository,
    canShowTracking: async () => true,
    now: () => Date.parse("2026-12-20T00:00:00.000Z"),
  });
  const token = await signAuthoritySession({ credentialId }, { secret });

  const result = await service.getRemovalTracking({ authorization: `Bearer ${token}`, requestId });
  assert.equal(result.kind, "ok");
  if (result.kind !== "ok") return;
  assert.equal(result.value.isStale, true);
  assert.equal(result.value.terminal, false);
  assert.match(result.value.travel?.distanceLabel ?? "", /^~[0-9.,]+ km \(linha reta\)$/);
  assert.match(result.value.travel?.durationLabel ?? "", /^~[0-9]+ min \(estimado, sem trânsito\)$/);
  assert.deepEqual(Object.keys(result.value).sort(), [
    "capturedAt",
    "driverLabel",
    "isStale",
    "position",
    "status",
    "terminal",
    "towVehicleLabel",
    "travel",
    "yardLabel",
  ]);

  status = "accepted";
  const beforeRoute = await service.getRemovalTracking({ authorization: `Bearer ${token}`, requestId });
  assert.equal(beforeRoute.kind, "ok");
  assert.equal(beforeRoute.value.status, "accepted");
  assert.equal(beforeRoute.value.terminal, false);
  assert.equal(beforeRoute.value.position, null, "J1-01A: o aceite ainda não libera o ponto exato");
  assert.equal(beforeRoute.value.travel, null);
  assert.equal(beforeRoute.value.capturedAt, null);
  assert.equal(beforeRoute.value.isStale, false);

  status = "on_route";
  yardArrived = true;
  const afterArrival = await service.getRemovalTracking({ authorization: 'Bearer ' + token, requestId });
  assert.equal(afterArrival.kind, "ok");
  assert.equal(afterArrival.value.status, "arrived");
  assert.equal(afterArrival.value.terminal, true, "T-J5-08: a chegada encerra a leitura antes da finalização");
  assert.equal(afterArrival.value.position, null);
  assert.equal(afterArrival.value.travel, null);
  assert.equal(afterArrival.value.capturedAt, null);
  assert.equal(afterArrival.value.isStale, false);
});

test("T-J5-06 · sessão usa somente a credencial assinada e alheio recebe não encontrado", async () => {
  const ownCredentialId = randomUUID();
  const requestId = randomUUID();
  const secret = "b-j5-tracking-isolation-session-secret";
  const repository: AuthorityRemovalTrackingRepository = {
    async findOwnTracking(input) {
      assert.equal(input.credentialId, ownCredentialId);
      return undefined;
    },
  };
  const service = new AuthorityRemovalTrackingService({
    tenantId: randomUUID(),
    sessionSecret: secret,
    repository,
    canShowTracking: async () => false,
  });
  const token = await signAuthoritySession({ credentialId: ownCredentialId }, { secret });
  assert.deepEqual(
    await service.getRemovalTracking({ authorization: `Bearer ${token}`, requestId }),
    { kind: "not_found" },
  );
  assert.deepEqual(await service.getRemovalTracking({ requestId }), { kind: "session_invalid" });
});

test("T-J5-06 · portal sem rastreamento contratado recebe somente a situação", async () => {
  const credentialId = randomUUID();
  const tenantId = randomUUID();
  const requestId = randomUUID();
  const secret = "b-j5-status-only-test-session";
  const repository: AuthorityRemovalTrackingRepository = {
    async findOwnTracking() {
      return {
        status: "on_route",
        yardArrived: false,
        driverLabel: "Equipe de campo",
        towVehicleLabel: "TOW1A23",
        latitude: -23.5,
        longitude: -46.6,
        capturedAt: new Date(),
        yardLabel: "Pátio",
        yardLatitude: -23.4,
        yardLongitude: -46.5,
      };
    },
  };
  const service = new AuthorityRemovalTrackingService({
    tenantId,
    sessionSecret: secret,
    repository,
    canShowTracking: async () => false,
  });
  const token = await signAuthoritySession({ credentialId }, { secret });
  const result = await service.getRemovalTracking({ authorization: "Bearer " + token, requestId });
  assert.deepEqual(result, { kind: "status_only", status: "on_route", terminal: false });
});

test("T-J5-06 · J1-01B exige assinatura e adicional de rastreamento vigentes", async () => {
  let subscription: { addons: Array<{ id: string }> } | null = { addons: [{ id: randomUUID() }] };
  const tx = {
    $executeRaw: async () => 0,
    tenant: { findUnique: async () => ({ modules: ["vehicles", "telemetry"] }) },
    tenantSubscription: { findFirst: async () => subscription },
  };
  const prisma = {
    $transaction: <T>(work: (client: typeof tx) => Promise<T>) => work(tx),
  } as unknown as PrismaClient;
  const repository = new PrismaAuthorityRemovalTrackingRepository(prisma);
  const tenantId = randomUUID();
  const at = new Date("2026-12-29T12:00:00.000Z");

  assert.equal(await repository.canShowTracking(tenantId, at), true);
  subscription = { addons: [] };
  assert.equal(await repository.canShowTracking(tenantId, at), false);
  subscription = null;
  assert.equal(await repository.canShowTracking(tenantId, at), false, "módulos preservados não liberam após cancelamento");
});
