import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma } from "@prisma/client";

import { getMemorySupplierRepositoryForTests } from "../src/modules/suppliers/supplier.service.js";
import { InMemoryTowDriverRepository, type TowDriverEquipmentCheck } from "../src/modules/tow-drivers/tow-driver.repository.js";
import { buildPrismaVehicleSupplierResolver, TowDriverService } from "../src/modules/tow-drivers/tow-driver.service.js";
import { TowDriverError, type TowDriverActorContext } from "../src/modules/tow-drivers/tow-driver.types.js";

// B-LEG-M09-06 — equipamento usual do guincheiro no PATCH: retirar, recusar o de outro fornecedor e soltar na troca.
async function cenario() {
  const tenantId = randomUUID();
  const actor: TowDriverActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["tow_drivers:read", "tow_drivers:update"] };
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, actor.userId, { type: "ORGANIZATION", resourceId: null });
  const [fornecedorA, fornecedorB, equipamentoA, equipamentoA2, equipamentoB] = Array.from({ length: 5 }, () => randomUUID());
  const donos = new Map([[equipamentoA, fornecedorA], [equipamentoA2, fornecedorA], [equipamentoB, fornecedorB]]);
  const foraDoAlcance = new Set<string>();
  const service = new TowDriverService(new InMemoryTowDriverRepository(), undefined, async (_tenant, id, autor) => autor === actor.userId && !foraDoAlcance.has(id) ? donos.get(id) : undefined);
  const guincheiro = await service.create(actor, { full_name: "Guincheiro Teste", supplier_id: fornecedorA, yard_id: randomUUID(), usual_vehicle_id: equipamentoA });
  return { service, actor, guincheiro, fornecedorA, fornecedorB, equipamentoA, equipamentoA2, equipamentoB, foraDoAlcance };
}

const recusa = (statusCode: number, reason: string) => (error: unknown) =>
  error instanceof TowDriverError && error.statusCode === statusCode && error.reason === reason;

test("PATCH com equipamento vazio retira; ausente não mexe", async () => {
  const c = await cenario();
  assert.equal((await c.service.update(c.actor, c.guincheiro.id, { full_name: "Outro Nome" })).usualVehicleId, c.equipamentoA);
  assert.equal((await c.service.update(c.actor, c.guincheiro.id, { usual_vehicle_id: null })).usualVehicleId, undefined);
  assert.equal((await c.service.get(c.actor, c.guincheiro.id)).usualVehicleId, undefined);
});

test("PATCH recusa equipamento de outro fornecedor com 422 e desconhecido com 404, sem gravar", async () => {
  const c = await cenario();
  await assert.rejects(c.service.update(c.actor, c.guincheiro.id, { full_name: "Não grava", usual_vehicle_id: c.equipamentoB }), recusa(422, "supplier_mismatch"));
  await assert.rejects(c.service.update(c.actor, c.guincheiro.id, { full_name: "Não grava", usual_vehicle_id: randomUUID() }), recusa(404, "vehicle_not_found"));
  const depois = await c.service.get(c.actor, c.guincheiro.id);
  assert.deepEqual([depois.fullName, depois.usualVehicleId], ["Guincheiro Teste", c.equipamentoA]);
  assert.equal((await c.service.update(c.actor, c.guincheiro.id, { usual_vehicle_id: c.equipamentoA2 })).usualVehicleId, c.equipamentoA2);
});

test("troca de fornecedor solta o equipamento antigo; com um do novo fornecedor, troca os dois juntos", async () => {
  const c = await cenario();
  await assert.rejects(
    c.service.update(c.actor, c.guincheiro.id, { supplier_id: c.fornecedorB, usual_vehicle_id: c.equipamentoA }),
    recusa(422, "supplier_mismatch"),
  );
  const mesmo = await c.service.update(c.actor, c.guincheiro.id, { supplier_id: c.fornecedorA });
  assert.equal(mesmo.usualVehicleId, c.equipamentoA, "o mesmo fornecedor não solta nada");
  const trocado = await c.service.update(c.actor, c.guincheiro.id, { supplier_id: c.fornecedorB });
  assert.deepEqual([trocado.supplierId, trocado.usualVehicleId], [c.fornecedorB, undefined]);
  const juntos = await c.service.update(c.actor, c.guincheiro.id, { supplier_id: c.fornecedorA, usual_vehicle_id: c.equipamentoA2 });
  assert.deepEqual([juntos.supplierId, juntos.usualVehicleId], [c.fornecedorA, c.equipamentoA2]);
});

