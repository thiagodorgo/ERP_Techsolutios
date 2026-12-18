import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  DEFAULT_ADMIN_PERMISSIONS,
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/catalog.js";
import { InMemoryMaintenanceOrderRepository } from "../src/modules/maintenance-orders/maintenance-order.repository.js";
import {
  MaintenanceOrderService,
  type MaintenanceOrderReferenceResolvers,
} from "../src/modules/maintenance-orders/maintenance-order.service.js";
import { toMaintenanceOrderDto } from "../src/modules/maintenance-orders/maintenance-order.dto.js";
import {
  MaintenanceOrderError,
  type MaintenanceOrderActorContext,
} from "../src/modules/maintenance-orders/maintenance-order.types.js";
import { toSupplierDto, toSupplierListDto } from "../src/modules/suppliers/supplier.dto.js";
import {
  createMemorySupplierService,
  getMemorySupplierRepositoryForTests,
  resetSupplierRuntimeForTests,
} from "../src/modules/suppliers/supplier.service.js";
import { SupplierError, type SupplierActorContext } from "../src/modules/suppliers/supplier.types.js";

// B-FROTA-COMPRAS · Fatia (a) — fornecedor tipado + oficina ligada ao cadastro.
// Errata E-CRIT-01: `category` segue texto livre (compatível); a fatia acrescenta `isWorkshop` (padrão falso),
// `workshopSpecialties` e o vínculo tipado `MaintenanceOrder.supplierId` (tenant-first).

const BASE_SUPPLIER_PERMISSIONS = ["suppliers:read", "suppliers:create", "suppliers:update"] as const;
const WORKSHOP_KEY = "suppliers:workshop";

function supplierActor(tenantId = randomUUID(), withWorkshop = false): SupplierActorContext {
  const permissions = withWorkshop ? [...BASE_SUPPLIER_PERMISSIONS, WORKSHOP_KEY] : [...BASE_SUPPLIER_PERMISSIONS];
  const ctx = { tenantId, userId: randomUUID(), roles: ["manager"], permissions } as unknown as SupplierActorContext;
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, ctx.userId, { type: "ORGANIZATION", resourceId: null });
  return ctx;
}

function supplierService() {
  resetSupplierRuntimeForTests();
  return createMemorySupplierService();
}

const isSupplierErr = (status: number, reason?: string) => (error: unknown) =>
  error instanceof SupplierError && error.statusCode === status && (reason === undefined || error.reason === reason);

