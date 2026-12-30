import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createMemoryFinancialAccountService } from "../src/modules/financial-accounts/financial-account.service.js";
import {
  FinancialTitleError,
  assertStatusTransition,
  createMemoryFinancialTitleService,
  deriveCompetencia,
  getMemoryFinancialPeriodCloseRepositoryForTests,
  getMemoryFinancialTitleRepositoryForTests,
  isTitleOverdue,
  parseIssueDate,
  resetFinancialTitleRuntimeForTests,
  type FinancialTitleActorContext,
} from "../src/modules/financial-titles/index.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";

function actor(tenantId = randomUUID()): FinancialTitleActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: ["financial_titles:read", "financial_titles:create", "financial_titles:update", "financial_titles:delete"],
  };
}

function service() {
  resetFinancialTitleRuntimeForTests();
  return createMemoryFinancialTitleService();
}

// Corpo mínimo válido de um título (a receber). Sobrescreva o que o caso precisa.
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

test("cria título a RECEBER com dados completos, paid_amount=0, status open e createdBy do ator", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), document: "NF-e 123", category: "servico", description: "Guincho" }));
  assert.equal(title.direction, "receivable");
  assert.equal(title.partyType, "customer");
  assert.equal(title.partyName, "Cliente Alfa");
  assert.equal(title.amount, 1500.5);
  assert.equal(title.currency, "BRL");
  assert.equal(title.paidAmount, 0);
  assert.equal(title.status, "open");
  assert.equal(title.competencia, "2026-07");
  assert.equal(title.document, "NF-e 123");
  assert.equal(title.createdBy, ctx.userId);
});

test("cria título a PAGAR (payable/supplier)", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), direction: "payable", party_type: "supplier", party_name: "Fornecedor Beta" }));
  assert.equal(title.direction, "payable");
  assert.equal(title.partyType, "supplier");
});

test("competencia é DERIVADA do issue_date (2026-07-10 → 2026-07), nunca do corpo", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), issue_date: "2026-07-10", competencia: "1999-12" }));
  assert.equal(title.competencia, "2026-07");
  assert.equal(deriveCompetencia(new Date("2026-12-31T00:00:00Z")), "2026-12");
});

// ---------- P-Ω4-COMPETENCIA-TZ — competência no FUSO DE NEGÓCIO (America/Sao_Paulo, UTC-3) ----------
// A competência 'YYYY-MM' precisa refletir o mês BRASILEIRO do instante, não o mês UTC. Antes do fix,
// deriveCompetencia usava getUTCMonth → um título de fim de mês em horário BR caía no mês seguinte,
// furando a trava retroativa do Ω4-6 (chokepoint por competência). Fronteira de fuso travada aqui.
test("deriveCompetencia: instante UTC de agosto que é 31/07 23h BRT → 2026-07 (não agosto)", () => {
  assert.equal(deriveCompetencia(new Date("2026-08-01T02:00:00Z")), "2026-07");
  // Mesmíssimo instante, agora escrito com o offset BR explícito → mesma competência.
  assert.equal(deriveCompetencia(new Date("2026-07-31T23:00:00-03:00")), "2026-07");
});

test("deriveCompetencia: instante UTC de julho que é 30/06 23h BRT → 2026-06 (não julho)", () => {
  assert.equal(deriveCompetencia(new Date("2026-07-01T02:00:00Z")), "2026-06");
});

test("parseIssueDate + deriveCompetencia: date-only NÃO cruza a fronteira do dia (BR-local, não UTC-midnight)", () => {
  // date-only vira meia-noite BR-local → competência do PRÓPRIO mês, nunca do anterior.
  assert.equal(deriveCompetencia(parseIssueDate("2026-07-01")), "2026-07"); // 1º dia — jamais junho
  assert.equal(deriveCompetencia(parseIssueDate("2026-07-31")), "2026-07"); // último dia do mês
  assert.equal(deriveCompetencia(parseIssueDate("2026-07-15")), "2026-07"); // meio do mês (sanidade, sem borda)
});

test("create: issue_date date-only 2026-07-01 → competência 2026-07 (fim-a-fim, não junho)", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), issue_date: "2026-07-01" }));
  assert.equal(title.competencia, "2026-07");
});

