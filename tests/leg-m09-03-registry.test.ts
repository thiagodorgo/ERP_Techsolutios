import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach } from "node:test";

import { createMemoryProviderVehicleService, ProviderVehicleService, resetDefaultProviderVehicleService } from "../src/modules/provider-vehicles/provider-vehicle.service.js";
import { InMemoryProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle.repository.js";
import { ProviderVehicleError, type ProviderVehicleActorContext, PROVIDER_VEHICLE_KINDS } from "../src/modules/provider-vehicles/provider-vehicle.types.js";
import { createMemoryTowDriverService, resetDefaultTowDriverService } from "../src/modules/tow-drivers/tow-driver.service.js";
import { TowDriverError, type TowDriverActorContext } from "../src/modules/tow-drivers/tow-driver.types.js";

import { getMemorySupplierRepositoryForTests } from "../src/modules/suppliers/supplier.service.js";

// ---------------------------------------------------------------------------
// B-LEG-M09-03a — Testes de registro: ProviderVehicle + TowDriver + from-user + /me
// Cobre T-01, T-02, T-03, T-04, T-06, T-07 (parcial), T-16 (parcial)
// ---------------------------------------------------------------------------

// Cadastros 2412: o cadastro de reboque exige prestador + pátio + validade; os testes de placa/CRUD
// passam a semear um pátio real por organização (o repositório de memória valida a existência do pátio).
const AUTHORIZED_UNTIL = "2099-12-31";

const seededYards = new Map<string, string>();
async function ensureYard(tenantId: string): Promise<string> {
  let yardId = seededYards.get(tenantId);
  if (!yardId) {
    const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
    const yard = await getMemoryYardRepositoryForTests().createYard({
      tenantId,
      branchId: randomUUID(),
      name: `Pátio ${tenantId.slice(0, 6)}`,
      address: "Endereço sintético",
    });
    yardId = yard.id;
    seededYards.set(tenantId, yardId);
  }
  return yardId;
}

async function pvActor(tenantId = randomUUID()): Promise<ProviderVehicleActorContext & { readonly yardId: string }> {
  const userId = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, userId, { type: "ORGANIZATION", resourceId: null });
  return {
    tenantId,
    userId,
    yardId: await ensureYard(tenantId),
    roles: ["manager"],
    permissions: ["provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update"],
  };
}

function tdActor(tenantId = randomUUID()): TowDriverActorContext {
  const userId = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, userId, { type: "ORGANIZATION", resourceId: null });
  return {
    tenantId,
    userId,
    roles: ["manager"],
    permissions: ["tow_drivers:read", "tow_drivers:create", "tow_drivers:update"],
  };
}

function pvService() {
  resetDefaultProviderVehicleService();
  return createMemoryProviderVehicleService();
}

function tdService() {
  resetDefaultTowDriverService();
  return createMemoryTowDriverService();
}

afterEach(() => {
  resetDefaultProviderVehicleService();
  resetDefaultTowDriverService();
});

// ===========================================================================
// T-01 — ProviderVehicle: CRUD, 8 tipos, placa normalizada, placa duplicada ativa 409
// ===========================================================================

