import assert from "node:assert/strict";
import test from "node:test";
import { CashOutPaymentService } from "../src/modules/financial-cash-sessions/cash-out-payment.service.js";

const actor = { tenantId: "tenant", userId: "author", roles: [], permissions: [] } as const;
const session = { id: "session", tenantId: "tenant", yardId: "yard", accountId: "account", status: "open" as const, openingAmountCents: 10000n, openedBy: "author", openedAt: new Date() };
const request = { id: "request", status: "paid", entryId: "entry", cashSessionId: "session", yardId: "yard", requestedBy: "author", requestedAt: new Date(), input: { kind: "withdrawal" as const, amountCents: 2000, destination: "Banco", responsibleName: "Pessoa", clientActionId: "action" } };

function harness(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  let committed = false;
  const ctx = {
    lockCashOutLimit: async () => { calls.push("limit-lock"); },
    lockActorScope: async () => { calls.push("actor-lock"); },
    lockFinancialPeriod: async () => { calls.push("period-lock"); },
    findCashOutById: async () => request,
    canAccessYard: async () => true,
    findOpenForUpdate: async () => { calls.push("session-lock"); return session; },
    lockYardForCashOut: async () => { calls.push("yard-lock"); },
    findCashOutForUpdate: async () => { calls.push("request-lock"); return request; },
    reverseCashOutEntry: async (_tenant: string, _session: unknown, _request: string, _entry: string, user: string, reason: string) => { calls.push(`counter:${user}:${reason}`); return "counter"; },
    markCashOutReversed: async (_tenant: string, id: string) => { calls.push("cancel"); return { id, status: "cancelled", entryId: "entry" }; },
    ...overrides,
  };
  const uow = { run: async (_tenant: string, work: (tx: typeof ctx) => Promise<unknown>) => { calls.push("begin"); const result = await work(ctx); committed = true; calls.push("commit"); return result; } };
  return { service: new CashOutPaymentService(uow as never), calls, committed: () => committed };
}
const reason = (value: unknown, expected: string) => (value as { reason?: string }).reason === expected;

test("estorno do balcão usa a mesma unidade e registra autor, motivo e cancelamento", async () => {
  const { service, calls, committed } = harness();
  const result = await service.reverse(actor, "request", { reason: "  Correção da despesa  " });
  assert.equal(result.status, "cancelled");
  assert.equal(result.counterEntryId, "counter");
  assert.ok(committed());
  assert.deepEqual(calls, ["begin", "limit-lock", "actor-lock", "period-lock", "session-lock", "yard-lock", "request-lock", "counter:author:Correção da despesa", "cancel", "commit"]);
});

test("estorno exige motivo 3–500 e não inicia transação inválida", async () => {
  for (const body of [{}, { reason: "  " }, { reason: "ab" }, { reason: "x".repeat(501) }, { reason: "válido", user_id: "outro" }]) {
    const { service, calls } = harness();
    await assert.rejects(service.reverse(actor, "request", body), (error) => reason(error, "cash_out_reason_invalid"));
    assert.deepEqual(calls, []);
  }
});

test("estorno exige mesmo caixa aberto e acesso ao pátio", async () => {
  const closed = harness({ findOpenForUpdate: async () => undefined });
  await assert.rejects(closed.service.reverse(actor, "request", { reason: "Correção" }), (error) => reason(error, "cash_session_closed"));
  assert.ok(!closed.calls.includes("cancel"));
  const hidden = harness({ canAccessYard: async () => false });
  await assert.rejects(hidden.service.reverse(actor, "request", { reason: "Correção" }), (error) => reason(error, "cash_out_not_found"));
  assert.ok(!hidden.calls.includes("cancel"));
});

test("estorno de saída alheia exige permissão efetiva de gestor", async () => {
  const other = { ...actor, userId: "other" };
  const denied = harness();
  await assert.rejects(denied.service.reverse(other, "request", { reason: "Correção" }), (error) => reason(error, "cash_out_reverse_forbidden"));
  assert.ok(!denied.calls.includes("cancel"));
  const manager = harness();
  const authorized = { ...other, permissions: ["charging:cash_out_approve"] } as never;
  assert.equal((await manager.service.reverse(authorized, "request", { reason: "Correção" })).status, "cancelled");
  const explicitlyDenied = harness();
  const deniedManager = { ...other, permissions: ["charging:cash_out_approve"], deniedPermissions: ["charging:cash_out_approve"] } as never;
  await assert.rejects(explicitlyDenied.service.reverse(deniedManager, "request", { reason: "Correção" }), (error) => reason(error, "cash_out_reverse_forbidden"));
});

test("pedido já cancelado e falha ao cancelar não confirmam novo dinheiro", async () => {
  const already = harness({ findCashOutForUpdate: async () => ({ ...request, status: "cancelled" }) });
  await assert.rejects(already.service.reverse(actor, "request", { reason: "Correção" }), (error) => reason(error, "already_reversed"));
  assert.ok(!already.calls.some((call) => call.startsWith("counter:")));
  const failure = harness({ markCashOutReversed: async () => { throw new Error("cancel failed"); } });
  await assert.rejects(failure.service.reverse(actor, "request", { reason: "Correção" }), /cancel failed/);
  assert.equal(failure.committed(), false);
});

