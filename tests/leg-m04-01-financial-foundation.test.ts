import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryFinancialAccountService,
  resetFinancialAccountRuntimeForTests,
  type FinancialAccountActorContext,
} from "../src/modules/financial-accounts/index.js";
import {
  createMemoryFinancialClassificationService,
  getMemoryFinancialCategoryRepositoryForTests,
  resetFinancialClassificationRuntimeForTests,
  type FinancialClassificationActorContext,
} from "../src/modules/registry/financial-classifications/index.js";
import { FinancialClassificationError } from "../src/modules/registry/financial-classifications/financial-classifications.types.js";
import {
  createMemoryFinancialTitleService,
  FinancialTitleService,
  InMemoryFinancialTitleRepository,
  getMemoryFinancialTitleRepositoryForTests,
  getMemoryFinancialPeriodCloseRepositoryForTests,
  resetFinancialTitleRuntimeForTests,
  type FinancialTitleActorContext,
} from "../src/modules/financial-titles/index.js";
import { FinancialTitleError } from "../src/modules/financial-titles/financial-title.types.js";
import { resetPartyBridgeRuntimeForTests } from "../src/modules/financial-titles/financial-title-party-bridge.js";
import { resetCustomerRuntimeForTests, getMemoryCustomerRepositoryForTests } from "../src/modules/customers/index.js";
import { resetSupplierRuntimeForTests, getMemorySupplierRepositoryForTests } from "../src/modules/suppliers/index.js";
import { createMemoryFinancialUnitOfWork, resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/index.js";
import { getMemoryChequeRepositoryForTests } from "../src/modules/cheques/index.js";
import { getMemoryWorkOrderFinancialRepositoryForTests } from "../src/modules/work-order-financials/index.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-01 — fundação financeira e cadastros controlados. Delta SOBRE o M12-08 (que já entregou os
// cadastros CostCenter/FinancialCategory e a referência no título). Cada teste nomeia a regra que prova;
// a mutação que o mataria está no diário do braço. Pré-estudo: T-10/T-12/T-13/T-14/T-15/T-25 + financeiro-014.
// -----------------------------------------------------------------------------------------------

// Executar com CORE_SAAS_PERSISTENCE=memory exportado (o env.ts congela o snapshot no import; escrever
// process.env aqui não tem efeito sob ESM). Idioma de tests/financial-titles.test.ts.

function resetAll(): void {
  resetFinancialTitleRuntimeForTests();
  resetFinancialClassificationRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetCustomerRuntimeForTests();
  resetSupplierRuntimeForTests();
  resetPartyBridgeRuntimeForTests();
  resetFinancialUowRuntimeForTests();
}

function classifActor(tenantId = randomUUID()): FinancialClassificationActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: ["cost_centers:read", "cost_centers:create", "cost_centers:update", "financial_categories:read", "financial_categories:create", "financial_categories:update"],
  };
}

// Ator de título com a ponte habilitada: financial_titles:create + read/create do módulo da pessoa
// (o cadastro rápido LÊ por documento ao reusar, então read é exigido junto com create).
function titleActor(tenantId: string, extra: string[] = ["customers:read", "customers:create", "suppliers:read", "suppliers:create"]): FinancialTitleActorContext {
  const ctx = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["financial_titles:create", "financial_titles:read", "financial_titles:update", ...extra] };
  // B-LEG-M09-03a-v (R3): concessão ORGANIZATION explícita semeada no arranjo (memória é fail-closed, R4).
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, ctx.userId, { type: "ORGANIZATION", resourceId: null });
  return ctx;
}