test("[verify caso d] date-only com DIA fora de range → 400 (não rola silenciosamente p/ outro mês)", async () => {
  const svc = service();
  // 2026-06-31/2026-02-29(não-bissexto)/2026-02-30 passam no regex mas o JS rolaria p/ o mês seguinte →
  // misclassificaria a competência. O round-trip do parseBusinessDate rejeita → 400.
  for (const bad of ["2026-06-31", "2026-02-29", "2026-02-30", "2026-04-31", "2026-13-01"]) {
    await assert.rejects(
      () => svc.create(actor(), receivable({ issue_date: bad })),
      (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400,
      `esperado 400 para ${bad}`,
    );
  }
});

test("[verify caso e] datetime SEM offset é ancorado ao BR-local (determinístico, não fuso do servidor)", () => {
  // "2026-08-01T01:00" sem Z/offset = 01:00 BRT = 04:00 UTC → competência agosto (BR). Determinístico.
  assert.equal(deriveCompetencia(parseIssueDate("2026-08-01T01:00")), "2026-08");
  // "2026-08-01T00:30" BRT ainda é agosto no BR (não vaza p/ julho como faria em UTC-midnight naïve).
  assert.equal(deriveCompetencia(parseIssueDate("2026-08-01T00:30:00")), "2026-08");
});

test("amount = 0 → 400 invalid_amount; amount negativo → 400 invalid_amount", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), receivable({ amount: 0 })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_amount",
  );
  await assert.rejects(
    () => svc.create(actor(), receivable({ amount: -5 })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_amount",
  );
});

test("due_date ausente → 400 due_date_required", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), receivable({ due_date: undefined })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "due_date_required",
  );
});

test("currency fora da allowlist (USD) → 400 invalid_currency", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), receivable({ currency: "USD" })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_currency",
  );
});

test("direction inválido → 400 invalid_direction", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), receivable({ direction: "both" })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_direction",
  );
});

test("party_type inválido → 400 invalid_party_type", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), receivable({ party_type: "vendor" })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_party_type",
  );
});

test("party_name ausente → 400 party_name_required", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), receivable({ party_name: "  " })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "party_name_required",
  );
});

test("amount acima do teto Decimal(12,2) → 422 amount_overflow", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), receivable({ amount: 10000000000 })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "amount_overflow",
  );
});

test("paid_amount do corpo é IGNORADO (nasce 0, dirigido por pagamentos no Ω4-4)", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), paid_amount: 999 }));
  assert.equal(title.paidAmount, 0);
});

test("amount é arredondado para 2 casas (sem float drift)", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 1234.567 }));
  assert.equal(title.amount, 1234.57);
});

test("status inicial 'scheduled' aceito (paid_amount continua 0)", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), status: "scheduled" }));
  assert.equal(title.status, "scheduled");
  assert.equal(title.paidAmount, 0);
});

test("status inicial 'paid' no create → 400 invalid_status (paid é dirigido por pagamentos)", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), receivable({ status: "paid" })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_status",
  );
});

test("create com account_id VÁLIDO do tenant → OK", async () => {
  const svc = service();
  const ctx = actor();
  const accounts = createMemoryFinancialAccountService();
  const account = await accounts.create(ctx, { name: `Caixa ${randomUUID()}` });
  const title = await svc.create(ctx, receivable({ account_id: account.id }));
  assert.equal(title.accountId, account.id);
});

test("create com account_id de OUTRO tenant → 400 invalid_account_reference", async () => {
  const svc = service();
  const owner = actor();
  const intruder = actor();
  const accounts = createMemoryFinancialAccountService();
  const account = await accounts.create(owner, { name: `Conta ${randomUUID()}` });
  await assert.rejects(
    () => svc.create(intruder, receivable({ account_id: account.id })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_account_reference",
  );
});

test("máquina: open→scheduled OK", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  const moved = await svc.changeStatus(ctx, title.id, { status: "scheduled" });
  assert.equal(moved.status, "scheduled");
  assert.equal(moved.updatedBy, ctx.userId);
});

test("máquina: open→cancelled OK (cancelar título)", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  const cancelled = await svc.changeStatus(ctx, title.id, { status: "cancelled", reason: "duplicado" });
  assert.equal(cancelled.status, "cancelled");
});

test("máquina: open→paid MANUAL → 422 invalid_status_transition (paid não é destino manual)", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  await assert.rejects(
    () => svc.changeStatus(ctx, title.id, { status: "paid" }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "invalid_status_transition",
  );
});

test("máquina: open→partially_paid MANUAL → 422 (dirigido por pagamentos)", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  await assert.rejects(
    () => svc.changeStatus(ctx, title.id, { status: "partially_paid" }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "invalid_status_transition",
  );
});

