import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaMaintenanceOrderRepository } from "../src/modules/maintenance-orders/maintenance-order-prisma.repository.js";
import {
  MaintenanceOrderService,
  createSupplierReferenceResolver,
} from "../src/modules/maintenance-orders/maintenance-order.service.js";
import {
  MaintenanceOrderError,
  type MaintenanceOrderActorContext,
} from "../src/modules/maintenance-orders/maintenance-order.types.js";
import { RlsPrismaSupplierRepository } from "../src/modules/suppliers/supplier-prisma.repository.js";
import { SupplierService } from "../src/modules/suppliers/supplier.service.js";
import { SupplierError, type SupplierActorContext } from "../src/modules/suppliers/supplier.types.js";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-FROTA-COMPRAS fatia (a) — contra o Postgres REAL, sob papel NOSUPERUSER/NOBYPASSRLS (createEphemeralRole) e
// RLS FORCE: oficina no fornecedor (padrão do banco) e o vínculo TIPADO manutenção → fornecedor, tenant-first na
// FK composta e no serviço (404 uniforme para outro tenant, fora do alcance e inexistente; nada gravado).

const connectionString = process.env.DATABASE_URL;

const FK_DEF =
  "FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT";

type Grant = { type: "ORGANIZATION" | "YARD"; resourceId: string | null };

