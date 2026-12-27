import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { FinancialTitleService, createMemoryFinancialTitleService, getMemoryFinancialPeriodCloseRepositoryForTests, getMemoryFinancialTitleRepositoryForTests, resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { getMemoryCostCenterRepositoryForTests, getMemoryFinancialCategoryRepositoryForTests, resetFinancialClassificationRuntimeForTests } from "../src/modules/registry/financial-classifications/index.js";

test("T-C3 referência inexistente é recusada antes da FK do recibo", async () => {
  resetFinancialTitleRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:update"] };
  const titles = getMemoryFinancialTitleRepositoryForTests();
  const title = await titles.create({ tenantId, direction: "payable", partyType: "supplier", partyName: "Fornecedor", amount: 10, currency: "BRL", issueDate: new Date("2026-03-05T12:00:00Z"), dueDate: new Date("2026-03-20T12:00:00Z"), status: "open", competencia: "2026-03" });
  const uow = { run: async (_tenant: string, work: (ctx: any) => Promise<unknown>) => work({
    lockActorYardScope: async () => undefined,
    assertPeriodOpenShared: async () => {},
    titles: { findByIdForUpdate: async () => title },
    validateClassification: async () => ({ center: false, origin: true }),
    classificationActions: { findByKey: async () => undefined, claim: async () => { throw new Error("foreign key violation"); } },
  }) };
  const service = new FinancialTitleService(titles, getMemoryFinancialPeriodCloseRepositoryForTests(), async () => true, async () => uow as any);
  await assert.rejects(() => service.classify(actor, title.id, { cost_center_id: randomUUID(), origin_category_id: randomUUID(), client_action_id: randomUUID() }), (error: unknown) => (error as { statusCode?: number }).statusCode === 400);
});

test("T-C3 centro de outra organização é recusado sem alterar o título", async () => {
  resetFinancialTitleRuntimeForTests();
  resetFinancialClassificationRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:update"] };
  const center = await getMemoryCostCenterRepositoryForTests().create({ tenantId: randomUUID(), name: "Outro centro" });
  const origin = await getMemoryFinancialCategoryRepositoryForTests().create({ tenantId, kind: "ORIGEM", name: "Origem" });
  const titles = getMemoryFinancialTitleRepositoryForTests();
  const title = await titles.create({ tenantId, direction: "payable", partyType: "supplier", partyName: "Fornecedor", amount: 10, currency: "BRL", issueDate: new Date("2026-03-05T12:00:00Z"), dueDate: new Date("2026-03-20T12:00:00Z"), status: "open", competencia: "2026-03" });
  await assert.rejects(() => createMemoryFinancialTitleService().classify(actor, title.id, { cost_center_id: center.id, origin_category_id: origin.id, client_action_id: randomUUID() }), (error: unknown) => (error as { statusCode?: number }).statusCode === 400);
  assert.equal((await titles.findById(tenantId, title.id))?.costCenterId, undefined);
});

test("T-C3 resolvedor de origem ausente falha fechado", async () => {
  resetFinancialTitleRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:update"] };
  const titles = getMemoryFinancialTitleRepositoryForTests();
  const title = await titles.create({ tenantId, direction: "payable", partyType: "supplier", partyName: "Fornecedor", amount: 10, currency: "BRL", issueDate: new Date("2026-03-05T12:00:00Z"), dueDate: new Date("2026-03-20T12:00:00Z"), status: "open", competencia: "2026-03" });
  const uow = { run: async (_tenant: string, work: (ctx: any) => Promise<unknown>) => work({
    lockActorYardScope: async () => undefined,
    assertPeriodOpenShared: async () => {},
    titles: { findByIdForUpdate: async () => title },
    classificationActions: { findByKey: async () => undefined, claim: async () => { throw new Error("não deve gravar"); } },
  }) };
  const service = new FinancialTitleService(titles, getMemoryFinancialPeriodCloseRepositoryForTests(), async () => true, async () => uow as any, { costCenter: async () => true });
  await assert.rejects(() => service.classify(actor, title.id, { cost_center_id: randomUUID(), origin_category_id: randomUUID(), client_action_id: randomUUID() }), (error: unknown) => (error as { statusCode?: number }).statusCode === 400);
});

test("T-C6 replay preserva o recibo quando a origem não está disponível", async () => {
  resetFinancialTitleRuntimeForTests();
  resetFinancialClassificationRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:update", "financial_titles:read"] };
  const center = await getMemoryCostCenterRepositoryForTests().create({ tenantId, name: "Centro" });
  const categories = getMemoryFinancialCategoryRepositoryForTests();
  const origin = await categories.create({ tenantId, kind: "ORIGEM", name: "Origem" });
  const titles = getMemoryFinancialTitleRepositoryForTests();
  const title = await titles.create({ tenantId, direction: "payable", partyType: "supplier", partyName: "Fornecedor", amount: 10, currency: "BRL", issueDate: new Date("2026-03-05T12:00:00Z"), dueDate: new Date("2026-03-20T12:00:00Z"), status: "open", competencia: "2026-03" });
  const service = createMemoryFinancialTitleService();
  const input = { cost_center_id: center.id, origin_category_id: origin.id, client_action_id: randomUUID() };
  const receipt = await service.classify(actor, title.id, input);
  resetFinancialClassificationRuntimeForTests();
  assert.deepEqual(await service.classify(actor, title.id, input), receipt);
  assert.equal((await service.listHistory(actor, title.id, {})).items.length, 1);
});

test("T-C6 conflito de chave não grava novo histórico", async () => {
  resetFinancialTitleRuntimeForTests();
  resetFinancialClassificationRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:update", "financial_titles:read"] };
  const center = await getMemoryCostCenterRepositoryForTests().create({ tenantId, name: "Centro" });
  const categories = getMemoryFinancialCategoryRepositoryForTests();
  const origin = await categories.create({ tenantId, kind: "ORIGEM", name: "Origem" });
  const other = await categories.create({ tenantId, kind: "ORIGEM", name: "Outra" });
  const titles = getMemoryFinancialTitleRepositoryForTests();
  const title = await titles.create({ tenantId, direction: "payable", partyType: "supplier", partyName: "Fornecedor", amount: 10, currency: "BRL", issueDate: new Date("2026-03-05T12:00:00Z"), dueDate: new Date("2026-03-20T12:00:00Z"), status: "open", competencia: "2026-03" });
  const service = createMemoryFinancialTitleService();
  const input = { cost_center_id: center.id, origin_category_id: origin.id, client_action_id: randomUUID() };
  await service.classify(actor, title.id, input);
  await assert.rejects(() => service.classify(actor, title.id, { ...input, origin_category_id: other.id }), (error: unknown) => (error as { statusCode?: number }).statusCode === 409);
  assert.equal((await titles.findById(tenantId, title.id))?.originCategoryId, origin.id);
  assert.equal((await service.listHistory(actor, title.id, {})).items.length, 1);
});

test("T-C2 e T-C6 classificação preserva histórico bancário e replay não reescreve", async () => {
  resetFinancialTitleRuntimeForTests();
  resetFinancialClassificationRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:read", "financial_titles:update"] };
  const center = await getMemoryCostCenterRepositoryForTests().create({ tenantId, name: "Centro" });
  const categories = getMemoryFinancialCategoryRepositoryForTests();
  const origin = await categories.create({ tenantId, kind: "ORIGEM", name: "Origem" });
  const bank = await categories.create({ tenantId, kind: "HISTORICO", name: "Histórico" });
  const title = await getMemoryFinancialTitleRepositoryForTests().create({ tenantId, direction: "payable", partyType: "supplier", partyName: "Fornecedor", amount: 10, currency: "BRL", issueDate: new Date("2026-03-05T12:00:00Z"), dueDate: new Date("2026-03-20T12:00:00Z"), status: "open", competencia: "2026-03", financialCategoryId: bank.id, category: "original" });
  const service = createMemoryFinancialTitleService();
  const input = { cost_center_id: center.id, origin_category_id: origin.id, client_action_id: randomUUID() };
  const first = await service.classify(actor, title.id, input);
  const replay = await service.classify(actor, title.id, input);
  assert.deepEqual(replay, first);
  const stored = await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, title.id);
  assert.equal(stored?.costCenterId, center.id);
  assert.equal(stored?.originCategoryId, origin.id);
  assert.equal(stored?.financialCategoryId, bank.id);
  assert.equal(stored?.category, "original");
  const history = await service.listHistory(actor, title.id, {});
  assert.equal(history.items.length, 1);
});