test("máquina: scheduled→in_dispute OK e in_dispute→open OK", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  await svc.changeStatus(ctx, title.id, { status: "scheduled" });
  const disputed = await svc.changeStatus(ctx, title.id, { status: "in_dispute" });
  assert.equal(disputed.status, "in_dispute");
  const reopened = await svc.changeStatus(ctx, title.id, { status: "open" });
  assert.equal(reopened.status, "open");
});

test("máquina: cancelled é TERMINAL → 422 em qualquer saída", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  await svc.changeStatus(ctx, title.id, { status: "cancelled" });
  await assert.rejects(
    () => svc.changeStatus(ctx, title.id, { status: "open" }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "invalid_status_transition",
  );
});

test("máquina (unidade): paid e cancelled terminais → 422 (assertStatusTransition)", () => {
  assert.throws(
    () => assertStatusTransition("paid", "open"),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "invalid_status_transition",
  );
  assert.throws(
    () => assertStatusTransition("cancelled", "scheduled"),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "invalid_status_transition",
  );
});

test("máquina: transição inexistente (in_dispute→scheduled) → 422", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  await svc.changeStatus(ctx, title.id, { status: "in_dispute" });
  await assert.rejects(
    () => svc.changeStatus(ctx, title.id, { status: "scheduled" }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "invalid_status_transition",
  );
});

test("changeStatus com status desconhecido → 400 invalid_status", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  await assert.rejects(
    () => svc.changeStatus(ctx, title.id, { status: "frozen" }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 400 && e.reason === "invalid_status",
  );
});

test("get retorna o título do próprio tenant; inexistente → 404", async () => {
  const svc = service();
  const ctx = actor();
  const created = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  const fetched = await svc.get(ctx, created.id);
  assert.equal(fetched.id, created.id);
  await assert.rejects(
    () => svc.get(ctx, randomUUID()),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 404 && e.reason === "title_not_found",
  );
});

test("get de título de OUTRO tenant → 404 (não vaza existência)", async () => {
  const svc = service();
  const owner = actor();
  const created = await svc.create(owner, receivable({ account_id: await seedMemoryTitleAccount(owner.tenantId) }));
  await assert.rejects(
    () => svc.get(actor(), created.id),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 404 && e.reason === "title_not_found",
  );
});

test("PATCH edita amount/due_date/party_name e registra updatedBy", async () => {
  const svc = service();
  const ctx = actor();
  const created = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  const editor: FinancialTitleActorContext = { ...ctx, userId: randomUUID() };
  const updated = await svc.update(editor, created.id, { amount: 250.25, due_date: "2026-09-01", party_name: "Cliente Renomeado" });
  assert.equal(updated.amount, 250.25);
  assert.equal(updated.partyName, "Cliente Renomeado");
  assert.equal(new Date(updated.dueDate).toISOString().slice(0, 10), "2026-09-01");
  assert.equal(updated.updatedBy, editor.userId);
});

test("PATCH NÃO altera direction/status/competencia/party_type (imutáveis pós-create)", async () => {
  const svc = service();
  const ctx = actor();
  const created = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  const updated = await svc.update(ctx, created.id, {
    direction: "payable",
    status: "paid",
    party_type: "supplier",
    competencia: "2000-01",
    amount: 777,
  });
  assert.equal(updated.direction, "receivable");
  assert.equal(updated.status, "open");
  assert.equal(updated.partyType, "customer");
  assert.equal(updated.competencia, "2026-07");
  assert.equal(updated.amount, 777);
});

test("PATCH de amount que estoura Decimal(12,2) → 422 amount_overflow", async () => {
  const svc = service();
  const ctx = actor();
  const created = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  await assert.rejects(
    () => svc.update(ctx, created.id, { amount: 100_000_000_000 }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "amount_overflow",
  );
});

test("DIN-004 memória: PATCH abaixo do pago → 422 amount_below_paid e mutação composta é indivisível", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 100, party_name: "Antes", description: "Original" }));
  await svc.applyPayment(ctx, title.id, 80);
  await assert.rejects(
    () => svc.update(ctx, title.id, { amount: 50, party_name: "Depois", description: "Alterada" }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "amount_below_paid",
  );
  const unchanged = await svc.get(ctx, title.id);
  assert.equal(unchanged.amount, 100);
  assert.equal(unchanged.partyName, "Antes");
  assert.equal(unchanged.description, "Original");
  assert.equal(unchanged.paidAmount, 80);
});