function accountActor(tenantId = randomUUID()): FinancialAccountActorContext {
  return { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_accounts:read", "financial_accounts:create", "financial_accounts:update"] };
}

function receivable(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { direction: "receivable", party_type: "customer", party_name: "Cliente Alfa", amount: 1500.5, due_date: "2026-08-10", issue_date: "2026-07-10", ...overrides };
}

// ---------- financeiro-014: procurar conta financeira (busca textual) ----------

test("financeiro-014 · busca de contas casa nome/banco/número/documento e respeita o tenant", async () => {
  resetAll();
  const accounts = createMemoryFinancialAccountService();
  const ctx = accountActor();
  await accounts.create(ctx, { name: "Caixa Principal", kind: "cash" });
  await accounts.create(ctx, { name: "Banco do Brasil", kind: "bank", bank_name: "Banco do Brasil S.A.", agency: "0001", account_number: "12345-6" });
  await accounts.create(accountActor(), { name: "Caixa Principal", kind: "cash" }); // outro tenant

  const byName = await accounts.list(ctx, { search: "principal" });
  assert.equal(byName.total, 1);
  assert.equal(byName.items[0]!.name, "Caixa Principal");

  const byBank = await accounts.list(ctx, { search: "brasil" });
  assert.equal(byBank.total, 1);
  assert.equal(byBank.items[0]!.kind, "bank");

  const byNumber = await accounts.list(ctx, { search: "12345" });
  assert.equal(byNumber.total, 1);

  const none = await accounts.list(ctx, { search: "inexistente" });
  assert.equal(none.total, 0);
});

// ---------- T-12: filtro de título por CAIXA/conta ----------

test("T-12 · filtro account_id devolve só os títulos da conta; mutação que remove o filtro mata este teste", async () => {
  resetAll();
  const accounts = createMemoryFinancialAccountService();
  const titles = createMemoryFinancialTitleService();
  const ctx = accountActor();
  const contaA = await accounts.create(ctx, { name: "Caixa A", kind: "cash" });
  const contaB = await accounts.create(ctx, { name: "Caixa B", kind: "bank", bank_name: "Banco B", agency: "0001", account_number: "12345-6" });
  const tctx = titleActor(ctx.tenantId);

  await titles.create(tctx, receivable({ account_id: contaA.id, party_name: "T1" }));
  await titles.create(tctx, receivable({ account_id: contaB.id, party_name: "T2" }));
  await getMemoryFinancialTitleRepositoryForTests().create({
    tenantId: tctx.tenantId,
    direction: "receivable", partyType: "customer", partyName: "T3", amount: 100, currency: "BRL",
    issueDate: new Date("2026-07-10T12:00:00Z"), dueDate: new Date("2026-08-10T12:00:00Z"), status: "open", competencia: "2026-07",
  }); // título legado sem conta

  const byA = await titles.list(tctx, { account_id: contaA.id });
  assert.equal(byA.total, 1);
  assert.equal(byA.items[0]!.partyName, "T1");
  const byB = await titles.list(tctx, { account_id: contaB.id });
  assert.equal(byB.total, 1);
  assert.equal(byB.items[0]!.partyName, "T2");
  // filtro por conta inexistente → conjunto vazio (não vaza os sem conta)
  const byNone = await titles.list(tctx, { account_id: randomUUID() });
  assert.equal(byNone.total, 0);
});

// ---------- regra: unicidade de categoria por organização entre ATIVOS ----------

test("unicidade · categoria duplicada (mesmo kind/nome) ATIVA no mesmo tenant → 409 duplicate_name", async () => {
  resetAll();
  const svc = createMemoryFinancialClassificationService();
  const ctx = classifActor();
  await svc.createCategory(ctx, { name: "Guincho", kind: "ORIGEM" });
  await assert.rejects(
    () => svc.createCategory(ctx, { name: "Guincho", kind: "ORIGEM" }),
    (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 409 && e.reason === "duplicate_name",
  );
});

test("unicidade · mesmo nome em kind DIFERENTE ou em OUTRO tenant → 201 (não colide)", async () => {
  resetAll();
  const svc = createMemoryFinancialClassificationService();
  const ctx = classifActor();
  await svc.createCategory(ctx, { name: "Guincho", kind: "ORIGEM" });
  const otherKind = await svc.createCategory(ctx, { name: "Guincho", kind: "HISTORICO" });
  assert.equal(otherKind.kind, "HISTORICO");
  const otherTenant = await svc.createCategory(classifActor(), { name: "Guincho", kind: "ORIGEM" });
  assert.equal(otherTenant.name, "Guincho");
});

test("unicidade · inativar libera o nome; reativar/renomear contra ativo colide → 409", async () => {
  resetAll();
  const svc = createMemoryFinancialClassificationService();
  const ctx = classifActor();
  const first = await svc.createCategory(ctx, { name: "Tarifa", kind: "HISTORICO" });
  await svc.updateCategory(ctx, first.id, { isActive: false });
  // nome livre após inativar → cria nova ativa com o mesmo nome
  const second = await svc.createCategory(ctx, { name: "Tarifa", kind: "HISTORICO" });
  assert.equal(second.isActive, true);
  // reativar a primeira colide com a segunda ativa
  await assert.rejects(
    () => svc.updateCategory(ctx, first.id, { isActive: true }),
    (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 409 && e.reason === "duplicate_name",
  );
  // renomear a segunda para um nome de outra ativa também colide
  const third = await svc.createCategory(ctx, { name: "Outra", kind: "HISTORICO" });
  await assert.rejects(
    () => svc.updateCategory(ctx, third.id, { name: "Tarifa" }),
    (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 409 && e.reason === "duplicate_name",
  );
});

// ---------- aceite: itens padrão não editam (catálogo global protegido) ----------

test("padrão protegido · categoria GLOBAL (tenant NULL) não edita nem inativa pelo fluxo de tenant → 404", async () => {
  resetAll();
  const svc = createMemoryFinancialClassificationService();
  const global = await getMemoryFinancialCategoryRepositoryForTests().create({ tenantId: undefined, kind: "HISTORICO", name: "Histórico comum" });
  const ctx = classifActor();
  // visível para leitura
  const seen = await svc.getCategory(ctx, global.id);
  assert.equal(seen.tenantId, undefined);
  // edição e inativação recusadas (404 — o fluxo de tenant não alcança o global)
  await assert.rejects(() => svc.updateCategory(ctx, global.id, { name: "Invadido" }), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 404);
  await assert.rejects(() => svc.updateCategory(ctx, global.id, { isActive: false }), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 404);
  const still = await svc.getCategory(ctx, global.id);
  assert.equal(still.isActive, true);
  assert.equal(still.name, "Histórico comum");
});

test("padrão protegido · fluxo de tenant SEMPRE cria categoria da organização (nunca global)", async () => {
  resetAll();
  const svc = createMemoryFinancialClassificationService();
  const ctx = classifActor();
  const created = await svc.createCategory(ctx, { name: "Da org", kind: "ORIGEM" });
  assert.equal(created.tenantId, ctx.tenantId);
});

// ---------- T-13: cadastro rápido de pessoa no ato (ponte determinística) ----------

test("T-13 · cadastro rápido de CLIENTE cria a pessoa e vincula o título na mesma operação (party devolvida)", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const ctx = titleActor(randomUUID());
  const { title, party } = await titles.createWithParty(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), party_name: undefined, party: { name: "Cliente Novo", document: "52998224725", phone: "11999998888" } }));
  assert.equal(party.type, "customer");
  assert.equal(party.created, true);
  assert.equal(party.name, "Cliente Novo");
  assert.equal(title.partyId, party.id);
  assert.equal(title.partyName, "Cliente Novo");
  assert.equal(title.partyType, "customer");
  // a pessoa existe no cadastro do tenant
  const customer = await getMemoryCustomerRepositoryForTests().findById(ctx.tenantId, party.id);
  assert.equal(customer?.document, "52998224725");
});

