import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, ImpoundService, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext, ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { createYardRouter } from "../src/modules/yard/yard.routes.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { getMemoryVehicleTypeRepositoryForTests } from "../src/modules/vehicle-types/vehicle-types.service.js";
import { memoryVehicleTypeId } from "./helpers/tipo-de-veiculo.js";

// O Operador de Pátio lê a ficha, mas não lê o cadastro de Pátios nem o de tipos: os nomes e a vaga do PRÓPRIO processo
// vêm com ele, e o cadastro continua fechado. Dados sintéticos.

const OPERADOR = "legacy_yard_operator";

let server: Server;
let base = "";
let scopes: readonly PersistedUserAccessScope[] = [];

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/v1",
    attachAuthenticatedActor(),
    createImpoundRouter(async () => new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, { listByUserForTenant: async () => scopes })),
    createYardRouter(),
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function bareProcess(tenantId: string, overrides: Partial<ImpoundProcess> = {}): ImpoundProcess {
  const now = new Date();
  return {
    id: randomUUID(), tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal", custodySeqHead: 0, createdAt: now, updatedAt: now, ...overrides,
  };
}

async function seedYard(tenantId: string, name: string): Promise<{ yardId: string; spot: () => Promise<{ id: string; code: string }> }> {
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({ tenantId, branchId: randomUUID(), name, address: "Rua Sintética, 1", timezone: "America/Sao_Paulo" });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "AREA", name: "Setor A" });
  return { yardId: yard.id, spot: () => yards.createSpot({ tenantId, areaId: area.id, code: `A-${randomUUID().slice(0, 4)}` }) };
}

async function get(tenantId: string, route: string, screen = "/patios/processos", role = OPERADOR) {
  const response = await fetch(`${base}${route}`, {
    headers: { "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": role, "x-screen-path": screen },
  });
  return { status: response.status, body: (await response.json()) as { data: any } };
}

test("ficha do Operador de Pátio traz o nome do pátio, o do tipo e a vaga; o cadastro de Pátios segue fechado", async () => {
  resetImpoundRuntimeForTests();
  const tenantId = randomUUID();
  const own = await seedYard(tenantId, "Pátio Norte");
  const repo = getMemoryImpoundRepositoryForTests();
  repo.setVehicleTypeNameLookup(async (tenant, id) => (await getMemoryVehicleTypeRepositoryForTests().findById(tenant, id))?.name ?? null);
  const parked = bareProcess(tenantId, { yardId: own.yardId, vehicleTypeId: memoryVehicleTypeId(tenantId) });
  const noSpot = bareProcess(tenantId, { yardId: own.yardId });
  for (const process of [parked, noSpot]) repo.seedProcessForTests(process);
  const spot = await own.spot();
  await getMemoryYardRepositoryForTests().allocate({ tenantId, spotId: spot.id, processId: parked.id });
  scopes = [{ scope_type: "YARD", yard_id: own.yardId }];

  const detail = await get(tenantId, `/impound-processes/${parked.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.yardName, "Pátio Norte");
  assert.equal(detail.body.data.vehicleTypeName, "Automóvel de teste");
  assert.deepEqual(detail.body.data.currentSpot, { id: spot.id, code: spot.code }, "só id e código da vaga");

  const empty = await get(tenantId, `/impound-processes/${noSpot.id}`);
  assert.equal(empty.body.data.currentSpot, null, "lida e sem vaga");
  assert.ok("currentSpot" in empty.body.data, "sem vaga é resposta, não ausência");

  const list = await get(tenantId, "/impound-processes");
  assert.equal(list.status, 200);
  const rows = (list.body as unknown as { items: Array<{ id: string; yardName: string | null; vehicleTypeName?: string | null }> }).items;
  assert.deepEqual(rows.map((row) => row.yardName), ["Pátio Norte", "Pátio Norte"]);
  assert.equal(rows.find((row) => row.id === parked.id)?.vehicleTypeName, "Automóvel de teste");

  assert.equal((await get(tenantId, "/yards", "/patios/mapa")).status, 403);
  assert.equal((await get(tenantId, `/yards/${own.yardId}/occupancy`, "/patios/mapa")).status, 403);
});

test("processo de outro pátio ou de outra organização continua 404", async () => {
  resetImpoundRuntimeForTests();
  const [tenantId, otherTenantId] = [randomUUID(), randomUUID()];
  const own = await seedYard(tenantId, "Pátio Norte");
  const other = await seedYard(tenantId, "Pátio Sul");
  const foreign = await seedYard(otherTenantId, "Pátio Alheio");
  const otherYard = bareProcess(tenantId, { yardId: other.yardId });
  const otherOrg = bareProcess(otherTenantId, { yardId: foreign.yardId });
  for (const process of [otherYard, otherOrg]) getMemoryImpoundRepositoryForTests().seedProcessForTests(process);
  scopes = [{ scope_type: "YARD", yard_id: own.yardId }];

  for (const process of [otherYard, otherOrg]) {
    const response = await get(tenantId, `/impound-processes/${process.id}`);
    assert.equal(response.status, 404);
    assert.ok(!/Pátio (Sul|Alheio)/.test(JSON.stringify(response.body)));
  }
  assert.ok(!/Pátio (Sul|Alheio)/.test(JSON.stringify((await get(tenantId, "/impound-processes")).body)));
});

test("lista: com o nome do proprietário informado, o processo não está 'sem proprietário'; só espaços conta como informado", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:read"] };
  const repo = getMemoryImpoundRepositoryForTests();
  const missing = bareProcess(actor.tenantId);
  const emptyName = bareProcess(actor.tenantId, { ownerName: "" });
  for (const process of [missing, emptyName, bareProcess(actor.tenantId, { ownerName: "Pessoa de Teste" }), bareProcess(actor.tenantId, { ownerName: "   " })]) repo.seedProcessForTests(process);

  const result = await service.list(actor, { person_gap: "missing_owner" });
  assert.equal(result.total, 2);
  assert.deepEqual(result.items.map((item) => item.id).sort(), [missing.id, emptyName.id].sort());
});