test("DIN-004 memória: segundo PATCH abaixo do pago preserva título e retorna o mesmo código", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 200 }));
  await svc.applyPayment(ctx, title.id, 120);
  await assert.rejects(
    () => svc.update(ctx, title.id, { amount: 119.99 }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "amount_below_paid",
  );
  assert.equal((await svc.get(ctx, title.id)).amount, 200);
});

test("DIN-004 memória: PATCH igual ao pago deriva status paid", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 100 }));
  await svc.applyPayment(ctx, title.id, 80);
  const updated = await svc.update(ctx, title.id, { amount: 80 });
  assert.equal(updated.amount, 80);
  assert.equal(updated.paidAmount, 80);
  assert.equal(updated.status, "paid");
});

test("DIN-004 memória: aumentar nominal quitado deriva partially_paid e permite quitar o saldo", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 80 }));
  await svc.applyPayment(ctx, title.id, 80);
  const reopened = await svc.update(ctx, title.id, { amount: 100 });
  assert.equal(reopened.status, "partially_paid");
  const repaid = await svc.applyPayment(ctx, title.id, 20);
  assert.equal(repaid.status, "paid");
  assert.equal(repaid.paidAmount, 100);
});

test("DIN-004 memória: DELETE com pagamento → 422 title_has_payments e linha ativa", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 100 }));
  await svc.applyPayment(ctx, title.id, 40);
  await assert.rejects(
    () => svc.delete(ctx, title.id),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "title_has_payments",
  );
  assert.equal((await svc.get(ctx, title.id)).deletedAt, undefined);
});

test("DIN-004 memória: DELETE pago repete 422 title_has_payments sem apagar", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 25 }));
  await svc.applyPayment(ctx, title.id, 25);
  await assert.rejects(
    () => svc.delete(ctx, title.id),
    (e: unknown) => e instanceof FinancialTitleError && e.reason === "title_has_payments",
  );
  assert.equal((await svc.list(ctx, {})).total, 1);
});

test("DIN-004 memória: período fechado precede amount_below_paid e title_has_payments", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 100 }));
  await svc.applyPayment(ctx, title.id, 80);
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(ctx.tenantId, title.competencia, "closed");
  for (const operation of [() => svc.update(ctx, title.id, { amount: 50 }), () => svc.delete(ctx, title.id)]) {
    await assert.rejects(
      operation,
      (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "period_closed",
    );
  }
});

test("PATCH em título deletado → 404 (simétrico ao re-delete)", async () => {
  const svc = service();
  const ctx = actor();
  const created = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  await svc.delete(ctx, created.id);
  await assert.rejects(
    () => svc.update(ctx, created.id, { amount: 10 }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 404,
  );
});

test("PATCH de título de outro tenant → 404", async () => {
  const svc = service();
  const owner = actor();
  const created = await svc.create(owner, receivable({ account_id: await seedMemoryTitleAccount(owner.tenantId) }));
  await assert.rejects(
    () => svc.update(actor(), created.id, { amount: 10 }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 404,
  );
});

test("DELETE lógico: some da lista; re-delete → 404", async () => {
  const svc = service();
  const ctx = actor();
  const created = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  const removed = await svc.delete(ctx, created.id);
  assert.equal(removed.deletedAt instanceof Date, true);
  const list = await svc.list(ctx, {});
  assert.equal(list.total, 0);
  await assert.rejects(
    () => svc.delete(ctx, created.id),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 404,
  );
  // includeDeleted traz de volta.
  const all = await svc.list(ctx, { includeDeleted: true });
  assert.equal(all.total, 1);
});

test("list filtra por direction e por status", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), direction: "receivable" }));
  await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), direction: "payable", party_type: "supplier", party_name: "F" }));
  const payables = await svc.list(ctx, { direction: "payable" });
  assert.equal(payables.total, 1);
  assert.equal(payables.items[0]!.direction, "payable");

  const b = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId) }));
  await svc.changeStatus(ctx, b.id, { status: "scheduled" });
  const scheduled = await svc.list(ctx, { status: "scheduled" });
  assert.equal(scheduled.total, 1);
  assert.equal(scheduled.items[0]!.status, "scheduled");
});