test("[CA-01] T-01 fornecedor expõe oficina (padrão falso), especialidades e categoria livre compatível", async () => {
  const svc = supplierService();
  const tenantId = randomUUID();
  const plain = supplierActor(tenantId);
  const manager = supplierActor(tenantId, true);

  // Padrão: não é oficina, sem especialidades; a categoria livre continua aceita (E-CRIT-01, sem enum/CHECK).
  const common = await svc.create(plain, { name: "Auto Peças Silva", category: "qualquer texto livre" });
  assert.equal(common.isWorkshop, false);
  assert.deepEqual(common.workshopSpecialties, []);
  assert.equal(common.category, "qualquer texto livre");
  const dto = toSupplierDto(common);
  assert.equal(dto.isWorkshop, false);
  assert.deepEqual(dto.workshopSpecialties, []);

  // Oficina com especialidades: aparadas e sem duplicata (comparação sem diferença de caixa).
  const workshop = await svc.create(manager, {
    name: "Oficina Central",
    isWorkshop: true,
    workshopSpecialties: ["Mecânica", " Elétrica ", "mecânica"],
  });
  assert.equal(workshop.isWorkshop, true);
  assert.deepEqual(workshop.workshopSpecialties, ["Mecânica", "Elétrica"]);
  const listed = toSupplierListDto(await svc.list(manager, { limit: 100 }));
  const row = listed.items.find((item) => item.id === workshop.id);
  assert.equal(row?.isWorkshop, true);
  assert.deepEqual(row?.workshopSpecialties, ["Mecânica", "Elétrica"]);

  // Especialidade sem ser oficina → 422 e nada gravado.
  await assert.rejects(
    () => svc.create(manager, { name: "Sem flag", workshopSpecialties: ["Funilaria"] }),
    isSupplierErr(422, "workshop_specialties_require_workshop"),
  );
  assert.equal((await svc.list(manager, { limit: 100 })).total, 2);

  // Entrada inválida → 400.
  for (const bad of ["Mecânica", [""], ["x".repeat(81)], Array.from({ length: 21 }, (_, i) => `E${i}`), [1]]) {
    await assert.rejects(
      () => svc.create(manager, { name: `Inválida ${randomUUID()}`, isWorkshop: true, workshopSpecialties: bad }),
      isSupplierErr(400, "invalid_workshop_specialties"),
    );
  }
  await assert.rejects(
    () => svc.create(manager, { name: `Flag inválida ${randomUUID()}`, isWorkshop: "sim" }),
    isSupplierErr(400, "invalid_boolean"),
  );

  // Desmarcar a oficina limpa as especialidades; marcar de novo sem lista fica com lista vazia.
  const unset = await svc.update(manager, workshop.id, { isWorkshop: false });
  assert.equal(unset.isWorkshop, false);
  assert.deepEqual(unset.workshopSpecialties, []);
  // Especialidade num fornecedor que não é oficina → 422 e nada muda.
  await assert.rejects(
    () => svc.update(manager, workshop.id, { workshopSpecialties: ["Pintura"] }),
    isSupplierErr(422, "workshop_specialties_require_workshop"),
  );
  const again = await svc.update(manager, workshop.id, { isWorkshop: true, workshopSpecialties: ["Pintura"] });
  assert.equal(again.isWorkshop, true);
  assert.deepEqual(again.workshopSpecialties, ["Pintura"]);
  // PATCH sem os campos da oficina preserva os dois.
  const renamed = await svc.update(plain, workshop.id, { name: "Oficina Central Ltda" });
  assert.equal(renamed.isWorkshop, true);
  assert.deepEqual(renamed.workshopSpecialties, ["Pintura"]);
});

test("[CA-08] T-08a suppliers:workshop nasce bloqueada: no catálogo, em nenhum papel, 403 sem a chave", async () => {
  assert.ok((PERMISSION_CATALOG as readonly string[]).includes(WORKSHOP_KEY), "chave no catálogo");
  assert.equal((DEFAULT_ADMIN_PERMISSIONS as readonly string[]).includes(WORKSHOP_KEY), false);
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    assert.equal((permissions as readonly string[]).includes(WORKSHOP_KEY), false, `papel ${role} recebeu a chave nova`);
  }

  const svc = supplierService();
  const tenantId = randomUUID();
  const plain = supplierActor(tenantId);
  const manager = supplierActor(tenantId, true);

  for (const body of [
    { name: "Tenta oficina", isWorkshop: true },
    { name: "Tenta oficina 2", is_workshop: false },
    { name: "Tenta especialidade", workshopSpecialties: [] },
    { name: "Tenta especialidade 2", workshop_specialties: ["Mecânica"] },
  ]) {
    await assert.rejects(() => svc.create(plain, body), isSupplierErr(403, "workshop_permission_required"));
  }
  assert.equal((await svc.list(manager, { limit: 100 })).total, 0, "403 não grava nada");

  const target = await svc.create(manager, { name: "Oficina X", isWorkshop: true, workshopSpecialties: ["Freios"] });
  await assert.rejects(() => svc.update(plain, target.id, { isWorkshop: false }), isSupplierErr(403, "workshop_permission_required"));
  await assert.rejects(
    () => svc.update(plain, target.id, { name: "Renomeada", workshopSpecialties: [] }),
    isSupplierErr(403, "workshop_permission_required"),
  );
  const after = await svc.get(manager, target.id);
  assert.equal(after.name, "Oficina X");
  assert.equal(after.isWorkshop, true);
  assert.deepEqual(after.workshopSpecialties, ["Freios"]);
});