test("T-13 · cadastro rápido de FORNECEDOR cria e vincula (party_type supplier)", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const ctx = titleActor(randomUUID());
  // Cadastros 2412: fornecedor novo nasce completo (documento, contato e vínculo) também pelo atalho.
  const branch = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.registerTarget(ctx.tenantId, "BRANCH", branch);
  const { title, party } = await titles.createWithParty(ctx, {
    account_id: await seedMemoryTitleAccount(ctx.tenantId),
    direction: "payable", party_type: "supplier", amount: 900, due_date: "2026-08-10", issue_date: "2026-07-10",
    party: { name: "Fornecedor Novo", document: "98765432100", category: "Peças", phone: "11", accessScopes: [{ type: "BRANCH", resourceId: branch }] },
  });
  assert.equal(party.type, "supplier");
  assert.equal(party.created, true);
  assert.equal(title.partyId, party.id);
  assert.equal(title.partyType, "supplier");
  const supplier = await getMemorySupplierRepositoryForTests().findById(ctx.tenantId, party.id);
  assert.equal(supplier?.name, "Fornecedor Novo");
});

test("ponte · reuso DETERMINÍSTICO por documento EXATO (cliente) não duplica o cadastro", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const ctx = titleActor(randomUUID());
  const first = await titles.createWithParty(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), party_name: undefined, party: { name: "Cliente Reuso", document: "11122233396", phone: "11999990000" } }));
  const second = await titles.createWithParty(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), party_name: undefined, party: { name: "Cliente Reuso", document: "11122233396", phone: "11999990000" } }));
  assert.equal(first.party.created, true);
  assert.equal(second.party.created, false);
  assert.equal(second.party.id, first.party.id);
  assert.equal(second.title.partyId, first.party.id);
});