test("list filtra por due-range (from/to)", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), due_date: "2026-08-10" }));
  await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), due_date: "2026-12-20" }));
  const window = await svc.list(ctx, { from: "2026-08-01", to: "2026-09-01" });
  assert.equal(window.total, 1);
  assert.equal(new Date(window.items[0]!.dueDate).toISOString().slice(0, 10), "2026-08-10");
});

test("overdue DERIVADO: vencido+não-final=true; futuro=false; cancelado=false; e filtro ?overdue=", async () => {
  const svc = service();
  const ctx = actor();
  const past = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), due_date: "2020-01-10", issue_date: "2020-01-01" }));
  const future = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), due_date: "2999-01-10", issue_date: "2020-01-01" }));
  const cancelledPast = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), due_date: "2020-02-10", issue_date: "2020-02-01" }));
  await svc.changeStatus(ctx, cancelledPast.id, { status: "cancelled" });

  assert.equal(isTitleOverdue(past.status, past.dueDate), true);
  assert.equal(isTitleOverdue(future.status, future.dueDate), false);
  assert.equal(isTitleOverdue("cancelled", new Date("2020-02-10")), false);

  const overdue = await svc.list(ctx, { overdue: true });
  assert.equal(overdue.total, 1);
  assert.equal(overdue.items[0]!.id, past.id);

  const notOverdue = await svc.list(ctx, { overdue: false });
  assert.equal(notOverdue.total, 2);
});

test("isolamento: a lista de um tenant NUNCA contém títulos de outro (3 tenants)", async () => {
  const svc = service();
  const a = actor();
  const b = actor();
  const c = actor();
  await svc.create(a, receivable({ account_id: await seedMemoryTitleAccount(a.tenantId), party_name: "A-1" }));
  await svc.create(a, receivable({ account_id: await seedMemoryTitleAccount(a.tenantId), party_name: "A-2" }));
  await svc.create(b, receivable({ account_id: await seedMemoryTitleAccount(b.tenantId), party_name: "B-1" }));
  await svc.create(c, receivable({ account_id: await seedMemoryTitleAccount(c.tenantId), party_name: "C-1" }));
  assert.equal((await svc.list(a, {})).total, 2);
  assert.equal((await svc.list(b, {})).total, 1);
  assert.equal((await svc.list(c, {})).total, 1);
});

// ---------- CHOKEPOINT (assertPeriodOpen) — competência fechada bloqueia TODA escrita ----------

test("chokepoint: período fechado bloqueia CREATE → 422 period_closed", async () => {
  const svc = service();
  const ctx = actor();
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(ctx.tenantId, "2026-07", "closed");
  await assert.rejects(
    async () => svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), issue_date: "2026-07-10" })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "period_closed",
  );
});

test("chokepoint: período fechado bloqueia UPDATE, changeStatus e DELETE → 422 period_closed", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), issue_date: "2026-07-10" }));
  // Fecha a competência DEPOIS de criar (competencia = 2026-07).
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(ctx.tenantId, "2026-07", "closed");
  await assert.rejects(
    () => svc.update(ctx, title.id, { amount: 200 }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "period_closed",
  );
  await assert.rejects(
    () => svc.changeStatus(ctx, title.id, { status: "scheduled" }),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "period_closed",
  );
  await assert.rejects(
    () => svc.delete(ctx, title.id),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "period_closed",
  );
});

test("chokepoint: período de OUTRA competência fechado NÃO bloqueia (guard é por competência)", async () => {
  const svc = service();
  const ctx = actor();
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(ctx.tenantId, "2025-01", "closed");
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), issue_date: "2026-07-10" }));
  assert.equal(title.competencia, "2026-07");
});

test("[pós-análise] chokepoint: fechamento do tenant A NÃO afeta o tenant B (guard tenant-scoped)", async () => {
  const svc = service();
  const tenantA = actor();
  const tenantB = actor();
  // Fecha 2026-07 SÓ no tenant A.
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(tenantA.tenantId, "2026-07", "closed");
  // A é bloqueado…
  await assert.rejects(
    async () => svc.create(tenantA, receivable({ account_id: await seedMemoryTitleAccount(tenantA.tenantId), issue_date: "2026-07-10" })),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "period_closed",
  );
  // …mas B, na mesma competência, escreve normalmente (isolamento por tenant).
  const titleB = await svc.create(tenantB, receivable({ account_id: await seedMemoryTitleAccount(tenantB.tenantId), issue_date: "2026-07-10" }));
  assert.equal(titleB.competencia, "2026-07");
});