// ── Vínculo manutenção → fornecedor (memória) ────────────────────────────────────────────────────

function maintenanceActor(tenantId: string, userId: string): MaintenanceOrderActorContext {
  return {
    tenantId,
    userId,
    roles: ["manager"],
    permissions: [...BASE_SUPPLIER_PERMISSIONS, "maintenance_orders:create", "maintenance_orders:update"],
  } as unknown as MaintenanceOrderActorContext;
}

function maintenanceService(resolveSupplier: MaintenanceOrderReferenceResolvers["resolveSupplier"]) {
  const repository = new InMemoryMaintenanceOrderRepository();
  return {
    repository,
    service: new MaintenanceOrderService(repository, { resolveVehicle: async () => true, resolveSupplier }),
  };
}

const isMaintErr = (status: number, reason?: string) => (error: unknown) =>
  error instanceof MaintenanceOrderError && error.statusCode === status && (reason === undefined || error.reason === reason);

test("[CA-02] T-02m vínculo manutenção-fornecedor resolve só no tenant do ator; outro tenant e id forjado → 404 igual", async () => {
  const svc = supplierService();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const actorA = supplierActor(tenantA, true);
  const actorB = supplierActor(tenantB, true);
  const own = await svc.create(actorA, { name: "Oficina A", isWorkshop: true });
  const foreign = await svc.create(actorB, { name: "Oficina B", isWorkshop: true });

  const { repository, service } = maintenanceService(async (actor, id) => {
    try {
      const found = await svc.get(actor as unknown as SupplierActorContext, id);
      return { id: found.id, name: found.name };
    } catch (error) {
      if (error instanceof SupplierError && (error.statusCode === 404 || error.statusCode === 400)) return null;
      throw error;
    }
  });
  const maintA = maintenanceActor(tenantA, actorA.userId);
  const vehicleId = randomUUID();

  const linked = await service.create(maintA, { vehicle_id: vehicleId, type: "corretiva", description: "Freio", supplierId: own.id });
  assert.equal(linked.supplierId, own.id);
  assert.equal(linked.supplier, "Oficina A", "rótulo legado acompanha o nome do fornecedor tipado");
  assert.equal(toMaintenanceOrderDto(linked).supplierId, own.id);

  const errors: string[] = [];
  for (const forged of [foreign.id, randomUUID()]) {
    await assert.rejects(
      () => service.create(maintA, { vehicle_id: vehicleId, type: "corretiva", description: "X", supplier_id: forged }),
      (error: unknown) => {
        errors.push(JSON.stringify({ s: (error as MaintenanceOrderError).statusCode, r: (error as MaintenanceOrderError).reason, m: (error as Error).message }));
        return isMaintErr(404, "supplier_not_found")(error);
      },
    );
    await assert.rejects(() => service.update(maintA, linked.id, { supplierId: forged }), isMaintErr(404, "supplier_not_found"));
  }
  assert.equal(errors[0], errors[1], "outro tenant e inexistente respondem igual");
  assert.equal((await repository.list({ tenantId: tenantA, limit: 100, offset: 0 })).total, 1, "nada gravado no recusado");
  assert.equal((await repository.findById(tenantA, linked.id))?.supplierId, own.id, "vínculo intacto");

  await assert.rejects(() => service.update(maintA, linked.id, { supplierId: "nao-uuid" }), isMaintErr(400));
  const unlinked = await service.update(maintA, linked.id, { supplierId: null });
  assert.equal(unlinked.supplierId, undefined);
  assert.equal(toMaintenanceOrderDto(unlinked).supplierId, null);
  assert.equal(unlinked.supplier, "Oficina A", "desvincular não apaga o rótulo legado");
});