test("T-14 · fornecedor com documento que casa >1 pessoa → 409 ambiguous_party, NÃO funde nem cria título", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const ctx = titleActor(randomUUID());
  // dois fornecedores com o MESMO documento (supplier não tem unicidade de documento)
  await getMemorySupplierRepositoryForTests().create({ tenantId: ctx.tenantId, name: "Fornecedor Um", document: "55566677788", status: "active", isActive: true });
  await getMemorySupplierRepositoryForTests().create({ tenantId: ctx.tenantId, name: "Fornecedor Dois", document: "55566677788", status: "active", isActive: true });
  await assert.rejects(
    async () => titles.createWithParty(ctx, { account_id: await seedMemoryTitleAccount(ctx.tenantId), direction: "payable", party_type: "supplier", amount: 100, due_date: "2026-08-10", issue_date: "2026-07-10", party: { name: "Fornecedor X", document: "55566677788" } }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 409 && e.reason === "ambiguous_party",
  );
  // nenhum título criado
  const listed = await titles.list(ctx, {});
  assert.equal(listed.total, 0);
});

test("ponte · party_id inexistente/cross-tenant → 400 invalid_party_reference; party_type=other não valida alvo", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const ctx = titleActor(randomUUID());
  await assert.rejects(
    () => titles.create(ctx, receivable({ party_id: randomUUID() })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_party_reference",
  );
  // pessoa de OUTRO tenant não serve de alvo
  const other = titleActor(randomUUID());
  const strangerCustomer = await getMemoryCustomerRepositoryForTests().create({ tenantId: other.tenantId, name: "De outro", isActive: true });
  await assert.rejects(
    () => titles.create(ctx, receivable({ party_id: strangerCustomer.id })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_party_reference",
  );
  // party_type=other é polimórfico (sem cadastro alvo) → aceito
  const otherTitle = await titles.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), party_type: "other", party_id: randomUUID(), party_name: "Avulso" }));
  assert.equal(otherTitle.partyType, "other");
});

test("ponte · party_id VÁLIDO do tenant vincula (cliente existente)", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const ctx = titleActor(randomUUID());
  const customer = await getMemoryCustomerRepositoryForTests().create({ tenantId: ctx.tenantId, name: "Cliente Existente", document: "99988877766", isActive: true });
  const title = await titles.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), party_id: customer.id, party_name: "Cliente Existente" }));
  assert.equal(title.partyId, customer.id);
});

test("ponte · cadastro rápido exige a chave create do módulo alvo (sem escalonamento) → 403", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  // finance tem financial_titles:create mas NÃO customers:create (B-SAN3-04a: Clientes = read)
  const ctx = titleActor(randomUUID(), []);
  await assert.rejects(
    () => titles.createWithParty(ctx, receivable({ party_name: undefined, party: { name: "Sem Permissão" } })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 403 && e.reason === "permission_required",
  );
  // nenhuma pessoa criada
  const listed = await getMemoryCustomerRepositoryForTests().list({ tenantId: ctx.tenantId, limit: 10, offset: 0 });
  assert.equal(listed.total, 0);
});