test("T-C3 classificação recusa histórico, centro inativo e campo do snapshot", async () => {
  resetFinancialTitleRuntimeForTests();
  resetFinancialClassificationRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:read", "financial_titles:update"] };
  const centers = getMemoryCostCenterRepositoryForTests();
  const center = await centers.create({ tenantId, name: "Centro" });
  const inactive = await centers.create({ tenantId, name: "Inativo", isActive: false });
  const categories = getMemoryFinancialCategoryRepositoryForTests();
  const origin = await categories.create({ tenantId, kind: "ORIGEM", name: "Origem" });
  const history = await categories.create({ tenantId, kind: "HISTORICO", name: "Histórico" });
  const otherOrigin = await categories.create({ tenantId: randomUUID(), kind: "ORIGEM", name: "Outro tenant" });
  const inactiveOrigin = await categories.create({ tenantId, kind: "ORIGEM", name: "Inativa", isActive: false });
  const title = await getMemoryFinancialTitleRepositoryForTests().create({ tenantId, direction: "payable", partyType: "supplier", partyName: "Fornecedor", amount: 10, currency: "BRL", issueDate: new Date("2026-03-05T12:00:00Z"), dueDate: new Date("2026-03-20T12:00:00Z"), status: "open", competencia: "2026-03" });
  const service = createMemoryFinancialTitleService();
  const valid = { cost_center_id: center.id, origin_category_id: origin.id, client_action_id: randomUUID() };
  for (const input of [
    { ...valid, origin_category_id: history.id },
    { ...valid, origin_category_id: otherOrigin.id },
    { ...valid, origin_category_id: inactiveOrigin.id },
    { ...valid, cost_center_id: inactive.id },
    { ...valid, financial_category_id: history.id },
    { ...valid, origin_category_id: null },
  ]) {
    await assert.rejects(() => service.classify(actor, title.id, input), (error: unknown) => (error as { statusCode?: number }).statusCode === 400);
  }
  const stored = await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, title.id);
  assert.equal(stored?.costCenterId, undefined);
  assert.equal(stored?.originCategoryId, undefined);
});

