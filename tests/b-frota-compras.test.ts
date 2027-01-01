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
  createSupplierReferenceResolver,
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
import {
  ApprovalService,
  createMemoryApprovalService,
  getApprovalAuditEventsForTests,
  resetApprovalRuntimeForTests,
} from "../src/modules/work-orders/approval.service.js";
import { getMemoryApprovalRepository } from "../src/modules/work-orders/approval.repository.js";
import { ApprovalError, type ApprovalActorContext } from "../src/modules/work-orders/approval.types.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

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

// CA-F12-4 (cadastros 2412): a ROTA de criação de prestador exige documento + contato + ≥1 vínculo para
// QUALQUER autor. Estes testes de oficina não testam essa regra, então semeiam um corpo completo.
function completeSupplier(actor: { readonly tenantId: string }, extra: Record<string, unknown>): Record<string, unknown> {
  const branch = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.registerTarget(actor.tenantId, "BRANCH", branch);
  return { document: "123", phone: "11", accessScopes: [{ type: "BRANCH", resourceId: branch }], ...extra };
}

test("[CA-01] T-01 fornecedor expõe oficina (padrão falso), especialidades e categoria livre compatível", async () => {
  const svc = supplierService();
  const tenantId = randomUUID();
  const plain = supplierActor(tenantId);
  const manager = supplierActor(tenantId, true);

  // Padrão: não é oficina, sem especialidades; a categoria livre continua aceita (E-CRIT-01, sem enum/CHECK).
  const common = await svc.create(plain, completeSupplier(plain, { name: "Auto Peças Silva", category: "qualquer texto livre" }));
  assert.equal(common.isWorkshop, false);
  assert.deepEqual(common.workshopSpecialties, []);
  assert.equal(common.category, "qualquer texto livre");
  const dto = toSupplierDto(common);
  assert.equal(dto.isWorkshop, false);
  assert.deepEqual(dto.workshopSpecialties, []);

  // Oficina com especialidades: aparadas e sem duplicata (comparação sem diferença de caixa).
  const workshop = await svc.create(manager, completeSupplier(manager, {
    name: "Oficina Central",
    isWorkshop: true,
    workshopSpecialties: ["Mecânica", " Elétrica ", "mecânica"],
  }));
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

test("[CA-08] T-08a suppliers:workshop segue o administrador da Frota; 403 sem a chave", async () => {
  assert.ok((PERMISSION_CATALOG as readonly string[]).includes(WORKSHOP_KEY), "chave no catálogo");
  assert.equal((DEFAULT_ADMIN_PERMISSIONS as readonly string[]).includes(WORKSHOP_KEY), false);
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    // D-DONO-0101-FROTA-TABELA-APROVADA: administrador opera toda a Frota.
    assert.equal((permissions as readonly string[]).includes(WORKSHOP_KEY), role === "tenant_admin", `oficina no papel ${role}`);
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

  const target = await svc.create(manager, completeSupplier(manager, { name: "Oficina X", isWorkshop: true, workshopSpecialties: ["Freios"] }));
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
  const own = await svc.create(actorA, completeSupplier(actorA, { name: "Oficina A", isWorkshop: true }));
  const foreign = await svc.create(actorB, completeSupplier(actorB, { name: "Oficina B", isWorkshop: true }));

  // O MESMO resolvedor de produção, sobre o serviço de fornecedores em memória.
  const { repository, service } = maintenanceService(createSupplierReferenceResolver(async () => svc));
  const maintA = maintenanceActor(tenantA, actorA.userId);
  const vehicleId = randomUUID();

  const linked = await service.create(maintA, { vehicle_id: vehicleId, type: "corretiva", budget_due_date: "2027-02-20", description: "Freio", supplierId: own.id });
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

// ══ Fatia (b) — cotação + quadro comparativo + aprovação por alçada (EMENDA 18/12, erratas E-CX-1105-01..08) ══

const QUOTE_KEYS = ["purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:approve"] as const;

type QuoteModule = typeof import("../src/modules/purchase-quotes/purchase-quote.service.js");
type QuoteDtoModule = typeof import("../src/modules/purchase-quotes/purchase-quote.dto.js");
type QuoteTypesModule = typeof import("../src/modules/purchase-quotes/purchase-quote.types.js");

async function quoteModules(): Promise<{ service: QuoteModule; dto: QuoteDtoModule; types: QuoteTypesModule }> {
  return {
    service: await import("../src/modules/purchase-quotes/purchase-quote.service.js"),
    dto: await import("../src/modules/purchase-quotes/purchase-quote.dto.js"),
    types: await import("../src/modules/purchase-quotes/purchase-quote.types.js"),
  };
}

type QuoteActor = { tenantId: string; userId: string; roles: string[]; permissions: string[] };

async function quoteWorld() {
  resetSupplierRuntimeForTests();
  resetApprovalRuntimeForTests();
  getMemoryUserAccessScopeStoreForTests().reset();
  const mods = await quoteModules();
  mods.service.resetPurchaseQuoteRuntimeForTests();
  const tenantId = randomUUID();
  const actor = async (roles: string[], permissions: string[], scope: "ORGANIZATION" | { yardId: string } = "ORGANIZATION"): Promise<QuoteActor> => {
    const ctx: QuoteActor = { tenantId, userId: randomUUID(), roles, permissions };
    await getMemoryUserAccessScopeStoreForTests().replace({
      tenantId, userId: ctx.userId, actorUserId: ctx.userId,
      scopes: [scope === "ORGANIZATION" ? { scopeType: "ORGANIZATION", resourceId: null } : { scopeType: "YARD", resourceId: scope.yardId }],
    } as never);
    getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, ctx.userId, { type: "ORGANIZATION", resourceId: null });
    return ctx;
  };
  const suppliers = createMemorySupplierService();
  const supplierAdmin = await actor(["manager"], [...BASE_SUPPLIER_PERMISSIONS]);
  const supplierA = await suppliers.create(supplierAdmin as unknown as SupplierActorContext, completeSupplier(supplierAdmin as unknown as { readonly tenantId: string }, { name: "Distribuidora Alfa" }));
  const supplierB = await suppliers.create(supplierAdmin as unknown as SupplierActorContext, completeSupplier(supplierAdmin as unknown as { readonly tenantId: string }, { name: "Distribuidora Beta" }));
  const quotes = mods.service.createMemoryPurchaseQuoteService();
  return { ...mods, tenantId, actor, quotes, supplierA, supplierB };
}

const isQuoteErr = (status: number, reason?: string) => (error: unknown) =>
  (error as { statusCode?: number }).statusCode === status && (reason === undefined || (error as { reason?: string }).reason === reason);

test("[CA-03] cotação e pedido recusam dinheiro em number e congelam Decimal(12,2) em string", async () => {
  const w = await quoteWorld();
  const buyer = await w.actor(["manager"], [...QUOTE_KEYS]);
  const approver = await w.actor(["tenant_admin"], [...QUOTE_KEYS]);

  // number → 422 money_must_be_string, nada gravado (a borda só aceita string).
  await assert.rejects(
    () => w.quotes.create(buyer as never, { supplier_id: w.supplierA.id, title: "Pastilha", items: [{ description: "Pastilha", quantity: "2", unit_value: 10.1 }] }),
    isQuoteErr(422, "money_must_be_string"),
  );
  for (const bad of ["10.123", "-1.00", "1e3", "", "12345678901.00", " 1.00"]) {
    await assert.rejects(
      () => w.quotes.create(buyer as never, { supplier_id: w.supplierA.id, title: "Pastilha", items: [{ description: "Pastilha", quantity: "2", unit_value: bad }] }),
      isQuoteErr(422, "money_invalid_format"),
      `valor ${JSON.stringify(bad)} recusado`,
    );
  }
  assert.equal((await w.quotes.list(buyer as never, {})).total, 0, "nenhuma cotação gravada nas recusas");

  const created = await w.quotes.create(buyer as never, {
    supplier_id: w.supplierA.id,
    title: "Freio dianteiro",
    items: [
      { description: "Pastilha", part_number: "PST-1", quantity: "3", unit_value: "10.10" },
      { description: "Disco", quantity: "0.5", unit_value: "199.99" },
    ],
  });
  const draftDto = w.dto.toPurchaseQuoteDto(created, true);
  assert.equal(draftDto.status, "draft");
  assert.equal(draftDto.items[0]?.unitValue, "10.10");
  assert.equal(typeof draftDto.items[0]?.unitValue, "string");
  assert.equal(draftDto.items[1]?.quantity, "0.500");
  assert.equal(draftDto.total, "130.30", "3 × 10,10 + 0,5 × 199,99 = 30,30 + 100,00 (meio centavo arredonda para cima)");
  assert.equal(draftDto.frozenTotal, null, "rascunho não congela");

  await w.quotes.update(buyer as never, created.id, { status: "submitted" });
  const approved = await w.quotes.approve(approver as never, created.id, { note: "Melhor preço" });
  const dto = w.dto.toPurchaseQuoteDto(approved, true);
  assert.equal(dto.status, "approved");
  assert.equal(dto.frozenTotal, "130.30");
  assert.equal(typeof dto.frozenTotal, "string");
  assert.deepEqual(dto.items.map((item) => item.frozenUnitPrice), ["10.10", "199.99"]);
  // Depois de aprovada, nada se edita (valor congelado).
  await assert.rejects(() => w.quotes.update(buyer as never, created.id, { title: "Outro" }), isQuoteErr(409, "purchase_quote_not_draft"));
  const json = JSON.stringify(dto);
  assert.equal(/"(unitValue|frozenTotal|total|frozenUnitPrice)":\d/.test(json), false, "nenhum dinheiro sai como number");
});

test("[CA-04a] cotação: quem pediu não decide; outro administrador aprova", async () => {
  const w = await quoteWorld();
  const requester = await w.actor(["manager"], [...QUOTE_KEYS]);
  const other = await w.actor(["tenant_admin"], [...QUOTE_KEYS]);
  const quote = await w.quotes.create(requester as never, { supplier_id: w.supplierA.id, title: "Óleo", items: [{ description: "Óleo 15W40", quantity: "4", unit_value: "42.00" }] });
  const submitted = await w.quotes.update(requester as never, quote.id, { status: "submitted" });
  assert.equal(submitted.status, "submitted");
  assert.ok(submitted.approval_id, "a pendência durável nasce no envio");

  const before = getApprovalAuditEventsForTests().filter((event) => event.action === "approval.self_decision_denied").length;
  await assert.rejects(() => w.quotes.approve(requester as never, quote.id, {}), isQuoteErr(403, "self_decision"));
  await assert.rejects(() => w.quotes.reject(requester as never, quote.id, { reason: "Eu mesmo" }), isQuoteErr(403, "self_decision"));
  const denied = getApprovalAuditEventsForTests().filter((event) => event.action === "approval.self_decision_denied");
  assert.equal(denied.length - before, 2, "cada recusa grava approval.self_decision_denied antes do 403");
  assert.equal(denied.at(-1)?.entityType, "purchase_quote");
  assert.equal((await w.quotes.get(other as never, quote.id)).status, "submitted", "a recusa não deixou efeito");

  // D-DONO-0101: outro administrador decide; Financeiro aguarda o limite de gasto.
  const approved = await w.quotes.approve(other as never, quote.id, { note: "ok" });
  assert.equal(approved.status, "approved");
  assert.equal(w.dto.toPurchaseQuoteDto(approved, true).frozenTotal, "168.00");

  // Sem purchase_quotes:approve, mesmo a porta genérica de aprovações recusa decidir a cotação.
  const q2 = await w.quotes.create(requester as never, { supplier_id: w.supplierB.id, title: "Filtro", items: [{ description: "Filtro", quantity: "1", unit_value: "30.00" }] });
  const sender = await w.actor(["manager"], [...QUOTE_KEYS]);
  const s2 = await w.quotes.update(sender as never, q2.id, { status: "submitted" });
  const readOnly = await w.actor(["manager"], ["purchase_quotes:read", "work_orders:approve"]);
  assert.equal(await w.quotes.mayDecide(requester as never, s2), false, "oculta decisão de quem criou");
  assert.equal(await w.quotes.mayDecide(sender as never, s2), false, "oculta decisão de quem enviou");
  assert.equal(await w.quotes.mayDecide(other as never, s2), true, "oferece decisão a outro aprovador");
  assert.equal(await w.quotes.mayDecide(readOnly as never, s2), undefined, "omite o campo sem a chave nominal");
  await assert.rejects(
    () => createMemoryApprovalService().approve(readOnly as unknown as ApprovalActorContext, s2.approval_id!, {}),
    (error: unknown) => error instanceof ApprovalError && error.statusCode === 403 && error.reason === "purchase_quote_approve_required",
  );
  // Rejeitar exige motivo; com motivo, outro aprovador rejeita.
  await assert.rejects(() => w.quotes.reject(other as never, q2.id, {}), isQuoteErr(400));
  const rejected = await w.quotes.reject(other as never, q2.id, { reason: "Preço acima do mercado" });
  assert.equal(rejected.status, "rejected");
  assert.equal(w.dto.toPurchaseQuoteDto(rejected, true).frozenTotal, null, "rejeitada não congela");
});

test("[CA-04b] pedido que gera contas a pagar só se decide por finance ou tenant_admin; autoaprovação recusada (serviço de aprovações, as 2 portas)", async (t) => {
  resetApprovalRuntimeForTests();
  const approvals = new ApprovalService(getMemoryApprovalRepository(), undefined, undefined, undefined, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  const { InMemoryPurchaseOrderRepository } = await import("../src/modules/purchase-orders/purchase-order.repository.js");
  const orders = new InMemoryPurchaseOrderRepository();
  t.after(() => orders.reset());
  const tenantId = randomUUID();
  const who = (roles: string[], extra: string[] = []): ApprovalActorContext =>
    ({ tenantId, userId: randomUUID(), roles, permissions: ["purchase_orders:read", "purchase_orders:approve", "work_orders:approve", ...extra] }) as unknown as ApprovalActorContext;
  const requester = who(["manager"]);
  const pending = async (by: ApprovalActorContext) => {
    const order = await orders.create({
      tenantId, supplierId: randomUUID(), supplierName: "Fornecedor sintético", vehicleId: null, yardId: null,
      title: "Pedido sintético", notes: null, requestedBy: by.userId, items: [],
    });
    return approvals.request({
      tenantId, entityType: "purchase_order", entityId: order.id,
      requestedByUserId: by.userId, pendingReason: "Pedido de compra enviado.",
    });
  };
  const isFinanceDenied = (error: unknown) => error instanceof ApprovalError && error.statusCode === 403 && error.reason === "finance_approval_required";

  const p1 = await pending(requester);
  assert.equal(p1.status, "pending_approval");
  // 2/3. manager ≠ requester, sem finance e sem tenant_admin → 403 (a pendência segue aberta).
  await assert.rejects(() => approvals.approve(who(["manager"]), p1.id, {}), isFinanceDenied);
  assert.equal((await approvals.get(who(["manager"]), p1.id)).status, "pending_approval");
  // 4. super_admin e platform_admin sem finance → 403.
  await assert.rejects(() => approvals.approve(who(["super_admin"]), p1.id, {}), isFinanceDenied);
  await assert.rejects(() => approvals.approve(who(["platform_admin"]), p1.id, {}), isFinanceDenied);
  // 5. tenant_admin sem finance, ≠ requester → 200 approved.
  const admin = who(["tenant_admin"]);
  const decidedByAdmin = await approvals.approve(admin, p1.id, {});
  assert.equal(decidedByAdmin.status, "approved");
  assert.equal(decidedByAdmin.decidedByUserId, admin.userId);

  // 6. tenant_admin solicitante → 403 self_decision, com 1 evento de recusa.
  const countDenied = () => getApprovalAuditEventsForTests().filter((event) => event.action === "approval.self_decision_denied").length;
  const adminRequester = who(["tenant_admin"]);
  const p2 = await pending(adminRequester);
  let before = countDenied();
  await assert.rejects(() => approvals.approve(adminRequester, p2.id, {}), (e: unknown) => e instanceof ApprovalError && e.reason === "self_decision");
  assert.equal(countDenied() - before, 1);
  // 7. [manager, finance] solicitante → 403 self_decision.
  const financeRequester = who(["manager", "finance"]);
  const p3 = await pending(financeRequester);
  before = countDenied();
  await assert.rejects(() => approvals.approve(financeRequester, p3.id, {}), (e: unknown) => e instanceof ApprovalError && e.reason === "self_decision");
  assert.equal(countDenied() - before, 1);

  // 8. finance ≠ requester rejeita sem reason → 400; com reason → rejected.
  const finance = who(["finance"]);
  const p4 = await pending(requester);
  await assert.rejects(async () => approvals.reject(finance, p4.id, {}), (e: unknown) => e instanceof ApprovalError && e.statusCode === 400);
  assert.equal((await approvals.reject(finance, p4.id, { reason: "Sem verba" })).status, "rejected");
  // 9. finance ≠ requester aprova → approved.
  const p5 = await pending(requester);
  const byFinance = await approvals.approve(finance, p5.id, {});
  assert.equal(byFinance.status, "approved");
  assert.equal(byFinance.decidedByUserId, finance.userId);
  // 10. 2ª decisão → 409.
  await assert.rejects(() => approvals.approve(who(["finance"]), p5.id, {}), (e: unknown) => e instanceof ApprovalError && e.statusCode === 409);
  // 11. sem finance e sem tenant_admin sobre a já decidida → 403 finance_approval_required, nunca 409.
  await assert.rejects(() => approvals.approve(who(["manager"]), p5.id, {}), isFinanceDenied);
});

test("[CA-08] cotação segue a distribuição nominal de 01/01 e recusa quem não tem a ação", async (t) => {
  const holders: Record<string, readonly string[]> = {
    "purchase_quotes:read": ["tenant_admin", "manager", "inventory", "finance", "auditor"],
    "purchase_quotes:create": ["tenant_admin", "manager", "inventory"],
    "purchase_quotes:approve": ["tenant_admin"],
  };
  for (const key of QUOTE_KEYS) {
    assert.ok((PERMISSION_CATALOG as readonly string[]).includes(key), `${key} no catálogo`);
    assert.equal((DEFAULT_ADMIN_PERMISSIONS as readonly string[]).includes(key), false, `${key} fora dos administradores`);
    for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
      assert.equal((permissions as readonly string[]).includes(key), holders[key]!.includes(role), `${key} no papel ${role}`);
    }
  }

  // HTTP real (memória): os três administradores e o manager, sem a chave, recebem 403 e nada é gravado.
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const { service } = await quoteModules();
  service.resetPurchaseQuoteRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Compras bloqueadas", modules: ["work_orders", "vehicles"] });
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    for (const role of ["super_admin", "platform_admin", "tenant_admin", "manager"]) {
      // Papéis de plataforma não se atribuem por fluxo de organização: o ator vem só dos cabeçalhos legados.
      const platformRole = role === "super_admin" || role === "platform_admin";
      const userId = platformRole
        ? `usr-${role}-${randomUUID()}`
        : core.createUser({ tenantId: tenant.id, name: role, email: `compras-${randomUUID()}@example.com`, roles: [role as never] }).id;
      const headers = { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": userId, "x-role": role };
      const calls: Array<[string, string, string, number, unknown?]> = [
        ["GET", "/api/v1/purchase-quotes", "purchase_quotes:read", 200],
        ["POST", "/api/v1/purchase-quotes", "purchase_quotes:create", 400, { supplier_id: randomUUID(), title: "X", items: [] }],
        ["GET", `/api/v1/purchase-quotes/${randomUUID()}`, "purchase_quotes:read", 404],
        ["PATCH", `/api/v1/purchase-quotes/${randomUUID()}`, "purchase_quotes:create", 404, { title: "Y" }],
        ["POST", `/api/v1/purchase-quotes/${randomUUID()}/approve`, "purchase_quotes:approve", 404, {}],
        ["POST", `/api/v1/purchase-quotes/${randomUUID()}/reject`, "purchase_quotes:approve", 404, { reason: "x" }],
      ];
      for (const [method, path, key, allowedStatus, body] of calls) {
        const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        const expected = holders[key]!.includes(role) ? allowedStatus : 403;
        assert.equal(response.status, expected, `${role} ${method} ${path}`);
        const payload = (await response.json()) as { error?: { reason?: string } };
        if (expected === 403) {
          const expectedReason = platformRole ? "screen_permission_required" : "permission_required";
          assert.equal(payload.error?.reason, expectedReason, `${role} ${method} ${path}: o 403 identifica a tela ou a ação ausente`);
        }
      }
    }

    // T-08b c1: a porta do pedido usa a chave exata, antes do service/repository.
    const routeCases = [
      { role: "finance", method: "PATCH", path: `/api/v1/purchase-orders/${randomUUID()}`, body: { title: "X" }, expected: 403 },
      { role: "manager", method: "POST", path: `/api/v1/purchase-orders/${randomUUID()}/approve`, body: {}, expected: 403 },
      { role: "operator", method: "PATCH", path: `/api/v1/purchase-orders/${randomUUID()}`, body: { title: "X" }, expected: 404 },
      { role: "finance", method: "POST", path: `/api/v1/purchase-orders/${randomUUID()}/approve`, body: {}, expected: 404 },
    ] as const;
    // EM-FROTAC-R6: a porta também exige a tela, que só existe por concessão nominal. Os quatro atores a recebem
    // direto no armazenamento em memória (F2a: a organização não libera a Frota); assim o 403 continua a ser da chave de ação, e o 404 prova que a porta abriu.
    const [{ default: express }, { attachAuthenticatedActor }, { signAccessToken }, { PersistentAuthorizationService }, { createPurchaseOrderRouter }] = await Promise.all([
      import("express"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/services/jwt.service.js"),
      import("../src/modules/core-saas/services/persistent-authorization.service.js"),
      import("../src/modules/purchase-orders/purchase-order.routes.js"),
    ]);
    const authorization = new PersistentAuthorizationService(
      { listByUserForTenant: async (userId, tenantId) => core.getUserForTenant(userId, tenantId).roles.map((key) => ({ role: { id: key, key } })) },
      { listPermissionsByRoleId: async (role) => ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS].map((key) => ({ permission: { key } })) },
      { findStatusForTenant: async () => ({ status: "active" }) },
      {
        listByUserForTenant: async (userId, tenantId) =>
          core.listUserPermissionGrants(userId, tenantId).map((grant) => ({
            effect: grant.effect, starts_at: grant.startsAt, expires_at: grant.expiresAt, revoked_at: grant.revokedAt, permission: { key: grant.permission },
          })),
      },
    );
    const nominalApp = express();
    nominalApp.use(express.json(), attachAuthenticatedActor());
    nominalApp.use("/api/v1", createPurchaseOrderRouter({ resolveAuthorization: (input) => authorization.resolveForActor(input) }));
    const nominalServer = nominalApp.listen(0);
    try {
      await new Promise<void>((resolve) => nominalServer.once("listening", resolve));
      const nominalPort = (nominalServer.address() as { port: number }).port;
      for (const scenario of routeCases) {
        const email = `pedido-${randomUUID()}@example.com`;
        const userId = core.createUser({ tenantId: tenant.id, name: scenario.role, email, roles: [scenario.role as never] }).id;
        const permission = "screen:fleet.purchase-orders";
        (core as unknown as { permissionGrants: Map<string, unknown> }).permissionGrants.set(`${tenant.id}:${userId}:${permission}:allow`, {
          id: randomUUID(),
          userId,
          permission,
          effect: "allow",
          startsAt: new Date(Date.now() - 60_000),
          expiresAt: new Date(Date.now() + 86_400_000),
          revokedAt: null,
          reason: "liberação nominal da tela",
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        const token = await signAccessToken({ user_id: userId, tenant_id: tenant.id, email, roles: [scenario.role] });
        const response = await fetch(`http://127.0.0.1:${nominalPort}${scenario.path}`, {
          method: scenario.method,
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(scenario.body),
        });
        assert.equal(response.status, scenario.expected, `${scenario.role} ${scenario.method} usa a chave exata`);
      }
    } finally {
      await new Promise<void>((resolve) => nominalServer.close(() => resolve()));
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  const tenantActor = { tenantId: tenant.id, userId: randomUUID(), roles: ["manager"], permissions: [...QUOTE_KEYS] };
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: tenant.id, userId: tenantActor.userId, actorUserId: tenantActor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] } as never);
  assert.equal((await service.createMemoryPurchaseQuoteService().list(tenantActor as never, {})).total, 0, "nenhuma escrita pelas chamadas negadas");

  // A pendência de cotação/pedido não aparece na fila genérica de aprovações para quem não tem a leitura do módulo.
  resetApprovalRuntimeForTests();
  const approvals = createMemoryApprovalService();
  const tenantId = randomUUID();
  const requesterId = randomUUID();
  const { InMemoryPurchaseOrderRepository } = await import("../src/modules/purchase-orders/purchase-order.repository.js");
  const { InMemoryPurchaseQuoteRepository } = await import("../src/modules/purchase-quotes/purchase-quote.repository.js");
  const orders = new InMemoryPurchaseOrderRepository();
  const quotes = new InMemoryPurchaseQuoteRepository();
  t.after(() => { orders.reset(); quotes.reset(); });
  const input = { tenantId, supplierId: randomUUID(), supplierName: "Fornecedor sintético", vehicleId: null, yardId: null, title: "Compra", notes: null, requestedBy: requesterId, items: [] };
  const quote = await quotes.create(input);
  const order = await orders.create(input);
  const quoteApproval = await approvals.request({ tenantId, entityType: "purchase_quote", entityId: quote.id, requestedByUserId: requesterId, pendingReason: "Cotação" } as never);
  const orderApproval = await approvals.request({ tenantId, entityType: "purchase_order", entityId: order.id, requestedByUserId: requesterId, pendingReason: "Pedido" } as never);
  const reader = (permissions: string[]) => ({ tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["work_orders:read", ...permissions] }) as unknown as ApprovalActorContext;
  const ids = async (permissions: string[]) => {
    const actor = reader(permissions);
    await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
    return (await approvals.listPending(actor)).map((item) => item.id).sort();
  };
  assert.deepEqual(await ids([]), [], "sem leitura de compras: nenhuma pendência de compra listada");
  assert.deepEqual(await ids(["purchase_quotes:read"]), [quoteApproval.id]);
  assert.deepEqual(await ids(["purchase_orders:read"]), [orderApproval.id]);
  await assert.rejects(() => approvals.get(reader([]), orderApproval.id), (e: unknown) => e instanceof ApprovalError && e.statusCode === 404);
  await assert.rejects(() => approvals.get(reader(["purchase_orders:read"]), quoteApproval.id), (e: unknown) => e instanceof ApprovalError && e.statusCode === 404);
});

// ══ Fatia (c1) — pedido, aprovação e permissões (sem recebimento) ══

test("[CA-04b] pedido cria pendência e só finance ou tenant_admin decide pelas duas portas", async () => {
  const module = await import("../src/modules/purchase-orders/purchase-order.service.js");
  resetSupplierRuntimeForTests();
  resetApprovalRuntimeForTests();
  getMemoryUserAccessScopeStoreForTests().reset();
  module.resetPurchaseOrderRuntimeForTests();

  const tenantId = randomUUID();
  const requester = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["purchase_orders:read", "purchase_orders:create", "purchase_orders:update"] };
  const finance = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["purchase_orders:read", "purchase_orders:approve", "work_orders:approve"] };
  for (const actor of [requester, finance]) {
    await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] } as never);
    getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, actor.userId, { type: "ORGANIZATION", resourceId: null });
  }
  const supplier = await createMemorySupplierService().create(requester as never, completeSupplier({ tenantId }, { name: "Fornecedor C1" }));
  const orders = module.createMemoryPurchaseOrderService();
  const created = await orders.create(requester as never, {
    supplier_id: supplier.id,
    yard_id: randomUUID(),
    title: "Peças da revisão",
    items: [{ description: "Filtro", quantity: "2", unit_value: "19.90" }],
  });
  assert.equal(created.status, "draft");
  assert.equal(created.items[0]?.unit_value, "19.90");
  const submitted = await orders.update(requester as never, created.id, { status: "submitted" });
  assert.equal(submitted.status, "submitted");
  assert.ok(submitted.approval_id);
  await assert.rejects(() => orders.approve(requester as never, created.id, {}), (error: unknown) => error instanceof ApprovalError && error.reason === "self_decision");
  const approved = await orders.approve(finance as never, created.id, {});
  assert.equal(approved.status, "approved");
  assert.equal((await orders.get(finance as never, created.id)).status, "approved");
});

test("[CA-08] backend recusa com 403 update e approve sem a chave exata", async () => {
  const keys = ["purchase_orders:update", "purchase_orders:receive", "purchase_orders:approve"] as const;
  for (const key of keys) assert.ok((PERMISSION_CATALOG as readonly string[]).includes(key), `${key} no catálogo`);
  assert.ok((ROLE_PERMISSIONS.operator as readonly string[]).includes("purchase_orders:update"));
  assert.ok((ROLE_PERMISSIONS.manager as readonly string[]).includes("purchase_orders:update"));
  assert.ok((ROLE_PERMISSIONS.inventory as readonly string[]).includes("purchase_orders:receive"));
  assert.ok((ROLE_PERMISSIONS.manager as readonly string[]).includes("purchase_orders:receive"));
  assert.ok((ROLE_PERMISSIONS.finance as readonly string[]).includes("purchase_orders:approve"));
  assert.ok((ROLE_PERMISSIONS.tenant_admin as readonly string[]).includes("purchase_orders:approve"));
  assert.equal((ROLE_PERMISSIONS.platform_admin as readonly string[]).includes("purchase_orders:approve"), false);
  assert.equal((ROLE_PERMISSIONS.super_admin as readonly string[]).includes("purchase_orders:approve"), false);
});