test("ponte · cadastro rápido exige a chave READ do módulo alvo (reuso não vaza sem read) → 403", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const tenantId = randomUUID();
  // Ator com create mas SEM read: a ponte consulta por documento, então read é obrigatório antes do lookup.
  const ctx = titleActor(tenantId, ["customers:create"]);
  await getMemoryCustomerRepositoryForTests().create({ tenantId, name: "Cadastro Existente", document: "11122233344", isActive: true });
  await assert.rejects(
    async () => titles.createWithParty(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), party_name: undefined, party: { name: "Outro Nome", document: "11122233344" } })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 403 && e.reason === "permission_required",
  );
  // pessoa preexistente intacta, nenhuma nova pessoa e nenhum título
  const customers = await getMemoryCustomerRepositoryForTests().list({ tenantId, limit: 10, offset: 0 });
  assert.equal(customers.total, 1);
  assert.equal(customers.items[0].name, "Cadastro Existente");
  const titleList = await getMemoryFinancialTitleRepositoryForTests().list({ tenantId, limit: 10, offset: 0, includeDeleted: false });
  assert.equal(titleList.total, 0);
});

test("ponte · falha do título DEPOIS da pessoa criada reverte a pessoa (unidade atômica) → 0 órfãos", async () => {
  resetAll();
  const tenantId = randomUUID();
  const failingTitles = new InMemoryFinancialTitleRepository();
  failingTitles.create = async () => {
    throw new Error("forced_title_failure");
  };
  const uow = createMemoryFinancialUnitOfWork({
    titles: failingTitles,
    entries: getMemoryFinancialEntryRepositoryForTests(),
    cheques: getMemoryChequeRepositoryForTests(),
    workOrderItems: getMemoryWorkOrderFinancialRepositoryForTests(),
    customers: getMemoryCustomerRepositoryForTests(),
    suppliers: getMemorySupplierRepositoryForTests(),
    periodCloses: getMemoryFinancialPeriodCloseRepositoryForTests(),
  });
  const titles = new FinancialTitleService(
    failingTitles,
    getMemoryFinancialPeriodCloseRepositoryForTests(),
    async () => true,
    async () => uow,
  );
  const ctx = titleActor(tenantId);
  await assert.rejects(
    async () => titles.createWithParty(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), party_name: undefined, party: { name: "Cliente Órfão", document: "99900011112", phone: "11999990000" } })),
    (e: unknown) => e instanceof Error && e.message === "forced_title_failure",
  );
  const customers = await getMemoryCustomerRepositoryForTests().list({ tenantId, limit: 10, offset: 0 });
  assert.equal(customers.total, 0, "falha do título desfaz a pessoa criada");
  const titleList = await getMemoryFinancialTitleRepositoryForTests().list({ tenantId, limit: 10, offset: 0, includeDeleted: false });
  assert.equal(titleList.total, 0, "nenhum título persiste");
});

test("ponte · party e party_id juntos → 400 party_conflict; party_type=other no cadastro rápido → 400", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const ctx = titleActor(randomUUID());
  await assert.rejects(
    () => titles.createWithParty(ctx, receivable({ party_name: undefined, party_id: randomUUID(), party: { name: "X" } })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "party_conflict",
  );
  await assert.rejects(
    () => titles.createWithParty(ctx, receivable({ party_name: undefined, party_type: "other", party: { name: "X" } })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_party_type",
  );
});

test("ponte · período fechado bloqueia o título ANTES de criar a pessoa (sem cadastro órfão) → 422", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const ctx = titleActor(randomUUID());
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(ctx.tenantId, "2026-07", "closed");
  await assert.rejects(
    async () => titles.createWithParty(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), party_name: undefined, party: { name: "Órfão?" } })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "period_closed",
  );
  const listed = await getMemoryCustomerRepositoryForTests().list({ tenantId: ctx.tenantId, limit: 10, offset: 0 });
  assert.equal(listed.total, 0, "competência fechada não deixa pessoa criada");
});