test("T-C6 chave reutilizada com outro pedido conflita, mas outro ator pode usá-la", async () => {
  resetFinancialTitleRuntimeForTests();
  resetFinancialClassificationRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:read", "financial_titles:update"] };
  const centers = getMemoryCostCenterRepositoryForTests();
  const center = await centers.create({ tenantId, name: "Centro" });
  const categories = getMemoryFinancialCategoryRepositoryForTests();
  const origin = await categories.create({ tenantId, kind: "ORIGEM", name: "Origem" });
  const secondOrigin = await categories.create({ tenantId, kind: "ORIGEM", name: "Outra" });
  const title = await getMemoryFinancialTitleRepositoryForTests().create({ tenantId, direction: "payable", partyType: "supplier", partyName: "Fornecedor", amount: 10, currency: "BRL", issueDate: new Date("2026-03-05T12:00:00Z"), dueDate: new Date("2026-03-20T12:00:00Z"), status: "open", competencia: "2026-03" });
  const service = createMemoryFinancialTitleService();
  const request = { cost_center_id: center.id, origin_category_id: origin.id, client_action_id: randomUUID() };
  await service.classify(actor, title.id, request);
  await assert.rejects(() => service.classify(actor, title.id, { ...request, origin_category_id: secondOrigin.id }), (error: unknown) => (error as { statusCode?: number }).statusCode === 409);
  await service.classify({ ...actor, userId: randomUUID() }, title.id, { ...request, origin_category_id: secondOrigin.id });
  const stored = await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, title.id);
  assert.equal(stored?.originCategoryId, secondOrigin.id);
  const history = await service.listHistory(actor, title.id, {});
  assert.equal(history.items.length, 2);
});

