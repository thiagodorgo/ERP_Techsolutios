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

import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaPurchaseQuoteRepository } from "../src/modules/purchase-quotes/purchase-quote-prisma.repository.js";
import {
  PurchaseQuoteService,
  createPurchaseQuoteSupplierResolver,
} from "../src/modules/purchase-quotes/purchase-quote.service.js";
import { PurchaseQuoteError, type PurchaseQuoteActorContext } from "../src/modules/purchase-quotes/purchase-quote.types.js";
import { RlsPrismaApprovalRepository } from "../src/modules/work-orders/approval-prisma.repository.js";
import { ApprovalService } from "../src/modules/work-orders/approval.service.js";
import { ApprovalError } from "../src/modules/work-orders/approval.types.js";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { LEITURA_DA_EMPRESA_INTEIRA } from "./helpers/approval-read-scope.js";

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
    return { tenantId: tenant.id, branch: branchId, yard, user, org, suppliers, repository, maintenance, vehicleId, orderRow, orderCount };
  }

  const isMaintErr = (status: number, reason?: string) => (error: unknown) =>
    error instanceof MaintenanceOrderError && error.statusCode === status && (reason === undefined || error.reason === reason);

  // CA-F12-4 (cadastros 2412): a ROTA de criação de prestador exige documento + contato + ≥1 vínculo,
  // para QUALQUER autor. Estes testes de oficina/frota não testam essa regra, então semeiam corpo completo.
  const completeSupplier = (branchId: string, extra: Record<string, unknown> = {}): Record<string, unknown> =>
    ({ document: "12345678901", phone: "1123456789", accessScopes: [{ type: "BRANCH", resourceId: branchId }], ...extra });

  test("[CA-01] T-01-db oficina nasce falsa pelo banco, grava especialidades e desmarcar limpa (papel sem bypass)", async () => {
    const w = await world();
    const plain = await w.suppliers.create(w.org, completeSupplier(w.branch, { name: "Peças Comum" }));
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

    const shop = await w.suppliers.create(w.org, completeSupplier(w.branch, { name: "Oficina Real", isWorkshop: true, workshopSpecialties: ["Mecânica", "Elétrica"] }));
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

    const own = await a.suppliers.create(a.org, completeSupplier(a.branch, { name: "Oficina da A", isWorkshop: true }));
    const foreign = await b.suppliers.create(b.org, completeSupplier(b.branch, { name: "Oficina da B", isWorkshop: true }));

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
    const shop = await w.suppliers.create(w.org, completeSupplier(w.branch, { name: "Oficina do Pátio 1", isWorkshop: true, accessScopes: [{ type: "YARD", resourceId: y1 }] }));
    const foreign = await other.suppliers.create(other.org, completeSupplier(other.branch, { name: "Oficina de fora", isWorkshop: true }));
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
  // ══ Fatia (b) — cotação de compra sob RLS FORCE e papel sem bypass (EMENDA 18/12, EM-4) ══

  const QUOTE_KEYS = ["purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:approve"];

  async function quoteWorld() {
    const w = await world();
    const quoteActor = async (grants: Grant[]) => {
      const base = await w.user(grants);
      return { tenantId: base.tenantId, userId: base.userId, roles: ["manager"], permissions: [...QUOTE_KEYS] } as unknown as PurchaseQuoteActorContext;
    };
    const quotes = new PurchaseQuoteService(new RlsPrismaPurchaseQuoteRepository(role!.client), {
      // Os MESMOS adaptadores de produção, todos no papel sem bypass.
      resolveSupplier: createPurchaseQuoteSupplierResolver(async () => new SupplierService(new RlsPrismaSupplierRepository(role!.client))),
      accessScopes: new RlsUserAccessScopeRepository(role!.client),
      resolveApprovals: async () => new ApprovalService(new RlsPrismaApprovalRepository(role!.client), undefined, LEITURA_DA_EMPRESA_INTEIRA),
    });
    const supplier = await w.suppliers.create(w.org, completeSupplier(w.branch, { name: `Distribuidora ${randomUUID().slice(0, 8)}` }));
    const item = await admin.inventoryItem.create({ data: { tenant_id: w.tenantId, sku: `SKU-${randomUUID().slice(0, 8)}`, name: "Pastilha", unit: "un" } });
    const snapshot = async () =>
      JSON.stringify(await admin.$queryRawUnsafe(
        `SELECT
           (SELECT coalesce(json_agg(q ORDER BY q.id), '[]'::json) FROM purchase_quotes q WHERE q.tenant_id = $1::uuid) AS quotes,
           (SELECT coalesce(json_agg(i ORDER BY i.id), '[]'::json) FROM purchase_quote_items i WHERE i.tenant_id = $1::uuid) AS items,
           (SELECT coalesce(json_agg(a ORDER BY a.id), '[]'::json) FROM operational_approvals a WHERE a.tenant_id = $1::uuid) AS approvals`,
        w.tenantId,
      ));
    return { ...w, quoteActor, quotes, supplier, inventoryItemId: item.id, snapshot };
  }

  const isQuoteErr = (status: number, reason?: string) => (error: unknown) =>
    error instanceof PurchaseQuoteError && error.statusCode === status && (reason === undefined || error.reason === reason);
  const shape = (error: unknown) =>
    JSON.stringify([(error as PurchaseQuoteError).statusCode, (error as PurchaseQuoteError).code, (error as PurchaseQuoteError).reason, (error as Error).message]);

  test("[CA-09] rotas de cotação e pedido isolam organização e pátio com 404", async () => {
    const [a, b, c] = [await quoteWorld(), await quoteWorld(), await quoteWorld()];
    const y1 = await a.yard("1");
    const y2 = await a.yard("2");
    const requester = await a.quoteActor([{ type: "ORGANIZATION", resourceId: null }]);
    const inYard = await a.quoteActor([{ type: "YARD", resourceId: y1 }]);
    const outYard = await a.quoteActor([{ type: "YARD", resourceId: y2 }]);
    const otherOrg = await b.quoteActor([{ type: "ORGANIZATION", resourceId: null }]);
    const thirdOrg = await c.quoteActor([{ type: "ORGANIZATION", resourceId: null }]);

    const draft = await a.quotes.create(requester, {
      supplier_id: a.supplier.id, yard_id: y1, vehicle_id: a.vehicleId, title: "Freio",
      items: [{ description: "Pastilha", part_number: "PST-1", quantity: "3", unit_value: "10.10", inventory_item_id: a.inventoryItemId }],
    });
    const pending = await a.quotes.create(requester, { supplier_id: a.supplier.id, yard_id: y1, title: "Óleo", items: [{ description: "Óleo", quantity: "4", unit_value: "42.00" }] });
    const submitted = await a.quotes.update(requester, pending.id, { status: "submitted" });
    assert.ok(submitted.approval_id);
    const [approvalRow] = await admin.$queryRawUnsafe<Array<{ entity_type: string; status: string; requested_by_user_id: string }>>(
      `SELECT entity_type, status, requested_by_user_id FROM operational_approvals WHERE id = $1::uuid`, submitted.approval_id);
    assert.deepEqual(approvalRow, { entity_type: "purchase_quote", status: "pending_approval", requested_by_user_id: requester.userId });

    // Pátio no alcance lê; pátio fora do alcance, outra organização e id inexistente → o MESMO 404, nada gravado.
    assert.equal((await a.quotes.get(inYard, draft.id)).id, draft.id);
    assert.deepEqual((await a.quotes.list(inYard, {})).items.map((q) => q.id).sort(), [draft.id, pending.id].sort());
    assert.equal((await a.quotes.list(outYard, {})).total, 0, "pátio fora do alcance não lista");
    assert.equal((await a.quotes.list(otherOrg, {})).total, 0, "outra organização não lista");
    const before = await a.snapshot();
    const shapes = new Set<string>();
    for (const [actor, id] of [[outYard, draft.id], [outYard, pending.id], [otherOrg, draft.id], [otherOrg, pending.id], [thirdOrg, pending.id], [inYard, randomUUID()]] as const) {
      const record = (error: unknown) => { shapes.add(shape(error)); return isQuoteErr(404, "not_found")(error); };
      await assert.rejects(() => a.quotes.get(actor, id), record);
      await assert.rejects(() => a.quotes.update(actor, id, { title: "Invasão" }), record);
      await assert.rejects(() => a.quotes.update(actor, id, { status: "submitted" }), record);
      await assert.rejects(() => a.quotes.update(actor, id, { status: "void" }), record);
      await assert.rejects(() => a.quotes.approve(actor, id, {}), record);
      await assert.rejects(() => a.quotes.reject(actor, id, { reason: "Invasão" }), record);
    }
    assert.equal(shapes.size, 1, "pátio negado, outra organização e inexistente respondem igual");
    assert.equal(await a.snapshot(), before, "zero escrita nas tentativas negadas");

    // A pendência da cotação, pela porta genérica, também não cruza a organização (404 APPROVAL_NOT_FOUND).
    const otherApprovals = new ApprovalService(new RlsPrismaApprovalRepository(role!.client), undefined, LEITURA_DA_EMPRESA_INTEIRA);
    await assert.rejects(
      () => otherApprovals.approve(otherOrg as never, submitted.approval_id!, {}),
      (error: unknown) => error instanceof ApprovalError && error.statusCode === 404,
    );
    assert.equal(await a.snapshot(), before);

    // Referências de outra organização (fornecedor, viatura, pátio, item de estoque) → 404 e nada gravado.
    const foreignVehicle = b.vehicleId;
    const foreignYard = await b.yard("B");
    const foreignItem = b.inventoryItemId;
    for (const body of [
      { supplier_id: b.supplier.id, title: "X", items: [{ description: "X", quantity: "1", unit_value: "1.00" }] },
      { supplier_id: a.supplier.id, vehicle_id: foreignVehicle, title: "X", items: [{ description: "X", quantity: "1", unit_value: "1.00" }] },
      { supplier_id: a.supplier.id, yard_id: foreignYard, title: "X", items: [{ description: "X", quantity: "1", unit_value: "1.00" }] },
      { supplier_id: a.supplier.id, title: "X", items: [{ description: "X", quantity: "1", unit_value: "1.00", inventory_item_id: foreignItem }] },
    ]) {
      await assert.rejects(() => a.quotes.create(requester, body), isQuoteErr(404, "reference_not_found"));
    }
    await assert.rejects(
      () => a.quotes.create(outYard, { supplier_id: a.supplier.id, yard_id: y1, title: "X", items: [{ description: "X", quantity: "1", unit_value: "1.00" }] }),
      isQuoteErr(404, "reference_not_found"),
    );
    assert.equal(await a.snapshot(), before, "nenhuma referência cruzada gravou cotação nem item");

    // Controle positivo no pátio do alcance: outro aprovador decide; o banco congela Decimal(12,2).
    const approved = await a.quotes.approve(inYard, pending.id, { note: "ok" });
    assert.equal(approved.status, "approved");
    const [frozen] = await admin.$queryRawUnsafe<Array<{ status: string; frozen_total: string; prices: string; approval: string }>>(
      `SELECT q.status, q.frozen_total::text AS frozen_total,
              (SELECT string_agg(i.frozen_unit_price::text, ',' ORDER BY i.position) FROM purchase_quote_items i WHERE i.purchase_quote_id = q.id) AS prices,
              (SELECT a.status FROM operational_approvals a WHERE a.id = q.approval_id) AS approval
         FROM purchase_quotes q WHERE q.id = $1::uuid`, pending.id);
    assert.deepEqual(frozen, { status: "approved", frozen_total: "168.00", prices: "42.00", approval: "approved" });
    // O banco recusa "aprovada sem valor congelado" mesmo pulando o serviço.
    await assert.rejects(() => admin.$executeRawUnsafe(`UPDATE purchase_quotes SET frozen_total = NULL WHERE id = $1::uuid`, pending.id));
  });

  test("[CA-03] T-03-db cotação grava dinheiro Decimal(12,2) e quantidade Decimal(10,3), e o banco recusa negativos", async () => {
    const w = await quoteWorld();
    const buyer = await w.quoteActor([{ type: "ORGANIZATION", resourceId: null }]);
    const quote = await w.quotes.create(buyer, {
      supplier_id: w.supplier.id, title: "Disco",
      items: [{ description: "Disco", quantity: "0.5", unit_value: "199.99" }, { description: "Pastilha", quantity: "3", unit_value: "10.10" }],
    });
    const rows = await admin.$queryRawUnsafe<Array<{ quantity: string; unit_value: string }>>(
      `SELECT quantity::text AS quantity, unit_value::text AS unit_value FROM purchase_quote_items WHERE purchase_quote_id = $1::uuid ORDER BY position`, quote.id);
    assert.deepEqual(rows, [{ quantity: "0.500", unit_value: "199.99" }, { quantity: "3.000", unit_value: "10.10" }]);
    const [types] = await admin.$queryRawUnsafe<Array<{ unit_value: string; quantity: string; frozen_total: string }>>(
      `SELECT
         (SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'purchase_quote_items'::regclass AND attname = 'unit_value') AS unit_value,
         (SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'purchase_quote_items'::regclass AND attname = 'quantity') AS quantity,
         (SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'purchase_quotes'::regclass AND attname = 'frozen_total') AS frozen_total`);
    assert.deepEqual(types, { unit_value: "numeric(12,2)", quantity: "numeric(10,3)", frozen_total: "numeric(12,2)" });
    await assert.rejects(() => admin.$executeRawUnsafe(`UPDATE purchase_quote_items SET unit_value = -1 WHERE purchase_quote_id = $1::uuid`, quote.id));
    await assert.rejects(() => admin.$executeRawUnsafe(`UPDATE purchase_quote_items SET quantity = 0 WHERE purchase_quote_id = $1::uuid`, quote.id));
    await assert.rejects(() => admin.$executeRawUnsafe(`UPDATE purchase_quotes SET status = 'aberta' WHERE id = $1::uuid`, quote.id));
  });

}

async function cleanup(admin: PrismaClient, tenantIds: readonly string[]): Promise<void> {
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
    for (const table of [
      "audit_logs", "purchase_quote_items", "purchase_quotes", "operational_approvals", "inventory_items",
      "maintenance_orders", "vehicles", "supplier_access_scopes", "suppliers",
      "user_access_scopes", "yards", "branches", "users",
    ]) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
    }
    await tx.$executeRawUnsafe(`DELETE FROM "tenants" WHERE id = ANY($1::uuid[])`, tenantIds);
  });
}