test("equipamento do mesmo prestador, fora do alcance de quem grava, é recusado como inexistente em toda porta", async () => {
  const c = await cenario();
  c.foraDoAlcance.add(c.equipamentoA2);
  const novo = { full_name: "Outro Guincheiro", supplier_id: c.fornecedorA, yard_id: randomUUID(), usual_vehicle_id: c.equipamentoA2 };
  await assert.rejects(c.service.update(c.actor, c.guincheiro.id, { usual_vehicle_id: c.equipamentoA2 }), recusa(404, "vehicle_not_found"));
  await assert.rejects(c.service.create(c.actor, novo), recusa(404, "vehicle_not_found"));
  await assert.rejects(c.service.linkUserToDriver(c.actor, { ...novo, user_id: randomUUID() }), recusa(404, "vehicle_not_found"));
  assert.equal((await c.service.get(c.actor, c.guincheiro.id)).usualVehicleId, c.equipamentoA);
  assert.equal((await c.service.list(c.actor, {})).total, 1);
});

async function registrationWithEquipment() {
  const { actor, fornecedorA, equipamentoA } = await cenario();
  const tx = {} as Prisma.TransactionClient;
  class RepositoryWithTransaction extends InMemoryTowDriverRepository {
    async create(input: Parameters<InMemoryTowDriverRepository["create"]>[0], check?: TowDriverEquipmentCheck) {
      await check?.(tx);
      return super.create(input);
    }

    async linkUserToDriver(
      input: Parameters<InMemoryTowDriverRepository["linkUserToDriver"]>[0],
      check?: TowDriverEquipmentCheck,
    ) {
      await check?.(tx);
      return super.linkUserToDriver(input);
    }
  }
  const repo = new RepositoryWithTransaction();
  const observed: (Prisma.TransactionClient | undefined)[] = [];
  let vehicleOwner: string | undefined;
  const service = new TowDriverService(repo, undefined, async (_tenant, _equipment, _actor, transaction) => {
    observed.push(transaction);
    return transaction === tx ? vehicleOwner : fornecedorA;
  });
  const body = { full_name: "Guincheira teste", supplier_id: fornecedorA, yard_id: randomUUID(), usual_vehicle_id: equipamentoA };
  return { actor, service, repo, body, observed, tx, allowVehicle: () => { vehicleOwner = fornecedorA; } };
}

test("equipamento usual no vínculo usa a transação da gravação e conserva os dados na recusa", async () => {
  const c = await registrationWithEquipment();
  const target = randomUUID();
  const link = () => c.service.linkUserToDriver(c.actor, { ...c.body, user_id: target });
  await assert.rejects(link(), recusa(404, "vehicle_not_found"));
  assert.equal(await c.repo.findByUserId(c.actor.tenantId, target), undefined);
  c.allowVehicle();
  assert.equal((await link()).usualVehicleId, c.body.usual_vehicle_id);
  assert.deepEqual(c.observed, [c.tx, c.tx]);
});

test("equipamento usual no cadastro usa a transação da gravação e conserva os dados na recusa", async () => {
  const c = await registrationWithEquipment();
  const create = () => c.service.create(c.actor, c.body);
  await assert.rejects(create(), recusa(404, "vehicle_not_found"));
  assert.equal((await c.service.list(c.actor, {})).total, 0);
  c.allowVehicle();
  assert.equal((await create()).usualVehicleId, c.body.usual_vehicle_id);
  assert.deepEqual(c.observed, [c.tx, c.tx]);
});

// O resolvedor de verdade, com a transação dublada: responde só depois da trava e com o alcance de quem grava.
test("a leitura do equipamento respeita o pátio de quem grava, na transação da gravação", async () => {
  const [tenantId, userId, vehicleId, supplierId, yardIn, yardOut] = Array.from({ length: 6 }, () => randomUUID()) as [string, string, string, string, string, string];
  const calls: string[] = [];
  const wanted = (where: unknown): string => JSON.stringify(where);
  const tx = (vehicleYard: string | null) => ({
    $queryRaw: async (sql: TemplateStringsArray) => { calls.push(sql.join("?").replace(/\s+/g, " ").trim()); return [{ id: vehicleId }]; },
    userAccessScope: { findMany: async () => [{ id: randomUUID(), tenant_id: tenantId, user_id: userId, scope_type: "YARD", branch_id: null, yard_id: yardIn, team_id: null, jurisdiction_profile_id: null }] },
    user: { findFirst: async () => null },
    userRoleAssignment: { count: async () => 0 },
    towDriver: { findFirst: async () => null },
    yard: { findMany: async () => [{ id: yardIn, branch_id: null }] },
    providerVehicle: { findFirst: async ({ where }: { where: unknown }) => {
      calls.push("lê");
      const allowed = vehicleYard === null || wanted(where).includes(vehicleYard) || !wanted(where).includes("yard_id");
      return allowed ? { id: vehicleId, tenant_id: tenantId, supplier_id: supplierId, yard_id: vehicleYard, branch_id: null, created_at: new Date(), updated_at: new Date() } : null;
    } },
  });
  const resolve = buildPrismaVehicleSupplierResolver(undefined as never);
  assert.equal(await resolve(tenantId, vehicleId, userId, tx(yardIn) as never), supplierId);
  assert.match(calls[0]!, /^SELECT id FROM provider_vehicles .* FOR SHARE$/);
  assert.equal(calls[1], "lê");
  assert.equal(await resolve(tenantId, vehicleId, userId, tx(yardOut) as never), undefined);
});
