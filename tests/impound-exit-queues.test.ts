import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  ImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext, ImpoundProcess, ImpoundStatus } from "../src/modules/impound/impound.types.js";

// B-LEG-M01-01b (T-01) - filas R/O no serviço: R={TRANSFERRED_OUT,RELEASED_BY_COURT}, O={RELEASED_BY_COURT},
// O⊂R; a fila "released" não se mistura; placa/tipo não elimina o filtro de fila; total/paginação do servidor.
// M1 (tirar RELEASED_BY_COURT de R) mata este teste.

const TENANT_A = randomUUID();
const TENANT_B = randomUUID();

function actor(tenantId: string): ImpoundActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:read_other_destinations", "impound:read_judicial_removals"],
  };
}

function process(tenantId: string, status: ImpoundStatus, plate: string): ImpoundProcess {
  const now = new Date();
  return {
    id: randomUUID(),
    tenantId,
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status,
    originAuthority: "Autoridade Municipal",
    enteredAt: new Date(now.getTime() - 86_400_000),
    vehiclePlate: plate,
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
  };
}

test("T-01: filas R/O no serviço — conjuntos, O⊂R, released distinto, total/paginação e filtro de placa", async () => {
  resetImpoundRuntimeForTests();
  const repo = getMemoryImpoundRepositoryForTests();
  const seeded: ImpoundProcess[] = [
    process(TENANT_A, "TRANSFERRED_OUT", "AAA0001"),
    process(TENANT_A, "TRANSFERRED_OUT", "AAA0002"),
    process(TENANT_A, "RELEASED_BY_COURT", "BBB0001"),
    process(TENANT_A, "RELEASED_BY_COURT", "BBB0002"),
    process(TENANT_A, "RELEASED_BY_COURT", "BBB0003"),
    process(TENANT_A, "RELEASED", "CCC0001"),
    process(TENANT_A, "RELEASED_FOR_REPAIR", "CCC0002"),
    process(TENANT_A, "ACTIVE_CUSTODY", "DDD0001"),
    process(TENANT_B, "RELEASED_BY_COURT", "EEE0001"),
  ];
  for (const item of seeded) repo.seedProcessForTests(item);
  const service = new ImpoundService(repo);
  const a = actor(TENANT_A);

  const r = await service.list(a, { queue: "other_destinations", limit: "50" });
  const rStatuses = new Set(r.items.map((item) => item.status));
  assert.deepEqual([...rStatuses].sort(), ["RELEASED_BY_COURT", "TRANSFERRED_OUT"], "R = {TRANSFERRED_OUT, RELEASED_BY_COURT}");
  assert.equal(r.total, 5, "R total = 2 transferidos + 3 judiciais (tenant A)");

  const o = await service.list(a, { queue: "judicial", limit: "50" });
  assert.deepEqual([...new Set(o.items.map((item) => item.status))], ["RELEASED_BY_COURT"], "O = {RELEASED_BY_COURT}");
  assert.equal(o.total, 3, "O total = 3 judiciais");

  const rIds = new Set(r.items.map((item) => item.id));
  for (const item of o.items) assert.ok(rIds.has(item.id), "O ⊂ R: todo item de O está em R");

  assert.equal(rStatuses.has("RELEASED"), false, "R não inclui a liberação padrão");
  assert.equal(rStatuses.has("RELEASED_FOR_REPAIR"), false, "R não inclui saída para reparo");

  const page = await service.list(a, { queue: "other_destinations", limit: "2", offset: "0" });
  assert.equal(page.items.length, 2, "paginação do servidor respeita limit");
  assert.equal(page.total, 5, "total independe da página");

  const byPlate = await service.list(a, { queue: "judicial", plate: "BBB0002", limit: "50" });
  assert.equal(byPlate.total, 1, "placa refina sem eliminar o filtro de fila");
  assert.equal(byPlate.items[0].status, "RELEASED_BY_COURT");

  const intersect = await service.list(a, { queue: "judicial", status: "TRANSFERRED_OUT", limit: "50" });
  assert.equal(intersect.total, 0, "status fora da fila O intersecta vazio");

  const b = await service.list(actor(TENANT_B), { queue: "judicial", limit: "50" });
  assert.equal(b.total, 1, "fila é tenant-scoped");
  resetImpoundRuntimeForTests();
});