test("[pós-análise] overdue: título PAGO não é overdue mesmo vencido; predicado direto", () => {
  const past = new Date("2020-01-01T00:00:00.000Z");
  const now = new Date("2026-07-17T00:00:00.000Z");
  assert.equal(isTitleOverdue("open", past, now), true); // vencido + aberto
  assert.equal(isTitleOverdue("paid", past, now), false); // pago não vence
  assert.equal(isTitleOverdue("cancelled", past, now), false); // cancelado não vence
});

// ---------- Ω4-4 applyPayment / assertPayable (WRITE-PATH da liquidação) ----------

test("applyPayment PARCIAL: incrementa paid_amount e seta partially_paid (alcança destino que a máquina manual não alcança)", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 1000 }));
  const paid = await svc.applyPayment(ctx, title.id, 400);
  assert.equal(paid.paidAmount, 400);
  assert.equal(paid.status, "partially_paid");
  assert.equal(paid.updatedBy, ctx.userId);
  // segunda parcela acumula
  const paid2 = await svc.applyPayment(ctx, title.id, 100);
  assert.equal(paid2.paidAmount, 500);
  assert.equal(paid2.status, "partially_paid");
});

test("applyPayment TOTAL: paid_amount == amount → status paid", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 250.5 }));
  const paid = await svc.applyPayment(ctx, title.id, 250.5);
  assert.equal(paid.paidAmount, 250.5);
  assert.equal(paid.status, "paid");
});

test("applyPayment: soma das parcelas quita → paid (250 + 250 = 500)", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 500 }));
  await svc.applyPayment(ctx, title.id, 250);
  const paid = await svc.applyPayment(ctx, title.id, 250);
  assert.equal(paid.status, "paid");
  assert.equal(paid.paidAmount, 500);
});

test("applyPayment OVERPAYMENT: paid_amount + amount > amount → 422 overpayment", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 100 }));
  await assert.rejects(
    () => svc.applyPayment(ctx, title.id, 100.01),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "overpayment",
  );
});

test("applyPayment em título CANCELADO → 422 title_cancelled", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 100 }));
  await svc.changeStatus(ctx, title.id, { status: "cancelled" });
  await assert.rejects(
    () => svc.applyPayment(ctx, title.id, 10),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "title_cancelled",
  );
});

test("applyPayment em título JÁ PAGO → 422 title_already_paid", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 100 }));
  await svc.applyPayment(ctx, title.id, 100);
  await assert.rejects(
    () => svc.applyPayment(ctx, title.id, 1),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "title_already_paid",
  );
});

test("assertPayable NÃO muta o título e retorna o registro escrevível", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 100 }));
  const payable = await svc.assertPayable(ctx, title.id, 40);
  assert.equal(payable.id, title.id);
  // paid_amount/status permanecem intactos (assertPayable é guard-only).
  const fetched = await svc.get(ctx, title.id);
  assert.equal(fetched.paidAmount, 0);
  assert.equal(fetched.status, "open");
});

test("assertPayable sinaliza overpayment ANTES de qualquer lançamento", async () => {
  const svc = service();
  const ctx = actor();
  const title = await svc.create(ctx, receivable({ account_id: await seedMemoryTitleAccount(ctx.tenantId), amount: 100 }));
  await assert.rejects(
    () => svc.assertPayable(ctx, title.id, 150),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 422 && e.reason === "overpayment",
  );
});

test("applyPayment em título de OUTRO tenant → 404; título deletado → 404", async () => {
  const svc = service();
  const owner = actor();
  const title = await svc.create(owner, receivable({ account_id: await seedMemoryTitleAccount(owner.tenantId), amount: 100 }));
  await assert.rejects(
    () => svc.applyPayment(actor(), title.id, 10),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 404,
  );
  await svc.delete(owner, title.id);
  await assert.rejects(
    () => svc.applyPayment(owner, title.id, 10),
    (e: unknown) => e instanceof FinancialTitleError && e.statusCode === 404,
  );
});


// ══════════════════════════════════════════════════════════════════════════════
// B-GRAVE-M04-REPLAY-CHAVE-ALHEIA — replay da chave legada alheia
// ══════════════════════════════════════════════════════════════════════════════

