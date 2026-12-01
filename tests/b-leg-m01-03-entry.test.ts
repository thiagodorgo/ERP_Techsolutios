import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryImpoundService, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";

function actor(tenantId = randomUUID()): ImpoundActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:update", "impound:transition"],
  };
}

function setup() {
  resetImpoundRuntimeForTests();
  return createMemoryImpoundService();
}

test("B-LEG-M01-03: placa, chassi e RENAVAM usam uma chave canônica na entrada e busca", async () => {
  const service = setup();
  const a = actor();
  const created = await service.create(a, {
    profile_id: randomUUID(),
    origin_authority: "Autoridade Municipal",
    vehicle_plate: "ABC-1D23",
    vehicle_chassis: "9bw zz z37 4vt 004251",
    vehicle_renavam: "001.234.567-89",
  });

  assert.equal(created.vehiclePlate, "ABC1D23");
  assert.equal(created.vehicleChassis, "9BWZZZ374VT004251");
  assert.equal(created.vehicleRenavam, "00123456789");
  assert.equal((await service.list(a, { plate: "abc-1d23" })).items[0]?.id, created.id);
  assert.equal((await service.list(a, { search: "ABC-1D23" })).items[0]?.id, created.id);
});

test("B-LEG-M01-03: tipo filtra por organização e documento de remoção participa da busca", async () => {
  const service = setup();
  const a = actor();
  const wantedType = randomUUID();
  const wanted = await service.create(a, {
    profile_id: randomUUID(), origin_authority: "Órgão A", vehicle_plate: "AAA1A11",
    vehicle_type_id: wantedType, removal_document_number: "REM-2026-0042",
  });
  await service.create(a, {
    profile_id: randomUUID(), origin_authority: "Órgão A", vehicle_plate: "BBB2B22",
    vehicle_type_id: randomUUID(), removal_document_number: "REM-2026-0099",
  });

  assert.deepEqual((await service.list(a, { vehicle_type_id: wantedType })).items.map((item) => item.id), [wanted.id]);
  assert.deepEqual((await service.list(a, { search: "2026-0042" })).items.map((item) => item.id), [wanted.id]);
  assert.equal((await service.list(actor(), { vehicle_type_id: wantedType })).total, 0);
});

test("B-LEG-M01-03: somente processo confirmado aceita correção e grava autor/data na cadeia", async () => {
  const service = setup();
  const a = actor();
  const created = await service.create(a, {
    profile_id: randomUUID(), origin_authority: "Órgão A", vehicle_plate: "ABC1D23", vehicle_color: "Azul",
  });
  await assert.rejects(
    () => service.update(a, created.id, { vehicle_color: "Prata" }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 409 && error.reason === "process_not_confirmed",
  );

  await service.transition(a, created.id, { to: "RECEPTION" });
  const corrected = await service.update(a, created.id, { vehicle_color: "Prata" });
  assert.equal(corrected.vehicleColor, "Prata");
  assert.equal(corrected.status, "RECEPTION", "a correção não altera o estado");
  assert.equal(corrected.updatedBy, a.userId);

  const events = await service.listEvents(a, created.id);
  const adjustment = events.at(-1)!;
  assert.equal(adjustment.type, "ADJUSTMENT");
  assert.equal(adjustment.actorId, a.userId);
  assert.deepEqual(adjustment.payload, { fields: ["vehicleColor"], reason: "metadata_corrected" });
  assert.ok(adjustment.occurredAt instanceof Date);
  assert.equal((await service.verify(a, created.id)).valid, true);
});

test("B-LEG-M01-03: PATCH permanece sob impound:update (papel somente leitura recebe 403)", async () => {
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/impound-processes/${randomUUID()}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        "x-user-id": randomUUID(),
        "x-tenant-id": randomUUID(),
        "x-role": "viewer",
      },
      body: JSON.stringify({ vehicle_color: "Prata" }),
    });
    assert.equal(response.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