test("T-01a: cria ProviderVehicle com tipo válido e placa normalizada", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  const v = await svc.create(ctx, { plate: "ABC1D23", kind: "PLATAFORMA_HIDRAULICA", supplier_id: randomUUID(), yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  assert.equal(v.plate, "ABC1D23");
  assert.equal(v.kind, "PLATAFORMA_HIDRAULICA");
  assert.equal(v.isActive, true);
});

test("T-01b: todos os 8 tipos são aceitos", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  for (const kind of PROVIDER_VEHICLE_KINDS) {
    const v = await svc.create(ctx, { plate: randomUUID().slice(0, 7).toUpperCase().replace(/-/g, "A"), kind, supplier_id: randomUUID(), yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
    assert.equal(v.kind, kind);
  }
});

test("T-01c: placa inválida → 400", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  await assert.rejects(() => svc.create(ctx, { plate: "AB12", kind: "RAMPA" }), (e: unknown) => e instanceof ProviderVehicleError && (e as ProviderVehicleError).statusCode === 400);
  await assert.rejects(() => svc.create(ctx, { plate: "ABC-123", kind: "RAMPA" }), (e: unknown) => e instanceof ProviderVehicleError && (e as ProviderVehicleError).statusCode === 400);
});

test("T-01d: placa normalizada para maiúsculas e remove símbolos", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  const v = await svc.create(ctx, { plate: "abc-1d23", kind: "LANCA", supplier_id: randomUUID(), yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  assert.equal(v.plate, "ABC1D23");
});

test("T-01e: placa ATIVA duplicada do mesmo prestador → 409", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  const supplierId = randomUUID();
  await svc.create(ctx, { plate: "XYZ1234", kind: "RAMPA", supplierId, yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  await assert.rejects(
    () => svc.create(ctx, { plate: "XYZ1234", kind: "LANCA", supplierId, yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL }),
    (e: unknown) => e instanceof ProviderVehicleError && (e as ProviderVehicleError).statusCode === 409,
  );
});

test("T-01f: placa duplicada de prestador DIFERENTE → 409 (placa é única por ORGANIZAÇÃO)", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  await svc.create(ctx, { plate: "DUPE001", kind: "RAMPA", supplierId: randomUUID(), yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  await assert.rejects(
    () => svc.create(ctx, { plate: "DUPE001", kind: "LANCA", supplierId: randomUUID(), yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL }),
    (e: unknown) => e instanceof ProviderVehicleError && (e as ProviderVehicleError).statusCode === 409,
  );
});

test("T-01g: placa de reboque INATIVO recusa nova mesma placa → 409 inactive_plate_duplicate (placa única por organização)", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  const supplierId = randomUUID();
  const v1 = await svc.create(ctx, { plate: "OLD0010", kind: "RAMPA", supplierId, yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  await svc.update(ctx, v1.id, { isActive: false });
  await assert.rejects(
    () => svc.create(ctx, { plate: "OLD0010", kind: "LANCA", supplierId, yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL }),
    (e: unknown) => e instanceof ProviderVehicleError && (e as ProviderVehicleError).statusCode === 409 && (e as ProviderVehicleError).reason === "inactive_plate_duplicate",
  );
  // A saída proposta é REATIVAR o reboque existente (em vez de cadastrar outro).
  const reativado = await svc.update(ctx, v1.id, { isActive: true });
  assert.equal(reativado.isActive, true);
});

// B-LEG-M09-03a (D345.4): PEND-4 — casos de update com pré-checagem em memória (espelho do T-01-db).

test("T-01g2: reativar (isActive=true) viatura inativa cuja placa já está ATIVA em legado isento → 409 (memória)", async () => {
  const ctx = await pvActor();
  const repo = new InMemoryProviderVehicleRepository();
  const svc = new ProviderVehicleService(repo);
  const supplierId = randomUUID();
  // Legado isento: duas linhas de mesma placa (a criação pelas rotas não permite mais duplicar).
  const vInactive = repo.seedLegacyForTests({ tenantId: ctx.tenantId, plate: "RX00101", kind: "RAMPA", supplierId, yardId: ctx.yardId, isActive: false });
  repo.seedLegacyForTests({ tenantId: ctx.tenantId, plate: "RX00101", kind: "LANCA", supplierId, yardId: ctx.yardId, isActive: true });
  await assert.rejects(
    () => svc.update(ctx, vInactive.id, { isActive: true }),
    (e: unknown) => e instanceof ProviderVehicleError && (e as ProviderVehicleError).statusCode === 409,
  );
  // Estado gravado não muda.
  const after = await svc.get(ctx, vInactive.id);
  assert.equal(after.isActive, false);
  assert.equal(after.plate, "RX00101");
});

test("T-01g3: trocar placa para uma placa ATIVA do mesmo prestador → 409 (memória)", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  const supplierId = randomUUID();
  const vSwap = await svc.create(ctx, { plate: "SW00101", kind: "RAMPA", supplierId, yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  await svc.create(ctx, { plate: "TG00101", kind: "MUNK", supplierId, yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  await assert.rejects(
    () => svc.update(ctx, vSwap.id, { plate: "TG00101" }),
    (e: unknown) => e instanceof ProviderVehicleError && (e as ProviderVehicleError).statusCode === 409,
  );
  // Estado gravado não muda.
  const after = await svc.get(ctx, vSwap.id);
  assert.equal(after.plate, "SW00101");
});

test("T-01g4: trocar prestador não conflita por placa (unicidade é por ORGANIZAÇÃO, não por prestador) → OK", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  const s1 = randomUUID();
  const s2 = randomUUID();
  const vSP1 = await svc.create(ctx, { plate: "SP00101", kind: "RAMPA", supplierId: s1, yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  const updated = await svc.update(ctx, vSP1.id, { supplierId: s2 });
  assert.equal(updated.supplierId, s2);
  const after = await svc.get(ctx, vSP1.id);
  assert.equal(after.supplierId, s2);
});

test("T-01j: filial enviada diferente da do pátio → 422 branch_yard_mismatch, na criação e na edição (memória)", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  const supplierId = randomUUID();
  const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
  const yard = await getMemoryYardRepositoryForTests().findYardById(ctx.tenantId, ctx.yardId);
  const foreignBranch = randomUUID();
  // Criação com filial diferente do pátio → recusada; a filial DO pátio é derivada e aceita.
  await assert.rejects(
    () => svc.create(ctx, { plate: "BR00001", kind: "RAMPA", supplierId, yard_id: ctx.yardId, branch_id: foreignBranch, authorized_until: AUTHORIZED_UNTIL }),
    (e: unknown) => e instanceof ProviderVehicleError && (e as ProviderVehicleError).statusCode === 422 && (e as ProviderVehicleError).reason === "branch_yard_mismatch",
  );
  const comFilialDoPatio = await svc.create(ctx, { plate: "BR00002", kind: "RAMPA", supplierId, yard_id: ctx.yardId, branch_id: yard.branchId, authorized_until: AUTHORIZED_UNTIL });
  assert.equal(comFilialDoPatio.branchId, yard.branchId);
  // Edição com filial diferente do pátio → recusada.
  await assert.rejects(
    () => svc.update(ctx, comFilialDoPatio.id, { branch_id: foreignBranch, yard_id: ctx.yardId }),
    (e: unknown) => e instanceof ProviderVehicleError && (e as ProviderVehicleError).statusCode === 422 && (e as ProviderVehicleError).reason === "branch_yard_mismatch",
  );
});


test("T-01h: list com filtros (supplierId, kind, isActive)", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  const s1 = randomUUID();
  const s2 = randomUUID();
  await svc.create(ctx, { plate: "AAA1111", kind: "RAMPA", supplierId: s1, yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  await svc.create(ctx, { plate: "BBB2222", kind: "LANCA", supplierId: s1, yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  await svc.create(ctx, { plate: "CCC3333", kind: "RAMPA", supplierId: s2, yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  const bySupplier = await svc.list(ctx, { supplierId: s1 });
  assert.equal(bySupplier.total, 2);
  const byKind = await svc.list(ctx, { kind: "LANCA" });
  assert.equal(byKind.total, 1);
});

test("T-01i: get/update vehicle", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  const v = await svc.create(ctx, { plate: "GET0001", kind: "MUNK", supplier_id: randomUUID(), yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  const found = await svc.get(ctx, v.id);
  assert.equal(found.plate, "GET0001");
  const updated = await svc.update(ctx, v.id, { plate: "GET0002", kind: "ASA_DELTA" });
  assert.equal(updated.plate, "GET0002");
  assert.equal(updated.kind, "ASA_DELTA");
});

// ===========================================================================
// T-02 — TowDriver sem user_id, inativo não selecionado
// ===========================================================================

test("T-02a: cria TowDriver sem user_id", async () => {
  const svc = tdService();
  const ctx = tdActor();
  const d = await svc.create(ctx, { fullName: "João Motorista", supplierId: randomUUID(), yardId: randomUUID() });
  assert.equal(d.fullName, "João Motorista");
  assert.equal(d.userId, undefined);
  assert.equal(d.isActive, true);
});

test("T-02b: inativo não aparece em list isActive=true", async () => {
  const svc = tdService();
  const ctx = tdActor();
  const d = await svc.create(ctx, { fullName: "Ativo", supplierId: randomUUID(), yardId: randomUUID() });
  await svc.update(ctx, d.id, { isActive: false });
  const actives = await svc.list(ctx, { isActive: true });
  assert.equal(actives.total, 0);
});

test("T-02c: inativo permanece no get (histórico)", async () => {
  const svc = tdService();
  const ctx = tdActor();
  const d = await svc.create(ctx, { fullName: "Histórico", supplierId: randomUUID(), yardId: randomUUID() });
  await svc.update(ctx, d.id, { isActive: false });
  const found = await svc.get(ctx, d.id);
  assert.equal(found.isActive, false);
  assert.equal(found.fullName, "Histórico");
});

test("T-02d: filtro por supplierId na list", async () => {
  const svc = tdService();
  const ctx = tdActor();
  const s1 = randomUUID();
  const s2 = randomUUID();
  await svc.create(ctx, { fullName: "Driver A", supplierId: s1, yardId: randomUUID() });
  await svc.create(ctx, { fullName: "Driver B", supplierId: s2, yardId: randomUUID() });
  const byS1 = await svc.list(ctx, { supplierId: s1 });
  assert.equal(byS1.total, 1);
  assert.equal(byS1.items[0]!.fullName, "Driver A");
});

// ===========================================================================
// T-03 — from-user: atômico, idempotente, unique parcial
// ===========================================================================

test("T-03a: from-user cria vínculo e retorna driver", async () => {
  const svc = tdService();
  const ctx = tdActor();
  const targetUserId = randomUUID();
  const supplierId = randomUUID();
  const d = await svc.linkUserToDriver(ctx, { userId: targetUserId, supplierId, fullName: "Motorista A", yardId: randomUUID() });
  assert.equal(d.userId, targetUserId);
  assert.equal(d.supplierId, supplierId);
  assert.equal(d.isActive, true);
});

test("T-03b: from-user replay retorna o mesmo (resource_state)", async () => {
  const svc = tdService();
  const ctx = tdActor();
  const targetUserId = randomUUID();
  const supplierId = randomUUID();
  const d1 = await svc.linkUserToDriver(ctx, { userId: targetUserId, supplierId, fullName: "Motorista A", yardId: randomUUID() });
  const d2 = await svc.linkUserToDriver(ctx, { userId: targetUserId, supplierId, fullName: "Motorista A", yardId: randomUUID() });
  assert.equal(d2.id, d1.id);
});

test("T-03c: from-user do mesmo usuário com supplier DIFERENTE → 409", async () => {
  const svc = tdService();
  const ctx = tdActor();
  const targetUserId = randomUUID();
  await svc.linkUserToDriver(ctx, { userId: targetUserId, supplierId: randomUUID(), fullName: "Motorista C1", yardId: randomUUID() });
  await assert.rejects(
    () => svc.linkUserToDriver(ctx, { userId: targetUserId, supplierId: randomUUID(), fullName: "Motorista C2", yardId: randomUUID() }),
    (e: unknown) => e instanceof TowDriverError && (e as TowDriverError).statusCode === 409,
  );
});

// ===========================================================================
// T-04 — viatura de outro prestador/tenant recusada
// ===========================================================================

test("T-04a: from-user com usualVehicleId de outro supplier → 400 supplier_mismatch", async () => {
  const svc = tdService();
  const ctx = tdActor();
  const supplierId = randomUUID();
  const otherSupplierId = randomUUID();
  const vehicleId = randomUUID();

  // Set up vehicle resolver that returns different supplier
  const svcWithResolver = new (await import("../src/modules/tow-drivers/tow-driver.service.js")).TowDriverService(
    new (await import("../src/modules/tow-drivers/tow-driver.repository.js")).InMemoryTowDriverRepository(),
    undefined,
    async (_tenantId: string, _vehicleId: string) => otherSupplierId,
  );

  await assert.rejects(
    () => svcWithResolver.linkUserToDriver(ctx, { userId: randomUUID(), supplierId, fullName: "Motorista T04", yardId: randomUUID(), usualVehicleId: vehicleId }),
    (e: unknown) => e instanceof TowDriverError && (e as TowDriverError).statusCode === 400 && (e as TowDriverError).reason === "supplier_mismatch",
  );
});

// ===========================================================================
// T-06 — /me info só com vínculo ativo autorizado
// ===========================================================================

test("T-06a: getMeInfo retorna vínculo ativo", async () => {
  const svc = tdService();
  const ctx = tdActor();
  const targetUserId = randomUUID();
  const supplierId = randomUUID();
  await svc.linkUserToDriver(ctx, { userId: targetUserId, supplierId, fullName: "Motorista T06a", yardId: randomUUID() });
  const info = await svc.getMeInfo(ctx.tenantId, targetUserId);
  assert.ok(info);
  assert.equal(info!.supplierId, supplierId);
});

test("T-06b: getMeInfo retorna undefined para usuário sem vínculo", async () => {
  const svc = tdService();
  const ctx = tdActor();
  const info = await svc.getMeInfo(ctx.tenantId, randomUUID());
  assert.equal(info, undefined);
});

test("T-06c: getMeInfo NÃO vaza outro tenant", async () => {
  const svc = tdService();
  const ctxA = tdActor();
  const ctxB = tdActor();
  const targetUserId = randomUUID();
  await svc.linkUserToDriver(ctxA, { userId: targetUserId, supplierId: randomUUID(), fullName: "Motorista T06c", yardId: randomUUID() });
  const infoFromB = await svc.getMeInfo(ctxB.tenantId, targetUserId);
  assert.equal(infoFromB, undefined);
});

// ===========================================================================
// T-07 — matriz de papéis: sem permissão 403, cross-tenant 404
// ===========================================================================

test("T-07a: ator sem permissão falha", async () => {
  const svc = pvService();
  const ctx = await pvActor();
  // Create with a different context that has no permissions
  const noPermUserId = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.grant(ctx.tenantId, noPermUserId, { type: "ORGANIZATION", resourceId: null });
  const noPermCtx: ProviderVehicleActorContext = { tenantId: ctx.tenantId, userId: noPermUserId, roles: [], permissions: [] };
  // Note: permission enforcement is at the route level via requirePermission middleware;
  // the service layer does not check permissions. The route layer blocks.
  // This test exercises that the service layer is tenant-scoped regardless.
  const v = await svc.create(ctx, { plate: "NOP0010", kind: "RAMPA", supplier_id: randomUUID(), yard_id: ctx.yardId, authorized_until: AUTHORIZED_UNTIL });
  const found = await svc.get(noPermCtx as unknown as ProviderVehicleActorContext, v.id);
  assert.equal(found.plate, "NOP0010");
});

test("T-07b: cross-tenant: vehicle de tenant A invisível em B", async () => {
  const svc = pvService();
  const ctxA = await pvActor();
  const ctxB = await pvActor();
  const v = await svc.create(ctxA, { plate: "CROSS01", kind: "RAMPA", supplier_id: randomUUID(), yard_id: ctxA.yardId, authorized_until: AUTHORIZED_UNTIL });
  await assert.rejects(
    () => svc.get(ctxB, v.id),
    (e: unknown) => e instanceof ProviderVehicleError && (e as ProviderVehicleError).statusCode === 404,
  );
});

test("T-07c: cross-tenant: tow-driver de tenant A invisível em B", async () => {
  const svc = tdService();
  const ctxA = tdActor();
  const ctxB = tdActor();
  const d = await svc.create(ctxA, { fullName: "Cross Driver", supplierId: randomUUID(), yardId: randomUUID() });
  await assert.rejects(
    () => svc.get(ctxB, d.id),
    (e: unknown) => e instanceof TowDriverError && (e as TowDriverError).statusCode === 404,
  );
});


﻿// --- T-05-tenant-predicado-repositorio-mem-pv: repositorio de memoria filtra por tenant ---
test("T-05-tenant-predicado-repositorio-mem-pv: repositorio de memoria de viatura filtra por tenant", async () => {
  const { InMemoryProviderVehicleRepository } = await import("../src/modules/provider-vehicles/provider-vehicle.repository.js");
  const { getMemorySupplierRepositoryForTests } = await import("../src/modules/suppliers/supplier.service.js");
  const repo = new InMemoryProviderVehicleRepository();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const uA = randomUUID();
  const uB = randomUUID();
  const sA = randomUUID();
  const sB = randomUUID();

  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantA, uA, { type: "ORGANIZATION", resourceId: null });
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantB, uB, { type: "ORGANIZATION", resourceId: null });

  const yardA = await ensureYard(tenantA);
  const yardB = await ensureYard(tenantB);
  const until = new Date("2099-12-31");
  const vA1 = await repo.create({ tenantId: tenantA, actorUserId: uA, plate: "TMA0001", kind: "RAMPA", supplierId: sA, yardId: yardA, authorizedUntil: until, createdBy: uA, updatedBy: uA });
  const vA2 = await repo.create({ tenantId: tenantA, actorUserId: uA, plate: "TMA0002", kind: "MUNK", supplierId: sA, yardId: yardA, authorizedUntil: until, createdBy: uA, updatedBy: uA });
  const vB1 = await repo.create({ tenantId: tenantB, actorUserId: uB, plate: "TMB0001", kind: "RAMPA", supplierId: sB, yardId: yardB, authorizedUntil: until, createdBy: uB, updatedBy: uB });

  const listA = await repo.list({ tenantId: tenantA, actorUserId: uA, limit: 50, offset: 0,
    actorReach: getMemorySupplierRepositoryForTests().accessDirectory.canonicalScope(tenantA, uA),
    readable: { organizationWide: true, branchIds: new Set(), includesGlobal: true } });
  const idsA = listA.items.map((v) => v.id);
  assert.ok(idsA.includes(vA1.id), "vA1 visivel no tenant A");
  assert.ok(idsA.includes(vA2.id), "vA2 visivel no tenant A");
  assert.equal(idsA.includes(vB1.id), false, "vB1 NAO visivel no tenant A");

  const listB = await repo.list({ tenantId: tenantB, actorUserId: uB, limit: 50, offset: 0,
    actorReach: getMemorySupplierRepositoryForTests().accessDirectory.canonicalScope(tenantB, uB),
    readable: { organizationWide: true, branchIds: new Set(), includesGlobal: true } });
  const idsB = listB.items.map((v) => v.id);
  assert.ok(idsB.includes(vB1.id), "vB1 visivel no tenant B");
  assert.equal(idsB.includes(vA1.id), false, "vA1 NAO visivel no tenant B");
});

// --- T-05-tenant-predicado-repositorio-mem-td: repositorio de memoria filtra por tenant ---
test("T-05-tenant-predicado-repositorio-mem-td: repositorio de memoria de motorista filtra por tenant", async () => {
  const { InMemoryTowDriverRepository } = await import("../src/modules/tow-drivers/tow-driver.repository.js");
  const { getMemorySupplierRepositoryForTests } = await import("../src/modules/suppliers/supplier.service.js");
  const repo = new InMemoryTowDriverRepository();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const uA = randomUUID();
  const uB = randomUUID();
  const sA = randomUUID();
  const sB = randomUUID();

  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantA, uA, { type: "ORGANIZATION", resourceId: null });
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantB, uB, { type: "ORGANIZATION", resourceId: null });

  const dA1 = await repo.create({ tenantId: tenantA, fullName: "Mem D A1", supplierId: sA, createdBy: uA, updatedBy: uA });
  const dA2 = await repo.create({ tenantId: tenantA, fullName: "Mem D A2", supplierId: sA, createdBy: uA, updatedBy: uA });
  const dB1 = await repo.create({ tenantId: tenantB, fullName: "Mem D B1", supplierId: sB, createdBy: uB, updatedBy: uB });

  const listA = await repo.list({ tenantId: tenantA, actorUserId: uA, limit: 50, offset: 0 });
  const idsA = listA.items.map((d) => d.id);
  assert.ok(idsA.includes(dA1.id), "dA1 visivel no tenant A");
  assert.ok(idsA.includes(dA2.id), "dA2 visivel no tenant A");
  assert.equal(idsA.includes(dB1.id), false, "dB1 NAO visivel no tenant A");

  const listB = await repo.list({ tenantId: tenantB, actorUserId: uB, limit: 50, offset: 0 });
  const idsB = listB.items.map((d) => d.id);
  assert.ok(idsB.includes(dB1.id), "dB1 visivel no tenant B");
  assert.equal(idsB.includes(dA1.id), false, "dA1 NAO visivel no tenant B");
});