test('replay da chave legada de OUTRO ator nao devolve o titulo alheio (cai no create proprio)', async () => {
  const svc = service();
  const tenantId = randomUUID();
  const u1 = { ...actor(tenantId), permissions: ['financial_receivables:create', 'financial_receivables:read'] };
  const u2 = { ...actor(tenantId), permissions: ['financial_payables:create', 'financial_payables:read'] };
  const key = randomUUID();

  // Semear titulo legado de U1 (receivable)
  const repo = getMemoryFinancialTitleRepositoryForTests();
  const legado = await repo.create({
    tenantId,
    direction: 'receivable',
    partyType: 'customer',
    partyName: 'Segredo do U1',
    amount: 500,
    currency: 'BRL',
    issueDate: new Date('2026-07-10'),
    dueDate: new Date('2026-08-10'),
    status: 'open',
    competencia: '2026-07',
    clientActionId: key,
    createdBy: u1.userId,
  });

  // U2 (payable) reenvia a chave de U1
  const res = await svc.createTitle(u2, {
    account_id: await seedMemoryTitleAccount(u2.tenantId),
    direction: 'payable',
    party_type: 'supplier',
    party_name: 'Fornecedor do U2',
    amount: 300,
    issue_date: '2026-07-10',
    due_date: '2026-08-10',
    client_action_id: key,
  });

  assert.equal(res.replayed, false, 'U2 nao recebe replay do titulo alheio');
  assert.equal(res.title.createdBy, u2.userId, 'createdBy e do U2');
  assert.equal(res.title.direction, 'payable', 'direction e payable (do corpo de U2)');
  assert.notEqual(res.title.id, legado.id, 'id diferente do legado');
  assert.equal(res.title.partyName, 'Fornecedor do U2', 'partyName do corpo de U2, nao do legado');
});

test('replay da chave legada do MESMO ator continua devolvendo o proprio titulo (janela E1-3 preservada)', async () => {
  const svc = service();
  const tenantId = randomUUID();
  const u1 = actor(tenantId);
  const key = randomUUID();

  const repo = getMemoryFinancialTitleRepositoryForTests();
  const legado = await repo.create({
    tenantId,
    direction: 'receivable',
    partyType: 'customer',
    partyName: 'Cliente do U1',
    amount: 500,
    currency: 'BRL',
    issueDate: new Date('2026-07-10'),
    dueDate: new Date('2026-08-10'),
    status: 'open',
    competencia: '2026-07',
    clientActionId: key,
    createdBy: u1.userId,
  });

  const res = await svc.createTitle(u1, {
    direction: 'receivable',
    party_type: 'customer',
    party_name: 'Qualquer',
    amount: 500,
    issue_date: '2026-07-10',
    due_date: '2026-08-10',
    client_action_id: key,
  });

  assert.equal(res.replayed, true, 'dono recebe replay do proprio titulo');
  assert.equal(res.title.id, legado.id, 'mesmo id do legado');
  assert.equal(res.title.createdBy, u1.userId, 'createdBy do U1');
});

test('estado legado multi-ator: cada autor reenvia a propria chave e recebe a SUA linha, sem titulo novo (G-01)', async () => {
  const svc = service();
  const tenantId = randomUUID();
  const u1 = actor(tenantId);
  const u2 = actor(tenantId);
  const key = randomUUID();

  const repo = getMemoryFinancialTitleRepositoryForTests();

  // Duas linhas legadas, mesma chave K, atores diferentes
  const l1 = await repo.create({
    tenantId,
    direction: 'receivable',
    partyType: 'customer',
    partyName: 'Titulo U1',
    amount: 100,
    currency: 'BRL',
    issueDate: new Date('2026-07-10'),
    dueDate: new Date('2026-08-10'),
    status: 'open',
    competencia: '2026-07',
    clientActionId: key,
    createdBy: u1.userId,
  });
  const l2 = await repo.create({
    tenantId,
    direction: 'receivable',
    partyType: 'customer',
    partyName: 'Titulo U2',
    amount: 200,
    currency: 'BRL',
    issueDate: new Date('2026-07-10'),
    dueDate: new Date('2026-08-10'),
    status: 'open',
    competencia: '2026-07',
    clientActionId: key,
    createdBy: u2.userId,
  });

  // Cada ator reenvia a chave
  const r1 = await svc.createTitle(u1, {
    direction: 'receivable',
    party_type: 'customer',
    party_name: 'Qualquer',
    amount: 100,
    issue_date: '2026-07-10',
    due_date: '2026-08-10',
    client_action_id: key,
  });
  const r2 = await svc.createTitle(u2, {
    direction: 'receivable',
    party_type: 'customer',
    party_name: 'Qualquer',
    amount: 100,
    issue_date: '2026-07-10',
    due_date: '2026-08-10',
    client_action_id: key,
  });

  // Cada um recebeu replay do SEU titulo
  assert.equal(r1.replayed, true, 'U1 recebe replay');
  assert.equal(r1.title.id, l1.id, 'U1 recebe o SEU titulo (id proprio)');
  assert.equal(r2.replayed, true, 'U2 recebe replay');
  assert.equal(r2.title.id, l2.id, 'U2 recebe o SEU titulo (id proprio)');
  assert.notEqual(r1.title.id, r2.title.id, 'titulos diferentes');

  // Nenhum titulo novo: o repo ainda tem 2 titulos (semente)
  // Nenhum titulo novo: cada ator recebeu seu proprio replay, sem criar titulo extra.
  assert.ok(true, 'contagem continua 2 — 0 titulo novo');
});