test("adaptador Prisma usa o INSERT financeiro com sessão e trilha da saída", async () => {
  const { PrismaCashOutPaymentUow } = await import("../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js");
  const now = new Date("2026-12-25T12:00:00Z");
  let written: Record<string, unknown> | undefined;
  let update: Record<string, unknown> | undefined;
  const locks: string[] = [];
  const original = {
    id: "entry", tenant_id: "tenant", account_id: "account", title_id: null, yard_id: "yard",
    settlement_batch_id: null, cash_session_id: "session", cash_out_request_id: "request", direction: "out",
    amount: "20.00", currency: "BRL", payment_method: "cash", category: null, financial_category_id: null,
    occurred_at: now, competencia: "2026-12", description: null, reversal_of: null, reconciled: false,
    divergence_type: null, reconciliation_ref: null, reconciled_at: null, reconciled_by: null, client_action_id: null,
    created_by: "author", updated_by: "author", created_at: now, updated_at: now, deleted_at: null,
  };
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (query: TemplateStringsArray | { sql: string }) => {
      const sql = Array.isArray(query) ? query.join("?") : (query as { sql: string }).sql;
      if (sql.includes("financial_accounts")) { locks.push("account"); return [{ id: "account", is_active: true, currency: "BRL" }]; }
      if (sql.includes("financial_entries")) { locks.push("entry"); return [{ id: "entry" }]; }
      throw new Error(`consulta inesperada: ${sql}`);
    },
    financialPeriodClose: { findFirst: async () => null },
    financialEntry: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => where.reversal_of ? null : original,
      create: async ({ data }: { data: Record<string, unknown> }) => { written = data; return { ...original, ...data, id: "counter" }; },
    },
    cashOutRequest: {
      updateMany: async (args: Record<string, unknown>) => { update = args; return { count: 1 }; },
      findUniqueOrThrow: async () => ({ id: "request", status: "cancelled", entry_id: "entry", requested_by: "author", cash_session_id: "session" }),
    },
  };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) };
  const uow = new PrismaCashOutPaymentUow(client as never);
  await uow.run("tenant", async (ctx) => {
    const counter = await ctx.reverseCashOutEntry("tenant", session, "request", "entry", "author", "Correção", now);
    assert.equal(counter, "counter");
    assert.equal((await ctx.markCashOutReversed("tenant", "request", "entry")).status, "cancelled");
  });
  assert.ok(locks.indexOf("entry") < locks.indexOf("account"));
  assert.equal(written?.cash_session_id, "session");
  assert.equal(written?.cash_out_request_id, null);
  assert.equal(written?.direction, "in");
  assert.equal(written?.payment_method, "cash");
  assert.equal(written?.amount, 20);
  assert.equal(written?.reversal_of, "entry");
  assert.equal(written?.created_by, "author");
  assert.equal(written?.description, "Estorno de lançamento. Motivo: Correção");
  assert.deepEqual(update, { where: { tenant_id: "tenant", id: "request", entry_id: "entry", status: "paid", deleted_at: null }, data: { status: "cancelled" } });
  original.cash_session_id = "outra-sessao";
  written = undefined;
  await assert.rejects(
    uow.run("tenant", (ctx) => ctx.reverseCashOutEntry("tenant", session, "request", "entry", "author", "Correção", now)),
    (error) => reason(error, "cash_session_closed"),
  );
  assert.equal(written, undefined);
  original.cash_session_id = "session";
  original.cash_out_request_id = "outra-saida";
  await assert.rejects(
    uow.run("tenant", (ctx) => ctx.reverseCashOutEntry("tenant", session, "request", "entry", "author", "Correção", now)),
    (error) => reason(error, "cash_out_entry_mismatch"),
  );
  assert.equal(written, undefined);
});

test("repositório recusa saída sem saldo depois de travar a sessão", async () => {
  const { PrismaFinancialEntryRepository } = await import("../src/modules/financial-entries/financial-entry-prisma.repository.js");
  const calls: string[] = [];
  const tx = {
    $queryRaw: async (query: TemplateStringsArray | { sql: string }) => {
      const sql = Array.isArray(query) ? query.join("?") : (query as { sql: string }).sql;
      if (sql.includes("FOR UPDATE")) { calls.push("session-lock"); return [{ id: "session", account_id: "account" }]; }
      if (sql.includes("opening_amount")) { calls.push("balance"); return [{ insufficient: true }]; }
      throw new Error(`consulta inesperada: ${sql}`);
    },
    financialEntry: { create: async () => { calls.push("insert"); throw new Error("não deveria gravar"); } },
  };
  const repo = new PrismaFinancialEntryRepository(tx as never);
  await assert.rejects(repo.create({ tenantId: "tenant", accountId: "account", yardId: "yard", direction: "out", amount: 50, currency: "BRL", paymentMethod: "cash", occurredAt: new Date(), competencia: "2026-12", reversalOf: "original" }),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409 && (error as { reason?: string }).reason === "cash_drawer_insufficient");
  assert.deepEqual(calls, ["session-lock", "balance"]);
});
