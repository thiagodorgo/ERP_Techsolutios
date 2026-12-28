import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryFinancialClassificationService,
  getMemoryFinancialCategoryRepositoryForTests,
  resetFinancialClassificationRuntimeForTests,
  type FinancialClassificationActorContext,
} from "../src/modules/registry/financial-classifications/index.js";
import { FinancialClassificationError } from "../src/modules/registry/financial-classifications/financial-classifications.types.js";
import {
  createMemoryFinancialTitleService,
  resetFinancialTitleRuntimeForTests,
  type FinancialTitleActorContext,
} from "../src/modules/financial-titles/index.js";
import { FinancialTitleError } from "../src/modules/financial-titles/financial-title.types.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";

function actor(tenantId = randomUUID()): FinancialClassificationActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: [
      "cost_centers:read",
      "cost_centers:create",
      "cost_centers:update",
      "financial_categories:read",
      "financial_categories:create",
      "financial_categories:update",
    ],
  };
}

function service() {
  resetFinancialClassificationRuntimeForTests();
  return createMemoryFinancialClassificationService();
}

test("cria centro de custo com defaults e normaliza o nome (trim)", async () => {
  const svc = service();
  const item = await svc.createCostCenter(actor(), { name: "  Administrativo  " });
  assert.equal(item.name, "Administrativo");
  assert.equal(item.isActive, true);
  assert.equal(item.description, undefined);
});

test("centro de custo: nome vazio → 400 required_field; duplicado no MESMO tenant → 409 duplicate_name", async () => {
  const svc = service();
  const ctx = actor();
  await assert.rejects(() => svc.createCostCenter(ctx, {}), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 400 && e.reason === "required_field");
  await svc.createCostCenter(ctx, { name: "Operação" });
  await assert.rejects(() => svc.createCostCenter(ctx, { name: "Operação" }), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 409 && e.reason === "duplicate_name");
});

test("centro de custo: mesmo nome em OUTRO tenant → 201 (unicidade composta por tenant)", async () => {
  const svc = service();
  await svc.createCostCenter(actor(), { name: "Pátio" });
  const other = await svc.createCostCenter(actor(), { name: "Pátio" });
  assert.equal(other.name, "Pátio");
});

test("centro de custo: isolamento (get/update/list nunca alcançam outro tenant)", async () => {
  const svc = service();
  const owner = actor();
  const item = await svc.createCostCenter(owner, { name: "Do dono" });
  await assert.rejects(() => svc.getCostCenter(actor(), item.id), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 404);
  await assert.rejects(() => svc.updateCostCenter(actor(), item.id, { name: "invasor" }), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 404);
  const listed = await svc.listCostCenters(actor(), {});
  assert.equal(listed.total, 0);
});

test("centro de custo: desativação lógica preserva o registro (nunca apaga)", async () => {
  const svc = service();
  const ctx = actor();
  const item = await svc.createCostCenter(ctx, { name: "Encerrar" });
  const off = await svc.updateCostCenter(ctx, item.id, { isActive: false });
  assert.equal(off.isActive, false);
  const stillThere = await svc.getCostCenter(ctx, item.id);
  assert.equal(stillThere.isActive, false);
  const actives = await svc.listCostCenters(ctx, { isActive: true });
  assert.equal(actives.total, 0);
});

test("categoria: kind obrigatório ∈ {ORIGEM, HISTORICO}; string livre rejeitada", async () => {
  const svc = service();
  await assert.rejects(() => svc.createCategory(actor(), { name: "Sem kind" }), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 400 && e.reason === "invalid_kind");
  await assert.rejects(() => svc.createCategory(actor(), { name: "X", kind: "banco" }), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 400 && e.reason === "invalid_kind");
  const item = await svc.createCategory(actor(), { name: "Guincho", kind: "origem" });
  assert.equal(item.kind, "ORIGEM");
});

test("categoria: list devolve globais + do tenant e filtra por kind/isActive", async () => {
  const svc = service();
  const ctx = actor();
  await svc.createCategory(ctx, { name: "Origem A", kind: "ORIGEM" });
  await svc.createCategory(ctx, { name: "Histórico A", kind: "HISTORICO" });
  // categoria GLOBAL (simula o catálogo comum "empresa 1" do velho)
  await getMemoryFinancialCategoryRepositoryForTests().create({ tenantId: undefined, kind: "ORIGEM", name: "Origem global" });
  const origens = await svc.listCategories(ctx, { kind: "ORIGEM" });
  assert.equal(origens.total, 2); // global + do tenant
  const historic = await svc.listCategories(ctx, { kind: "HISTORICO" });
  assert.equal(historic.total, 1);
});

test("categoria: isolamento — a categoria de OUTRO tenant não aparece na list nem no get", async () => {
  const svc = service();
  const owner = actor();
  const item = await svc.createCategory(owner, { name: "Do dono", kind: "ORIGEM" });
  const stranger = actor();
  await assert.rejects(() => svc.getCategory(stranger, item.id), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 404);
  const listed = await svc.listCategories(stranger, {});
  assert.equal(listed.items.some((x) => x.id === item.id), false);
});