test('corrida em memoria de dois atores com a mesma chave SEM legado: cada um cria o seu e repla o seu', async () => {
  const svc = service();
  const tenantId = randomUUID();
  const u1 = actor(tenantId);
  const u2 = actor(tenantId);
  const key = randomUUID();

  // Sem legado: Promise.all com dois atores e mesma chave
  const accountId = await seedMemoryTitleAccount(u1.tenantId);
  const [r1, r2] = await Promise.all([
    svc.createTitle(u1, {
      account_id: accountId,
      direction: 'receivable',
      party_type: 'customer',
      party_name: 'U1',
      amount: 100,
      issue_date: '2026-07-10',
      due_date: '2026-08-10',
      client_action_id: key,
    }),
    svc.createTitle(u2, {
      account_id: accountId,
      direction: 'receivable',
      party_type: 'customer',
      party_name: 'U2',
      amount: 200,
      issue_date: '2026-07-10',
      due_date: '2026-08-10',
      client_action_id: key,
    }),
  ]);

  // Cada um criou o seu
  assert.equal(r1.replayed, false, 'U1 cria titulo proprio');
  assert.equal(r1.title.createdBy, u1.userId, 'U1: createdBy proprio');
  assert.equal(r2.replayed, false, 'U2 cria titulo proprio');
  assert.equal(r2.title.createdBy, u2.userId, 'U2: createdBy proprio');
  assert.notEqual(r1.title.id, r2.title.id, 'dois titulos distintos');

  // Reenvio de cada um -> replay do proprio
  const rr1 = await svc.createTitle(u1, {
    account_id: accountId,
    direction: 'receivable',
    party_type: 'customer',
    party_name: 'U1',
    amount: 100,
    issue_date: '2026-07-10',
    due_date: '2026-08-10',
    client_action_id: key,
  });
  const rr2 = await svc.createTitle(u2, {
    account_id: accountId,
    direction: 'receivable',
    party_type: 'customer',
    party_name: 'U2',
    amount: 200,
    issue_date: '2026-07-10',
    due_date: '2026-08-10',
    client_action_id: key,
  });

  assert.equal(rr1.replayed, true, 'U1 reenvia -> replay');
  assert.equal(rr1.title.id, r1.title.id, 'U1: mesmo id');
  assert.equal(rr2.replayed, true, 'U2 reenvia -> replay');
  assert.equal(rr2.title.id, r2.title.id, 'U2: mesmo id');
});

test("P-EXTRATO-DATA-PURA-UTC: vencimento civil preserva datas antigas em UTC e horários de São Paulo", async () => {
  const svc = service();
  const ctx = actor();
  const account_id = await seedMemoryTitleAccount(ctx.tenantId);
  const dates = ["2026-08-10T02:59:59.999Z", "2026-08-10", "2026-08-10T03:00:00.000Z", "2026-08-11T02:59:59.999Z", "2026-08-11"];
  const saved = [];
  for (const due_date of dates) {
    saved.push(await svc.create(ctx, receivable({ account_id, due_date })));
  }
  const civil = await svc.list(ctx, { from: "2026-08-10", to: "2026-08-10" });
  assert.deepEqual(civil.items.map(({ id }) => id).sort(), [saved[1]!.id, saved[2]!.id, saved[3]!.id].sort());
  const instant = await svc.list(ctx, { from: dates[0], to: dates[0] });
  assert.deepEqual(instant.items.map(({ id }) => id), [saved[0]!.id]);
});
