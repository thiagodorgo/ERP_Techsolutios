import assert from "node:assert/strict";
import test from "node:test";
import { CashOutPaymentService } from "../src/modules/financial-cash-sessions/cash-out-payment.service.js";

const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] } as const;
const session = { id: "session", tenantId: "tenant", yardId: "yard", accountId: "account", status: "open" as const, openingAmountCents: 5000n, openedBy: "user", openedAt: new Date() };
const action = "9a1a2a3a-1111-4111-8111-111111111111";
const receipt = "9a1a2a3a-2222-4222-8222-222222222222";
const withdrawal = { kind: "withdrawal", amount: "20.00", destination: "Banco", responsible_name: "Pessoa", client_action_id: action };

function harness(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const ctx = {
    lockCashOutLimit: async () => { calls.push("limit-lock"); },
    lockActorScope: async () => { calls.push("actor-lock"); },
    findSessionWithYard: async () => ({ session }),
    lockFinancialPeriod: async () => { calls.push("period-lock"); },
    findOpenForUpdate: async () => { calls.push("lock"); return session; },
    canAccessYard: async () => { calls.push("scope"); return true; },
    lockYardForCashOut: async () => { calls.push("yard-lock"); },
    findCashOutByClientAction: async () => { calls.push("replay"); return undefined; },
    receiptAvailable: async () => { calls.push("receipt"); return true; },
    sumCashMovements: async () => { calls.push("drawer"); return { inflowCents: 0n, outflowCents: 0n }; },
    getCashOutLimit: async () => { calls.push("limit"); return 5000; },
    sumCashOutsByDestinationDay: async () => { calls.push("destination"); return 0n; },
    createCashOut: async (_tenant: string, _session: unknown, _user: string, _input: unknown, status: string) => { calls.push(`request:${status}`); return { id: "request", status }; },
    createCashOutEntry: async () => { calls.push("entry"); return "entry"; },
    markCashOutPaid: async () => { calls.push("paid"); return { id: "request", status: "paid", entryId: "entry" }; },
    ...overrides,
  };
  const uow = { run: async (_tenant: string, work: (tx: typeof ctx) => Promise<unknown>) => { calls.push("begin"); const value = await work(ctx); calls.push("commit"); return value; } };
  return { service: new CashOutPaymentService(uow as never), calls };
}

test("paga com trava, alcance e lançamento na mesma transação", async () => {
  const { service, calls } = harness();
  const result = await service.register(actor, "session", withdrawal);
  assert.equal(result.status, "paid");
  assert.deepEqual(calls, ["begin", "limit-lock", "actor-lock", "period-lock", "lock", "scope", "yard-lock", "replay", "drawer", "limit", "destination", "request:registered", "entry", "paid", "commit"]);
});

test("soma pendente ultrapassa limite sem inserir lançamento", async () => {
  const { service, calls } = harness({ sumCashOutsByDestinationDay: async () => 4000n });
  const result = await service.register(actor, "session", withdrawal);
  assert.equal(result.status, "pending");
  assert.ok(!calls.includes("entry"));
});

test("gaveta insuficiente não cria pedido nem lançamento", async () => {
  const { service, calls } = harness({ sumCashMovements: async () => ({ inflowCents: 0n, outflowCents: 4000n }) });
  await assert.rejects(service.register(actor, "session", withdrawal), (error: unknown) => (error as { reason?: string }).reason === "cash_out_insufficient_drawer");
  assert.ok(!calls.includes("entry"));
  assert.ok(!calls.includes("request:registered"));
});

test("comprovante indisponível é recusado antes de qualquer escrita", async () => {
  const { service, calls } = harness({ receiptAvailable: async () => false });
  await assert.rejects(service.register(actor, "session", { ...withdrawal, kind: "expense", description: "Material", receipt }), (error: unknown) => (error as { reason?: string }).reason === "cash_out_receipt_not_found");
  assert.ok(!calls.includes("entry"));
  assert.ok(!calls.includes("request:registered"));
});

test("reenvio do mesmo ator continua possível depois do fechamento", async () => {
  const { service } = harness({
    findOpenForUpdate: async () => undefined,
    findCashOutByClientAction: async () => ({ id: "request", status: "paid", kind: "withdrawal", entryId: "entry", requestedBy: "user", cashSessionId: "session" }),
  });
  assert.equal((await service.register(actor, "session", withdrawal)).entryId, "entry");
});

test("pátio fora do alcance não consulta nem grava pedido", async () => {
  const { service, calls } = harness({ canAccessYard: async () => false });
  await assert.rejects(service.register(actor, "session", withdrawal), (error: unknown) => (error as { reason?: string }).reason === "cash_session_not_found");
  assert.ok(!calls.includes("replay"));
  assert.ok(!calls.includes("entry"));
});