test("ponte · classificação inválida bloqueia ANTES de criar a pessoa → 400 sem órfão", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const ctx = titleActor(randomUUID());
  await assert.rejects(
    () => titles.createWithParty(ctx, receivable({ party_name: undefined, cost_center_id: randomUUID(), party: { name: "Órfão?" } })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_cost_center_reference",
  );
  const listed = await getMemoryCustomerRepositoryForTests().list({ tenantId: ctx.tenantId, limit: 10, offset: 0 });
  assert.equal(listed.total, 0);
});

// ---------- T-15: origem automática do ERP intacta ----------

test("T-15 · vínculo de categoria NÃO sobrescreve source_type/source_id (origem automática separada da migrada)", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const classification = createMemoryFinancialClassificationService();
  const ctx = titleActor(randomUUID());
  const sourceId = randomUUID();
  const created = await titles.createForSource(ctx, {
    sourceType: "fuel_log", sourceId, direction: "payable", partyType: "supplier", partyName: "Posto X", amount: 300, due_date: new Date("2026-08-10"), issueDate: new Date("2026-07-10"),
  });
  assert.equal(created.sourceType, "fuel_log");
  assert.equal(created.sourceId, sourceId);
  const origin = await classification.createCategory(classifActor(ctx.tenantId), { name: "Combustível", kind: "ORIGEM" });
  const updated = await titles.update(ctx, created.id, { financial_category_id: origin.id });
  assert.equal(updated.financialCategoryId, origin.id);
  assert.equal(updated.sourceType, "fuel_log", "origem automática intacta");
  assert.equal(updated.sourceId, sourceId, "id da fonte intacto");
});

// ---------- T-25: período fechado / editar classificação não recalcula título ----------

test("T-25 · editar/inativar classificação NÃO reescreve valor nem competência do título já lançado", async () => {
  resetAll();
  const titles = createMemoryFinancialTitleService();
  const classification = createMemoryFinancialClassificationService();
  const cctx = classifActor();
  const tctx = titleActor(cctx.tenantId);
  const center = await classification.createCostCenter(cctx, { name: "Centro Histórico" });
  const title = await titles.create(tctx, receivable({ account_id: await seedMemoryTitleAccount(tctx.tenantId), cost_center_id: center.id, amount: 2500.75 }));
  const before = await titles.get(tctx, title.id);

  // fecha a competência e edita a classificação (cadastro não passa pelo chokepoint de título)
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(cctx.tenantId, "2026-07", "closed");
  await classification.updateCostCenter(cctx, center.id, { name: "Centro Renomeado", isActive: false });

  const after = await titles.get(tctx, title.id);
  assert.equal(after.amount, before.amount, "valor não recalculado");
  assert.equal(after.competencia, before.competencia, "competência não recalculada");
  assert.equal(after.costCenterId, center.id, "vínculo histórico preservado");
});

// ---------- regressão do aceite: criar/editar/inativar caixa (financeiro-014) ----------

test("financeiro-014 · criar/editar/inativar conta; inativar não apaga; nome livre após inativar", async () => {
  resetAll();
  const accounts = createMemoryFinancialAccountService();
  const ctx = accountActor();
  const created = await accounts.create(ctx, { name: "Caixa Editável", kind: "cash" });
  assert.equal(created.isActive, true);
  const edited = await accounts.update(ctx, created.id, { name: "Caixa Editado", kind: "bank" });
  assert.equal(edited.name, "Caixa Editado");
  assert.equal(edited.kind, "bank");
  const removed = await accounts.delete(ctx, created.id);
  assert.equal(removed.isActive, false);
  assert.equal(removed.status, "inactive");
  // não apaga: o registro segue existindo (get alcança a inativa)
  const still = await accounts.get(ctx, created.id);
  assert.equal(still.isActive, false);
  // nome liberado após inativar (unicidade parcial entre ativos)
  const recreated = await accounts.create(ctx, { name: "Caixa Editado", kind: "cash" });
  assert.equal(recreated.isActive, true);
});
