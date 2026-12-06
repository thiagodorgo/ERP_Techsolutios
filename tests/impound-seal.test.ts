import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryImpoundService, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";

const actor = (tenantId = randomUUID()): ImpoundActorContext => ({
  tenantId, userId: randomUUID(), roles: ["manager"],
  permissions: ["impound:read", "impound:create", "impound:update", "impound:transition"],
});

function body(seal?: string) {
  return {
    profile_id: randomUUID(), origin_authority: "Órgão", vehicle_plate: "ABC1D23",
    vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Azul",
    removal_document_number: "REM-1", yard_id: randomUUID(),
    ...(seal ? { seal_number: seal } : {}),
  };
}

test("T-17: cadastro conserva lacre declarado; chegada confirma em STATUS_CHANGE seguido de SEAL", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const a = actor();
  const created = await service.create(a, body("DECLARADO"));
  assert.equal(created.status, "IN_REMOVAL");
  assert.equal(created.sealNumber, "DECLARADO");
  assert.equal(created.enteredAt, undefined);
  assert.deepEqual((await service.listEvents(a, created.id)).map((event) => event.type), ["STATUS_CHANGE"]);

  const received = await service.transition(a, created.id, { to: "RECEPTION", sealNumber: "CONFIRMADO" });
  assert.equal(received.sealNumber, "CONFIRMADO");
  assert.ok(received.enteredAt);
  const events = await service.listEvents(a, created.id);
  assert.deepEqual(events.map((event) => event.type), ["STATUS_CHANGE", "STATUS_CHANGE", "SEAL"]);
  assert.deepEqual(events[2]?.payload, { sealNumber: "CONFIRMADO" });
  assert.equal((await service.verify(a, created.id)).valid, true);
});

test("T-17: chegada sem lacre conserva declaração e não cria SEAL", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const a = actor();
  const created = await service.create(a, body("DECLARADO"));
  const received = await service.transition(a, created.id, { to: "RECEPTION" });
  assert.equal(received.sealNumber, "DECLARADO");
  assert.deepEqual((await service.listEvents(a, created.id)).map((event) => event.type), ["STATUS_CHANGE", "STATUS_CHANGE"]);
});

test("T-17: outra aresta recusa lacre; só inspect não autoriza a transição", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const a = actor();
  const created = await service.create(a, body());
  await assert.rejects(() => service.transition(a, created.id, { to: "JUDICIAL_HOLD", sealNumber: "L-1" }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 400);
  const inspectOnly = { ...a, permissions: ["impound:read", "impound:inspect"] as ImpoundActorContext["permissions"] };
  await assert.rejects(() => service.transition(inspectOnly, created.id, { to: "RECEPTION", sealNumber: "L-1" }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 403);
  assert.deepEqual((await service.listEvents(a, created.id)).map((event) => event.type), ["STATUS_CHANGE"]);
});