test("corpo não escolhe pessoa que autoriza", async () => {
  const { service, calls } = harness();
  await assert.rejects(service.register(actor, "session", { ...withdrawal, approved_by: "other" }), (error: unknown) => (error as { reason?: string }).reason === "invalid_body_field");
  assert.deepEqual(calls, []);
});

test("normaliza espaços Unicode antes de gravar e consulta com a grafia original", async () => {
  let summed: string | undefined;
  let stored: string | undefined;
  const { service } = harness({
    sumCashOutsByDestinationDay: async (_tenant: string, _yard: string, destination: string) => { summed = destination; return 0n; },
    createCashOut: async (_tenant: string, _session: unknown, _user: string, input: { destination: string }) => { stored = input.destination; return { id: "request", status: "registered" }; },
  });
  await service.register(actor, "session", { ...withdrawal, destination: "  SİMİT\u00a0  CENTRAL " });
  assert.equal(stored, "SİMİT CENTRAL");
  assert.equal(summed, stored);
});

async function withClock<T>(initial: string, work: (advance: (instant: string) => void) => Promise<T>): Promise<T> {
  const RealDate = Date;
  let instant = initial;
  globalThis.Date = class extends RealDate {
    constructor(value?: string | number) { super(value === undefined ? instant : value); }
    static now(): number { return RealDate.parse(instant); }
  } as DateConstructor;
  try { return await work((next) => { instant = next; }); } finally { globalThis.Date = RealDate; }
}

test("registro usa dia de negócio depois das travas ao cruzar meia-noite", async () => {
  let start: Date | undefined;
  let requested: Date | undefined;
  await withClock("2026-08-02T02:59:59Z", async (advance) => {
    const { service } = harness({
      lockYardForCashOut: async () => { advance("2026-08-02T03:00:01Z"); },
      sumCashOutsByDestinationDay: async (_tenant: string, _yard: string, _destination: string, from: Date) => { start = from; return 0n; },
      createCashOut: async (_tenant: string, _session: unknown, _user: string, _input: unknown, _status: string, at: Date) => { requested = at; return { id: "request", status: "registered" }; },
    });
    await service.register(actor, "session", withdrawal);
  });
  assert.equal(start?.toISOString(), "2026-08-02T03:00:00.000Z");
  assert.equal(requested?.toISOString(), "2026-08-02T03:00:01.000Z");
});

test("virada de competência reinicia registro antes de escrever e trava o novo mês", async () => {
  const periods: string[] = [];
  let creates = 0;
  await withClock("2026-08-01T02:59:59Z", async (advance) => {
    const { service } = harness({
      lockFinancialPeriod: async (_tenant: string, period: string) => { periods.push(period); },
      lockYardForCashOut: async () => { advance("2026-08-01T03:00:01Z"); },
      createCashOut: async () => { creates++; return { id: "request", status: "registered" }; },
    });
    await service.register(actor, "session", withdrawal);
  });
  assert.deepEqual(periods, ["2026-07", "2026-08"]);
  assert.equal(creates, 1);
});

test("virada durante a soma refaz a transação antes de gravar", async () => {
  const days: string[] = [];
  let creates = 0;
  await withClock("2026-08-02T02:59:59Z", async (advance) => {
    const { service } = harness({
      sumCashOutsByDestinationDay: async (_tenant: string, _yard: string, _destination: string, from: Date) => {
        days.push(from.toISOString());
        advance("2026-08-02T03:00:01Z");
        return 0n;
      },
      createCashOut: async () => { creates++; return { id: "request", status: "registered" }; },
    });
    await service.register(actor, "session", withdrawal);
  });
  assert.deepEqual(days, ["2026-08-01T03:00:00.000Z", "2026-08-02T03:00:00.000Z"]);
  assert.equal(creates, 1);
});

test("duas viradas sucessivas recusam sem gravar saída", async () => {
  let sums = 0;
  let creates = 0;
  await withClock("2026-08-02T02:59:59Z", async (advance) => {
    const { service } = harness({
      sumCashOutsByDestinationDay: async () => { sums++; advance(sums === 1 ? "2026-08-02T03:00:01Z" : "2026-08-03T03:00:01Z"); return 0n; },
      createCashOut: async () => { creates++; return { id: "request", status: "registered" }; },
    });
    await assert.rejects(service.register(actor, "session", withdrawal), (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409 && (error as { reason?: string }).reason === "cash_out_day_changed");
  });
  assert.equal(sums, 2);
  assert.equal(creates, 0);
});