test("T-C8 sem permissão de escrita no lado não classifica", async () => {
  resetFinancialTitleRuntimeForTests();
  resetFinancialClassificationRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_receivables:update"] };
  const center = await getMemoryCostCenterRepositoryForTests().create({ tenantId, name: "Centro" });
  const origin = await getMemoryFinancialCategoryRepositoryForTests().create({ tenantId, kind: "ORIGEM", name: "Origem" });
  const title = await getMemoryFinancialTitleRepositoryForTests().create({ tenantId, direction: "payable", partyType: "supplier", partyName: "Fornecedor", amount: 10, currency: "BRL", issueDate: new Date("2026-03-05T12:00:00Z"), dueDate: new Date("2026-03-20T12:00:00Z"), status: "open", competencia: "2026-03" });
  const service = createMemoryFinancialTitleService();
  await assert.rejects(() => service.classify(actor, title.id, { cost_center_id: center.id, origin_category_id: origin.id, client_action_id: randomUUID() }), (error: unknown) => (error as { statusCode?: number }).statusCode === 403);
  const stored = await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, title.id);
  assert.equal(stored?.costCenterId, undefined);
  assert.equal(stored?.originCategoryId, undefined);
});

test("T-C2 classificação exige os dois campos e não aceita null", async () => {
  resetFinancialTitleRuntimeForTests();
  resetFinancialClassificationRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:update"] };
  const title = await getMemoryFinancialTitleRepositoryForTests().create({ tenantId, direction: "payable", partyType: "supplier", partyName: "Fornecedor", amount: 10, currency: "BRL", issueDate: new Date("2026-03-05T12:00:00Z"), dueDate: new Date("2026-03-20T12:00:00Z"), status: "open", competencia: "2026-03" });
  const service = createMemoryFinancialTitleService();
  await assert.rejects(() => service.classify(actor, title.id, { cost_center_id: null, origin_category_id: null, client_action_id: randomUUID() }), (error: unknown) => (error as { statusCode?: number }).statusCode === 400);
  const stored = await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, title.id);
  assert.equal(stored?.costCenterId, undefined);
  assert.equal(stored?.originCategoryId, undefined);
});

test("T-C3 título de outra organização responde 404 e não é alterado", async () => {
  resetFinancialTitleRuntimeForTests();
  resetFinancialClassificationRuntimeForTests();
  const owner = randomUUID();
  const other = randomUUID();
  const actor = { tenantId: other, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:update"] };
  const title = await getMemoryFinancialTitleRepositoryForTests().create({ tenantId: owner, direction: "payable", partyType: "supplier", partyName: "Fornecedor", amount: 10, currency: "BRL", issueDate: new Date("2026-03-05T12:00:00Z"), dueDate: new Date("2026-03-20T12:00:00Z"), status: "open", competencia: "2026-03" });
  await assert.rejects(() => createMemoryFinancialTitleService().classify(actor, title.id, { cost_center_id: randomUUID(), origin_category_id: randomUUID(), client_action_id: randomUUID() }), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
  const stored = await getMemoryFinancialTitleRepositoryForTests().findById(owner, title.id);
  assert.equal(stored?.costCenterId, undefined);
  assert.equal(stored?.originCategoryId, undefined);
});