if (!connectionString) {
  test("B-FROTA-COMPRAS fatia (a) · vínculo tenant-first exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  const tenantIds: string[] = [];

  after(async () => {
    try {
      if (role) await role.drop();
      if (tenantIds.length > 0) await cleanup(admin, tenantIds);
    } finally {
      await admin.$disconnect();
    }
  });

  async function world() {
    role ??= await createEphemeralRole(admin, connectionString!);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const tenant = await admin.tenant.create({ data: { name: `Frota sintética ${suffix}`, slug: `frota-a-${suffix}` } });
    tenantIds.push(tenant.id);
    const branchId = (await admin.branch.create({ data: { tenant_id: tenant.id, name: "Filial", code: `F-${suffix}` } })).id;
    const yard = async (tag: string) =>
      (await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: `Pátio ${tag}`, address: "Endereço sintético" } })).id;
    const user = async (grants: Grant[], withWorkshop = false) => {
      const row = await admin.user.create({ data: { tenant_id: tenant.id, name: "Usuário sintético", email: `frota-${randomUUID()}@example.invalid` } });
      for (const grant of grants) {
        await admin.userAccessScope.create({
          data: {
            tenant_id: tenant.id, user_id: row.id, scope_type: grant.type, created_by: row.id, updated_by: row.id,
            yard_id: grant.type === "YARD" ? grant.resourceId : null,
          },
        });
      }
      const permissions = ["suppliers:read", "suppliers:create", "suppliers:update", "maintenance_orders:create", "maintenance_orders:update"];
      if (withWorkshop) permissions.push("suppliers:workshop");
      return { tenantId: tenant.id, userId: row.id, roles: ["manager"], permissions } as unknown as SupplierActorContext & MaintenanceOrderActorContext;
    };
    const org = await user([{ type: "ORGANIZATION", resourceId: null }], true);
    const suppliers = new SupplierService(new RlsPrismaSupplierRepository(role.client));
    const repository = new RlsPrismaMaintenanceOrderRepository(role.client);
    const maintenance = new MaintenanceOrderService(repository, {
      resolveVehicle: async () => true,
      // O MESMO resolvedor de produção, sobre o serviço de fornecedores no papel sem bypass.
      resolveSupplier: createSupplierReferenceResolver(async () => suppliers),
    });
    const vehicleId = (await admin.vehicle.create({ data: { tenant_id: tenant.id, plate: `FRT${suffix.slice(0, 4)}`, model: "Sintético" } })).id;
    const orderRow = async (id: string) =>
      JSON.stringify(await admin.maintenanceOrder.findUnique({ where: { id } }));
    const orderCount = async () => admin.maintenanceOrder.count({ where: { tenant_id: tenant.id } });
    return { tenantId: tenant.id, yard, user, org, suppliers, repository, maintenance, vehicleId, orderRow, orderCount };
  }

  const isMaintErr = (status: number, reason?: string) => (error: unknown) =>
    error instanceof MaintenanceOrderError && error.statusCode === status && (reason === undefined || error.reason === reason);

  test("[CA-01] T-01-db oficina nasce falsa pelo banco, grava especialidades e desmarcar limpa (papel sem bypass)", async () => {
    const w = await world();
    const plain = await w.suppliers.create(w.org, { name: "Peças Comum" });
    const raw = async (id: string) =>
      (await admin.$queryRawUnsafe<Array<{ is_workshop: boolean; workshop_specialties: string[]; category: string | null }>>(
        `SELECT is_workshop, workshop_specialties, category FROM suppliers WHERE id = $1::uuid`, id))[0];
    assert.deepEqual(await raw(plain.id), { is_workshop: false, workshop_specialties: [], category: null });

    // Inserção crua sem as colunas novas: o padrão do banco é "não é oficina", lista vazia.
    const rawId = randomUUID();
    await admin.$executeRawUnsafe(
      `INSERT INTO suppliers (id, tenant_id, name, category, updated_at) VALUES ($1::uuid, $2::uuid, 'Cru', 'texto livre', now())`,
      rawId, w.tenantId,
    );
    assert.deepEqual(await raw(rawId), { is_workshop: false, workshop_specialties: [], category: "texto livre" });

    const shop = await w.suppliers.create(w.org, { name: "Oficina Real", isWorkshop: true, workshopSpecialties: ["Mecânica", "Elétrica"] });
    assert.deepEqual(await raw(shop.id), { is_workshop: true, workshop_specialties: ["Mecânica", "Elétrica"], category: null });
    const fetched = await w.suppliers.get(w.org, shop.id);
    assert.equal(fetched.isWorkshop, true);
    assert.deepEqual(fetched.workshopSpecialties, ["Mecânica", "Elétrica"]);

    await w.suppliers.update(w.org, shop.id, { isWorkshop: false });
    assert.deepEqual(await raw(shop.id), { is_workshop: false, workshop_specialties: [], category: null });

    // Sem a chave nova: 403 e nada muda no banco.
    const noKey = await w.user([{ type: "ORGANIZATION", resourceId: null }]);
    await assert.rejects(() => w.suppliers.update(noKey, shop.id, { isWorkshop: true }), (e: unknown) => e instanceof SupplierError && e.statusCode === 403);
    assert.deepEqual(await raw(shop.id), { is_workshop: false, workshop_specialties: [], category: null });
  });

  test("[CA-02] T-02 vínculo manutenção-fornecedor é tenant-first (FK composta e serviço, papel sem bypass)", async () => {
    const [a, b] = [await world(), await world()];
    const [fk] = await admin.$queryRawUnsafe<Array<{ def: string }>>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'maintenance_orders_tenant_id_supplier_id_fkey'`,
    );
    assert.equal(fk?.def, FK_DEF, "FK composta tenant-first pelo texto inteiro");

    const own = await a.suppliers.create(a.org, { name: "Oficina da A", isWorkshop: true });
    const foreign = await b.suppliers.create(b.org, { name: "Oficina da B", isWorkshop: true });

    const linked = await a.maintenance.create(a.org, { vehicle_id: a.vehicleId, type: "corretiva", description: "Freio", supplierId: own.id });
    assert.equal(linked.supplierId, own.id);
    const persisted = await admin.maintenanceOrder.findUnique({ where: { id: linked.id } });
    assert.equal(persisted?.supplier_id, own.id);
    assert.equal(persisted?.supplier, "Oficina da A");

    // Serviço: id de outro tenant e id forjado → o MESMO 404, nada gravado.
    const before = await a.orderRow(linked.id);
    const countBefore = await a.orderCount();
    const bodies: string[] = [];
    for (const forged of [foreign.id, randomUUID()]) {
      await assert.rejects(() => a.maintenance.update(a.org, linked.id, { supplierId: forged }), (error: unknown) => {
        bodies.push(JSON.stringify([(error as MaintenanceOrderError).statusCode, (error as MaintenanceOrderError).reason, (error as Error).message]));
        return isMaintErr(404, "supplier_not_found")(error);
      });
      await assert.rejects(
        () => a.maintenance.create(a.org, { vehicle_id: a.vehicleId, type: "corretiva", description: "X", supplier_id: forged }),
        isMaintErr(404, "supplier_not_found"),
      );
    }
    assert.equal(bodies[0], bodies[1]);
    assert.equal(await a.orderRow(linked.id), before);
    assert.equal(await a.orderCount(), countBefore);

    // Banco: mesmo pulando o serviço, a FK composta recusa o fornecedor de outro tenant (escrita e criação).
    await assert.rejects(() => a.repository.update({ tenantId: a.tenantId, maintenanceOrderId: linked.id, supplierId: foreign.id }));
    assert.equal(await a.orderRow(linked.id), before);
    await assert.rejects(() =>
      a.repository.create({
        tenantId: a.tenantId, vehicleId: a.vehicleId, type: "corretiva", status: "agendada", description: "Direto", supplierId: foreign.id,
      }),
    );
    assert.equal(await a.orderCount(), countBefore);

    // Fornecedor vinculado não se apaga (RESTRICT); desvincular volta a NULL.
    await assert.rejects(() => admin.supplier.delete({ where: { id: own.id } }));
    const unlinked = await a.maintenance.update(a.org, linked.id, { supplierId: null });
    assert.equal(unlinked.supplierId, undefined);
    assert.equal((await admin.maintenanceOrder.findUnique({ where: { id: linked.id } }))?.supplier_id, null);
  });

  test("[CA-09] T-09a vínculo respeita o alcance por pátio: fora do alcance → 404 igual ao de outro tenant", async () => {
    const w = await world();
    const other = await world();
    const y1 = await w.yard("1");
    const y2 = await w.yard("2");
    const shop = await w.suppliers.create(w.org, { name: "Oficina do Pátio 1", isWorkshop: true, accessScopes: [{ type: "YARD", resourceId: y1 }] });
    const foreign = await other.suppliers.create(other.org, { name: "Oficina de fora", isWorkshop: true });
    const inYard = await w.user([{ type: "YARD", resourceId: y1 }]);
    const outYard = await w.user([{ type: "YARD", resourceId: y2 }]);

    const ok = await w.maintenance.create(inYard, { vehicle_id: w.vehicleId, type: "preventiva", description: "Revisão", supplierId: shop.id });
    assert.equal(ok.supplierId, shop.id);

    const countBefore = await w.orderCount();
    const shapes: string[] = [];
    for (const [actor, id] of [[outYard, shop.id], [outYard, foreign.id], [outYard, randomUUID()]] as const) {
      await assert.rejects(
        () => w.maintenance.create(actor, { vehicle_id: w.vehicleId, type: "preventiva", description: "Fora", supplierId: id }),
        (error: unknown) => {
          shapes.push(JSON.stringify([(error as MaintenanceOrderError).statusCode, (error as MaintenanceOrderError).reason, (error as Error).message]));
          return isMaintErr(404, "supplier_not_found")(error);
        },
      );
    }
    assert.equal(new Set(shapes).size, 1, "fora do alcance, outro tenant e inexistente respondem igual");
    assert.equal(await w.orderCount(), countBefore, "zero escrita");
  });
}

async function cleanup(admin: PrismaClient, tenantIds: readonly string[]): Promise<void> {
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
    for (const table of [
      "audit_logs", "maintenance_orders", "vehicles", "supplier_access_scopes", "suppliers",
      "user_access_scopes", "yards", "branches", "users",
    ]) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
    }
    await tx.$executeRawUnsafe(`DELETE FROM "tenants" WHERE id = ANY($1::uuid[])`, tenantIds);
  });
}
