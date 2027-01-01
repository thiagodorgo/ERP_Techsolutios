import "dotenv/config";

import "./helpers/forcar-prisma.js";
import assert from "node:assert/strict";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { attachAuthenticatedActor, signAccessToken } from "../src/modules/auth/index.js";
import { createPersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { createMaintenanceOrderRouter } from "../src/modules/maintenance-orders/maintenance-order.routes.js";
import { createYardAreaGate } from "../src/modules/navigation/yard-area-gate.middleware.js";
import { RlsPrismaVehicleRepository } from "../src/modules/vehicles/vehicle-prisma.repository.js";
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
import { createPurchaseOrderRouter } from "../src/modules/purchase-orders/purchase-order.routes.js";
import { RlsPrismaPurchaseOrderRepository } from "../src/modules/purchase-orders/purchase-order-prisma.repository.js";
import { PurchaseOrderService, createPurchaseOrderSupplierResolver } from "../src/modules/purchase-orders/purchase-order.service.js";
import { PurchaseOrderError } from "../src/modules/purchase-orders/purchase-order.types.js";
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
import { dropHarnessObjects, runHarnessDdl } from "./helpers/pg-barrier.js";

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

    const linked = await a.maintenance.create(a.org, { vehicle_id: a.vehicleId, type: "corretiva", budget_due_date: "2027-02-20", description: "Freio", supplierId: own.id });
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

    const ok = await w.maintenance.create(inYard, { vehicle_id: w.vehicleId, type: "preventiva", budget_due_date: "2027-02-20", description: "Revisão", supplierId: shop.id });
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
    const quoteActor = async (grants: Grant[], roleKey: "manager" | "tenant_admin" = "manager") => {
      const base = await w.user(grants);
      return { tenantId: base.tenantId, userId: base.userId, roles: [roleKey], permissions: [...QUOTE_KEYS] } as unknown as PurchaseQuoteActorContext;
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

  async function orderWorld() {
    const w = await world();
    const supplier = await w.suppliers.create(w.org, completeSupplier(w.branch, { name: "Fornecedor R7" }));
    const yardId = await w.yard("Compras");
    const repository = new RlsPrismaApprovalRepository(role!.client);
    const approvals = new ApprovalService(repository, undefined, LEITURA_DA_EMPRESA_INTEIRA);
    const orders = new PurchaseOrderService(new RlsPrismaPurchaseOrderRepository(role!.client), {
      resolveSupplier: createPurchaseOrderSupplierResolver(async () => w.suppliers),
      accessScopes: new RlsUserAccessScopeRepository(role!.client),
      resolveApprovals: async () => approvals,
    });
    const actor = async (grants: Grant[], roleName: "tenant_admin" | "manager" | "finance" = "manager") => {
      const user = await w.user(grants);
      return {
        tenantId: user.tenantId, userId: user.userId, roles: [roleName] as const,
        permissions: ["purchase_orders:read", "purchase_orders:create", "purchase_orders:update", "purchase_orders:approve"] as const,
      };
    };
    const purchase = (value: string | number = "10.00") => ({
      supplier_id: supplier.id, yard_id: yardId, title: "Filtro", items: [
        { description: "Filtro", quantity: "2", unit_value: value },
      ],
    });
    return { ...w, yardId, orders, approvals, actor, purchase };
  }

  const organization: Grant[] = [{ type: "ORGANIZATION", resourceId: null }];

  test("R7-T1-db · pedido preserva pedido, itens e aprovação nas recusas ao criador", async () => {
    const w = await orderWorld();
    const creator = await w.actor(organization, "tenant_admin");
    const sender = await w.actor(organization);
    const approver = await w.actor(organization, "finance");
    const draft = await w.orders.create(creator, w.purchase());
    const submitted = await w.orders.update(sender, draft.id, { status: "submitted" });
    const approvalId = submitted.approval_id;
    assert.ok(approvalId);
    const snapshot = () => Promise.all([
      admin.purchaseOrder.findUniqueOrThrow({ where: { id: draft.id }, include: { items: { orderBy: { position: "asc" } } } }),
      admin.operationalApproval.findUniqueOrThrow({ where: { id: approvalId } }),
    ]);
    const before = await snapshot();
    assert.equal(before[0].requested_by, creator.userId);
    assert.equal(before[0].status, "submitted");
    assert.equal(before[1].requested_by_user_id, sender.userId);
    assert.equal(before[1].status, "pending_approval");
    assert.equal(await w.orders.mayDecide(creator, submitted), false);
    assert.equal(await w.orders.mayDecide(sender, submitted), false);
    assert.equal(await w.orders.mayDecide(approver, submitted), true);
    const denied = { statusCode: 403, code: "APPROVAL_SELF_DECISION", reason: "self_decision" };
    for (const decide of [
      () => w.orders.approve(creator, draft.id, {}),
      () => w.orders.reject(creator, draft.id, { reason: "Rever compra" }),
      () => w.approvals.approve(creator, approvalId, {}),
      () => w.approvals.reject(creator, approvalId, { reason: "Rever compra" }),
    ]) {
      await assert.rejects(decide, denied);
      assert.deepEqual(await snapshot(), before);
    }
    const audit = await admin.auditLog.findMany({
      where: { tenant_id: w.tenantId, entity: "purchase_order", entity_id: draft.id },
    });
    assert.deepEqual(audit.map((row) => row.action).sort(), [
      "approval.requested", ...Array<string>(4).fill("approval.self_decision_denied"),
    ]);
    const refusals = audit.filter((row) => row.action === "approval.self_decision_denied");
    assert.deepEqual(refusals.map((row) => row.actor_user_id), Array<string>(4).fill(creator.userId));
    assert.deepEqual(refusals.map((row) => {
      const metadata = row.metadata as Record<string, unknown>;
      assert.equal(metadata.approvalId, approvalId);
      assert.equal(metadata.reason, "self_decision");
      assert.equal(metadata.outcome, "denied");
      return metadata.decision;
    }).sort(), ["approved", "approved", "rejected", "rejected"]);
    const approved = await w.orders.approve(approver, draft.id, {});
    assert.equal(approved.status, "approved");
    assert.equal(await w.orders.mayDecide(approver, approved), false);
    assert.equal((await snapshot())[1].decided_by_user_id, approver.userId);
  });

  test("R7-T5-db · validação monetária e leitura de pedidos respeitam pátio e organização", async () => {
    const w = await orderWorld();
    const other = await orderWorld();
    const buyer = await w.actor(organization);
    const allowed = await w.actor([{ type: "YARD", resourceId: w.yardId }]);
    const outside = await w.actor([{ type: "YARD", resourceId: await w.yard("Outro") }]);
    const otherBuyer = await other.actor(organization);
    const snapshot = () => Promise.all([
      admin.purchaseOrder.findMany({ where: { tenant_id: w.tenantId }, orderBy: { id: "asc" } }),
      admin.purchaseOrderItem.findMany({ where: { tenant_id: w.tenantId }, orderBy: { id: "asc" } }),
    ]);
    const empty = await snapshot();
    assert.deepEqual(empty, [[], []]);
    await assert.rejects(() => w.orders.create(buyer, w.purchase(10)), {
      statusCode: 422, reason: "money_must_be_string",
    });
    assert.deepEqual(await snapshot(), empty);

    const draft = await w.orders.create(buyer, w.purchase());
    const own = await other.orders.create(otherBuyer, other.purchase());
    const stored = await snapshot();
    assert.equal(stored[1][0]?.unit_value.toFixed(2), "10.00");
    assert.equal((await w.orders.get(allowed, draft.id)).id, draft.id);
    assert.deepEqual((await w.orders.list(allowed, {})).items.map(({ id }) => id), [draft.id]);
    assert.deepEqual((await w.orders.list(outside, {})).items, []);
    assert.deepEqual((await w.orders.list(otherBuyer, {})).items.map(({ id }) => id), [own.id]);
    for (const actor of [outside, otherBuyer]) {
      await assert.rejects(
        () => w.orders.get(actor, draft.id),
        (error: unknown) => error instanceof PurchaseOrderError && error.statusCode === 404 && error.reason === "not_found",
      );
    }
    assert.deepEqual(await snapshot(), stored);
  });

  // ══ Fatia (c2) — recebimento com NF: um título por recebimento, UMA entrada por item, idempotente,
  // atomicidade e trava da soma (E-FIX-C-01/E-FIX-C-02, T-05a/b/c). ══

  async function receiptWorld() {
    const w = await world();
    const supplier = await w.suppliers.create(w.org, completeSupplier(w.branch, { name: `Fornecedor recebimento ${randomUUID().slice(0, 8)}` }));
    const yardId = await w.yard("Receb");
    const inventoryItemId = (await admin.inventoryItem.create({
      data: { tenant_id: w.tenantId, sku: `SKU-${randomUUID().slice(0, 8)}`, name: "Peça de estoque", unit: "un" },
    })).id;
    const approvals = new ApprovalService(new RlsPrismaApprovalRepository(role!.client), undefined, LEITURA_DA_EMPRESA_INTEIRA);
    const orders = new PurchaseOrderService(new RlsPrismaPurchaseOrderRepository(role!.client), {
      resolveSupplier: createPurchaseOrderSupplierResolver(async () => w.suppliers),
      accessScopes: new RlsUserAccessScopeRepository(role!.client),
      resolveApprovals: async () => approvals,
    });
    const actor = async (roleName: "tenant_admin" | "manager" | "finance") => {
      const user = await w.user(organization);
      return {
        tenantId: user.tenantId, userId: user.userId, roles: [roleName] as const,
        permissions: ["purchase_orders:read", "purchase_orders:create", "purchase_orders:update", "purchase_orders:approve", "purchase_orders:receive"] as const,
      };
    };
    const purchase = (quantity: string, unitValue: string, withStock: boolean) => ({
      supplier_id: supplier.id, yard_id: yardId, title: "Pedido para recebimento",
      items: [{ description: "Peça", quantity, unit_value: unitValue, ...(withStock ? { inventory_item_id: inventoryItemId } : {}) }],
    });
    // R7 (quem cria/envia não aprova): criador, enviador e aprovador são USUÁRIOS distintos.
    const approveStockOrder = async (quantity = "10", unitValue = "10.00") => {
      const creator = await actor("tenant_admin");
      const sender = await actor("manager");
      const approver = await actor("finance");
      const draft = await orders.create(creator, purchase(quantity, unitValue, true));
      const submitted = await orders.update(sender, draft.id, { status: "submitted" });
      assert.ok(submitted.approval_id);
      const approved = await orders.approve(approver, draft.id, {});
      assert.equal(approved.status, "approved");
      return { order: approved, itemId: approved.items[0]!.id };
    };
    const body = (orderItemId: string, quantity: string, clientActionId = randomUUID()) => ({
      client_action_id: clientActionId, nf_number: "000123", nf_series: "01",
      received_at: "2026-12-28", due_date: "2027-01-31",
      items: [{ order_item_id: orderItemId, quantity }],
    });
    return { ...w, supplier, yardId, inventoryItemId, orders, actor, approveStockOrder, body };
  }

  const receiptCounts = async (tenantId: string) => {
    const [[receipts], [receiptItems], [movements], [titles]] = await Promise.all([
      admin.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM purchase_order_receipts WHERE tenant_id = $1::uuid`, tenantId),
      admin.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM purchase_order_receipt_items WHERE tenant_id = $1::uuid`, tenantId),
      admin.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM stock_movements WHERE tenant_id = $1::uuid AND source_type = 'purchase_order_receipt_item'`, tenantId),
      admin.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM financial_titles WHERE tenant_id = $1::uuid AND source_type = 'purchase_order_receipt'`, tenantId),
    ]);
    return { receipts: receipts!.n, receiptItems: receiptItems!.n, movements: movements!.n, titles: titles!.n };
  };

  // Prisma 7 + adapter-pg embrulha o erro do gatilho em meta.driverAdapterError.cause; o texto injetado
  // pode estar aninhado. Este rastreador recolhe `message`/`cause`/`meta`/`driverAdapterError` em profundidade.
  const errorTrace = (error: unknown): string => {
    const parts: string[] = [];
    const seen = new Set<unknown>();
    const walk = (value: unknown, depth: number): void => {
      if (depth > 6 || value === null || seen.has(value)) return;
      if (typeof value === "string") { parts.push(value); return; }
      if (typeof value !== "object") return;
      seen.add(value);
      const record = value as Record<string, unknown>;
      for (const key of ["message", "cause", "meta", "driverAdapterError"]) walk(record[key], depth + 1);
    };
    walk(error, 0);
    return parts.join(" | ");
  };

  test("T-05a · [CA-05] falha injetada após entradas faz rollback de pedido, recebimento, itens, estoque e título", async (t) => {
    const w = await receiptWorld();
    const { order, itemId } = await w.approveStockOrder("10", "10.00");
    const receiver = await w.actor("manager");
    const payload = w.body(itemId, "6");
    const app = express();
    app.use(express.json(), attachAuthenticatedActor());
    app.use("/api/v1", createPurchaseOrderRouter({
      resolveService: async () => w.orders,
      resolveAuthorization: async ({ tenantId, userId }) => ({
        source: "persistent_rbac",
        roles: [...receiver.roles],
        permissions: tenantId === receiver.tenantId && userId === receiver.userId
          ? [...receiver.permissions, "screen:fleet.purchase-orders"] : [],
      }),
    }));
    const server = app.listen(0, "127.0.0.1");
    t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    await once(server, "listening");
    const token = await signAccessToken({
      tenant_id: receiver.tenantId, user_id: receiver.userId, roles: [...receiver.roles], email: "sintetico@example.invalid",
    });
    const receiveByRoute = () => fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/purchase-orders/${order.id}/receive`,
      { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(payload) },
    );
    const snapshot = async () => {
      const [row] = await admin.$queryRawUnsafe<Array<Record<string, unknown>>>(
        `SELECT
           (SELECT coalesce(json_agg(o ORDER BY o.id), '[]'::json) FROM purchase_orders o WHERE o.tenant_id = $1::uuid) AS orders,
           (SELECT coalesce(json_agg(r ORDER BY r.id), '[]'::json) FROM purchase_order_receipts r WHERE r.tenant_id = $1::uuid) AS receipts,
           (SELECT coalesce(json_agg(ri ORDER BY ri.id), '[]'::json) FROM purchase_order_receipt_items ri WHERE ri.tenant_id = $1::uuid) AS receipt_items,
           (SELECT coalesce(json_agg(m ORDER BY m.id), '[]'::json) FROM stock_movements m WHERE m.tenant_id = $1::uuid) AS movements,
           (SELECT coalesce(json_agg(t ORDER BY t.id), '[]'::json) FROM financial_titles t WHERE t.tenant_id = $1::uuid) AS titles`,
        w.tenantId,
      );
      return JSON.stringify(row);
    };

    const before = await snapshot();
    // A falha é injetada POR UMA DEPENDÊNCIA CONTROLADA PELO TESTE (gatilho de banco escopado à organização),
    // exercitando o serviço e o Postgres REAIS — nunca `assert.fail` fixo. O escritor do título é o ÚLTIMO
    // efeito; o gatilho cai DEPOIS de recebimento, itens e entradas terem sido chamados, na MESMA transação.
    const injected = `t05a_titulo_${randomUUID().slice(0, 8)}`;
    const trigger = `b_frota_t05a_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    await runHarnessDdl(admin, `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.tenant_id = '${w.tenantId}'::uuid THEN RAISE EXCEPTION '${injected}'; END IF; RETURN NEW; END $f$`);
    let bodyError: unknown;
    try {
      await runHarnessDdl(admin, `CREATE TRIGGER ${trigger} BEFORE INSERT ON financial_titles FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
      await assert.rejects(
        () => w.orders.receive(receiver, order.id, payload),
        (error: unknown) => errorTrace(error).includes(injected),
        `a falha injetada ${injected} deveria derrubar o recebimento`,
      );
      assert.equal(await snapshot(), before, "pedido, recebimentos, itens, movimentos e título voltam ao estado anterior");
      const failure = await receiveByRoute();
      assert.equal(failure.status, 400);
      const error = await failure.json() as { error: { code: string; reason: string } };
      assert.equal(error.error.code, "BAD_REQUEST");
      assert.equal(error.error.reason, "invalid_request");
      assert.equal(await snapshot(), before, "a resposta de erro da rota deixa todas as tabelas no estado anterior");
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      await dropHarnessObjects(admin, bodyError, [
        `DROP TRIGGER IF EXISTS ${trigger} ON financial_titles`,
        `DROP FUNCTION IF EXISTS ${trigger}()`,
      ]);
    }

    // Controle positivo: sem a injeção, o MESMO recebimento grava 1× tudo (a falha era só a do gatilho).
    const success = await receiveByRoute();
    assert.equal(success.status, 201);
    const { data: received } = await success.json() as { data: { replayed: boolean; titleAmount: string } };
    assert.equal(received.replayed, false);
    assert.equal(received.titleAmount, "60.00");
    assert.deepEqual(await receiptCounts(w.tenantId), { receipts: 1, receiptItems: 1, movements: 1, titles: 1 });
  });

  test("T-05b · [CA-05] replay do client_action_id devolve o mesmo recebimento sem escrita nova", async () => {
    const w = await receiptWorld();
    const { order, itemId } = await w.approveStockOrder("10", "10.00");
    const receiver = await w.actor("manager");
    const clientActionId = randomUUID();
    assert.equal((await w.orders.get(receiver, order.id)).items[0]?.remaining_quantity, "10.000");

    const first = await w.orders.receive(receiver, order.id, w.body(itemId, "6", clientActionId));
    const countsAfterFirst = await receiptCounts(w.tenantId);
    const second = await w.orders.receive(receiver, order.id, w.body(itemId, "6", clientActionId));

    assert.equal(first.replayed, false);
    assert.equal(second.replayed, true);
    assert.equal(second.id, first.id);
    assert.equal(second.titleId, first.titleId);
    assert.equal(second.titleAmount, first.titleAmount);
    assert.deepEqual(second.items.map((line) => line.id), first.items.map((line) => line.id));
    assert.deepEqual(second.items.map((line) => line.quantity), first.items.map((line) => line.quantity));
    assert.deepEqual(await receiptCounts(w.tenantId), countsAfterFirst, "zero escrita nova no replay");
    assert.deepEqual(countsAfterFirst, { receipts: 1, receiptItems: 1, movements: 1, titles: 1 });
    assert.equal((await w.orders.get(receiver, order.id)).items[0]?.remaining_quantity, "4.000");
    const reader = { ...receiver, permissions: ["purchase_orders:read"] as const };
    assert.equal((await w.orders.get(reader, order.id)).items[0]?.remaining_quantity, undefined);

    // E-FIX-C-02 — entrada positiva, custódia base, custo unitário do item e origem POR ITEM do recebimento.
    const [movement] = await admin.$queryRawUnsafe<Array<{ type: string; qty: string; cost: string; custody: string; source_type: string; source_id: string }>>(
      `SELECT type, quantidade_sinalizada::text AS qty, unit_cost::text AS cost, custody_type AS custody, source_type, source_id::text AS source_id
         FROM stock_movements WHERE tenant_id = $1::uuid AND source_type = 'purchase_order_receipt_item'`,
      w.tenantId,
    );
    assert.deepEqual(movement, {
      type: "entrada", qty: "6.000000", cost: "10.000000", custody: "base",
      source_type: "purchase_order_receipt_item", source_id: first.items[0]!.id,
    });
  });

  test("[CA-05] pedido cancelado após aprovação não altera recebimento, estoque ou contas", async () => {
    const w = await receiptWorld();
    const { order, itemId } = await w.approveStockOrder();
    const receiver = await w.actor("manager");
    const canceled = await w.orders.update(receiver, order.id, { status: "canceled" });
    const before = await receiptCounts(w.tenantId);
    assert.equal(canceled.status, "canceled");

    await assert.rejects(() => w.orders.receive(receiver, order.id, w.body(itemId, "1")),
      (error: unknown) => error instanceof PurchaseOrderError && error.statusCode === 409 && error.reason === "purchase_order_not_approved");

    const after = await w.orders.get(receiver, order.id);
    assert.equal(after.status, "canceled");
    assert.equal(after.updated_at.toISOString(), canceled.updated_at.toISOString());
    assert.deepEqual(await receiptCounts(w.tenantId), before);
  });

  test("T-05c · [CA-05] dois recebimentos concorrentes não ultrapassam a quantidade pedida", async () => {
    const w = await receiptWorld();
    const { order, itemId } = await w.approveStockOrder("10", "10.00");
    const receiver = await w.actor("manager");

    // Segurador: trava o pedido (FOR UPDATE) numa transação própria do admin; os dois recebimentos do
    // papel entram na fila atrás dessa trava. Barreira por pg_stat_activity (usename do papel), sem relógio.
    let release!: () => void;
    const mayGo = new Promise<void>((resolve) => { release = resolve; });
    let ready!: () => void;
    const isReady = new Promise<void>((resolve) => { ready = resolve; });
    const holder = admin.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT id FROM purchase_orders WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`, w.tenantId, order.id);
      ready();
      await mayGo;
    }, { maxWait: 10_000, timeout: 60_000 });
    await isReady;

    const both = Promise.allSettled([
      w.orders.receive(receiver, order.id, w.body(itemId, "6")),
      w.orders.receive(receiver, order.id, w.body(itemId, "6")),
    ]);

    const deadline = Date.now() + 4_000;
    let waiting = 0;
    while (Date.now() < deadline) {
      const rows = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'`,
        role!.roleName,
      );
      waiting = rows[0]!.n;
      if (waiting >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    release();
    await holder;

    assert.equal(waiting, 2, "os dois recebimentos esperaram a trava FOR UPDATE do pedido");
    const outcomes = await both;
    const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
    const rejected = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
    assert.equal(fulfilled.length, 1, JSON.stringify(outcomes.map((outcome) => outcome.status)));
    assert.equal(rejected.length, 1, "a soma 6+6>10 derruba exatamente o segundo");
    assert.equal((rejected[0]!.reason as { statusCode?: number }).statusCode, 422);
    assert.equal((rejected[0]!.reason as { code?: string; reason?: string }).reason, "receipt_quantity_exceeded");
    assert.equal((rejected[0]!.reason as { code?: string }).code, "PURCHASE_ORDER_INVALID");

    // Σ recebido = 6 ≤ 10 e UM recebimento/entrada/título apenas (o excesso nunca gravou).
    const [{ sum }] = await admin.$queryRawUnsafe<Array<{ sum: string }>>(
      `SELECT coalesce(sum(quantity), 0)::text AS sum FROM purchase_order_receipt_items WHERE tenant_id = $1::uuid`,
      w.tenantId,
    );
    assert.equal(sum, "6.000");
    assert.deepEqual(await receiptCounts(w.tenantId), { receipts: 1, receiptItems: 1, movements: 1, titles: 1 });
  });

  test("[CA-09] rotas de cotação e pedido isolam organização e pátio com 404", async () => {
    const [a, b, c] = [await quoteWorld(), await quoteWorld(), await quoteWorld()];
    const y1 = await a.yard("1");
    const y2 = await a.yard("2");
    const requester = await a.quoteActor([{ type: "ORGANIZATION", resourceId: null }]);
    const inYard = await a.quoteActor([{ type: "YARD", resourceId: y1 }], "tenant_admin");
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

  test("T-SHARE-DB RLS, FK tenant-first, hash, validade, revogação e concorrência", async () => {
    const [a, b] = [await quoteWorld(), await quoteWorld()];
    const y1 = await a.yard("permitido"), y2 = await a.yard("negado");
    const inYard = await a.quoteActor([{ type: "YARD", resourceId: y1 }]);
    const outYard = await a.quoteActor([{ type: "YARD", resourceId: y2 }]);
    const otherTenant = await b.quoteActor([{ type: "ORGANIZATION", resourceId: null }]);
    const owner = await a.quoteActor([{ type: "ORGANIZATION", resourceId: null }]);
    const quote = await a.quotes.create(owner, { supplier_id: a.supplier.id, yard_id: y1, title: "Peça", items: [{ description: "Filtro", quantity: "2", unit_value: "10.00" }] });
    for (const actor of [outYard, otherTenant]) {
      await assert.rejects(() => a.quotes.share(actor, quote.id), isQuoteErr(404, "not_found"));
      await assert.rejects(() => a.quotes.revokeShare(actor, quote.id), isQuoteErr(404, "not_found"));
    }
    const [policy] = await admin.$queryRaw<Array<{ enabled: boolean; forced: boolean }>>`
      SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced FROM pg_class WHERE oid = 'purchase_quote_share_access'::regclass`;
    assert.deepEqual(policy, { enabled: true, forced: true });
    const [fk] = await admin.$queryRaw<Array<{ def: string }>>`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'purchase_quote_share_access_tenant_quote_fkey'`;
    assert.equal(fk?.def, "FOREIGN KEY (tenant_id, purchase_quote_id) REFERENCES purchase_quotes(tenant_id, id) ON UPDATE CASCADE ON DELETE CASCADE");
    const [idx] = await admin.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'purchase_quotes_share_token_hash_key'`;
    assert.equal(idx?.indexdef.replace(/\s+/g, " ").trim(), "CREATE UNIQUE INDEX purchase_quotes_share_token_hash_key ON public.purchase_quotes USING btree (share_token_hash)");
    const beforeRefusal = await a.snapshot();
    await assert.rejects(() => a.quotes.share(inYard, quote.id), isQuoteErr(403, "costs_hidden"));
    assert.equal(await a.snapshot(), beforeRefusal);
    const issued = await a.quotes.share(owner, quote.id);
    const [row] = await admin.$queryRaw<Array<{ share_token_hash: string; share_snapshot: unknown }>>`
      SELECT share_token_hash, share_snapshot FROM purchase_quotes WHERE id = ${quote.id}::uuid`;
    assert.equal(row?.share_token_hash, createHash("sha256").update(issued.token).digest("hex"));
    assert.equal(JSON.stringify(row).includes(issued.token), false);
    await a.quotes.update(owner, quote.id, { title: "Editada" });
    const outcomes = await Promise.all(Array.from({ length: 8 }, () => a.quotes.consumeShare(issued.token, "remote")));
    assert.equal(outcomes.filter(Boolean).length, 1);
    assert.equal(outcomes.find(Boolean)?.title, "Peça");
    const audit = await admin.$queryRaw<Array<{ consumed: boolean; remote_hash: string | null }>>`
      SELECT consumed, remote_hash FROM purchase_quote_share_access WHERE purchase_quote_id = ${quote.id}::uuid`;
    assert.equal(audit.filter((event) => event.consumed).length, 1);
    assert.equal(audit.length, 8);
    assert.equal(JSON.stringify(audit).includes(issued.token), false);
    const second = await a.quotes.share(owner, quote.id);
    await a.quotes.revokeShare(owner, quote.id);
    assert.equal(await a.quotes.consumeShare(second.token, null), undefined);
    const third = await a.quotes.share(owner, quote.id);
    await admin.$executeRaw`UPDATE purchase_quotes SET share_token_expires_at = now() - interval '1 second' WHERE id = ${quote.id}::uuid`;
    assert.equal(await a.quotes.consumeShare(third.token, null), undefined);
    assert.equal(await a.quotes.consumeShare(randomUUID(), null), undefined);
    const isolated = await role!.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${b.tenantId}, true)`;
      return tx.purchaseQuoteShareAccess.findMany({ where: { purchase_quote_id: quote.id } });
    });
    assert.deepEqual(isolated, []);
  });

  test("T-SHARE-VOID-DB cotacao anulada ou excluida responde 404 sem consumir o link", async () => {
    const w = await quoteWorld();
    const owner = await w.quoteActor([{ type: "ORGANIZATION", resourceId: null }]);
    const yard = await w.yard("Cotacao");
    const createQuote = () => w.quotes.create(owner, {
      supplier_id: w.supplier.id,
      yard_id: yard,
      title: "Cotacao encerrada",
      items: [{ description: "Filtro", quantity: "1", unit_value: "10.00" }],
    });
    const annulled = await createQuote();
    const deleted = await createQuote();
    const annulledLink = await w.quotes.share(owner, annulled.id);
    const deletedLink = await w.quotes.share(owner, deleted.id);
    await w.quotes.update(owner, annulled.id, { status: "void" });
    await admin.purchaseQuote.delete({ where: { id: deleted.id } });

    const [{ default: express }, { createPublicPurchaseQuoteShareRouter }] = await Promise.all([
      import("express"), import("../src/modules/purchase-quotes/purchase-quote.routes.js"),
    ]);
    const app = express();
    app.use("/shared", createPublicPurchaseQuoteShareRouter(async () => w.quotes));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/shared`;
      const missing = await fetch(`${base}/${randomUUID()}`);
      assert.equal(missing.status, 404);
      const missingBody = await missing.json();
      for (const { token } of [annulledLink, deletedLink]) {
        const response = await fetch(`${base}/${token}`);
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), missingBody);
      }
      const row = await admin.purchaseQuote.findUniqueOrThrow({
        where: { id: annulled.id },
        select: { share_token_used_at: true },
      });
      assert.equal(row.share_token_used_at, null);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  test("T-SHARE-HTTP-DB JWT, isolamento de pátio e consumo simultâneo pela rota", async () => {
    const [{ default: express }, { attachAuthenticatedActor }, { signAccessToken }, { createPurchaseQuoteRouter, createPublicPurchaseQuoteShareRouter }] = await Promise.all([
      import("express"), import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/services/jwt.service.js"), import("../src/modules/purchase-quotes/purchase-quote.routes.js"),
    ]);
    const w = await quoteWorld();
    const y1 = await w.yard("acessível"), y2 = await w.yard("restrito");
    const allowed = await w.quoteActor([{ type: "ORGANIZATION", resourceId: null }]);
    const restricted = await w.quoteActor([{ type: "YARD", resourceId: y1 }]);
    const outside = await w.quoteActor([{ type: "YARD", resourceId: y2 }]);
    const noPermission = await w.quoteActor([{ type: "YARD", resourceId: y1 }]);
    const quote = await w.quotes.create(allowed, { supplier_id: w.supplier.id, yard_id: y1, title: "Rota", items: [{ description: "Filtro", quantity: "1", unit_value: "10.00" }] });
    const jwt = async (actor: PurchaseQuoteActorContext) => signAccessToken({ user_id: actor.userId, tenant_id: actor.tenantId, email: "sintetico@example.invalid", roles: ["manager"] });
    const app = express();
    app.use("/api/v1/purchase-quotes/shared", createPublicPurchaseQuoteShareRouter(async () => w.quotes));
    app.use(attachAuthenticatedActor());
    app.use("/api/v1", createPurchaseQuoteRouter({
      resolveService: async () => w.quotes,
      resolveAuthorization: async ({ userId }) => ({ source: "persistent_rbac", roles: ["manager"], permissions: userId === noPermission.userId ? [] : ["purchase_quotes:share", "screen:fleet.purchase-quotes"] }),
    }));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/purchase-quotes`;
    const post = async (actor: PurchaseQuoteActorContext, suffix: string) => fetch(`${base}/${suffix}`, { method: "POST", headers: { authorization: `Bearer ${await jwt(actor)}` } });
    try {
      assert.equal((await post(noPermission, `${quote.id}/share`)).status, 403);
      const inaccessible = await post(outside, `${quote.id}/share`);
      const missing = await post(allowed, `${randomUUID()}/share`);
      assert.equal(inaccessible.status, 404); assert.equal(missing.status, 404);
      assert.deepEqual(await inaccessible.json(), await missing.json());
      const beforeRefusal = await w.snapshot();
      const refused = await post(restricted, `${quote.id}/share`);
      assert.equal(refused.status, 403);
      assert.equal(JSON.stringify(await refused.json()).includes("token"), false);
      assert.equal(await w.snapshot(), beforeRefusal);
      const issue = await post(allowed, `${quote.id}/share`);
      assert.equal(issue.status, 201);
      const { data } = await issue.json() as { data: { token: string } };
      const responses = await Promise.all(Array.from({ length: 6 }, () => fetch(`${base}/shared/${data.token}`)));
      assert.equal(responses.filter((response) => response.status === 200).length, 1);
      assert.equal(responses.filter((response) => response.status === 404).length, 5);
      const success = await responses.find((response) => response.status === 200)!.json();
      assert.equal(JSON.stringify(success).includes(w.tenantId), false);
      assert.equal(JSON.stringify(success).includes(y1), false);
      const audit = await admin.purchaseQuoteShareAccess.findMany({ where: { tenant_id: w.tenantId, purchase_quote_id: quote.id } });
      assert.equal(audit.length, 6);
      assert.equal(audit.filter((event) => event.consumed).length, 1);
      assert.equal(JSON.stringify(audit).includes(data.token), false);

      const reissue = await post(allowed, `${encodeURIComponent(` ${quote.id.toUpperCase()} `)}/share`);
      assert.equal(reissue.status, 201);
      const { data: replacement } = await reissue.json() as { data: { token: string } };
      const replacementUrl = `${base}/shared/${replacement.token}`;
      const pair = await Promise.all([fetch(replacementUrl), fetch(replacementUrl)]);
      assert.deepEqual(pair.map((response) => response.status).sort(), [200, 404]);
      assert.equal((await post(allowed, `${quote.id}/share/revoke`)).status, 200);
      const shareEvents = await admin.auditLog.findMany({
        where: { tenant_id: w.tenantId, entity: "purchase_quote", entity_id: quote.id },
      });
      assert.deepEqual(shareEvents.map((event) => event.action).sort(), [
        "purchase_quote.share_issued", "purchase_quote.share_issued", "purchase_quote.share_revoked",
      ]);
      for (const event of shareEvents) {
        assert.equal(event.actor_user_id, allowed.userId);
        for (const token of [data.token, replacement.token]) {
          assert.equal(JSON.stringify(event).includes(token), false);
          assert.equal(JSON.stringify(event).includes(createHash("sha256").update(token).digest("hex")), false);
        }
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });


  test("[CA-06] T-06-db agendamento para o veículo e restaura ao concluir", async () => {
    const w = await world();
    const shop = await w.suppliers.create(w.org, completeSupplier(w.branch, { name: "Oficina", isWorkshop: true }));
    const reviewer = await w.user([{ type: "ORGANIZATION", resourceId: null }]);
    const actor = { ...reviewer, permissions: [...reviewer.permissions, "maintenance_orders:workshop"] } as MaintenanceOrderActorContext;
    const service = new MaintenanceOrderService(w.repository, {
      resolveVehicle: async (a, id) => a.tenantId === w.tenantId && id === w.vehicleId,
      resolveSupplier: createSupplierReferenceResolver(async () => w.suppliers),
      resolveWorkshopVehicle: async (a, id) => a.tenantId === w.tenantId && id === w.vehicleId,
      resolveWorkshopSupplier: async (a, id) => (await w.suppliers.get(a, id)).isWorkshop,
    });
    const body = { vehicle_id: w.vehicleId, budget_due_date: "2027-02-20", supplier_id: shop.id, scheduled_for: "2027-01-10T10:00:00Z", type: "corretiva", description: "Reparo" };
    const one = await service.create(w.org, body);
    const two = await service.create(w.org, body);
    const index = await admin.$queryRaw<Array<{ indexdef: string }>>`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'maintenance_orders_active_workshop_vehicle_key'`;
    assert.equal(index.length, 1);
    assert.equal(index[0].indexdef.replace(/\s+/g, " ").trim(), "CREATE UNIQUE INDEX maintenance_orders_active_workshop_vehicle_key ON public.maintenance_orders USING btree (tenant_id, vehicle_id) WHERE (is_active AND (workshop_status = ANY (ARRAY['confirmed'::text, 'in_service'::text])))");
    const confirmed = await service.workshop(actor, one.id, { status: "confirmed" });
    assert.equal(confirmed.workshopStatus, "confirmed");
    assert.ok(confirmed.vehicleStoppedAt);
    assert.equal(await service.hasActiveMaintenance(actor, w.vehicleId), true);
    const before = await w.orderRow(two.id);
    await assert.rejects(() => service.workshop(actor, two.id, { status: "confirmed" }), isMaintErr(409, "workshop_vehicle_conflict"));
    assert.equal(await w.orderRow(two.id), before);
    await assert.rejects(() => admin.$executeRaw`UPDATE maintenance_orders SET is_active = false WHERE id = ${one.id}::uuid`);
    await service.workshop(actor, one.id, { status: "in_service" });
    const done = await service.workshop(actor, one.id, { status: "done" });
    assert.ok(done.vehicleRestoredAt);
    assert.equal(await service.hasActiveMaintenance(actor, w.vehicleId), false);
    await service.workshop(actor, two.id, { status: "confirmed" });
    await service.workshop(actor, two.id, { status: "canceled" });
    assert.equal(await service.hasActiveMaintenance(actor, w.vehicleId), false);
  });

  test("[CA-08/09] POST oficina usa concessão individual e o pátio da sessão", async () => {
    const w = await world();
    const other = await world();
    assert.ok(role);
    const allowedYard = await w.yard("permitido");
    const outsideYard = await w.yard("fora do alcance");
    const reviewer = await w.user([{ type: "YARD", resourceId: allowedYard }]);
    await admin.vehicle.update({ where: { id: w.vehicleId }, data: { base_yard_id: allowedYard } });
    const outsideVehicle = await admin.vehicle.create({ data: {
      tenant_id: w.tenantId, plate: "CSX1A23", model: "Viatura", base_yard_id: outsideYard,
    } });
    const shop = await w.suppliers.create(w.org, completeSupplier(w.branch, {
      name: "Oficina do pátio", isWorkshop: true, accessScopes: [{ type: "YARD", resourceId: allowedYard }],
    }));
    const outsideShop = await w.suppliers.create(w.org, completeSupplier(w.branch, {
      name: "Oficina fora do alcance", isWorkshop: true, accessScopes: [{ type: "YARD", resourceId: outsideYard }],
    }));
    const body = { vehicle_id: w.vehicleId, budget_due_date: "2027-02-20", supplier_id: shop.id, scheduled_for: "2027-01-10T10:00:00Z", type: "corretiva", description: "Agendamento" };
    const own = await w.maintenance.create(w.org, body);
    const competing = await w.maintenance.create(w.org, body);
    const outside = await w.maintenance.create(w.org, { ...body, vehicle_id: outsideVehicle.id });
    const supplierOutside = await w.maintenance.create(w.org, { ...body, supplier_id: outsideShop.id });
    const foreignShop = await other.suppliers.create(other.org, completeSupplier(other.branch, {
      name: "Oficina da outra organização", isWorkshop: true,
    }));
    const foreign = await other.maintenance.create(other.org, { ...body, vehicle_id: other.vehicleId, supplier_id: foreignShop.id });

    const workshopPermission = await admin.permission.findUniqueOrThrow({ where: { key: "maintenance_orders:workshop" } });
    // D-DONO-0101-FROTA-TABELA-APROVADA: os quatro perfis que operam Manutenção recebem Oficina.
    const holders = await admin.rolePermission.findMany({ where: {
      permission_id: workshopPermission.id, role: { tenant_id: null },
    }, select: { role: { select: { key: true } } } });
    assert.deepEqual(holders.map(({ role }) => role.key).sort(), Object.entries(ROLE_PERMISSIONS)
      .filter(([, keys]) => (keys as readonly string[]).includes("maintenance_orders:workshop")).map(([key]) => key).sort());
    assert.equal(await admin.rolePermission.count({ where: {
      permission_id: workshopPermission.id, role: { tenant_id: w.tenantId },
    } }), 0);
    const rolePermissions = await Promise.all(["maintenance_orders:update", "screen:fleet.maintenance"].map((key) =>
      admin.permission.upsert({ where: { key }, update: {}, create: { key, description: key } }),
    ));
    const manager = await admin.role.create({ data: {
      tenant_id: w.tenantId, key: "manager", name: "Gestor da oficina", scope: "tenant",
      role_permissions: { create: rolePermissions.map(({ id }) => ({ permission_id: id })) },
    } });
    await admin.userRoleAssignment.createMany({ data: [reviewer, w.org].map((actor) => ({
      tenant_id: actor.tenantId, user_id: actor.userId, role_id: manager.id,
    })) });
    // O perfil Gestor agora opera Oficina; a recusa inicial vem da negativa individual vigente.
    const denial = await admin.userPermissionGrant.create({ data: {
      tenant_id: w.tenantId, user_id: reviewer.userId, permission_id: workshopPermission.id,
      effect: "deny", reason: "Fechamento individual sintético", created_by: w.org.userId, updated_by: w.org.userId,
    } });
    const grant = (actor: MaintenanceOrderActorContext) => admin.userPermissionGrant.create({ data: {
      tenant_id: w.tenantId, user_id: actor.userId, permission_id: workshopPermission.id,
      effect: "allow", reason: "Concessão sintética do teste", created_by: w.org.userId, updated_by: w.org.userId,
    } });
    const token = (actor: MaintenanceOrderActorContext) => signAccessToken({
      tenant_id: actor.tenantId, user_id: actor.userId, email: "oficina@example.test", roles: ["manager"],
    });

    const vehicles = new RlsPrismaVehicleRepository(role.client);
    const service = new MaintenanceOrderService(w.repository, {
      resolveSupplier: createSupplierReferenceResolver(async () => w.suppliers),
      resolveWorkshopVehicle: async (actor, id) => Boolean(await vehicles.findVisibleById(actor, id)),
      resolveWorkshopSupplier: async (actor, id) => {
        try {
          return (await w.suppliers.get(actor, id)).isWorkshop;
        } catch (error) {
          if (error instanceof SupplierError && error.statusCode === 404) return false;
          throw error;
        }
      },
    });
    const app = express();
    app.use(express.json());
    app.use("/api/v1", attachAuthenticatedActor(), createYardAreaGate(), createMaintenanceOrderRouter(
      async () => service, createPersistentAuthorizationResolver(role.client),
    ));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const call = async (bearer: string, id: string, status = "confirmed") => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/maintenance-orders/${id}/workshop`, {
        method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({ status }),
      });
      return { status: response.status, body: await response.json() };
    };

    try {
      const reviewerToken = await token(reviewer);
      const readRows = async () => [
        await w.orderRow(own.id), await w.orderRow(outside.id),
        await w.orderRow(supplierOutside.id), await other.orderRow(foreign.id),
      ];
      const before = await readRows();
      const denied = await call(reviewerToken, own.id);
      assert.equal(denied.status, 403, JSON.stringify(denied.body));
      assert.equal(denied.body.error.reason, "permission_required");
      await admin.userPermissionGrant.update({ where: { id: denial.id }, data: { revoked_at: new Date() } });
      await grant(reviewer);
      await grant(w.org);
      const self = await call(await token(w.org), own.id);
      assert.equal(self.status, 403, JSON.stringify(self.body));
      assert.equal(self.body.error.reason, "self_workshop_confirmation");
      const absent = await call(reviewerToken, randomUUID());
      assert.equal(absent.status, 404, JSON.stringify(absent.body));
      for (const id of [outside.id, supplierOutside.id, foreign.id]) {
        assert.deepEqual(await call(reviewerToken, id), absent);
      }
      assert.deepEqual(await call(reviewerToken, supplierOutside.id, "canceled"), absent);
      assert.deepEqual(await readRows(), before);
      const confirmed = await call(reviewerToken, own.id);
      assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
      assert.equal(confirmed.body.data.workshopStatus, "confirmed");
      assert.ok(confirmed.body.data.vehicleStoppedAt);
      const competingBefore = await w.orderRow(competing.id);
      const conflict = await call(reviewerToken, competing.id);
      assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
      assert.equal(conflict.body.error.reason, "workshop_vehicle_conflict");
      assert.equal(await w.orderRow(competing.id), competingBefore);
      const canceled = await call(reviewerToken, own.id, "canceled");
      assert.equal(canceled.status, 200, JSON.stringify(canceled.body));
      assert.ok(canceled.body.data.vehicleRestoredAt);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

}

async function cleanup(admin: PrismaClient, tenantIds: readonly string[]): Promise<void> {
  const scope = { tenant_id: { in: [...tenantIds] } };
  await admin.userPermissionGrant.deleteMany({ where: scope });
  await admin.userRoleAssignment.deleteMany({ where: scope });
  await admin.role.deleteMany({ where: { tenant_id: { in: [...tenantIds] } } });
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
    for (const table of [
      "audit_logs", "purchase_quote_share_access", "purchase_quote_items", "purchase_quotes",
      "purchase_order_receipt_items", "purchase_order_receipts", "purchase_order_items", "purchase_orders",
      "stock_movements", "financial_titles", "operational_approvals", "inventory_items",
      "maintenance_orders", "vehicles", "supplier_access_scopes", "suppliers",
      "user_access_scopes", "yards", "branches", "users",
    ]) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
    }
    await tx.$executeRawUnsafe(`DELETE FROM "tenants" WHERE id = ANY($1::uuid[])`, tenantIds);
  });
}