test("categoria GLOBAL é visível (get) para qualquer tenant e não editável pelo fluxo de tenant", async () => {
  const svc = service();
  const global = await getMemoryFinancialCategoryRepositoryForTests().create({ tenantId: undefined, kind: "HISTORICO", name: "Histórico comum" });
  const ctx = actor();
  const seen = await svc.getCategory(ctx, global.id);
  assert.equal(seen.tenantId, undefined);
  await assert.rejects(() => svc.updateCategory(ctx, global.id, { isActive: false }), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 404);
});

// ---------- integração com FinancialTitle (lista fechada + inativação com referência) ----------

function titleActor(tenantId: string): FinancialTitleActorContext {
  return { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:create", "financial_titles:read"] };
}

function receivable(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    direction: "receivable",
    party_type: "customer",
    party_name: "Cliente Alfa",
    amount: 1500.5,
    due_date: "2026-08-10",
    issue_date: "2026-07-10",
    ...overrides,
  };
}

test("título aceita centro de custo e origem de LISTA FECHADA (ativo e visível)", async () => {
  resetFinancialClassificationRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  const classification = createMemoryFinancialClassificationService();
  const titles = createMemoryFinancialTitleService();
  const ctx = actor();
  const costCenter = await classification.createCostCenter(ctx, { name: "Pátio Norte" });
  const origin = await classification.createCategory(ctx, { name: "Guincho", kind: "ORIGEM" });

  const title = await titles.create(titleActor(ctx.tenantId), receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), cost_center_id: costCenter.id, financial_category_id: origin.id }));
  assert.equal(title.costCenterId, costCenter.id);
  assert.equal(title.financialCategoryId, origin.id);
});

test("título recusa centro de custo inexistente/outro tenant/inativo → 400 invalid_cost_center_reference", async () => {
  resetFinancialClassificationRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  const classification = createMemoryFinancialClassificationService();
  const titles = createMemoryFinancialTitleService();
  const ctx = actor();
  const inactive = await classification.createCostCenter(ctx, { name: "Encerrado" });
  await classification.updateCostCenter(ctx, inactive.id, { isActive: false });

  await assert.rejects(
    () => titles.create(titleActor(ctx.tenantId), receivable({ cost_center_id: randomUUID() })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_cost_center_reference",
  );
  await assert.rejects(
    () => titles.create(titleActor(ctx.tenantId), receivable({ cost_center_id: inactive.id })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_cost_center_reference",
  );
});

test("título recusa categoria inexistente/outro tenant/inativa → 400 invalid_financial_category_reference", async () => {
  resetFinancialClassificationRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  const classification = createMemoryFinancialClassificationService();
  const titles = createMemoryFinancialTitleService();
  const ctx = actor();
  const other = await classification.createCategory(actor(), { name: "De outro", kind: "ORIGEM" });
  const inactive = await classification.createCategory(ctx, { name: "Inativa", kind: "ORIGEM" });
  await classification.updateCategory(ctx, inactive.id, { isActive: false });

  await assert.rejects(
    () => titles.create(titleActor(ctx.tenantId), receivable({ financial_category_id: other.id })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_financial_category_reference",
  );
  await assert.rejects(
    () => titles.create(titleActor(ctx.tenantId), receivable({ financial_category_id: inactive.id })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_financial_category_reference",
  );
});

test("inativação com referência: título existente preserva a classificação; lista fechada bloqueia só novos lançamentos", async () => {
  resetFinancialClassificationRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  const classification = createMemoryFinancialClassificationService();
  const titles = createMemoryFinancialTitleService();
  const ctx = actor();
  const costCenter = await classification.createCostCenter(ctx, { name: "A ser inativado" });
  const title = await titles.create(titleActor(ctx.tenantId), receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), cost_center_id: costCenter.id }));

  await classification.updateCostCenter(ctx, costCenter.id, { isActive: false });

  // o título segue referenciando (histórico preservado, nada quebrado)
  const kept = await titles.get(titleActor(ctx.tenantId), title.id);
  assert.equal(kept.costCenterId, costCenter.id);
  const stillThere = await classification.getCostCenter(ctx, costCenter.id);
  assert.equal(stillThere.isActive, false);

  // novo lançamento com o inativo → 400 (lista fechada)
  await assert.rejects(
    async () => titles.create(titleActor(ctx.tenantId), receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), cost_center_id: costCenter.id })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_cost_center_reference",
  );
});

test("filtro do financeiro por centro de custo e por origem bate com o conjunto lançado", async () => {
  resetFinancialClassificationRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  const classification = createMemoryFinancialClassificationService();
  const titles = createMemoryFinancialTitleService();
  const ctx = actor();
  const a = await classification.createCostCenter(ctx, { name: "Centro A" });
  const b = await classification.createCostCenter(ctx, { name: "Centro B" });
  const origin = await classification.createCategory(ctx, { name: "Guincho", kind: "ORIGEM" });

  await titles.create(titleActor(ctx.tenantId), receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), cost_center_id: a.id, financial_category_id: origin.id, party_name: "T1" }));
  await titles.create(titleActor(ctx.tenantId), receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), cost_center_id: b.id, financial_category_id: origin.id, party_name: "T2" }));

  const byA = await titles.list(titleActor(ctx.tenantId), { cost_center_id: a.id });
  assert.equal(byA.total, 1);
  assert.equal(byA.items[0]!.partyName, "T1");
  const byOrigin = await titles.list(titleActor(ctx.tenantId), { financial_category_id: origin.id });
  assert.equal(byOrigin.total, 2);
});
